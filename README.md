# Field Ops Architecture

[![CI](https://github.com/psalt21/field-ops-architecture/actions/workflows/ci.yml/badge.svg)](https://github.com/psalt21/field-ops-architecture/actions/workflows/ci.yml)

**Production-proven architecture patterns for a multi-role B2B field-operations platform — coordinating multi-site, multi-unit installation projects across mobile field crews, project managers, accounting, and leadership.** Built with the same spec-first, gate-enforced delivery system documented in my [Engineering Delivery Playbook](https://github.com/psalt21/engineering-delivery-playbook), this showcase walks through the system design, mobile/desktop UX, and four core domain patterns as strict, tested TypeScript.

> **Clean-room showcase.** The patterns here reflect real production lessons from shipping multi-role field-operations software, but every line of code, every diagram, and every screen in this repo was written fresh from scratch. The brand (*Harborline Field Ops*), properties, people, and figures are fictional — no proprietary employer or client code, schema, or data is included.

## The problem

Installation work across dozens of buildings and hundreds of units breaks down in predictable places:

| | Problem | How this architecture handles it |
| --- | --- | --- |
| 🔐 | **Everyone sees everything, or nobody sees enough** | One policy layer checks **role grant + project assignment + org isolation** on every call, pushes scope into SQL, and redacts cost and margin fields per role. |
| 📶 | **Field crews work where the signal doesn't** | A mobile-first app captures progress and deficiencies offline and replays them in order. The server rollup is idempotent, so duplicate replays are harmless. |
| 📊 | **"How done are we?" has five different answers** | One deterministic rollup engine: weighted trade milestones → unit → building → project, in integer basis points, with blocked units propagated upward. |
| 🧾 | **Punch items "closed" without proof become disputes** | A strict deficiency state machine with role-gated transitions, required photo evidence, separation of duties, and a hash-chained audit log. |
| 💸 | **Billing in the ERP drifts from the field** | A transactional outbox and idempotent reconciler: exactly-once effect, version ordering, backoff, conflict detection, and dead-letter quarantine. |

## System architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/system-architecture-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/diagrams/system-architecture-light.png">
  <img alt="System architecture: four clients (mobile field app with an offline queue, PM dashboard, accounting console, leadership view) call one TypeScript API over HTTPS. Requests pass auth and session, then the role-scoped access policy (pattern 1), then the progress and rollup engine (pattern 2) and the deficiency workflow (pattern 3). Changes and outbox rows are written to PostgreSQL in one transaction; evidence photos go to object storage. A sync reconciler (pattern 4) drains the outbox to an external ERP job-costing system, and conflicts, fatal errors, and exhausted retries go to a dead-letter queue for a human." src="docs/diagrams/system-architecture-light.png" width="100%">
</picture>

## Synthetic product views

Both screens are synthetic mockups built for this repo with fictional data.

![Two phone screens from the field app. Left: the building progress grid for Oakridge Commons Building B, 72.4% complete with 14 of 24 units done, an offline badge showing 3 queued updates, a floor-by-floor unit grid color-coded by progress, and an alert that unit B-302 is blocked by water damage, which holds billing for the building. Right: the unit B-204 checklist of weighted trade milestones with one queued update, an open deficiency, and a quick deficiency capture sheet with category chips, photos, a note, and a save button that works offline.](docs/screenshots/mobile-unit-checklist.png)
<sub>**Field app (mobile-first):** supervisors see building progress at a glance, tick weighted milestones, and capture deficiencies with photos, all offline with an explicit queue badge.</sub>

![Desktop portfolio dashboard for project manager Elena Brooks: KPI cards for 156 of 392 units complete, 7 blocked units holding billing on 4 buildings, 23 open deficiencies with 5 older than 14 days, and 1.24 million dollars billable this cycle. A property table shows completion bars, units done, blocked units, open punch items, billing readiness (Final, Substantial completion, or Held because of blocked units), and ERP sync status. Side panels show deficiency aging buckets, the blocked units list with reasons, and ERP sync health with one dead letter that needs review.](docs/screenshots/pm-portfolio-dashboard.png)
<sub>**PM portfolio dashboard:** rollups, blocked units, deficiency aging, and billing readiness in one place. Buildings with blocked units are held from billing automatically, and ERP sync problems surface as actionable items.</sub>

## Deficiency & ERP sync lifecycle

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/deficiency-and-sync-lifecycle-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/diagrams/deficiency-and-sync-lifecycle-light.png">
  <img alt="Deficiency and ERP sync lifecycle. Top: a deficiency moves Open, Assigned (PM or Admin assigns), In Rework (assignee only), Ready for Verification (photo and note required), and Verified Closed (verifier must not be the submitter). A PM can reject from Ready for Verification with a required reason, which sends it back to rework. Every transition appends a frozen hash-chained audit entry. Bottom: when a building reaches a billing stage with zero blocked units, a billing line and outbox row are written in one transaction. The sync reconciler sends with a deterministic idempotency key and expected remote version. Outcomes: ok is sent, retryable backs off exponentially, an older version is superseded, and conflicts or fatal errors go to a dead letter for operator requeue." src="docs/diagrams/deficiency-and-sync-lifecycle-light.png" width="100%">
</picture>

## Core code patterns

Each folder is standalone, dependency-free TypeScript with its own README and Vitest suite, and reads in about two minutes.

| Pattern | What it shows | Tests |
| --- | --- | --- |
| [`01-role-scoped-access-policy`](patterns/01-role-scoped-access-policy/) | RBAC for `FieldSupervisor` · `ProjectManager` · `Accounting` · `Admin`, project-assignment scoping, hard org isolation, SQL scope push-down, recursive field-level redaction of cost and margin data | 12 |
| [`02-unit-progress-and-rollup-engine`](patterns/02-unit-progress-and-rollup-engine/) | Weighted trade milestones → unit → building → project in integer basis points, order-independent output, blocked-unit propagation, billing-stage thresholds with blocked holds | 11 |
| [`03-deficiency-workflow-state-machine`](patterns/03-deficiency-workflow-state-machine/) | `Open → Assigned → InRework → ReadyForVerification → VerifiedClosed / Rejected`, role-gated pure transitions, evidence validation, separation of duties, hash-chained immutable audit log | 10 |
| [`04-idempotent-erp-sync-reconciler`](patterns/04-idempotent-erp-sync-reconciler/) | Transactional outbox, deterministic idempotency keys, exponential backoff, version supersession, optimistic-concurrency conflicts, dead-letter quarantine and requeue | 11 |

## Key architectural tradeoffs

| Decision | Why | Cost accepted |
| --- | --- | --- |
| **Policy checks in one server-side layer**, scope pushed into SQL | One place to audit; out-of-scope rows never leave the database | Every new endpoint must go through the layer (enforced in review and tests) |
| **Redact by removing keys**, not nulling them | Field roles can't even infer that margin data exists | Clients must treat sensitive fields as optional |
| **Integer basis points, floored** | Mobile, API, and billing export agree byte-for-byte and never overstate progress | Displayed percentages can lag reality by < 0.01% |
| **Blocked units hold billing for the whole building** | Invoicing work that can't be finished is the most expensive mistake to reverse | Some legitimately billable work waits for the blocker to clear |
| **Offline-first field app with ordered replay** | Jobsites have dead zones; lost taps erode trust fast | Server logic must be idempotent and tolerate late, duplicate events |
| **No admin bypass on self-verification** | Separation of duties only works if nobody can skip it | Small crews occasionally need a second person to sign off |
| **Outbox + reconciler** instead of calling the ERP inline | User writes never fail because the ERP is slow or down; sync is replayable | Eventual consistency: the ERP lags by seconds to minutes |
| **Conflicts go to a human**, not last-write-wins | Accounting edits in the ERP are often intentional; silently overwriting them corrupts the books | Someone has to work the dead-letter queue |

## Quick start

```bash
npm install && npm run typecheck && npm test   # 44 tests (Vitest), strict tsc
```

CI runs `npm ci`, `npm run typecheck`, and `npm test` on Node 20 and Node 22.

## Stack

TypeScript (strict) · Node.js · PostgreSQL · Transactional outbox · OIDC · Offline-first PWA · Vitest · GitHub Actions

<sub>Clean-room reference architecture: all code, diagrams, and screens were created for this repository with fictional data. MIT licensed.</sub>
