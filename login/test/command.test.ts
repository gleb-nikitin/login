// The commands somebody with access to the server runs.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { command } from "../command";
import { openDb } from "../db";
import * as accounts from "../accounts";
import * as activity from "../activity";
import * as passwords from "../passwords";
import { sessions } from "../sessions";
import { check, defaults, type Settings } from "../settings";
import { day, world, type World, asker } from "./support";

let w: World, said: string[], settings: Settings;
beforeEach(() => {
  w = world();
  w.db.close();
  rmSync(join(w.dir, "login.db"));
  mkdirSync(join(w.dir, "away"));
  said = [];
  settings = {
    company: "Company", contact: "help@company.com", domain: "company.com", loginHost: "login.company.com", proxy: "none",
    folder: w.dir, secretFile: w.secret, backupFolder: join(w.dir, "away"),
    apps: [{ name: "site", kind: "host", address: "https://company.com" }, { name: "notes", kind: "web", address: "https://notes.company.com", key: "k".repeat(32) }],
  };
});
afterEach(() => w.close());

const hooks = { sendMail: async () => {} };
const run = (...args: string[]) => command(args, (line) => said.push(line), async () => ({ settings: check(settings, hooks), hooks }));
const database = () => openDb(join(w.dir, "login.db"));

const hash = await passwords.hash("12345678", asker());
const rita = () => ({
  id: "usr_1", email: "rita@company.com", confirmed: true, name: "Rita", password: hash, source: { utm_source: "ad", app: "site", made: 1000 },
  sessions: [
    { id: "old-session", app: "site", label: "Mac", signed_in: Date.now() - 1000, used: Date.now() },
    { id: "idle-too-long", app: "site", signed_in: Date.now() - 100 * day, used: Date.now() - 40 * day },
  ],
});
const tom = { id: "usr_2", email: "tom@company.com" };
const file = (...lines: unknown[]) => {
  const path = join(w.dir, "users");
  writeFileSync(path, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n");
  return path;
};
const answers = () => readFileSync(join(w.dir, "users.answer"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { old: string; session: string; refresh: string });
const book = (db: ReturnType<typeof database>) => sessions(db, w.keys, defaults);

describe("command", () => {
  test("setup-link prints a link for the first operator, and only --operator makes an account", async () => {
    database().close();
    await expect(run("setup-link", "boss@company.com")).rejects.toThrow("Only --operator makes one.");
    await run("setup-link", "boss@company.com", "--operator");
    expect(said[0]).toMatch(/\nhttps:\/\/login\.company\.com\/setup#[\w-]+$/);
  });

  test("import works before the server has ever started (R-IMP-1)", async () => {
    settings.folder = join(w.dir, "never", "made");
    await run("import", file(rita()));
    expect(statSync(settings.folder).mode & 0o777).toBe(0o700);
  });

  test("secret writes the file once", async () => {
    settings.secretFile = join(w.dir, "another");
    await run("secret");
    await expect(run("secret")).rejects.toThrow("never written over");
  });

  test("import: passwords, deleted ids and running sessions are there; the answer file is the owner's alone", async () => {
    await run("import", file(rita(), tom, { id: "usr_3", deleted: true }));
    const db = database();
    expect(await passwords.check(passwords.of(db, "usr_1")!.hash, "12345678", asker())).toBe(true);
    expect(passwords.of(db, "usr_1")!.common).toBeNull();
    expect(passwords.of(db, "usr_2")).toBeUndefined();
    expect(accounts.get(db, "usr_3")?.deletedAt).not.toBeNull();
    expect(accounts.get(db, "usr_1")?.firstInAt).not.toBeNull();
    expect(accounts.get(db, "usr_2")).toMatchObject({ firstInAt: null, confirmedAt: null });
    expect(db.all("SELECT utm_source, created_at FROM accounts WHERE id = 'usr_1'")).toEqual([{ utm_source: "ad", created_at: 1000 }]);
    expect(statSync(join(w.dir, "users.answer")).mode & 0o777).toBe(0o600);
    const [one, ...rest] = answers();
    expect(rest).toEqual([]);
    expect(one!.old).toBe("old-session");
    expect(book(db).refresh(one!.refresh, "a-device")).not.toBeNull();
    db.close();
  });

  test("run again, an untouched account is replaced and a used or changed one stays and is named", async () => {
    await run("import", file(rita(), tom));
    const first = answers()[0]!;
    let db = database();
    db.tx(() => accounts.rename(db, "usr_2", "Thomas", "user"));
    db.close();
    await run("import", file({ ...rita(), email: "new@company.com", password: undefined }, { ...tom, name: "Old" }));
    expect(said.join("\n")).toContain("Kept as they are, because somebody signed in or changed them here: usr_2");
    db = database();
    expect(accounts.get(db, "usr_1")?.email).toBe("new@company.com");
    expect(passwords.of(db, "usr_1")).toBeUndefined();
    expect(accounts.get(db, "usr_2")?.name).toBe("Thomas");
    expect(book(db).live("usr_1", first.session)).toBeNull();
    expect(book(db).live("usr_1", answers()[0]!.session)).not.toBeNull();
    expect(activity.list(db, "usr_1").map((a) => a.kind)).toEqual(["imported", "imported"]);
    expect(book(db).refresh(answers()[0]!.refresh, "a-device")).not.toBeNull();
    db.close();
    await run("import", file({ ...rita(), email: "newer@company.com" }));
    expect(said.join("\n")).toContain("here: usr_1");
  });

  test("two accounts may swap their addresses between two runs", async () => {
    await run("import", file({ id: "usr_1", email: "a@company.com" }, { id: "usr_2", email: "b@company.com" }));
    await run("import", file({ id: "usr_1", email: "b@company.com" }, { id: "usr_2", email: "a@company.com" }));
    const db = database();
    expect(accounts.byEmail(db, "a@company.com")?.id).toBe("usr_2");
    db.close();
  });

  test("a line that cannot be taken stops the whole file, and every such line is named", async () => {
    const cheap = await Bun.password.hash("x", { algorithm: "argon2id", memoryCost: 1024, timeCost: 1 });
    const path = file(tom, { id: "usr_4", password: cheap }, "{ nonsense", { id: "usr_5", email: "TOM@company.com" }, { id: "a b" },
      { id: "usr_6", sessions: [{ id: "s", app: "unknown", signed_in: 1 }] });
    const refusal = await run("import", path).then(() => "", (e: Error) => e.message);
    for (const line of ["Line 2: a password of another kind", "Line 3:", "Line 4: its address", "Line 5:", "Line 6: a session of the app unknown"])
      expect(refusal).toContain(line);
    const db = database();
    expect(db.all("SELECT * FROM accounts")).toEqual([]);
    db.close();
  });

  test("backup and restore: not without --lists and --blocked, and only --yes changes anything", async () => {
    await run("import", file(rita()));
    await run("backup");
    await expect(run("restore")).rejects.toThrow("--lists");
    await run("restore", "--lists", "none", "--blocked", "usr_1");
    expect(said.at(-1)).toContain("Nothing was changed");
    await run("restore", "--lists", "none", "--blocked", "usr_1", "--yes");
    const db = database();
    expect(accounts.get(db, "usr_1")?.blockedAt).not.toBeNull();
    db.close();
  });
});
