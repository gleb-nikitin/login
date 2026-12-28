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

// Each hash takes 64 MiB: 4 run, 32 wait, more are turned away.
let running = 0;
const waiting: (() => void)[] = [];
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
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
export const hash = (password: string) => inTurn(() => Bun.password.hash(normal(password), argon));

let nobodys: Promise<string> | undefined;
/** With no password to compare, a made-up one is, so the answer takes as long (R-IN-3). */
export async function check(kept: string | undefined, typed: string): Promise<boolean> {
  return inTurn(async () => {
    const against = kept ?? (await (nobodys ??= Bun.password.hash(randomToken(), argon)));
    const right = await Bun.password.verify(normal(typed), against);
    return right && kept !== undefined;
  });
}

export const of = (db: Db, account: string) =>
  db.get<{ hash: string; common: number | null }>("SELECT hash, common FROM passwords WHERE account_id = ?", account);
/** Inside the caller's transaction. `common` is unknown (null) only for a hash brought in by an import. */
export function set(db: Db, account: string, hashed: string, isCommonOne: boolean | null): void {
  db.run(`INSERT INTO passwords (account_id, hash, common, set_at) VALUES (?, ?, ?, ?)
          ON CONFLICT (account_id) DO UPDATE SET hash = excluded.hash, common = excluded.common, set_at = excluded.set_at`,
    account, hashed, isCommonOne === null ? null : +isCommonOne, db.now());
}
export const remove = (db: Db, account: string): void => void db.run("DELETE FROM passwords WHERE account_id = ?", account);
/** R-RST-3. */
export const removeAll = (db: Db): void => void db.run("DELETE FROM passwords");
