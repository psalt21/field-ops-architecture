import { describe, expect, it } from "vitest";
import { can, projectScope, visibleTo, type Actor } from "./policy.js";
import { canSeeField, redact } from "./redaction.js";

const ORG = "org-harborline";
const supervisor: Actor = { id: "u-jordan", orgId: ORG, roles: ["FieldSupervisor"], projectIds: ["p-oakridge"] };
const pm: Actor = { id: "u-elena", orgId: ORG, roles: ["ProjectManager"], projectIds: ["p-oakridge", "p-cedar"] };
const accounting: Actor = { id: "u-priya", orgId: ORG, roles: ["Accounting"], projectIds: [] };
const admin: Actor = { id: "u-sam", orgId: ORG, roles: ["Admin"], projectIds: [] };
const oakridge = { orgId: ORG, projectId: "p-oakridge" };
const willow = { orgId: ORG, projectId: "p-willow" };

describe("role grants", () => {
  it("lets a field supervisor update progress on an assigned project", () => {
    expect(can(supervisor, "unit:updateProgress", oakridge)).toEqual({ allowed: true });
  });

  it("refuses actions outside a role's grant with a named reason", () => {
    expect(can(supervisor, "deficiency:verify", oakridge)).toEqual({ allowed: false, reason: "no_role_grant" });
    expect(can(accounting, "unit:updateProgress", oakridge)).toEqual({ allowed: false, reason: "no_role_grant" });
  });

  it("unions grants when a person holds more than one role", () => {
    const hybrid: Actor = { ...supervisor, roles: ["FieldSupervisor", "ProjectManager"] };
    expect(can(hybrid, "deficiency:verify", oakridge).allowed).toBe(true);
    expect(can(hybrid, "billing:export", oakridge).allowed).toBe(false);
  });
});

describe("project scoping and isolation", () => {
  it("blocks project-scoped roles from projects they are not staffed on", () => {
    expect(can(supervisor, "unit:read", willow)).toEqual({ allowed: false, reason: "not_assigned" });
    expect(can(pm, "billing:read", willow)).toEqual({ allowed: false, reason: "not_assigned" });
  });

  it("lets portfolio roles see every project in their own org", () => {
    expect(can(accounting, "billing:export", willow).allowed).toBe(true);
    expect(can(admin, "user:manage", willow).allowed).toBe(true);
  });

  it("never crosses an org boundary, even for Admin", () => {
    const foreign = { orgId: "org-other", projectId: "p-oakridge" };
    expect(can(admin, "project:read", foreign)).toEqual({ allowed: false, reason: "cross_org" });
    expect(can(supervisor, "unit:read", foreign)).toEqual({ allowed: false, reason: "cross_org" });
  });

  it("produces a stable, de-duplicated query scope to push into the database", () => {
    const messy: Actor = { ...pm, projectIds: ["p-cedar", "p-oakridge", "p-cedar"] };
    expect(projectScope(messy)).toEqual({ kind: "projects", orgId: ORG, projectIds: ["p-cedar", "p-oakridge"] });
    expect(projectScope(accounting)).toEqual({ kind: "org", orgId: ORG });
  });

  it("filters mixed result sets down to what the actor may read", () => {
    const rows = [
      { id: 1, ...oakridge },
      { id: 2, ...willow },
      { id: 3, orgId: "org-other", projectId: "p-oakridge" },
    ];
    expect(visibleTo(supervisor, "unit:read", rows).map((r) => r.id)).toEqual([1]);
    expect(visibleTo(admin, "unit:read", rows).map((r) => r.id)).toEqual([1, 2]);
  });
});

describe("field-level redaction", () => {
  const building = {
    name: "Oakridge Commons — Building B",
    contractValue: 2_480_000,
    marginPct: 18.5,
    units: [
      { unit: "B-204", percentComplete: 82, unitCost: 41_200, laborRate: 64 },
      { unit: "B-205", percentComplete: 100, unitCost: 39_850, laborRate: 64 },
    ],
  };

  it("strips cost and margin keys entirely for field roles, including nested rows", () => {
    const view = redact(building, supervisor.roles);
    expect(view).toEqual({
      name: "Oakridge Commons — Building B",
      units: [
        { unit: "B-204", percentComplete: 82 },
        { unit: "B-205", percentComplete: 100 },
      ],
    });
    expect("marginPct" in view).toBe(false);
  });

  it("shows contract value but not unit economics to a project manager", () => {
    const view = redact(building, pm.roles) as Record<string, unknown>;
    expect(view["contractValue"]).toBe(2_480_000);
    expect(view["marginPct"]).toBeUndefined();
  });

  it("leaves the full record for accounting and never mutates the input", () => {
    const before = structuredClone(building);
    expect(redact(building, accounting.roles)).toEqual(building);
    redact(building, supervisor.roles);
    expect(building).toEqual(before);
  });

  it("treats unlisted fields as public and preserves Date values", () => {
    const at = new Date("2026-03-02T15:00:00Z");
    expect(canSeeField(["FieldSupervisor"], "percentComplete")).toBe(true);
    expect(redact({ updatedAt: at }, ["FieldSupervisor"]).updatedAt).toBe(at);
  });
});
