// What happened to an account, for its user and the operator (R-ACC-5). Never a code, a password or a token.
import * as accounts from "./accounts";
import type { Db } from "./db";

export type Line = { account: string; kind: string; by: "user" | "operator" | "system"; session?: string; detail?: string };
export type Listed = { id: string; at: number; kind: string; by: Line["by"]; session: string | null; detail: string | null };

/** Inside the transaction of the change it records. */
export function write(db: Db, line: Line): void {
  if (line.kind !== "imported") accounts.used(db, line.account);
  db.run("INSERT INTO activity (id, account_id, at, kind, session_id, by, detail) VALUES (?, ?, ?, ?, ?, ?, ?)",
    db.newId("act"), line.account, db.now(), line.kind, line.session ?? null, line.by, line.detail ?? null);
}
export const list = (db: Db, account: string, limit = 100) =>
  db.all<Listed>("SELECT id, at, kind, by, session_id session, detail FROM activity WHERE account_id = ? ORDER BY at DESC, id DESC LIMIT ?", account, limit);
export const since = (db: Db, account: string, kind: string, from: number): boolean =>
  !!db.get("SELECT 1 FROM activity WHERE account_id = ? AND at > ? AND kind = ?", account, from, kind);
/** A deleted account keeps no history (R-ACC-6). */
export const erase = (db: Db, account: string): void => void db.run("DELETE FROM activity WHERE account_id = ?", account);
export const prune = (db: Db, limit: number): number => db.trim("activity", "at <= ?", limit, db.now() - 365 * 24 * 60 * 60_000);
