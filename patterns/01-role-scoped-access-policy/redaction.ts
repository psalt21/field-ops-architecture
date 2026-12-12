import type { Role } from "./policy.js";

/**
 * Field-level redaction. Field crews need unit and schedule data, not contract
 * economics. Sensitive keys are allow-listed per role; anything not listed in
 * SENSITIVE_FIELDS is visible to every role that can read the record at all.
 */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly Role[]>> = {
  contractValue: ["ProjectManager", "Accounting", "Admin"],
  unitCost: ["Accounting", "Admin"],
  laborRate: ["Accounting", "Admin"],
  marginPct: ["Accounting", "Admin"],
  retainageHeld: ["Accounting", "Admin"],
};

export function canSeeField(roles: readonly Role[], field: string): boolean {
  const allowed = SENSITIVE_FIELDS[field];
  if (allowed === undefined) return true;
  return roles.some((role) => allowed.includes(role));
}

/**
 * Returns a new object with the fields this actor may not see removed (not
 * nulled, so the key itself does not leak that a value exists). Nested plain
 * objects and arrays are redacted recursively. The input is never mutated.
 */
export function redact<T>(value: T, roles: readonly Role[]): T {
  if (Array.isArray(value)) return value.map((item: unknown) => redact(item, roles)) as T;
  if (value === null || typeof value !== "object" || value instanceof Date) return value;

  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (!canSeeField(roles, key)) continue;
    out[key] = redact(child, roles);
  }
  return out as T;
}
