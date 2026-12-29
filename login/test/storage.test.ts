// The database, the secret file and the two append-only records: activity and changes.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as activity from "../activity";
import * as changes from "../changes";
import { openDb } from "../db";
import { makeSecretFile, openKeys } from "../db/keys";
import { account, day, world, type World } from "./support";

let w: World;
beforeEach(() => { w = world(); });
afterEach(() => w.close());

describe("database", () => {
  test("an await cannot stand inside a transaction", () => {
    expect(() => w.db.tx(async () => {})).toThrow();
    expect(() => w.db.tx(() => Promise.resolve(1))).toThrow();
  });
  test("a thrown transaction leaves nothing", () => {
    expect(() => w.db.tx(() => { w.db.run("INSERT INTO meta (key, value) VALUES ('a', '1')"); throw new Error("x"); })).toThrow("x");
    expect(w.db.all("SELECT * FROM meta WHERE key = 'a'")).toEqual([]);
  });
  test("opens again, and again after a newer version has added to it", () => {
    w.db.run("INSERT INTO migrations (number, sha256, applied_at) VALUES (999, 'later', 0)");
    openDb(join(w.dir, "login.db")).close();
  });
  test("refuses a database whose applied migration differs from the code's", () => {
    w.db.run("UPDATE migrations SET sha256 = 'other' WHERE number = 1");
    expect(() => openDb(join(w.dir, "login.db"))).toThrow(/migration 1/i);
  });
  test("ids are ordered by time and never repeat", () => {
    const a = w.db.newId("usr"); w.clock.wait(5); const b = w.db.newId("usr");
    expect(a).toStartWith("usr_");
    expect(a < b).toBe(true);
    expect(new Set(Array.from({ length: 1000 }, () => w.db.newId("usr"))).size).toBe(1000);
  });
});

describe("secret file (R-SEC-4)", () => {
  test("is readable by this server only and is never overwritten", () => {
    expect(() => makeSecretFile(w.secret)).toThrow();
    chmodSync(w.secret, 0o644);
    expect(() => openKeys(w.secret)).toThrow(/readable/);
  });
  test("digests differ by purpose and by file", () => {
    expect(w.keys.digest("code", "x")).not.toBe(w.keys.digest("link", "x"));
    const other = join(w.dir, "other");
    makeSecretFile(other);
    expect(openKeys(other).digest("code", "x")).not.toBe(w.keys.digest("code", "x"));
  });
  test("what is sealed opens only unchanged and under its own purpose", () => {
    const sealed = w.keys.seal("mail", "rita@company.com");
    expect(sealed).not.toContain("rita");
    expect(sealed).not.toBe(w.keys.seal("mail", "rita@company.com"));
    expect(w.keys.open("mail", sealed)).toBe("rita@company.com");
    expect(w.keys.open("authenticator", sealed)).toBeNull();
    expect(w.keys.open("mail", sealed.slice(0, -2) + (sealed.endsWith("AA") ? "BB" : "AA"))).toBeNull();
    expect(readFileSync(w.secret, "utf8")).not.toContain("rita");
  });
});

describe("activity", () => {
  test("lists newest first and drops a year-old line", () => {
    const id = account(w);
    w.db.tx(() => activity.write(w.db, { account: id, kind: "signed-in", by: "user" }));
    w.clock.wait(366 * day);
    w.db.tx(() => activity.write(w.db, { account: id, kind: "password-changed", by: "user" }));
    expect(activity.list(w.db, id).map((l) => l.kind)).toEqual(["password-changed", "signed-in"]);
    w.db.tx(() => activity.prune(w.db, 1000));
    expect(activity.list(w.db, id).map((l) => l.kind)).toEqual(["password-changed"]);
  });
});

describe("changes (R-APP-3)", () => {
  const add = (kind: changes.Kind, id: string) => w.db.tx(() => changes.add(w.db, { kind, account: id }));
  test("gives what came after a number, in order", () => {
    const first = changes.since(w.db, "notes", null);
    expect(first).toMatchObject({ rebuild: true });
    add("new", "usr_1"); add("blocked", "usr_1");
    const next = changes.since(w.db, "notes", first.number);
    expect(next.rebuild).toBe(false);
    expect(next.changes.map((c) => c.kind)).toEqual(["new", "blocked"]);
    expect(changes.since(w.db, "notes", next.number).changes).toEqual([]);
  });
  test("a restore, a gap, 30 days away or a made-up number means rebuild", () => {
    const start = changes.since(w.db, "notes", null).number;
    add("new", "usr_1");
    for (const bad of ["", "nonsense", "0.999999", "7.0"]) expect(changes.since(w.db, "notes", bad).rebuild).toBe(true);
    w.clock.wait(31 * day);
    expect(changes.since(w.db, "notes", start).rebuild).toBe(true);
  });
  test("rows pruned past a server's number are a gap, and numbers never start again", () => {
    const start = changes.since(w.db, "notes", null).number;
    add("new", "usr_1");
    w.clock.wait(31 * day);
    w.db.tx(() => changes.prune(w.db, 1000));
    changes.since(w.db, "gallery", null);
    expect(changes.since(w.db, "notes", start).rebuild).toBe(true);
    add("new", "usr_2");
    expect(w.db.get<{ n: number }>("SELECT n FROM changes")!.n).toBe(2);
  });
  test("after a restore raises the epoch every number before it is another one", () => {
    const before = changes.since(w.db, "notes", null).number;
    w.db.tx(() => changes.newEpoch(w.db, 12));
    const after = changes.since(w.db, "notes", before);
    expect(after.rebuild).toBe(true);
    expect(changes.since(w.db, "notes", after.number).rebuild).toBe(false);
  });
});
