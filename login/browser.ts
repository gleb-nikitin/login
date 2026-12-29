// The login's one cookie and the redirect from another listed domain: the only file that writes `browsers` and `trips` (R-WEB-1).
import { timingSafeEqual } from "node:crypto";
import type { Db } from "./db";
import { randomToken, type Keys } from "./db/keys";

export const COOKIE = "__Host-login-browser";
export const cookieLife = 180 * 24 * 60 * 60;
const life = 60_000;
const held = 10 * 60_000;
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const idOf = (token: string) => token.split(".")[0]!;

/** The browser behind the login's cookie, if the database knows it. */
export function find(db: Db, keys: Keys, cookie: string | undefined): string | null {
  if (!cookie) return null;
  const row = db.get<{ id: string }>("SELECT id FROM browsers WHERE cookie_digest = ?", keys.digest("browser", cookie));
  if (row) db.run("UPDATE browsers SET used_at = ? WHERE id = ?", db.now(), row.id);
  return row?.id ?? null;
}
export function create(db: Db, keys: Keys): { id: string; cookie: string } {
  const id = db.newId("brw"), cookie = randomToken();
  db.run("INSERT INTO browsers (id, cookie_digest, created_at, used_at) VALUES (?, ?, ?, ?)", id, keys.digest("browser", cookie), db.now(), db.now());
  return { id, cookie };
}
/** Who was last signed in here. It counts only while that account has a live session in this browser. */
export const accountOf = (db: Db, id: string) => db.get<{ account_id: string | null }>("SELECT account_id FROM browsers WHERE id = ?", id)?.account_id ?? null;
export const setAccount = (db: Db, id: string, account: string): void => void db.run("UPDATE browsers SET account_id = ? WHERE id = ?", account, id);

/** A new cookie value for this browser: a copy of the old one opens nothing. */
export function renew(db: Db, keys: Keys, id: string): string {
  const cookie = randomToken();
  db.run("UPDATE browsers SET cookie_digest = ? WHERE id = ?", keys.digest("browser", cookie), id);
  return cookie;
}
/** Every session of the account ends: no browser's cookie opens it again, a copy included. Inside the caller's transaction. */
export const revoke = (db: Db, account: string): void =>
  void db.run("UPDATE browsers SET cookie_digest = 'revoked ' || id, account_id = NULL WHERE account_id = ?", account);

// --- the trip ----------------------------------------------------------------

export type Trip = {
  id: string; app: string; state: string; purpose: "ask" | "set"; session: string | null; pass: string | null; path: string | null;
  expiresAt: number; spentAt: number | null; tradedAt: number | null;
};
const columns = `id, app, state, purpose, session_id session, pass_id pass, path, expires_at expiresAt, spent_at spentAt, traded_at tradedAt`;

/** Inside the caller's transaction. */
export function begin(db: Db, keys: Keys, t: { app: string; state: string; purpose: "ask" | "set"; session?: string; pass?: string; path?: string }): string {
  const id = db.newId("trp"), token = `${id}.${randomToken()}`;
  db.run("INSERT INTO trips (id, address_digest, app, state, purpose, session_id, pass_id, path, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id, keys.digest("trip", token), t.app, t.state, t.purpose, t.session ?? null, t.pass ?? null, t.path ?? null, db.now() + life);
  return token;
}
/** A trip whose address has not been used and is still in time. */
export function byAddress(db: Db, keys: Keys, token: string): Trip | null {
  const row = db.get<{ address_digest: string }>("SELECT address_digest FROM trips WHERE id = ?", idOf(token));
  if (!row || !same(row.address_digest, keys.digest("trip", token))) return null;
  const t = db.get<Trip>(`SELECT ${columns} FROM trips WHERE id = ?`, idOf(token))!;
  return t.spentAt === null && t.expiresAt > db.now() ? t : null;
}
/** The login's page asks a question first. */
export const wait = (db: Db, id: string): void => void db.run("UPDATE trips SET expires_at = ? WHERE id = ?", db.now() + held, id);
/** Spends the address. With `answered` a code goes back to the app's server; `pass` is what it will trade for. */
export function spend(db: Db, keys: Keys, id: string, pass: string | null): string {
  const code = `${id}.${randomToken()}`;
  db.run("UPDATE trips SET spent_at = ?, code_digest = ?, pass_id = ?, expires_at = ? WHERE id = ? AND spent_at IS NULL",
    db.now(), keys.digest("trip code", code), pass, db.now() + life, id);
  return code;
}
/** Once, by the server that began it, with the value it left in its browser. */
export function trade(db: Db, keys: Keys, code: string, app: string, state: string): Trip | null {
  const row = db.get<{ code_digest: string | null }>("SELECT code_digest FROM trips WHERE id = ?", idOf(code));
  if (!row?.code_digest || !same(row.code_digest, keys.digest("trip code", code))) return null;
  const t = db.get<Trip>(`SELECT ${columns} FROM trips WHERE id = ?`, idOf(code))!;
  if (t.app !== app || t.state !== state || t.expiresAt <= db.now()) return null;
  return db.run("UPDATE trips SET traded_at = ? WHERE id = ? AND traded_at IS NULL", db.now(), t.id) ? t : null;
}

/** What a backup's copy leaves out: a restore ends it anyway. */
export const leftOutOfBackups = ["DELETE FROM trips"];
/** A restore: no trip goes on. Inside the caller's transaction. */
export const endAll = (db: Db): void => void db.run("UPDATE trips SET spent_at = coalesce(spent_at, ?), traded_at = coalesce(traded_at, ?)", db.now(), db.now());
export const prune = (db: Db, limit: number): number => Math.max(
  db.trim("trips", "expires_at <= ?", limit, db.now() - 30 * 24 * 60 * 60_000),
  db.trim("browsers", "used_at <= ?", limit, db.now() - cookieLife * 1000));

/** A deleted account is named by no browser (R-ACC-6). Inside the caller's transaction. */
export const forgetAccount = (db: Db, account: string): void => void db.run("UPDATE browsers SET account_id = NULL WHERE account_id = ?", account);
