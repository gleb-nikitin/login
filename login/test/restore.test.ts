// Restoring a backup: what comes back and what never does (R-RST).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as accounts from "../accounts";
import { since } from "../changes";
import { openDb, type Db } from "../db";
import { backup, folderBackups, ours, refusal, state } from "../db/backup";
import { restore, type Order } from "../db/restore";
import * as passwords from "../passwords";
import { sessions } from "../sessions";
import { restoreList, type ListedUser, type RestoreList } from "../web/restore-list";
import { account, day, minute, world, type World } from "./support";

let w: World, store: ReturnType<typeof folderBackups>, restored: Db | undefined;
beforeEach(() => {
  w = world();
  mkdirSync(join(w.dir, "away"));
  store = folderBackups(join(w.dir, "away"));
});
afterEach(() => {
  restored?.close();
  restored = undefined;
  w.close();
});

const listed = (id: string, more: Partial<ListedUser> = {}): ListedUser =>
  ({ id, name: "", email: `${id}@company.com`, confirmed: true, changedHands: null, closed: false, ...more });
const taken = async () => {
  await backup(w.db, w.dir, store, 5 * minute);
  w.clock.wait(minute);
};
async function run(order: Partial<Order> = {}) {
  w.db.close();
  const report = await restore({ folder: w.dir, store, lists: [], blocked: [], apply: true, now: w.clock.now, ...order });
  restored = openDb(join(w.dir, "login.db"), w.clock.now);
  return { report, db: restored };
}
const password = (id: string) => w.db.tx(() => passwords.set(w.db, id, "hash", false));
const close = (id: string) => w.db.run("UPDATE accounts SET closed_at = ?, delete_at = ? WHERE id = ?", w.db.now(), w.db.now() + 7 * day, id);
const list = (users: ListedUser[], deleted: string[] = [], number = "0.999"): RestoreList => restoreList("web", number, users, deleted);

