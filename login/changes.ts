// The numbered list of what other servers must hear about sessions and users (R-APP-3).
import type { Db } from "./db";

export type Kind = "session-ended" | "user-ended" | "changed-hands" | "new" | "blocked" | "unblocked" | "closed" | "reopened" | "deleted" | "renamed" | "address";
export type Change = { n: number; at: number; kind: Kind; account: string; session: string | null; detail: string | null };

const month = 30 * 24 * 60 * 60_000;
/** The backup number the last restore took; it stands in front of every n, so a number never goes down. */
const epoch = (db: Db) => Number(db.meta("epoch") ?? 0);

/** On a "new" row: an account the project had before, imported or made again after a restore. */
export const OLD = "old";

/** The accounts made after `n`, for the hook that follows one. `last` is where the list ends now. */
export function madeSince(db: Db, n: number): { last: number; made: { n: number; account: string }[] } {
  // The end is read first: what another server writes meanwhile stays ahead of it, or comes in the batch.
  const latest = db.get<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'changes'")?.seq ?? 0;
  const made = db.all<{ n: number; account: string }>(
    "SELECT n, account_id account FROM changes WHERE n > ? AND kind = 'new' AND detail IS NOT ? ORDER BY n LIMIT 100", n, OLD);
  return { last: made.at(-1)?.n ?? latest, made };
}

/** Inside the transaction of the change itself. */
export function add(db: Db, change: { kind: Kind; account: string; session?: string; detail?: string }): void {
  db.run("INSERT INTO changes (at, kind, account_id, session_id, detail) VALUES (?, ?, ?, ?, ?)",
    db.now(), change.kind, change.account, change.session ?? null, change.detail ?? null);
}

/**
 * Everything for `app` after the number it was given last. `rebuild` says that list is not whole for it:
 * first time, after a restore, a gap, or 30 days away. It then ends its sessions and reads its users again.
 */
export function since(db: Db, app: string, number: string | null): { rebuild: boolean; number: string; changes: Change[] } {
  return db.tx(() => {
    const latest = db.get<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'changes'")?.seq ?? 0;
    const [, e, n] = number?.match(/^(\d+)\.(\d+)$/) ?? [];
    const after = Number(n);
    const follower = db.get<{ asked_at: number }>("SELECT asked_at FROM followers WHERE app = ?", app);
    const rebuild = e === undefined || Number(e) !== epoch(db) || after > latest || after < Number(db.meta("changes_pruned_to") ?? 0)
      || !follower || follower.asked_at <= db.now() - month;
    const changes = rebuild ? [] : db.all<Change>(
      "SELECT n, at, kind, account_id account, session_id session, detail FROM changes WHERE n > ? ORDER BY n LIMIT 1000", after);
    db.run(`INSERT INTO followers (app, after_n, asked_at) VALUES (?, ?, ?)
            ON CONFLICT (app) DO UPDATE SET after_n = excluded.after_n, asked_at = excluded.asked_at`, app, rebuild ? latest : after, db.now());
    return { rebuild, number: `${epoch(db)}.${rebuild ? latest : changes.at(-1)?.n ?? after}`, changes };
  });
}

/** A restore: every number given before is now another one. */
export const newEpoch = (db: Db, backup: number): void => db.setMeta("epoch", backup);

/** The oldest go first, and the list remembers up to which number. */
export function prune(db: Db, limit: number): number {
  const last = db.get<{ n: number }>("SELECT n FROM changes WHERE at <= ? ORDER BY at DESC, n DESC LIMIT 1", db.now() - month)?.n;
  if (!last) return 0;
  const to = Math.min(last, db.get<{ n: number }>("SELECT min(n) n FROM changes")!.n + limit - 1);
  const gone = db.run("DELETE FROM changes WHERE n <= ?", to);
  db.setMeta("changes_pruned_to", to);
  return gone;
}
