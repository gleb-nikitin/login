// Backups: a whole copy of the database, marked so that only `restore` opens it, numbered, kept on another machine (R-RST-1, R-RST-2).
import { Database } from "bun:sqlite";
import { createReadStream, createWriteStream, existsSync, rmSync } from "node:fs";
import { copyFile, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import type { Backups } from "../settings";
import type { Db } from "./index";
import { within } from "../follow";
import { leftOutOfBackups as trips } from "../browser";
import { leftOutOfBackups as waitingMails } from "../mail";
import { leftOutOfBackups as mailActions } from "../mail-actions";
import { leftOutOfBackups as challenges } from "../passkeys";
import { leftOutOfBackups as passes } from "../passes";
import { leftOutOfBackups as sessions } from "../sessions";
import { leftOutOfBackups as signIns } from "../sign-in";
import { scratch } from "./scratch";

const minute = 60_000, hour = 60 * minute, day = 24 * hour;

/** A mounted folder as the place for backups. It must be there: a mount that is away is never made anew on this disk. */
export function folderBackups(folder: string): Backups {
  return {
    async put(name, path) {
      await copyFile(path, join(folder, `${name}.part`));
      await rename(join(folder, `${name}.part`), join(folder, name));
    },
    // A file appears under its name only when it is whole.
    list: () => readdir(folder),
    fetch: (name, path) => copyFile(join(folder, name), path),
    delete: (name) => rm(join(folder, name), { force: true }),
  };
}

/** The place for backups with a limit on each call: a mount that hangs fails the call instead of holding the work. */
export function timed(store: Backups, ms = minute): Backups {
  return {
    put: (name, path) => within(ms, store.put(name, path)),
    list: () => within(ms, store.list()),
    fetch: (name, path) => within(ms, store.fetch(name, path)),
    delete: (name) => within(ms, store.delete(name)),
  };
}

export type Named = { name: string; number: number; at: number };
export const nameOf = (number: number, at: number) => `backup-${String(number).padStart(9, "0")}-${at}.db.gz`;
/** Our backups in a list of names, the highest number first. */
export const ours = (names: string[]): Named[] =>
  names.flatMap((name) => {
    const [, number, at] = name.match(/^backup-(\d+)-(\d+)\.db\.gz$/) ?? [];
    return at ? [{ name, number: Number(number), at: Number(at) }] : [];
  }).sort((a, b) => b.number - a.number || b.at - a.at);

/** Kept: all of the last hour, then the last of each hour for a day and of each day for 7 days. */
export function outdated(names: string[], now: number): string[] {
  const seen = new Set<string>();
  return ours(names).filter(({ at }) => {
    const age = now - at;
    if (age <= hour) return false;
    if (age > 7 * day) return true;
    const slot = age <= day ? `h${Math.floor(at / hour)}` : `d${Math.floor(at / day)}`;
    return seen.has(slot) || !seen.add(slot);
  }).map((b) => b.name);
}

/** What a restore ends anyway takes no room in a backup: each table's own file says what. Counts of tries stay. */
function emptyVoided(copy: Database): void {
  // The copy is thrown away after packing, so it needs no journal. Freed pages are zeroed and pack to next to nothing.
  for (const pragma of ["journal_mode = OFF", "synchronous = OFF", "secure_delete = ON"]) copy.run(`PRAGMA ${pragma}`);
  copy.transaction(() => {
    for (const part of [signIns, mailActions, passes, trips, challenges, waitingMails, sessions]) part.forEach((sql) => copy.run(sql));
  })();
}

/** A whole copy while others write, marked and packed. */
export async function snapshot(database: string, packed: string): Promise<void> {
  const copy = `${packed}.db`;
  rmSync(copy, { force: true });
  const source = new Database(database);
  try {
    source.run("PRAGMA busy_timeout = 5000");
    source.run("VACUUM INTO ?", [copy]);
  } finally {
    source.close();
  }
  const marked = new Database(copy);
  try {
    marked.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('restore_mark', '1')");
    emptyVoided(marked);
  } finally {
    marked.close();
  }
  // The fastest packing: a backup has to be done within its interval.
  await pipeline(createReadStream(copy), createGzip({ level: 1 }), createWriteStream(packed, { mode: 0o600 }));
  rmSync(copy);
}

export const unpack = (packed: string, database: string) =>
  pipeline(createReadStream(packed), createGunzip(), createWriteStream(database, { mode: 0o600 }));

/**
 * Why this database must not be served, or null (R-RST-2). `number` and `marked` are undefined without a database.
 * With the backup place away, only a database that is there starts.
 */
export async function refusal(store: Backups, database: { number: number; marked: boolean } | null): Promise<string | null> {
  const restore = "Run `bun login/command.ts restore`.";
  if (database?.marked) return `This database is a backup put in place by hand. ${restore}`;
  let newest: Named | undefined;
  try {
    newest = ours(await store.list())[0];
  } catch {
    return database ? null : "There is no database, and the backups cannot be reached to tell whether there should be one. Check the setting backupFolder (the folder must be there; for a mount, it must be mounted) or your hook `backups`.";
  }
  if (!newest) return null;
  if (!database) return `There is no database, but there are backups. ${restore}`;
  return newest.number > database.number ? `This database is older than the newest backup. ${restore}` : null;
}

/** What a database says about itself, for `refusal`. null: there is none. */
export function state(database: string): { number: number; marked: boolean } | null {
  if (!existsSync(database)) return null;
  const db = new Database(database);
  try {
    if (!db.query("SELECT 1 FROM sqlite_master WHERE name = 'meta'").get()) return null;
    const meta = (key: string) => db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get(key)?.value;
    return { number: Number(meta("backup") ?? 0), marked: meta("restore_mark") === "1" };
  } finally {
    db.close();
  }
}

export type Result =
  | { done: string }
  /** Another copy of the server is at it, or did it a moment ago. */
  | { skipped: true }
  /** The place holds a higher number: this database is an old one. Nothing was sent and nothing deleted. */
  | { old: true }
  | { failed: unknown };

/** The database under `folder`/login.db, sent away. Copying and packing run in a process of their own, so the server's thread stays free. */
export async function backup(db: Db, folder: string, store: Backups, everyMs: number): Promise<Result> {
  const claimed = db.tx(() => {
    if (db.now() - Number(db.meta("backup_started_at") ?? 0) < everyMs * 0.9) return false;
    db.setMeta("backup_started_at", db.now());
    return true;
  });
  if (!claimed) return { skipped: true };
  const work = scratch(folder);
  try {
    const newest = ours(await store.list())[0];
    if (newest && newest.number > Number(db.meta("backup") ?? 0)) return { old: true };
    const at = db.now();
    const number = db.tx(() => {
      const next = Number(db.meta("backup") ?? 0) + 1;
      db.setMeta("backup", next);
      return next;
    });
    const packed = join(work.path, "backup.db.gz"), name = nameOf(number, at);
    const child = Bun.spawn([process.execPath, import.meta.path, join(folder, "login.db"), packed], { stderr: "pipe" });
    const stuck = setTimeout(() => child.kill(9), 10 * minute);
    const code = await child.exited.finally(() => clearTimeout(stuck));
    if (code !== 0) throw new Error((await new Response(child.stderr).text()) || "The backup's process was stopped after 10 minutes.");
    await store.put(name, packed);
    db.tx(() => db.setMeta("backup_ok_at", db.now()));
    for (const old of outdated(await store.list(), db.now())) await store.delete(old);
    return { done: name };
  } catch (error) {
    return { failed: error };
  } finally {
    work.done();
  }
}

/** No backup has arrived for 15 minutes (or three intervals, where they are longer). */
export const overdue = (db: Db, everyMs: number) =>
  db.now() - Number(db.meta("backup_ok_at") ?? db.meta("first_start_at") ?? db.now()) > Math.max(15 * minute, 3 * everyMs);

/** Whether a packed backup unpacks into a whole database. Slow with a large one, so it runs in a process of its own. */
export async function sound(packed: string, database: string): Promise<boolean> {
  try {
    await unpack(packed, database);
    const db = new Database(database, { readonly: true });
    try {
      return db.query<{ integrity_check: string }, []>("PRAGMA integrity_check").get()?.integrity_check === "ok";
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

/** Once a day: the newest is fetched back and opened. false: it cannot be. A stop ends the look, which then says true. */
export async function opens(folder: string, store: Backups, stop?: AbortSignal): Promise<boolean> {
  const work = scratch(folder);
  try {
    const newest = ours(await store.list())[0];
    if (!newest) return false;
    await store.fetch(newest.name, join(work.path, "a.gz"));
    if (stop?.aborted) return true;
    const child = Bun.spawn([process.execPath, import.meta.path, "--check", join(work.path, "a.gz"), join(work.path, "a.db")], { stderr: "ignore" });
    const end = () => child.kill(9);
    const stuck = setTimeout(end, 30 * minute);
    stop?.addEventListener("abort", end, { once: true });
    const code = await child.exited.finally(() => {
      clearTimeout(stuck);
      stop?.removeEventListener("abort", end);
    });
    return code === 0 || !!stop?.aborted;
  } catch {
    return false;
  } finally {
    work.done();
  }
}

if (import.meta.main) {
  const [first, second, third] = process.argv.slice(2);
  if (first === "--check") process.exit((await sound(second!, third!)) ? 0 : 1);
  await snapshot(first!, second!);
}
