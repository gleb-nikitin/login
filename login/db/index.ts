// Opens the login's SQLite file: one synchronous transaction for every change, ids, the meta values.
import { Database, type SQLQueryBindings } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, existsSync, openSync, statSync } from "node:fs";
import { migrate } from "./migrations";
import type { Keys } from "./keys";

export type Value = SQLQueryBindings;
export type Db = ReturnType<typeof openDb>;

const letters = "0123456789abcdefghjkmnpqrstvwxyz";
const base32 = (n: number, length: number) => {
  let out = "";
  for (let i = 0; i < length; i++, n = Math.floor(n / 32)) out = letters[n % 32] + out;
  return out;
};

/** Takes group and others out of a file's or folder's mode; what is in a database is for its owner alone. */
export function ownerOnly(path: string): void {
  const mode = statSync(path).mode;
  if (mode & 0o077) chmodSync(path, mode & 0o700);
}
/** A database file and what SQLite keeps beside it: made for the owner alone, or made so. */
export function privateFile(path: string): void {
  closeSync(openSync(path, "a", 0o600));
  for (const file of [path, `${path}-wal`, `${path}-shm`]) if (existsSync(file)) ownerOnly(file);
}

export function openDb(path: string, now: () => number = Date.now) {
  privateFile(path);
  const sqlite = new Database(path, { create: true, strict: true });
  for (const pragma of ["busy_timeout = 5000", "journal_mode = WAL", "synchronous = FULL", "foreign_keys = ON"]) sqlite.run(`PRAGMA ${pragma}`);

  /** BEGIN IMMEDIATE around `work`, which must not wait for anything. One inside another joins it. */
  function tx<T>(work: () => T): T {
    return sqlite.transaction(() => {
      const out = work();
      if (typeof (out as { then?: unknown } | null)?.then === "function") throw new Error("A transaction cannot wait (no async work inside it).");
      return out;
    }).immediate() as T;
  }
  /** Returns how many rows it changed: a change of state that changed none lost the race. */
  const run = (sql: string, ...values: Value[]) => sqlite.query(sql).run(...values).changes;
  const get = <T>(sql: string, ...values: Value[]) => (sqlite.query(sql).get(...values) as T | null) ?? undefined;
  const all = <T>(sql: string, ...values: Value[]) => sqlite.query(sql).all(...values) as T[];
  /** A small write nobody may wait for, such as when a session was last used: left out while another process writes. */
  function ifFree(sql: string, ...values: Value[]): void {
    sqlite.run("PRAGMA busy_timeout = 0");
    try {
      run(sql, ...values);
    } catch (error) {
      if (!String((error as { code?: unknown }).code).startsWith("SQLITE_BUSY")) throw error;
    } finally {
      sqlite.run("PRAGMA busy_timeout = 5000");
    }
  }
  /** Deletes at most `limit` of the rows that match; says how many went. */
  const trim = (table: string, where: string, limit: number, ...values: Value[]) =>
    run(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${where} LIMIT ?)`, ...values, limit);

  tx(() => migrate({ run, all, exec: (sql) => sqlite.exec(sql), now }));

  return {
    now, tx, run, get, all, ifFree, trim,
    /** Time first, so ids sort by when they were made; then 80 random bits. */
    newId: (prefix: string) => `${prefix}_${base32(now(), 10)}${[...randomBytes(16)].map((b) => letters[b % 32]).join("")}`,
    /** Sorts before every id made at `time` or later, after every id made before it. */
    firstId: (prefix: string, time: number) => `${prefix}_${base32(time, 10)}`,
    meta: (key: string) => get<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)?.value,
    setMeta: (key: string, value: string | number) => {
      run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, String(value));
    },
    close: () => sqlite.close(),
  };
}

/**
 * The database keeps a check value of the secret file it was first served with: with another one, sessions are gone,
 * authenticator codes read as wrong and waiting mails are dropped, all in silence (R-SEC-4).
 */
export function fitting(db: Db, keys: Keys): void {
  const value = keys.digest("secret check", "this database");
  const kept = db.meta("secret_check");
  if (kept === undefined) db.tx(() => db.setMeta("secret_check", value));
  else if (kept !== value)
    throw new Error("This is not the secret file the database was made with. Put the old one back (setting secretFile). "
      + "If it is lost for good: bun login/command.ts forget-secret, then bun login/command.ts secret, after reading what they cost in the guide.");
}
export const forgetSecret = (db: Db): void => void db.tx(() => db.run("DELETE FROM meta WHERE key = 'secret_check'"));
