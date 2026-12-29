// At a few hundred thousand accounts: tidying in rounds, small backups, statistics by day, no waiting on a lock, owner-only files.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as accounts from "../accounts";
import { openDb } from "../db";
import { backup, folderBackups, opens, unpack } from "../db/backup";
import { steps } from "../db/migrations";
import { openLog } from "../log";
import { statistics } from "../operator";
import { account, day, host, minute, world } from "./support";

const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});
async function served(options: Parameters<typeof host>[0] = {}) {
  const h = await host(options);
  closing.push(h.remove, () => h.login.stop());
  return { ...h, db: () => { const db = new Database(join(h.dir, "data", "login.db")); closing.push(() => db.close()); return db; } };
}
function fresh() {
  const w = world();
  closing.push(w.close);
  return w;
}
const number = (db: Database, sql: string) => (db.query(sql).get() as { n: number }).n;

describe("the daily tidying", () => {
  test("takes a few thousand rows a round, and is done for the day when none are left", async () => {
    const h = await served(), db = h.db();
    const old = h.at.now - 31 * day;
    db.run(`WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 5000)
      INSERT INTO activity (id, account_id, at, kind, by) SELECT 'act_' || i, 'usr_gone', ${h.at.now - 366 * day}, 'signed-in', 'user' FROM s`);
    db.run(`WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 3000)
      INSERT INTO changes (at, kind, account_id) SELECT ${old}, 'new', 'usr_gone' FROM s`);
    const left = () => [number(db, "SELECT count(*) n FROM activity"), number(db, "SELECT count(*) n FROM changes")];
    const tidied = () => db.query("SELECT 1 FROM meta WHERE key = 'tidied_at'").get();
    await h.login.tick();
    expect(left()).toEqual([3000, 1000]);
    expect(tidied()).toBeNull();
    // A server that follows from before the first of them is still told it has a gap.
    expect(db.query("SELECT value FROM meta WHERE key = 'changes_pruned_to'").get()).toEqual({ value: "2000" });
    await h.login.tick();
    expect(left()).toEqual([1000, 0]);
    await h.login.tick();
    expect(left()).toEqual([0, 0]);
    expect(tidied()).not.toBeNull();
  });
});

describe("backups", () => {
  test("leave out what a restore ends anyway, and keep the accounts, the counts and the sessions that had ended", async () => {
    const w = fresh(), id = account(w), away = join(w.dir, "away");
    mkdirSync(away);
    const session = (name: string, ended: string | null) => w.db.run(
      `INSERT INTO sessions (id, account_id, app, kind, label, way, version, signed_in_at, used_at, ended_at, "end")
       VALUES (?, ?, 'a', 'web', '', '', 1, 0, 0, ?, ?)`, name, id, ended && 1, ended);
    w.db.tx(() => {
      session("live", null);
      session("out", "signed-out");
      session("restored", "restore");
      w.db.run(`INSERT INTO sign_ins (id, secret_digest, app, version, intent, device_id, network_digest, way, given, created_at, expires_at)
                VALUES ('s', 'x', 'a', 1, 'sign-in', 'd', 'n', 'w', '{}', 0, 0)`);
      w.db.run(`INSERT INTO mail_actions (id, purpose, email_norm, app, link_digest, code_digest, created_at, expires_at)
                VALUES ('m', 'sign-in', 'e', 'a', 'l', 'c', 0, 0)`);
      w.db.run("INSERT INTO passes (id, digest, account_id, from_session, app, expires_at) VALUES ('p', 'x', ?, 's', 'a', 0)", id);
      w.db.run("INSERT INTO trips (id, address_digest, app, state, purpose, expires_at) VALUES ('t', 'x', 'a', 's', 'ask', 0)");
      w.db.run("INSERT INTO challenges (digest, purpose, expires_at) VALUES ('c', 'sign-in', 0)");
      w.db.run("INSERT INTO outbox (id, letter, to_enc, data_enc, next_at, expires_at) VALUES ('waits', 'code', 'a', 'b', 0, 0)");
      w.db.run("INSERT INTO outbox (id, letter, to_enc, data_enc, next_at, expires_at, sent_at) VALUES ('sent', 'code', '', '', 0, 0, 1)");
      w.db.run("INSERT INTO tries (what, subject_digest, known, at) VALUES ('wrong', 'x', 0, 0)");
    });
    expect(await backup(w.db, w.dir, folderBackups(away), 0)).toHaveProperty("done");
    await unpack(join(away, readdirSync(away)[0]!), join(w.dir, "copy.db"));
    const copy = new Database(join(w.dir, "copy.db"));
    closing.push(() => copy.close());
    const ids = (table: string) => copy.query(`SELECT id FROM ${table} ORDER BY id`).all().map((r) => (r as { id: string }).id);
    expect(ids("sessions")).toEqual(["out"]);
    expect(ids("outbox")).toEqual(["sent"]);
    for (const table of ["sign_ins", "mail_actions", "passes", "trips", "challenges"]) expect(number(copy, `SELECT count(*) n FROM ${table}`), table).toBe(0);
    expect([number(copy, "SELECT count(*) n FROM accounts"), number(copy, "SELECT count(*) n FROM tries")]).toEqual([1, 1]);
    // The database itself lost nothing.
    expect(w.db.all("SELECT id FROM sessions")).toHaveLength(3);
    // The look at the newest runs in a process of its own; one that is stopped says nothing against the backup.
    expect(await opens(w.dir, folderBackups(away))).toBe(true);
    const stop = new AbortController();
    const looking = opens(w.dir, folderBackups(away), stop.signal);
    stop.abort();
    expect(await looking).toBe(true);
  });
});

