// The authenticator app (RFC 6238): the way back when the others are lost, and a second step for whoever turns it on
// (R-BACK-3). The only file that writes its table. Each time step is used once, in whichever job.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Db } from "./db";
import type { Keys } from "./db/keys";

export type App = { secondStep: boolean; addedAt: number };
type Row = { secret_enc: string; next_enc: string | null; confirmed_at: number | null; second_step: number; used_step: number | null; added_at: number };

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32(bytes: Buffer): string {
  let bits = 0, value = 0, out = "";
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xffff;
    for (bits += 8; bits >= 5; bits -= 5) out += alphabet[(value >>> (bits - 5)) & 31];
  }
  return bits ? out + alphabet[(value << (5 - bits)) & 31] : out;
}
function bytesOf(text: string): Buffer {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const char of text) {
    value = ((value << 5) | alphabet.indexOf(char)) & 0xffff;
    if ((bits += 5) >= 8) out.push((value >>> (bits -= 8)) & 255);
  }
  return Buffer.from(out);
}

/** The six digits of one half minute. */
export function totp(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", bytesOf(secret)).update(counter).digest();
  const at = mac[mac.length - 1]! & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
export const stepOf = (now: number) => Math.floor(now / 30_000);

/** The time step a typed code belongs to, the current one or the one before, later than `after`. Null: none. */
function match(secret: string, typed: string, now: number, after: number): number | null {
  const given = Buffer.from(typed.replace(/\s/g, ""));
  let found: number | null = null;
  // Both are worked out each time, so a wrong code takes as long as a right one.
  for (const step of [stepOf(now) - 1, stepOf(now)]) {
    const expected = Buffer.from(totp(secret, step));
    if (given.length === expected.length && timingSafeEqual(given, expected) && step > after) found = step;
  }
  return found;
}

const row = (db: Db, account: string) => db.get<Row>("SELECT * FROM authenticators WHERE account_id = ?", account);
/** What stands in for an account without an app, so that both answer after the same work (R-IN-3). */
const nobody = base32(Buffer.alloc(20));

/** The app that is on, if there is one. */
export function of(db: Db, account: string): App | null {
  const r = row(db, account);
  return r && r.confirmed_at !== null ? { secondStep: r.second_step === 1, addedAt: r.added_at } : null;
}

/** Inside the caller's transaction. A right code is used up. */
export function use(db: Db, keys: Keys, account: string | null, typed: string): boolean {
  const r = account === null ? undefined : row(db, account);
  const on = r && r.confirmed_at !== null ? r : undefined;
  const secret = on ? keys.open("authenticator", on.secret_enc) : null;
  const step = match(secret ?? nobody, typed, db.now(), on?.used_step ?? 0);
  if (!on || !secret || step === null) return false;
  return db.run("UPDATE authenticators SET used_step = ? WHERE account_id = ? AND coalesce(used_step, 0) < ?", step, account!, step) === 1;
}

/** A new secret to put into an app. An app that is on keeps working until the new one has shown a right code. */
export function begin(db: Db, keys: Keys, account: string): string {
  const secret = base32(randomBytes(20)), sealed = keys.seal("authenticator", secret);
  if (of(db, account)) db.run("UPDATE authenticators SET next_enc = ? WHERE account_id = ?", sealed, account);
  else db.run(`INSERT INTO authenticators (account_id, secret_enc, added_at) VALUES (?, ?, ?)
               ON CONFLICT (account_id) DO UPDATE SET secret_enc = excluded.secret_enc, added_at = excluded.added_at`, account, sealed, db.now());
  return secret;
}

/** The first right code of the secret begun last turns it on. Inside the caller's transaction. */
export function finish(db: Db, keys: Keys, account: string, typed: string): boolean {
  const r = row(db, account);
  const sealed = r && (r.next_enc ?? (r.confirmed_at === null ? r.secret_enc : null));
  const secret = sealed ? keys.open("authenticator", sealed) : null;
  // A step used by the older app counts for it, not for this one.
  const step = secret ? match(secret, typed, db.now(), r!.next_enc ? 0 : r!.used_step ?? 0) : null;
  if (step === null) return false;
  db.run(`UPDATE authenticators SET secret_enc = ?, next_enc = NULL, confirmed_at = ?, added_at = ?, used_step = ? WHERE account_id = ?`,
    sealed!, db.now(), db.now(), Math.max(step, r!.used_step ?? 0), account);
  return true;
}

/** false: no app is on. */
export const setSecondStep = (db: Db, account: string, on: boolean): boolean =>
  db.run("UPDATE authenticators SET second_step = ? WHERE account_id = ? AND confirmed_at IS NOT NULL", +on, account) === 1;
export const remove = (db: Db, account: string): boolean => db.run("DELETE FROM authenticators WHERE account_id = ?", account) === 1;
export const removeAll = (db: Db): void => void db.run("DELETE FROM authenticators");
