/**
 * Role-scoped access policy.
 *
 * Two independent checks must both pass before any read or write:
 *   1. Role grant  - does any of the actor's roles allow this action at all?
 *   2. Scope       - is the resource inside the actor's organization, and (for
 *                    project-scoped roles) on a project the actor is assigned to?
 *
 * Decisions are values, not exceptions, so callers can log the exact reason.
 */

export type Role = "FieldSupervisor" | "ProjectManager" | "Accounting" | "Admin";

export type Action =
  | "project:read"
  | "unit:read"
  | "unit:updateProgress"
  | "deficiency:create"
  | "deficiency:assign"
  | "deficiency:verify"
  | "billing:read"
  | "billing:export"
  | "costs:read"
  | "user:manage";

export interface Actor {
  readonly id: string;
  readonly orgId: string;
  readonly roles: readonly Role[];
  /** Projects this person is staffed on. Ignored for portfolio-wide roles. */
  readonly projectIds: readonly string[];
}

export interface ScopedResource {
  readonly orgId: string;
  readonly projectId: string;
}

export type DenyReason = "no_role_grant" | "cross_org" | "not_assigned";
export type Decision = { readonly allowed: true } | { readonly allowed: false; readonly reason: DenyReason };

export const ROLE_GRANTS: Readonly<Record<Role, readonly Action[]>> = {
  FieldSupervisor: ["project:read", "unit:read", "unit:updateProgress", "deficiency:create"],
  ProjectManager: [
    "project:read",
    "unit:read",
    "unit:updateProgress",
    "deficiency:create",
    "deficiency:assign",
    "deficiency:verify",
    "billing:read",
  ],
  Accounting: ["project:read", "unit:read", "billing:read", "billing:export", "costs:read"],
  Admin: [
    "project:read",
    "unit:read",
    "unit:updateProgress",
    "deficiency:create",
    "deficiency:assign",
    "deficiency:verify",
    "billing:read",
    "billing:export",
    "costs:read",
    "user:manage",
  ],
};

/** Roles that see every project in their own org without being staffed on it. */
export const PORTFOLIO_ROLES: ReadonlySet<Role> = new Set<Role>(["Accounting", "Admin"]);

const ALLOW: Decision = Object.freeze({ allowed: true });
const deny = (reason: DenyReason): Decision => Object.freeze({ allowed: false, reason });

export function can(actor: Actor, action: Action, resource: ScopedResource): Decision {
  // Org isolation is checked first and has no exceptions, not even for Admin.
  if (actor.orgId !== resource.orgId) return deny("cross_org");

  const granting = actor.roles.filter((role) => ROLE_GRANTS[role].includes(action));
  if (granting.length === 0) return deny("no_role_grant");

  if (granting.some((role) => PORTFOLIO_ROLES.has(role))) return ALLOW;
  return actor.projectIds.includes(resource.projectId) ? ALLOW : deny("not_assigned");
}

export type ProjectScope = { readonly kind: "org"; readonly orgId: string } | { readonly kind: "projects"; readonly orgId: string; readonly projectIds: readonly string[] };

/**
 * The scope to push down into every list query, so filtering happens in the
 * database instead of after rows have already left it.
 */
export function projectScope(actor: Actor): ProjectScope {
  if (actor.roles.some((role) => PORTFOLIO_ROLES.has(role))) return { kind: "org", orgId: actor.orgId };
  return { kind: "projects", orgId: actor.orgId, projectIds: [...new Set(actor.projectIds)].sort() };
}

export function visibleTo<T extends ScopedResource>(actor: Actor, action: Action, rows: readonly T[]): T[] {
  return rows.filter((row) => can(actor, action, row).allowed);
}