describe("statistics (R-LOG-2)", () => {
  test("are counted as rows are written; the rows an older version left are counted once", () => {
    const w = fresh(), path = join(w.dir, "log.db"), at = w.clock.now();
    const old = new Database(path, { create: true });
    old.run("CREATE TABLE rows (at INTEGER NOT NULL, app TEXT NOT NULL, name TEXT NOT NULL, result TEXT NOT NULL, ms INTEGER NOT NULL, request_id TEXT, fault TEXT, place TEXT) STRICT");
    old.run("CREATE TABLE days (day TEXT NOT NULL, app TEXT NOT NULL, name TEXT NOT NULL, result TEXT NOT NULL, fault TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (day, app, name, result, fault)) STRICT");
    old.run("INSERT INTO rows VALUES (?, 'a', '/api/who', 'done', 1, NULL, NULL, NULL)", [at]);
    old.run("INSERT INTO days VALUES ('2025-12-31', 'a', '/api/who', 'done', '', 5)");
    old.close();
    const count = () => {
      const log = openLog(path, { days: 30, rows: 100 }, w.clock.now);
      log.record({ app: "a", name: "/api/who", result: "done", ms: 1 });
      const total = log.summary(at - 7 * day).counts.reduce((n, c) => n + c.count, 0);
      log.prune();
      log.close();
      return total;
    };
    expect(count()).toBe(7);
    expect(count()).toBe(8);
    w.clock.wait(60 * day);
    const log = openLog(path, { days: 30, rows: 100 }, w.clock.now);
    closing.push(() => log.close());
    log.prune();
    expect(log.rows()).toEqual([]);
    expect(log.summary(at - day).counts.reduce((n, c) => n + c.count, 0)).toBe(8);
  });
});

describe("another process that writes (F26)", () => {
  test("does not hold up `who`, which answers from what it can read", async () => {
    const h = await served();
    await h.call("/api/sign-up", { email: "rita@company.com", password: "lighthouse keeper on duty", name: "Rita" });
    const signed = await h.call("/api/sign-in/password", { email: "rita@company.com", password: "lighthouse keeper on duty" });
    const token = signed.done.session.access;
    h.at.now += 2 * minute;
    const other = h.db();
    other.run("BEGIN IMMEDIATE");
    const from = performance.now();
    const who = h.login.who(new Request("https://app.company.com/", { headers: { authorization: `Bearer ${token}` } }));
    expect(performance.now() - from).toBeLessThan(1000);
    expect(who).toMatchObject({ user: signed.done.session.user });
    other.run("ROLLBACK");
  });
});

