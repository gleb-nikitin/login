// Backups: made, sent away, kept and found broken (R-RST-1).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { backup, folderBackups, nameOf, opens, ours, outdated, overdue, refusal, state, unpack } from "../db/backup";
import { openDb } from "../db";
import { account, day, hour, minute, world, type World } from "./support";

let w: World, store: ReturnType<typeof folderBackups>, away: string;
beforeEach(() => {
  w = world();
  away = join(w.dir, "away");
  mkdirSync(away);
  store = folderBackups(away);
});
afterEach(() => w.close());

const database = () => join(w.dir, "login.db");
const run = () => backup(w.db, w.dir, store, 5 * minute);
const check = () => refusal(store, state(database()));

describe("backup", () => {
  test("is whole, numbered and marked, and the database itself is not marked", async () => {
    account(w);
    const done = await run();
    expect(done).toHaveProperty("done");
    const [name] = readdirSync(away);
    expect(ours([name!])[0]!.number).toBe(1);
    await unpack(join(away, name!), join(w.dir, "copy.db"));
    expect(state(join(w.dir, "copy.db"))).toEqual({ number: 1, marked: true });
    expect(state(database())).toEqual({ number: 1, marked: false });
    expect(await opens(w.dir, store)).toBe(true);
    expect(readdirSync(w.dir).filter((f) => f.startsWith("login-work-"))).toEqual([]);
  });

  test("a second copy of the server does not make a second one", async () => {
    await run();
    w.clock.wait(minute);
    expect(await run()).toEqual({ skipped: true });
    w.clock.wait(5 * minute);
    expect(await run()).toHaveProperty("done");
  });

  test("a place that fails is made up for by the next, and after 15 minutes it is overdue", async () => {
    await run();
    const broken = { ...store, put: async () => { throw new Error("the mount is away"); } };
    for (let i = 0; i < 3; i++) {
      w.clock.wait(5 * minute);
      expect(await backup(w.db, w.dir, broken, 5 * minute)).toHaveProperty("failed");
    }
    expect(overdue(w.db, 5 * minute)).toBe(false);
    w.clock.wait(minute);
    expect(overdue(w.db, 5 * minute)).toBe(true);
    w.clock.wait(5 * minute);
    await run();
    expect(overdue(w.db, 5 * minute)).toBe(false);
  });

  test("a newest one that cannot be opened is noticed", async () => {
    await run();
    writeFileSync(join(away, readdirSync(away)[0]!), "not a database");
    expect(await opens(w.dir, store)).toBe(false);
  });

  test("keeps the last hour, then one an hour for a day and one a day for 7 days", () => {
    const now = 100 * day;
    const names: string[] = [];
    for (let age = 0, n = 0; age < 9 * day; age += 5 * minute, n++) names.push(nameOf(100_000 - n, now - age));
    const gone = new Set(outdated(names, now));
    const kept = ours(names.filter((name) => !gone.has(name))).map((b) => now - b.at);
    expect(kept.filter((age) => age <= hour).length).toBe(13);
    expect(kept.filter((age) => age > hour && age <= day).length).toBeLessThanOrEqual(24);
    expect(kept.filter((age) => age > day).length).toBeLessThanOrEqual(7);
    expect(Math.max(...kept)).toBeLessThanOrEqual(7 * day);
  });
});

describe("what does not start (R-RST-2)", () => {
  test("a backup put in place by hand, also with the other machine away", async () => {
    await run();
    await unpack(join(away, readdirSync(away)[0]!), join(w.dir, "hand.db"));
    const marked = state(join(w.dir, "hand.db"));
    expect(await refusal(store, marked)).toContain("by hand");
    expect(await refusal(folderBackups(join(w.dir, "nowhere")), marked)).toContain("by hand");
  });

  test("an old disk image, and an empty disk beside backups", async () => {
    await run();
    const image = openDb(join(w.dir, "image.db"));
    image.close();
    expect(await refusal(store, state(join(w.dir, "image.db")))).toContain("older");
    expect(await refusal(store, state(join(w.dir, "no.db")))).toContain("there are backups");
    expect(await check()).toBeNull();
  });

  test("a new installation starts; without a database and without the other machine it does not", async () => {
    expect(await refusal(folderBackups(w.dir), null)).toBeNull();
    const nowhere = folderBackups(join(w.dir, "nowhere"));
    expect(await refusal(nowhere, null)).toContain("cannot be reached");
    expect(await refusal(nowhere, { number: 3, marked: false })).toBeNull();
  });

  test("an old database found by the next backup sends nothing and deletes nothing", async () => {
    await run();
    copyFileSync(join(away, readdirSync(away)[0]!), join(away, nameOf(9, w.clock.now())));
    w.clock.wait(8 * day);
    expect(await run()).toEqual({ old: true });
    expect(readdirSync(away).length).toBe(2);
    rmSync(away, { recursive: true });
  });
});
