// Passwords: the only file that writes them. Argon2id, a few at a time, and the list of common ones.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db";
import { randomToken } from "./db/keys";

/** More are waiting than the server's memory is for; the caller says to try again. */
export class Busy extends Error {}

const list = readFileSync(join(import.meta.dir, "common-passwords.txt"), "utf8").split("\n").slice(1).filter(Boolean);
const common = new Set(list.map((p) => p.toLowerCase()));

/** Not trimmed; the same letters typed on another system are the same password. */
const normal = (password: string) => password.normalize("NFC");
const length = (password: string) => [...normal(password)].length;

/** R-IN-4: 1 to 256 characters is all a password must be. */
export const fits = (password: string) => length(password) >= 1 && length(password) <= 256;
/** R-BACK-2: on our list, or up to 4 characters. On a new device it does not get in alone. */
export const isCommon = (password: string) => length(password) <= 4 || common.has(normal(password).toLowerCase());
/** What a form hints at while somebody types (R-IN-4). */
export const mostUsed = () => list.slice(0, 1000);

/** Who asks for a password's work: whose it is, and the networks it comes from. */
export type Asker = { account: string; networks: { own: string; wider: string | null } };

// One account has one at a time, and one network (or IPv6 /48) holds only a share of the places, so that right passwords
// of somebody's own accounts keep nobody else waiting for long.
const held = new Map<string, number>(), turns = new Map<string, Promise<void>>();
async function inTurn<T>(who: Asker, work: () => Promise<T>): Promise<T> {
  const { own, wider } = who.networks;
  const shares: [string, number][] = [[own, 8], ...(wider ? [[`48 ${wider}`, 16] as [string, number]] : [])];
  if (shares.some(([name, most]) => (held.get(name) ?? 0) >= most)) throw new Busy("Too many password checks from one network.");
  for (const [name] of shares) held.set(name, (held.get(name) ?? 0) + 1);
  const before = turns.get(who.account);
  let done!: () => void;
  const mine = new Promise<void>((go) => (done = go));
  turns.set(who.account, mine);
  try {
    await before;
    return await atOnce(work);
  } finally {
    done();
    if (turns.get(who.account) === mine) turns.delete(who.account);
    for (const [name] of shares) {
      const left = held.get(name)! - 1;
      if (left) held.set(name, left);
      else held.delete(name);
    }
  }
}

// Each hash takes 64 MiB: 4 run, 32 wait, more are turned away.
let running = 0;
const waiting: (() => void)[] = [];
async function atOnce<T>(work: () => Promise<T>): Promise<T> {
  if (running >= 4) {
    if (waiting.length >= 32) throw new Busy("Too many password checks at once.");
    await new Promise<void>((go) => waiting.push(go));
  } else running++;
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

const argon = { algorithm: "argon2id", memoryCost: 65536, timeCost: 3 } as const;
export const hash = (password: string, who: Asker) => inTurn(who, () => Bun.password.hash(normal(password), argon));

let nobodys: Promise<string> | undefined;
/** With no password to compare, a made-up one is, so the answer takes as long (R-IN-3). */
export async function check(kept: string | undefined, typed: string, who: Asker): Promise<boolean> {
  return inTurn(who, async () => {
    const against = kept ?? (await (nobodys ??= Bun.password.hash(randomToken(), argon)));
    const right = await Bun.password.verify(normal(typed), against);
    return right && kept !== undefined;
  });
}

export const of = (db: Db, account: string) =>
  db.get<{ hash: string; common: number | null }>("SELECT hash, common FROM passwords WHERE account_id = ?", account);
/** A common password that came by an import: still no second way in (R-BACK-2), but asked for no mailed code (R-IN-2). */
export const IMPORTED = 2;
/**
 * Inside the caller's transaction. `common` is unknown (null) only for a hash brought in by an import, until it is first
 * typed here; one that turns out common is then IMPORTED.
 */
export function set(db: Db, account: string, hashed: string, isCommonOne: boolean | null | typeof IMPORTED): void {
  db.run(`INSERT INTO passwords (account_id, hash, common, set_at) VALUES (?, ?, ?, ?)
          ON CONFLICT (account_id) DO UPDATE SET hash = excluded.hash, common = excluded.common, set_at = excluded.set_at`,
    account, hashed, isCommonOne === null ? null : Number(isCommonOne), db.now());
}
export const remove = (db: Db, account: string): void => void db.run("DELETE FROM passwords WHERE account_id = ?", account);
/** R-RST-3. */
export const removeAll = (db: Db): void => void db.run("DELETE FROM passwords");
