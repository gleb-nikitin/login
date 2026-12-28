// Opens the login's SQLite file: one synchronous transaction for every change, ids, the meta values.
import { Database, type SQLQueryBindings } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { migrate } from "./migrations";

export type Value = SQLQueryBindings;
export type Db = ReturnType<typeof openDb>;

const letters = "0123456789abcdefghjkmnpqrstvwxyz";
const base32 = (n: number, length: number) => {
  let out = "";
  for (let i = 0; i < length; i++, n = Math.floor(n / 32)) out = letters[n % 32] + out;
  return out;
};

export function openDb(path: string, now: () => number = Date.now) {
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

  tx(() => migrate({ run, all, exec: (sql) => sqlite.exec(sql), now }));

  return {
    now, tx, run, get, all,
    /** Time first, so ids sort by when they were made; then 80 random bits. */
    newId: (prefix: string) => `${prefix}_${base32(now(), 10)}${[...randomBytes(16)].map((b) => letters[b % 32]).join("")}`,
    meta: (key: string) => get<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)?.value,
    setMeta: (key: string, value: string | number) => {
      run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, String(value));
    },
    close: () => sqlite.close(),
  };
}
