import { describe, expect, it } from "vitest";
import { formatPct, rollupProject, rollupUnit, validateTemplate, type BillingStage, type TradeMilestone, type UnitProgress } from "./rollup.js";

const template: TradeMilestone[] = [
  { key: "layout", label: "Layout & rough-in", weight: 10 },
  { key: "cabinets", label: "Cabinets set", weight: 30 },
  { key: "tops", label: "Countertops", weight: 25 },
  { key: "fixtures", label: "Fixtures & hardware", weight: 20 },
  { key: "punch", label: "Punch walk", weight: 15 },
];
const stages: BillingStage[] = [
  { label: "Final", minBps: 10_000 },
  { label: "Rough-in draw", minBps: 3_000 },
  { label: "Substantial completion", minBps: 9_000 },
];
const ALL = template.map((m) => m.key);
const unit = (unitId: string, buildingId: string, completed: string[], blockedReason?: string): UnitProgress =>
  blockedReason === undefined ? { unitId, buildingId, completed } : { unitId, buildingId, completed, blockedReason };

describe("unit rollup", () => {
  it("weights milestones by effort, not by count", () => {
    expect(rollupUnit(unit("A-101", "A", ["layout", "cabinets"]), template).bps).toBe(4_000);
    expect(rollupUnit(unit("A-102", "A", ["punch"]), template).bps).toBe(1_500);
  });

  it("ignores duplicate milestone reports from flaky offline replays", () => {
    expect(rollupUnit(unit("A-101", "A", ["cabinets", "cabinets", "cabinets"]), template).bps).toBe(3_000);
  });

  it("rejects milestones that are not in the template instead of guessing", () => {
    expect(() => rollupUnit(unit("A-101", "A", ["paint"]), template)).toThrow(/unknown milestone "paint"/);
  });

  it("floors to whole basis points so results never round up past reality", () => {
    const thirds: TradeMilestone[] = [
      { key: "a", label: "A", weight: 1 },
      { key: "b", label: "B", weight: 1 },
      { key: "c", label: "C", weight: 1 },
    ];
    expect(rollupUnit(unit("X", "X", ["a"]), thirds).bps).toBe(3_333);
    expect(formatPct(3_333)).toBe("33.3%");
  });
});

describe("building and project rollup", () => {
  const units = [
    unit("B-201", "B", ALL),
    unit("B-202", "B", ALL),
    unit("A-101", "A", ["layout", "cabinets", "tops"]),
    unit("A-102", "A", ["layout"], "Water damage — awaiting drywall"),
    unit("B-203", "B", ["layout", "cabinets", "tops", "fixtures"]),
  ];
  const result = rollupProject(units, template, stages);

  it("averages by effort across units and sorts buildings deterministically", () => {
    expect(result.buildings.map((b) => [b.buildingId, b.bps])).toEqual([
      ["A", 3_750],
      ["B", 9_500],
    ]);
    expect(result.bps).toBe(7_200);
  });

  it("counts fully complete units per building", () => {
    expect(result.buildings.find((b) => b.buildingId === "B")?.completeUnits).toBe(2);
    expect(result.buildings.find((b) => b.buildingId === "A")?.completeUnits).toBe(0);
  });

  it("propagates blocked units up to the building and project", () => {
    const a = result.buildings.find((b) => b.buildingId === "A");
    expect(a?.blockedUnits).toEqual(["A-102"]);
    expect(result.blockedUnitCount).toBe(1);
  });

  it("holds billing for any building with a blocked unit, regardless of percentage", () => {
    const a = result.buildings.find((b) => b.buildingId === "A");
    expect(a).toMatchObject({ billableStage: null, billingHold: "blocked_units" });
  });

  it("picks the highest billing stage reached even when stages are listed out of order", () => {
    const b = result.buildings.find((x) => x.buildingId === "B");
    expect(b).toMatchObject({ billableStage: "Substantial completion", billingHold: null });
    const done = rollupProject([unit("C-1", "C", ALL)], template, stages);
    expect(done.buildings[0]?.billableStage).toBe("Final");
  });

  it("is order-independent: shuffled input produces identical output", () => {
    const shuffled = [...units].reverse();
    expect(rollupProject(shuffled, template, stages)).toEqual(result);
  });

  it("rejects duplicate unit ids and invalid templates", () => {
    expect(() => rollupProject([unit("A-1", "A", []), unit("A-1", "A", [])], template, stages)).toThrow(/duplicate unit/);
    expect(() => validateTemplate([{ key: "a", label: "A", weight: 0 }])).toThrow(/positive integer/);
    expect(() => validateTemplate([...template, template[0]!])).toThrow(/duplicate milestone/);
    expect(() => validateTemplate([])).toThrow(/no milestones/);
  });
});
