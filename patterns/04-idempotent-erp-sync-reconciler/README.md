# 04 · Idempotent ERP sync reconciler

Field progress turns into billing lines and job-cost entries that have to land in an external ERP. That integration is a classic distributed-systems trap: networks time out, workers crash mid-send, and accounting edits records directly in the ERP. This pattern keeps the books correct anyway.

- **Transactional outbox**: business change and outbox row commit together, so nothing is lost or invented.
- **Deterministic idempotency keys** (`sha256(type:id:version)`): every retry, on any worker, after any crash, carries the same key, so the ERP posts once.
- **Version ordering**: older versions of the same aggregate are **superseded**, never sent over newer data, and only one row per aggregate is in flight.
- **Exponential backoff** with deterministic per-row jitter, capped and bounded by `maxAttempts`.
- **Optimistic concurrency**: each send carries `expectedRemoteVersion`. If someone changed the record in the ERP, the row is **quarantined**, not overwritten.
- **Dead-letter quarantine** for conflicts, fatal `4xx`-style errors, and exhausted retries, with an explicit operator `requeue()`.
- **Isolation**: one failing aggregate never blocks the rest of the queue.

| File | Purpose |
| --- | --- |
| `outbox.ts` | Outbox row shape, idempotency keys, backoff policy |
| `reconciler.ts` | `SyncReconciler`: drain, supersede, retry, dead-letter, requeue |
| `reconciler.test.ts` | 11 tests against an in-memory ERP double |
