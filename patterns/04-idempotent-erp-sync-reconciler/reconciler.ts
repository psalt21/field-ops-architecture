import { backoffDelay, DEFAULT_BACKOFF, idempotencyKey, type BackoffPolicy, type OutboxEntry } from "./outbox.js";

export interface ErpRequest {
  readonly idempotencyKey: string;
  readonly aggregateType: OutboxEntry["aggregateType"];
  readonly aggregateId: string;
  readonly expectedRemoteVersion: number;
  readonly payload: OutboxEntry["payload"];
}

export type ErpResponse =
  | { readonly kind: "ok"; readonly remoteVersion: number }
  | { readonly kind: "conflict"; readonly remoteVersion: number }
  | { readonly kind: "retryable"; readonly error: string }
  | { readonly kind: "fatal"; readonly error: string };

export interface ErpClient {
  send(request: ErpRequest): Promise<ErpResponse>;
}

export interface RunReport {
  readonly sent: string[];
  readonly retried: string[];
  readonly superseded: string[];
  readonly deadLettered: string[];
}

/**
 * Drains due outbox rows, oldest first. Guarantees:
 *  - at most one in-flight row per aggregate, in version order
 *  - stale versions are superseded, never sent over newer data
 *  - transient failures back off; permanent ones and conflicts are quarantined
 *    to a dead-letter state for a human instead of retrying forever
 */
export class SyncReconciler {
  private readonly rows = new Map<string, OutboxEntry>();

  constructor(
    private readonly erp: ErpClient,
    private readonly policy: BackoffPolicy = DEFAULT_BACKOFF,
  ) {}

  enqueue(entry: Omit<OutboxEntry, "status" | "attempts" | "nextAttemptAt" | "lastError">): void {
    if (this.rows.has(entry.id)) return; // re-delivery of the same outbox row is a no-op
    this.rows.set(entry.id, { ...entry, status: "pending", attempts: 0, nextAttemptAt: entry.createdAt, lastError: null });
  }

  get(id: string): OutboxEntry | undefined {
    return this.rows.get(id);
  }

  deadLetters(): OutboxEntry[] {
    return [...this.rows.values()].filter((r) => r.status === "dead").sort(byAge);
  }

  /** Operator action after fixing the root cause: put a quarantined row back in line. */
  requeue(id: string, now: number, expectedRemoteVersion?: number): void {
    const row = this.rows.get(id);
    if (row?.status !== "dead") throw new Error(`${id} is not dead-lettered`);
    this.rows.set(id, { ...row, status: "pending", attempts: 0, nextAttemptAt: now, lastError: null, expectedRemoteVersion: expectedRemoteVersion ?? row.expectedRemoteVersion });
  }

  async runOnce(now: number): Promise<RunReport> {
    const report: RunReport = { sent: [], retried: [], superseded: [], deadLettered: [] };
    const pending = [...this.rows.values()].filter((r) => r.status === "pending").sort(byAge);

    const latest = new Map<string, number>();
    for (const r of pending) latest.set(aggKey(r), Math.max(latest.get(aggKey(r)) ?? 0, r.version));

    const touched = new Set<string>();
    for (const row of pending) {
      const agg = aggKey(row);
      if (row.version < (latest.get(agg) ?? 0)) {
        this.patch(row, { status: "superseded" });
        report.superseded.push(row.id);
        continue;
      }
      if (row.nextAttemptAt > now || touched.has(agg)) continue;
      touched.add(agg);

      const res = await this.erp.send({
        idempotencyKey: idempotencyKey(row),
        aggregateType: row.aggregateType,
        aggregateId: row.aggregateId,
        expectedRemoteVersion: row.expectedRemoteVersion,
        payload: row.payload,
      });
      const attempts = row.attempts + 1;

      switch (res.kind) {
        case "ok":
          this.patch(row, { status: "sent", attempts, lastError: null });
          report.sent.push(row.id);
          break;
        case "conflict":
          this.patch(row, { status: "dead", attempts, lastError: `conflict: ERP at v${res.remoteVersion}, expected v${row.expectedRemoteVersion}` });
          report.deadLettered.push(row.id);
          break;
        case "fatal":
          this.patch(row, { status: "dead", attempts, lastError: res.error });
          report.deadLettered.push(row.id);
          break;
        case "retryable":
          if (attempts >= this.policy.maxAttempts) {
            this.patch(row, { status: "dead", attempts, lastError: `gave up after ${attempts} attempts: ${res.error}` });
            report.deadLettered.push(row.id);
          } else {
            this.patch(row, { attempts, lastError: res.error, nextAttemptAt: now + backoffDelay(attempts, idempotencyKey(row), this.policy) });
            report.retried.push(row.id);
          }
          break;
      }
    }
    return report;
  }

  private patch(row: OutboxEntry, changes: Partial<OutboxEntry>): void {
    this.rows.set(row.id, { ...row, ...changes });
  }
}

const aggKey = (r: OutboxEntry): string => `${r.aggregateType}:${r.aggregateId}`;
const byAge = (a: OutboxEntry, b: OutboxEntry): number => a.createdAt - b.createdAt || a.id.localeCompare(b.id);
