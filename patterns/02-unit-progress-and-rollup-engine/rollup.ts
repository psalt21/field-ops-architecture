/**
 * Deterministic unit -> building -> project completion rollups.
 *
 * All math is done in integer basis points (10_000 = 100%) so the same input
 * always produces byte-identical output, with no floating-point drift between
 * the mobile client, the API, and the nightly billing export.
 */

export interface TradeMilestone {
  readonly key: string;
  readonly label: string;
  /** Relative effort. Integers only; they do not need to sum to anything. */
  readonly weight: number;
}

export interface UnitProgress {
  readonly unitId: string;
  readonly buildingId: string;
  readonly completed: readonly string[];
  readonly blockedReason?: string;
}

export interface BillingStage {
  readonly label: string;
  /** Minimum completion, in basis points, before this stage can be invoiced. */
  readonly minBps: number;
}

export interface UnitRollup {
  readonly unitId: string;
  readonly bps: number;
  readonly blocked: boolean;
}

export interface BuildingRollup {
  readonly buildingId: string;
  readonly bps: number;
  readonly unitCount: number;
  readonly completeUnits: number;
  readonly blockedUnits: readonly string[];
  readonly billableStage: string | null;
  readonly billingHold: "blocked_units" | null;
}

export interface ProjectRollup {
  readonly bps: number;
  readonly unitCount: number;
  readonly blockedUnitCount: number;
  readonly buildings: readonly BuildingRollup[];
}

const FULL = 10_000;

export function validateTemplate(milestones: readonly TradeMilestone[]): void {
  if (milestones.length === 0) throw new Error("template has no milestones");
  const seen = new Set<string>();
  for (const m of milestones) {
    if (!Number.isInteger(m.weight) || m.weight <= 0) throw new Error(`milestone "${m.key}" needs a positive integer weight`);
    if (seen.has(m.key)) throw new Error(`duplicate milestone "${m.key}"`);
    seen.add(m.key);
  }
}

function weights(milestones: readonly TradeMilestone[]): { byKey: Map<string, number>; total: number } {
  validateTemplate(milestones);
  const byKey = new Map(milestones.map((m) => [m.key, m.weight] as const));
  return { byKey, total: milestones.reduce((sum, m) => sum + m.weight, 0) };
}

function completedWeight(unit: UnitProgress, byKey: ReadonlyMap<string, number>): number {
  let sum = 0;
  for (const key of new Set(unit.completed)) {
    const w = byKey.get(key);
    if (w === undefined) throw new Error(`unit ${unit.unitId} reports unknown milestone "${key}"`);
    sum += w;
  }
  return sum;
}

const toBps = (part: number, whole: number): number => (whole === 0 ? 0 : Math.floor((part * FULL) / whole));

export function rollupUnit(unit: UnitProgress, milestones: readonly TradeMilestone[]): UnitRollup {
  const { byKey, total } = weights(milestones);
  return { unitId: unit.unitId, bps: toBps(completedWeight(unit, byKey), total), blocked: unit.blockedReason !== undefined };
}

/**
 * Highest billing stage the building has reached. A building with any blocked
 * unit is held from billing regardless of percentage, because an invoice for
 * work that cannot be finished is the most expensive kind to reverse.
 */
function billingStage(bps: number, blocked: number, stages: readonly BillingStage[]): Pick<BuildingRollup, "billableStage" | "billingHold"> {
  if (blocked > 0) return { billableStage: null, billingHold: "blocked_units" };
  const reached = [...stages].sort((a, b) => a.minBps - b.minBps).filter((s) => bps >= s.minBps);
  return { billableStage: reached.at(-1)?.label ?? null, billingHold: null };
}

export function rollupProject(
  units: readonly UnitProgress[],
  milestones: readonly TradeMilestone[],
  stages: readonly BillingStage[],
): ProjectRollup {
  const { byKey, total } = weights(milestones);
  const ids = new Set<string>();
  const byBuilding = new Map<string, UnitProgress[]>();
  for (const unit of units) {
    if (ids.has(unit.unitId)) throw new Error(`duplicate unit ${unit.unitId}`);
    ids.add(unit.unitId);
    const list = byBuilding.get(unit.buildingId) ?? [];
    list.push(unit);
    byBuilding.set(unit.buildingId, list);
  }

  let projectDone = 0;
  let blockedUnitCount = 0;
  const buildings: BuildingRollup[] = [...byBuilding.keys()].sort().map((buildingId) => {
    const list = byBuilding.get(buildingId) ?? [];
    let done = 0;
    let completeUnits = 0;
    const blockedUnits: string[] = [];
    for (const unit of list) {
      const w = completedWeight(unit, byKey);
      done += w;
      if (w === total) completeUnits++;
      if (unit.blockedReason !== undefined) blockedUnits.push(unit.unitId);
    }
    blockedUnits.sort();
    projectDone += done;
    blockedUnitCount += blockedUnits.length;
    const bps = toBps(done, total * list.length);
    return { buildingId, bps, unitCount: list.length, completeUnits, blockedUnits, ...billingStage(bps, blockedUnits.length, stages) };
  });

  return { bps: toBps(projectDone, total * units.length), unitCount: units.length, blockedUnitCount, buildings };
}

export const formatPct = (bps: number): string => `${(bps / 100).toFixed(1)}%`;
