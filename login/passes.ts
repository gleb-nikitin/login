// Passes: the only file that writes them. A one-time code that carries a sign-in into one web app (R-WEB-2).
import { timingSafeEqual } from "node:crypto";
import type { Db } from "./db";
import { randomToken, type Keys } from "./db/keys";

/** A pass is taken within this time, and traded within it again. */
const life = 60_000;
/** While "Switch from A to B?" waits for its answer, the pass is held. */
const held = 10 * 60_000;

export type Pass = {
  id: string; account: string; fromSession: string; app: string; path: string | null; browser: string | null; overSession: string | null;
  expiresAt: number; heldUntil: number | null; takenAt: number | null; session: string | null; deadAt: number | null;
};
const columns = `id, account_id account, from_session fromSession, app, path, browser_id browser, over_session overSession,
  expires_at expiresAt, held_until heldUntil, taken_at takenAt, session_id session, dead_at deadAt`;
const get = (db: Db, id: string) => db.get<Pass>(`SELECT ${columns} FROM passes WHERE id = ?`, id);
const idOf = (token: string) => token.split(".")[0]!;
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Inside the caller's transaction. Returns what is handed on; only its digest is kept. */
export function make(db: Db, keys: Keys, p: { account: string; fromSession: string; app: string; path?: string; browser?: string }) {
  const id = db.newId("pas"), token = `${id}.${randomToken()}`;
  db.run("INSERT INTO passes (id, digest, account_id, from_session, app, path, browser_id, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    id, keys.digest("pass", token), p.account, p.fromSession, p.app, p.path ?? null, p.browser ?? null, db.now() + life);
  return { id, token };
}

/** The pass behind a token, spent or not: a second use has to be seen. */
export function byToken(db: Db, keys: Keys, token: string): Pass | null {
  const digest = db.get<{ digest: string }>("SELECT digest FROM passes WHERE id = ?", idOf(token))?.digest;
  return digest && same(digest, keys.digest("pass", token)) ? get(db, idOf(token))! : null;
}
export const byId = (db: Db, id: string): Pass | null => get(db, id) ?? null;
export function byCode(db: Db, keys: Keys, code: string): Pass | null {
  const digest = db.get<{ code_digest: string | null }>("SELECT code_digest FROM passes WHERE id = ?", idOf(code))?.code_digest;
  return digest && same(digest, keys.digest("pass code", code)) ? get(db, idOf(code))! : null;
}

/** Still to be used: not dead, not taken, in time. */
export const open = (db: Db, p: Pass) => p.deadAt === null && p.takenAt === null && (p.heldUntil ?? p.expiresAt) > db.now();

/** The browser that asked about this pass: its session will belong there. */
export const bind = (db: Db, id: string, browser: string): void => void db.run("UPDATE passes SET browser_id = ? WHERE id = ?", browser, id);

/** Waits for "Switch" or "Stay". Returns what answers it. */
export function hold(db: Db, keys: Keys, id: string, over: { browser?: string; session?: string }): string {
  db.run("UPDATE passes SET held_until = ?, browser_id = coalesce(?, browser_id), over_session = coalesce(?, over_session) WHERE id = ?",
    db.now() + held, over.browser ?? null, over.session ?? null, id);
  return `${id}.${keys.mac("pass switch", id).toString("base64url")}`;
}
export function bySwitch(db: Db, keys: Keys, token: string): Pass | null {
  const p = get(db, idOf(token));
  return p && p.heldUntil !== null && same(token, `${p.id}.${keys.mac("pass switch", p.id).toString("base64url")}`) ? p : null;
}

/** Spends the pass and returns the code the app's server trades. null: somebody was first. */
export function take(db: Db, keys: Keys, id: string): string | null {
  const code = `${id}.${randomToken()}`;
  const took = db.run("UPDATE passes SET taken_at = ?, code_digest = ?, held_until = NULL, expires_at = ? WHERE id = ? AND taken_at IS NULL AND dead_at IS NULL",
    db.now(), keys.digest("pass code", code), db.now() + life, id);
  return took ? code : null;
}
/** The session the pass started; false if it started one already. */
export const traded = (db: Db, id: string, session: string): boolean =>
  !!db.run("UPDATE passes SET session_id = ? WHERE id = ? AND session_id IS NULL AND dead_at IS NULL", session, id);

/** Worth nothing from here on. */
export const kill = (db: Db, id: string): void => void db.run("UPDATE passes SET dead_at = ? WHERE id = ? AND dead_at IS NULL", db.now(), id);

/** What a backup's copy leaves out: a restore voids it anyway. */
export const leftOutOfBackups = ["DELETE FROM passes"];
/** A restore: none of them counts. Inside the caller's transaction. */
export const endAll = (db: Db): void => void db.run("UPDATE passes SET dead_at = ? WHERE dead_at IS NULL", db.now());
export const prune = (db: Db, limit: number): number => db.trim("passes", "expires_at <= ?", limit, db.now() - 30 * 24 * 60 * 60_000);
