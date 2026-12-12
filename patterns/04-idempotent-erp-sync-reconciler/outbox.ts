import { createHash } from "node:crypto";

/**
 * Transactional outbox rows. A billing-line change and its outbox row are
 * written in the same database transaction, so the ERP can never miss a change
 * and never hear about one that was rolled back.
 */

export type OutboxStatus = "pending" | "sent" | "superseded" | "dead";

export interface OutboxEntry {
  readonly id: string;
  readonly aggregateType: "billing_line" | "cost_code";
  readonly aggregateId: string;
  /** Local version of the aggregate this row describes (monotonic). */
  readonly version: number;
  /** ERP version we last saw for this aggregate; used for optimistic concurrency. */
  readonly expectedRemoteVersion: number;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
  readonly status: OutboxStatus;
  readonly attempts: number;
  readonly nextAttemptAt: number;
  readonly lastError: string | null;
}

/**
 * Same aggregate + same version => same key, on every retry, on every worker,
 * after every crash. The ERP de-duplicates on it, so "send twice" is safe.
 */
export function idempotencyKey(e: Pick<OutboxEntry, "aggregateType" | "aggregateId" | "version">): string {
  return createHash("sha256").update(`${e.aggregateType}:${e.aggregateId}:v${e.version}`).digest("hex").slice(0, 32);
}

export interface BackoffPolicy {
  readonly baseMs: number;
  readonly maxMs: number;
  readonly maxAttempts: number;
}

export const DEFAULT_BACKOFF: BackoffPolicy = { baseMs: 2_000, maxMs: 15 * 60_000, maxAttempts: 6 };

/**
 * Exponential backoff with deterministic "jitter" derived from the key, so a
 * burst of failures spreads out without making the schedule untestable.
 * Returns the delay before attempt number `attempt + 1`.
 */
export function backoffDelay(attempt: number, key: string, policy: BackoffPolicy = DEFAULT_BACKOFF): number {
  const exp = Math.min(policy.maxMs, policy.baseMs * 2 ** Math.max(0, attempt - 1));
  const spread = parseInt(key.slice(0, 4), 16) / 0xffff; // 0..1, stable per entry
  return Math.min(policy.maxMs, Math.round(exp * (0.75 + 0.25 * spread)));
}
