import { describe, expect, it } from "vitest";
import { backoffDelay, idempotencyKey, type BackoffPolicy } from "./outbox.js";
import { SyncReconciler, type ErpClient, type ErpRequest, type ErpResponse } from "./reconciler.js";

/** In-memory ERP that behaves like a well-built job-costing API. */
class FakeErp implements ErpClient {
  readonly versions = new Map<string, number>();
  readonly seenKeys = new Map<string, number>();
  readonly calls: ErpRequest[] = [];
  readonly script: ErpResponse[] = [];
  postings = 0;

  async send(req: ErpRequest): Promise<ErpResponse> {
    this.calls.push(req);
    const scripted = this.script.shift();
    if (scripted) return scripted;
    const replay = this.seenKeys.get(req.idempotencyKey);
    if (replay !== undefined) return { kind: "ok", remoteVersion: replay };
    const current = this.versions.get(req.aggregateId) ?? 0;
    if (current !== req.expectedRemoteVersion) return { kind: "conflict", remoteVersion: current };
    this.versions.set(req.aggregateId, current + 1);
    this.seenKeys.set(req.idempotencyKey, current + 1);
    this.postings++;
    return { kind: "ok", remoteVersion: current + 1 };
  }
}

const policy: BackoffPolicy = { baseMs: 1_000, maxMs: 60_000, maxAttempts: 4 };
const line = (id: string, aggregateId: string, version: number, createdAt: number, expectedRemoteVersion = 0) => ({
  id,
  aggregateType: "billing_line" as const,
  aggregateId,
  version,
  expectedRemoteVersion,
  createdAt,
  payload: { costCode: "06-4100", amountCents: 1_245_000, building: "Oakridge Commons — Building B" },
});

describe("idempotency keys and backoff", () => {
  it("derives the same key for the same aggregate version, and a new one per version", () => {
    const a = idempotencyKey({ aggregateType: "billing_line", aggregateId: "bl-1", version: 3 });
    expect(a).toBe(idempotencyKey({ aggregateType: "billing_line", aggregateId: "bl-1", version: 3 }));
    expect(a).not.toBe(idempotencyKey({ aggregateType: "billing_line", aggregateId: "bl-1", version: 4 }));
    expect(a).toMatch(/^[0-9a-f]{32}$/);
  });

  it("grows exponentially, stays within the jitter band, and caps at maxMs", () => {
    const key = idempotencyKey({ aggregateType: "billing_line", aggregateId: "bl-1", version: 1 });
    const delays = [1, 2, 3, 4].map((n) => backoffDelay(n, key, policy));
    delays.forEach((d, i) => {
      const exp = 1_000 * 2 ** i;
      expect(d).toBeGreaterThanOrEqual(exp * 0.75);
      expect(d).toBeLessThanOrEqual(exp);
    });
    expect(backoffDelay(20, key, policy)).toBeLessThanOrEqual(60_000);
    expect(backoffDelay(3, key, policy)).toBe(backoffDelay(3, key, policy));
  });
});

