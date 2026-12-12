import { append, type AuditEntry } from "./audit-log.js";

/**
 * Punch-list deficiency workflow as a strict state machine.
 *
 *   Open -> Assigned -> InRework -> ReadyForVerification -> VerifiedClosed
 *                          ^                |
 *                          +---- Rejected <-+
 *
 * Every transition is role-gated, validates its own evidence, and appends a
 * frozen audit entry. Transitions are pure: they return a new deficiency.
 */

export type DeficiencyState = "Open" | "Assigned" | "InRework" | "ReadyForVerification" | "VerifiedClosed" | "Rejected";
export type WorkflowRole = "FieldSupervisor" | "ProjectManager" | "Admin";

export interface Evidence {
  readonly photoUrls: readonly string[];
  readonly note: string;
}

export interface Deficiency {
  readonly id: string;
  readonly unitId: string;
  readonly title: string;
  readonly state: DeficiencyState;
  readonly assigneeId: string | null;
  readonly submittedById: string | null;
  readonly evidence: Evidence | null;
  readonly rejectionReason: string | null;
  readonly audit: readonly AuditEntry[];
}

export type Command =
  | { readonly type: "assign"; readonly assigneeId: string }
  | { readonly type: "startRework" }
  | { readonly type: "submitForVerification"; readonly evidence: Evidence }
  | { readonly type: "verify" }
  | { readonly type: "reject"; readonly reason: string };

export interface WorkflowActor {
  readonly id: string;
  readonly roles: readonly WorkflowRole[];
}

export type TransitionError =
  | { readonly code: "illegal_transition"; readonly from: DeficiencyState; readonly command: Command["type"] }
  | { readonly code: "forbidden_role"; readonly required: readonly WorkflowRole[] }
  | { readonly code: "not_assignee" }
  | { readonly code: "evidence_required"; readonly detail: string }
  | { readonly code: "self_verification" }
  | { readonly code: "reason_required" };

export type TransitionResult = { readonly ok: true; readonly deficiency: Deficiency } | { readonly ok: false; readonly error: TransitionError };

interface Rule {
  readonly from: readonly DeficiencyState[];
  readonly to: DeficiencyState;
  readonly roles: readonly WorkflowRole[];
}

export const RULES: Readonly<Record<Command["type"], Rule>> = {
  assign: { from: ["Open", "Assigned"], to: "Assigned", roles: ["ProjectManager", "Admin"] },
  startRework: { from: ["Assigned", "Rejected"], to: "InRework", roles: ["FieldSupervisor", "Admin"] },
  submitForVerification: { from: ["InRework"], to: "ReadyForVerification", roles: ["FieldSupervisor", "Admin"] },
  verify: { from: ["ReadyForVerification"], to: "VerifiedClosed", roles: ["ProjectManager", "Admin"] },
  reject: { from: ["ReadyForVerification"], to: "Rejected", roles: ["ProjectManager", "Admin"] },
};

export const MIN_EVIDENCE_NOTE = 10;
const fail = (error: TransitionError): TransitionResult => ({ ok: false, error });

export function openDeficiency(id: string, unitId: string, title: string): Deficiency {
  return Object.freeze({ id, unitId, title, state: "Open", assigneeId: null, submittedById: null, evidence: null, rejectionReason: null, audit: Object.freeze([]) });
}

export function allowedCommands(d: Deficiency, actor: WorkflowActor): Command["type"][] {
  return (Object.keys(RULES) as Command["type"][]).filter((type) => {
    const rule = RULES[type];
    return rule.from.includes(d.state) && actor.roles.some((r) => rule.roles.includes(r));
  });
}

export function transition(d: Deficiency, cmd: Command, actor: WorkflowActor, at: Date): TransitionResult {
  const rule = RULES[cmd.type];
  if (!rule.from.includes(d.state)) return fail({ code: "illegal_transition", from: d.state, command: cmd.type });
  if (!actor.roles.some((r) => rule.roles.includes(r))) return fail({ code: "forbidden_role", required: rule.roles });

  const isAdmin = actor.roles.includes("Admin");
  let patch: Partial<Deficiency> = {};
  let note = "";

  switch (cmd.type) {
    case "assign":
      patch = { assigneeId: cmd.assigneeId };
      note = `assigned to ${cmd.assigneeId}`;
      break;
    case "startRework":
      if (!isAdmin && actor.id !== d.assigneeId) return fail({ code: "not_assignee" });
      note = "rework started";
      break;
    case "submitForVerification": {
      if (!isAdmin && actor.id !== d.assigneeId) return fail({ code: "not_assignee" });
      if (cmd.evidence.photoUrls.length === 0) return fail({ code: "evidence_required", detail: "at least one after photo" });
      if (cmd.evidence.note.trim().length < MIN_EVIDENCE_NOTE) return fail({ code: "evidence_required", detail: `note of ${MIN_EVIDENCE_NOTE}+ characters` });
      patch = { evidence: Object.freeze({ photoUrls: Object.freeze([...cmd.evidence.photoUrls]), note: cmd.evidence.note.trim() }), submittedById: actor.id, rejectionReason: null };
      note = `submitted with ${cmd.evidence.photoUrls.length} photo(s)`;
      break;
    }
    case "verify":
      // Separation of duties: whoever fixed it cannot sign it off. No admin bypass.
      if (actor.id === d.submittedById) return fail({ code: "self_verification" });
      note = "verified on site";
      break;
    case "reject":
      if (cmd.reason.trim().length === 0) return fail({ code: "reason_required" });
      patch = { rejectionReason: cmd.reason.trim() };
      note = `rejected: ${cmd.reason.trim()}`;
      break;
  }

  const audit = append(d.audit, { at: at.toISOString(), actorId: actor.id, from: d.state, to: rule.to, note });
  return { ok: true, deficiency: Object.freeze({ ...d, ...patch, state: rule.to, audit }) };
}