describe("the database folder", () => {
  /** A host's folder with an open data directory, before any server is started on it. */
  async function folder() {
    const dir = mkdtempSync(join(tmpdir(), "login-host-"));
    const { makeSecretFile } = await import("../db/keys");
    makeSecretFile(join(dir, "secret"));
    mkdirSync(join(dir, "away"));
    mkdirSync(join(dir, "data"), { mode: 0o755 });
    chmodSync(join(dir, "data"), 0o755);
    closing.push(() => rmSync(dir, { recursive: true, force: true }));
    return { dir, data: join(dir, "data") };
  }
  const working = (data: string) => readdirSync(data).filter((f) => f.startsWith("login-work-"));

  test("and its files are for the owner alone, and what a killed server left behind is gone at the next start", async () => {
    const { dir, data } = await folder();
    // A real process that is killed in the middle of its work.
    const script = `const { scratch } = await import(${JSON.stringify(join(import.meta.dir, "..", "db", "scratch.ts"))});
      const work = scratch(${JSON.stringify(data)}); await Bun.write(work.path + "/a.db", "a copy"); console.log("ready"); setInterval(() => {}, 1000);`;
    const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe" });
    await child.stdout.getReader().read();
    child.kill(9);
    await child.exited;
    expect(working(data)).toHaveLength(1);
    const h = await served({ dir });
    await h.login.tick();
    expect(statSync(data).mode & 0o777).toBe(0o700);
    for (const file of readdirSync(data)) expect(statSync(join(data, file)).mode & 0o077, file).toBe(0);
    expect(working(data)).toEqual([]);
  });

  test("keeps everything a start cannot prove to be an abandoned work directory of the login", async () => {
    const { dir, data } = await folder();
    const kept = [
      "restore-archive/backup-1-1.db.gz", "restore-lists/photos.json", "restore-notes.json", "work-import.jsonl", "work-abc/a.db",
      "login-work-mine/notes.txt", "login-work-other/owner.lock", "notes.json",
    ];
    for (const file of kept) {
      mkdirSync(join(data, file, ".."), { recursive: true });
      writeFileSync(join(data, file), "mine");
    }
    await served({ dir });
    for (const file of kept) expect(await Bun.file(join(data, file)).text(), file).toBe("mine");
  });

  test("a second server on the same folder leaves the first one's running backup alone", async () => {
    const { dir, data } = await folder();
    const first = await served({ dir });
    const place = folderBackups(join(dir, "away"));
    let reached!: () => void, goOn!: () => void;
    const paused = new Promise<void>((done) => (reached = done)), gate = new Promise<void>((done) => (goOn = done));
    const db = openDb(join(data, "login.db"), () => first.at.now);
    closing.push(() => db.close());
    const running = backup(db, data, { ...place, put: async (name, path) => { reached(); await gate; await place.put(name, path); } }, 5 * minute);
    await paused;
    await served({ dir });
    expect(working(data)).toHaveLength(1);
    goOn();
    expect(await running).toHaveProperty("done");
    expect(working(data)).toEqual([]);
  });
});

describe("the statistics\' period", () => {
  test("7 days are seven UTC dates, the same ones for sign-ups, counts and places of faults", () => {
    const w = fresh();
    const today = Date.UTC(2026, 0, 8), times = [today + 12 * 60 * minute, today - 6 * day, today - 6 * day - 1, today - 7 * day + 12 * 60 * minute];
    let at = 0;
    const log = openLog(join(w.dir, "period.log"), { days: 30, rows: 1000 }, () => at);
    closing.push(() => log.close());
    times.forEach((time, i) => {
      w.db.run("INSERT INTO accounts (id, created_at) VALUES (?, ?)", `usr_${i}`, time);
      at = time;
      log.record({ app: "a", name: "/api/ways sign-up", result: "500", ms: 1, fault: "Error", place: "mail.ts:12" });
      log.flush();
    });
    const core = { db: { ...w.db, now: () => today + 12 * 60 * minute }, settings: { sourceLabels: [] } } as unknown as Parameters<typeof statistics>[0];
    const seen = statistics(core, log, 7);
    expect([seen.total, seen.formOpened, seen.faults.get("Error"), seen.places[0]!.count]).toEqual([2, 2, 2, 2]);
  });
});

describe("the operator's search", () => {
  const found = (w: ReturnType<typeof world>, text: string) => accounts.search(w.db, text).map((a) => a.name);

  test("finds a name in any alphabet, however it is written", () => {
    const w = fresh();
    w.db.tx(() => accounts.create(w.db, { email: "o@company.com", app: "a", way: "password", name: "Ольга Émile" }));
    for (const text of ["ольга", "ОЛЬ", "émile", "ÉMILE", "E\u0301mile"]) expect(found(w, text), text).toEqual(["Ольга Émile"]);
    const id = accounts.byEmail(w.db, "o@company.com")!.id;
    w.db.tx(() => accounts.rename(w.db, id, "Жанна", "user"));
    expect(found(w, "жАННА")).toEqual(["Жанна"]);
    expect(found(w, "ольга")).toEqual([]);
  });

  test("finds the names of a database from version 1.1.0, which the new step reads", () => {
    const dir = mkdtempSync(join(tmpdir(), "login-"));
    closing.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "login.db"), old = new Database(path, { create: true });
    old.run("CREATE TABLE migrations (number INTEGER PRIMARY KEY, sha256 TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT");
    steps.slice(0, 9).forEach((sql, i) => {
      old.exec(sql);
      old.run("INSERT INTO migrations VALUES (?, ?, 0)", [i + 1, createHash("sha256").update(sql).digest("hex")]);
    });
    old.run("INSERT INTO accounts (id, email, email_norm, name) VALUES ('usr_1', 'o@company.com', 'o@company.com', 'Ольга')");
    old.close();
    const db = openDb(path);
    closing.push(() => db.close());
    expect(accounts.search(db, "ольга").map((a) => a.id)).toEqual(["usr_1"]);
  });
});