describe("restore", () => {
  test("every way in works again, every session is over, and the login starts", async () => {
    const rita = account(w);
    password(rita);
    const book = sessions(w.db, w.keys, w.limits);
    const started = w.db.tx(() => book.start({ account: rita, app: "web", kind: "web", label: "PC", way: "password", version: 1 }));
    await taken();
    const before = w.db.tx(() => since(w.db, "web", null)).number;
    const { db, report } = await run();
    expect(report.waiting).toEqual([]);
    expect(passwords.of(db, rita)?.hash).toBe("hash");
    expect(sessions(db, w.keys, w.limits).byAccess(started.access!)).toBeNull();
    expect(sessions(db, w.keys, w.limits).ours(started.access!)).toBe(true);
    expect(await refusal(store, state(join(w.dir, "login.db")))).toBeNull();
    // A higher number, and every app reads its users again.
    const after = since(db, "web", before);
    expect(after.rebuild).toBe(true);
    expect(after.number.split(".")[0]).toBe("2");
    expect(existsSync(join(w.dir, "login.db.before-restore"))).toBe(true);
    expect(readdirSync(w.dir).filter((f) => f.startsWith("login-work-"))).toEqual([]);
  });

  test("a second restore of the same backup has a higher number, whatever the clock says", async () => {
    account(w);
    await taken();
    const first = ours(await store.list())[0]!.name;
    await run({ name: first });
    restored!.close();
    w.clock.wait(-30 * day);
    await restore({ folder: w.dir, store, name: first, lists: [], blocked: [], apply: true, now: w.clock.now });
    restored = openDb(join(w.dir, "login.db"), w.clock.now);
    expect(restored.meta("epoch")).toBe("3");
    expect(ours(await store.list())[0]!.number).toBe(3);
    expect(await refusal(store, state(join(w.dir, "login.db")))).toBeNull();
  });

  test("without apply it says what the lists would change and changes nothing", async () => {
    const rita = account(w);
    await taken();
    const files = await store.list();
    w.db.close();
    const report = await restore({ folder: w.dir, store, lists: [list([listed("usr_new")])], blocked: [rita], apply: false, now: w.clock.now });
    expect(report.changed).toEqual(["usr_new: made again", `${rita}: blocked`]);
    expect(await store.list()).toEqual(files);
    restored = openDb(join(w.dir, "login.db"), w.clock.now);
    expect(accounts.get(restored, "usr_new")).toBeUndefined();
    expect(accounts.get(restored, rita)?.blockedAt).toBeNull();
  });

  test("a closed account waits for an operator, unless a list has it open or deleted", async () => {
    const stays = account(w, "a@company.com"), back = account(w, "b@company.com"), gone = account(w, "c@company.com"), since_ = account(w, "d@company.com");
    for (const id of [stays, back, gone]) close(id);
    await taken();
    const { db, report } = await run({ lists: [list([listed(back), listed(since_, { closed: true })], [gone])] });
    expect(report.waiting.sort()).toEqual([stays, since_].sort());
    expect(accounts.get(db, stays)).toMatchObject({ deleteAt: null });
    expect(accounts.get(db, back)).toMatchObject({ closedAt: null, deleteAt: null });
    expect(accounts.get(db, gone)).toMatchObject({ email: null });
    expect(accounts.get(db, gone)?.deletedAt).not.toBeNull();
  });

  test("an account made since comes back under its id; unconfirmed starts clean, one without an address waits", async () => {
    await taken();
    const source = { utm_source: "ad", made: w.clock.now(), app: "web", way: "password" };
    const { db, report } = await run({
      lists: [list([listed("usr_a", { name: "Rita", source }), listed("usr_b", { confirmed: false }), listed("usr_c", { email: "" })])],
    });
    expect(accounts.get(db, "usr_a")).toMatchObject({ name: "Rita", email: "usr_a@company.com", cleanOnProof: 0, createdAt: source.made });
    expect(accounts.get(db, "usr_b")).toMatchObject({ confirmedAt: null, cleanOnProof: 1 });
    expect(report.waiting).toEqual(["usr_c"]);
    // A list may come from a server that is given everybody: it makes nobody a user of an app.
    expect(db.all("SELECT app FROM app_users")).toEqual([]);
  });

  test("an account that changed hands starts clean with the list's address", async () => {
    const moved = account(w, "old@company.com");
    password(moved);
    await taken();
    const { db } = await run({ lists: [list([listed(moved, { email: "new@company.com", changedHands: w.clock.now() })])] });
    expect(passwords.of(db, moved)).toBeUndefined();
    expect(accounts.get(db, moved)?.email).toBe("new@company.com");
  });

  test("left out and shown: an address another account has, and a deletion of an open account", async () => {
    const rita = account(w), open = account(w, "open@company.com");
    await taken();
    const { db, report } = await run({ lists: [list([listed("usr_thief", { email: "rita@company.com" })], [open])] });
    expect(report.leftOut).toHaveLength(2);
    expect(accounts.get(db, "usr_thief")).toBeUndefined();
    expect(accounts.get(db, open)?.email).toBe("open@company.com");
    expect(accounts.byEmail(db, "rita@company.com")?.id).toBe(rita);
  });

  test("a list the backup already has the last change of changes nothing; of two the higher wins", async () => {
    const rita = account(w);
    w.db.tx(() => accounts.rename(w.db, rita, "Rita", "user"));
    await taken();
    const stale = list([listed(rita, { closed: true })], [], "0.1");
    const older = list([listed("usr_n", { name: "first" })], [], "0.5"), newer = list([listed("usr_n", { name: "second" })], [], "0.9");
    const { db } = await run({ lists: [newer, stale, older] });
    expect(accounts.get(db, rita)?.closedAt).toBeNull();
    expect(accounts.get(db, "usr_n")?.name).toBe("second");
  });

  test("a stolen database: no password opens anything", async () => {
    const rita = account(w);
    password(rita);
    await taken();
    const { db } = await run({ distrust: true });
    expect(passwords.of(db, rita)).toBeUndefined();
  });

  test("a stolen database: a proved mailbox loses its providers, where there is none they stay (R-RST-3)", async () => {
    const rita = account(w, "rita@company.com"), tom = account(w, "tom@company.com");
    w.db.tx(() => {
      w.db.run("UPDATE accounts SET confirmed_at = NULL, email = NULL, email_norm = NULL WHERE id = ?", tom);
      w.db.run("UPDATE accounts SET confirmed_at = ? WHERE id = ?", w.db.now(), rita);
      accounts.addTie(w.db, { provider: "google", subject: "r", account: rita, vouched: true });
      accounts.addTie(w.db, { provider: "facebook", subject: "t", account: tom, vouched: false });
    });
    await taken();
    const { db } = await run({ distrust: true });
    expect(accounts.ties(db, rita)).toEqual([]);
    expect(accounts.ties(db, tom).map((t) => t.provider)).toEqual(["facebook"]);
  });

  test("refuses while the server has the database open, and without a backup", async () => {
    await expect(restore({ folder: w.dir, store, lists: [], blocked: [], apply: true })).rejects.toThrow("no backups");
    account(w);
    await taken();
    await expect(restore({ folder: w.dir, store, lists: [], blocked: [], apply: true })).rejects.toThrow("open");
  });

  test("the list refuses a user with something left out", () => {
    const { email: _, ...short } = listed("usr_a");
    expect(() => restoreList("web", "0.1", [short as ListedUser])).toThrow("no email");
    expect(() => restoreList("web", "", [])).toThrow("number");
  });
});
