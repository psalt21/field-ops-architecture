import { describe, expect, it } from "vitest";
import { verifyChain } from "./audit-log.js";
import { allowedCommands, openDeficiency, transition, type Command, type Deficiency, type WorkflowActor } from "./deficiency.js";

const jordan: WorkflowActor = { id: "u-jordan", roles: ["FieldSupervisor"] };
const marcus: WorkflowActor = { id: "u-marcus", roles: ["FieldSupervisor"] };
const elena: WorkflowActor = { id: "u-elena", roles: ["ProjectManager"] };
const evidence = { photoUrls: ["evidence/df-17/after-1.jpg"], note: "Replaced chipped door panel and realigned hinges." };
let clock = Date.parse("2026-04-06T14:00:00Z");
const now = () => new Date((clock += 60_000));

function run(d: Deficiency, steps: [Command, WorkflowActor][]): Deficiency {
  return steps.reduce((acc, [cmd, actor]) => {
    const r = transition(acc, cmd, actor, now());
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    return r.deficiency;
  }, d);
}
const fresh = () => openDeficiency("df-17", "B-204", "Upper cabinet door chipped");
const toReady = () =>
  run(fresh(), [
    [{ type: "assign", assigneeId: "u-jordan" }, elena],
    [{ type: "startRework" }, jordan],
    [{ type: "submitForVerification", evidence }, jordan],
  ]);

describe("happy path", () => {
  it("walks Open -> Assigned -> InRework -> ReadyForVerification -> VerifiedClosed", () => {
    const closed = run(toReady(), [[{ type: "verify" }, elena]]);
    expect(closed.state).toBe("VerifiedClosed");
    expect(closed.audit.map((e) => `${e.from}>${e.to}`)).toEqual([
      "Open>Assigned",
      "Assigned>InRework",
      "InRework>ReadyForVerification",
      "ReadyForVerification>VerifiedClosed",
    ]);
  });

  it("never mutates the previous state", () => {
    const before = fresh();
    const after = run(before, [[{ type: "assign", assigneeId: "u-jordan" }, elena]]);
    expect(before.state).toBe("Open");
    expect(before.audit).toHaveLength(0);
    expect(after).not.toBe(before);
  });
});

describe("guards", () => {
  it("refuses skipped or illegal transitions", () => {
    const r = transition(fresh(), { type: "verify" }, elena, now());
    expect(r).toEqual({ ok: false, error: { code: "illegal_transition", from: "Open", command: "verify" } });
    const closed = run(toReady(), [[{ type: "verify" }, elena]]);
    expect(transition(closed, { type: "startRework" }, jordan, now()).ok).toBe(false);
  });

  it("gates each transition by role", () => {
    const r = transition(fresh(), { type: "assign", assigneeId: "u-jordan" }, jordan, now());
    expect(r).toEqual({ ok: false, error: { code: "forbidden_role", required: ["ProjectManager", "Admin"] } });
    expect(transition(toReady(), { type: "verify" }, jordan, now()).ok).toBe(false);
  });

  it("only lets the assignee work the item", () => {
    const assigned = run(fresh(), [[{ type: "assign", assigneeId: "u-jordan" }, elena]]);
    expect(transition(assigned, { type: "startRework" }, marcus, now())).toEqual({ ok: false, error: { code: "not_assignee" } });
  });

  it("requires photo evidence and a meaningful note before verification", () => {
    const inRework = run(fresh(), [
      [{ type: "assign", assigneeId: "u-jordan" }, elena],
      [{ type: "startRework" }, jordan],
    ]);
    const noPhoto = transition(inRework, { type: "submitForVerification", evidence: { photoUrls: [], note: evidence.note } }, jordan, now());
    expect(noPhoto.ok === false && noPhoto.error.code).toBe("evidence_required");
    const shortNote = transition(inRework, { type: "submitForVerification", evidence: { ...evidence, note: " fixed " } }, jordan, now());
    expect(shortNote.ok === false && shortNote.error.code).toBe("evidence_required");
  });

  it("blocks self-verification, even when the submitter also holds a PM role", () => {
    const hybrid: WorkflowActor = { id: "u-jordan", roles: ["FieldSupervisor", "ProjectManager"] };
    expect(transition(toReady(), { type: "verify" }, hybrid, now())).toEqual({ ok: false, error: { code: "self_verification" } });
  });
});

describe("rejection loop", () => {
  it("requires a reason, then sends the item back to rework and clears it on resubmit", () => {
    expect(transition(toReady(), { type: "reject", reason: "  " }, elena, now())).toEqual({ ok: false, error: { code: "reason_required" } });
    const rejected = run(toReady(), [[{ type: "reject", reason: "Hinge still binds at 90°" }, elena]]);
    expect(rejected).toMatchObject({ state: "Rejected", rejectionReason: "Hinge still binds at 90°" });
    const resubmitted = run(rejected, [
      [{ type: "startRework" }, jordan],
      [{ type: "submitForVerification", evidence }, jordan],
    ]);
    expect(resubmitted).toMatchObject({ state: "ReadyForVerification", rejectionReason: null });
  });

  it("lists exactly the commands an actor can issue from the current state", () => {
    expect(allowedCommands(toReady(), elena)).toEqual(["verify", "reject"]);
    expect(allowedCommands(toReady(), jordan)).toEqual([]);
    expect(allowedCommands(fresh(), elena)).toEqual(["assign"]);
  });
});

describe("audit log", () => {
  it("freezes entries and detects tampering anywhere in the chain", () => {
    const d = run(toReady(), [[{ type: "verify" }, elena]]);
    expect(verifyChain(d.audit)).toBeNull();
    expect(Object.isFrozen(d.audit) && Object.isFrozen(d.audit[0])).toBe(true);
    const forged = d.audit.map((e, i) => (i === 1 ? { ...e, actorId: "u-someone-else" } : e));
    expect(verifyChain(forged)).toBe(2);
    expect(verifyChain(d.audit.slice(1))).toBe(2);
  });
});
