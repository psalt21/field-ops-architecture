/**
 * Append-only, hash-chained audit log. Each entry is frozen and commits to the
 * previous entry's hash, so editing or deleting history is detectable.
 */

export interface AuditEntry {
  readonly seq: number;
  readonly at: string;
  readonly actorId: string;
  readonly from: string;
  readonly to: string;
  readonly note: string;
  readonly prevHash: string;
  readonly hash: string;
}

export const GENESIS = "00000000";

/** FNV-1a 32-bit: tiny, dependency-free, and deterministic across runtimes. */
export function fnv1a(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

type Body = Omit<AuditEntry, "seq" | "prevHash" | "hash">;

const digest = (seq: number, prevHash: string, b: Body): string =>
  fnv1a([seq, prevHash, b.at, b.actorId, b.from, b.to, b.note].join("|"));

export function append(log: readonly AuditEntry[], body: Body): readonly AuditEntry[] {
  const seq = log.length + 1;
  const prevHash = log.at(-1)?.hash ?? GENESIS;
  const entry: AuditEntry = Object.freeze({ seq, prevHash, ...body, hash: digest(seq, prevHash, body) });
  return Object.freeze([...log, entry]);
}

/** Returns the seq of the first broken entry, or null if the chain is intact. */
export function verifyChain(log: readonly AuditEntry[]): number | null {
  let prev = GENESIS;
  for (const [i, e] of log.entries()) {
    if (e.seq !== i + 1 || e.prevHash !== prev || e.hash !== digest(e.seq, e.prevHash, e)) return e.seq;
    prev = e.hash;
  }
  return null;
}
