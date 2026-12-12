# 02 · Unit progress & rollup engine

Field crews record trade milestones per unit. Leadership and accounting need the same data as building and project percentages, plus a clear answer to *"what can we bill this month?"* This engine turns one into the other deterministically.

- **Weighted milestones**: setting cabinets is worth more than layout. Weights are relative integers taken from a template.
- **Integer basis points** (10,000 = 100%) everywhere, floored, so the mobile app, API, and billing export never disagree by a rounding error and never overstate progress.
- **Order-independent**: shuffled input, duplicate offline replays of the same milestone, and out-of-order billing stages all produce identical output.
- **Blocked-unit propagation**: a blocked unit is listed on its building and counted at the project level.
- **Billing readiness**: a building reaches the highest stage whose threshold it meets, **unless any unit is blocked**, which places a `blocked_units` hold.

| File | Purpose |
| --- | --- |
| `rollup.ts` | Template validation, unit/building/project rollups, billing stages |
| `rollup.test.ts` | 11 tests |