describe("SyncReconciler", () => {
  it("sends due rows oldest-first and marks them sent", async () => {
    const erp = new FakeErp();
    const r = new SyncReconciler(erp, policy);
    r.enqueue(line("o2", "bl-2", 1, 200));
    r.enqueue(line("o1", "bl-1", 1, 100));
    expect(await r.runOnce(1_000)).toEqual({ sent: ["o1", "o2"], retried: [], superseded: [], deadLettered: [] });
    expect(erp.calls.map((c) => c.aggregateId)).toEqual(["bl-1", "bl-2"]);
  });

  it("is safe to re-run after a crash: replays post to the ERP exactly once", async () => {
    const erp = new FakeErp();
    const r1 = new SyncReconciler(erp, policy);
    r1.enqueue(line("o1", "bl-1", 1, 100));
    await r1.runOnce(1_000);
    // Worker crashed before persisting "sent"; a fresh worker replays the row.
    const r2 = new SyncReconciler(erp, policy);
    r2.enqueue(line("o1", "bl-1", 1, 100));
    expect((await r2.runOnce(2_000)).sent).toEqual(["o1"]);
    expect(erp.postings).toBe(1);
    expect(erp.calls[0]?.idempotencyKey).toBe(erp.calls[1]?.idempotencyKey);
  });

  it("ignores duplicate enqueues of the same outbox row", async () => {
    const erp = new FakeErp();
    const r = new SyncReconciler(erp, policy);
    r.enqueue(line("o1", "bl-1", 1, 100));
    r.enqueue(line("o1", "bl-1", 1, 100));
    await r.runOnce(1_000);
    expect(erp.calls).toHaveLength(1);
  });

  it("supersedes stale versions instead of sending older data over newer", async () => {
    const erp = new FakeErp();
    const r = new SyncReconciler(erp, policy);
    r.enqueue(line("o1", "bl-1", 1, 100));
    r.enqueue(line("o2", "bl-1", 2, 150));
    expect(await r.runOnce(1_000)).toMatchObject({ sent: ["o2"], superseded: ["o1"] });
    expect(erp.calls).toHaveLength(1);
  });

  it("backs off on transient errors and only retries once the delay has passed", async () => {
    const erp = new FakeErp();
    erp.script.push({ kind: "retryable", error: "ERP 503" });
    const r = new SyncReconciler(erp, policy);
    r.enqueue(line("o1", "bl-1", 1, 0));
    expect((await r.runOnce(0)).retried).toEqual(["o1"]);
    const due = r.get("o1")!.nextAttemptAt;
    expect(due).toBeGreaterThanOrEqual(750);
    expect((await r.runOnce(due - 1)).sent).toEqual([]);
    expect((await r.runOnce(due)).sent).toEqual(["o1"]);
    expect(r.get("o1")).toMatchObject({ status: "sent", attempts: 2, lastError: null });
  });

  it("dead-letters after maxAttempts instead of retrying forever", async () => {
    const erp = new FakeErp();
    for (let i = 0; i < 4; i++) erp.script.push({ kind: "retryable", error: "timeout" });
    const r = new SyncReconciler(erp, policy);
    r.enqueue(line("o1", "bl-1", 1, 0));
    let now = 0;
    for (let i = 0; i < 4; i++) {
      await r.runOnce(now);
      now = r.get("o1")!.nextAttemptAt;
    }
    expect(r.get("o1")).toMatchObject({ status: "dead", attempts: 4 });
    expect(r.get("o1")!.lastError).toMatch(/gave up after 4 attempts/);
  });

  it("quarantines optimistic-concurrency conflicts for a human, then requeues with the fresh version", async () => {
    const erp = new FakeErp();
    erp.versions.set("bl-1", 2); // someone edited the line directly in the ERP
    const r = new SyncReconciler(erp, policy);
    r.enqueue(line("o1", "bl-1", 1, 0, 0));
    expect((await r.runOnce(0)).deadLettered).toEqual(["o1"]);
    expect(r.deadLetters().map((d) => d.lastError)).toEqual(["conflict: ERP at v2, expected v0"]);
    r.requeue("o1", 10, 2);
    expect((await r.runOnce(10)).sent).toEqual(["o1"]);
    expect(erp.versions.get("bl-1")).toBe(3);
  });

  it("dead-letters fatal errors immediately and refuses to requeue healthy rows", async () => {
    const erp = new FakeErp();
    erp.script.push({ kind: "fatal", error: "400 unknown cost code" });
    const r = new SyncReconciler(erp, policy);
    r.enqueue(line("o1", "bl-1", 1, 0));
    r.enqueue(line("o2", "bl-2", 1, 1));
    await r.runOnce(5);
    expect(r.get("o1")).toMatchObject({ status: "dead", attempts: 1, lastError: "400 unknown cost code" });
    expect(() => r.requeue("o2", 6)).toThrow(/not dead-lettered/);
  });

  it("keeps a failing aggregate from blocking unrelated aggregates", async () => {
    const erp = new FakeErp();
    erp.script.push({ kind: "retryable", error: "lock timeout" });
    const r = new SyncReconciler(erp, policy);
    r.enqueue(line("o1", "bl-1", 1, 0));
    r.enqueue(line("o2", "bl-2", 1, 1));
    expect(await r.runOnce(5)).toMatchObject({ retried: ["o1"], sent: ["o2"] });
  });
});
