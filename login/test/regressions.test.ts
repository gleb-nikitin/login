// What a review found wrong once, so that it stays right.
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import * as accounts from "../accounts";
import { backup, folderBackups } from "../db/backup";
import { importUsers } from "../db/import";
import { restore } from "../db/restore";
import { warnings } from "../hints";
import { sessions } from "../sessions";
import { host, world } from "./support";

const open: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
});
async function login(options: Parameters<typeof host>[0] = {}) {
  const h = await host(options);
  open.push(h.remove, () => h.login.stop());
  return h;
}

describe("import (R-IMP-1)", () => {
  const setup = () => {
    const w = world();
    open.push(w.close);
    const run = (...lines: object[]) =>
      importUsers(w.db, sessions(w.db, w.keys, w.limits), w.limits, [{ name: "phone", kind: "ios" }], lines.map((l) => JSON.stringify(l)).join("\n"));
    return { w, run };
  };
  const rita = { id: "old-1", email: "rita@company.com", name: "Rita" };

  test("replaces only what nobody has used since, and never a restored or a deleted account", () => {
    const { w, run } = setup();
    run(rita);
    expect(run({ ...rita, name: "Rita B" }).accounts).toBe(1);
    w.db.tx(() => accounts.confirm(w.db, "old-1"));
    expect(run(rita).kept).toEqual(["old-1"]);

    run({ id: "old-2", email: "sam@company.com" });
    w.db.tx(() => accounts.allUsed(w.db)); // what a restore does
    expect(run({ id: "old-2", email: "sam@company.com" }).kept).toEqual(["old-2"]);

    run({ id: "old-3", deleted: true });
    expect(run({ id: "old-3", email: "back@company.com" }).kept).toEqual(["old-3"]);
    expect(accounts.get(w.db, "old-3")!.deletedAt).not.toBeNull();
  });

  test("names every line that is not what the file's description says, and takes none", () => {
    const { w, run } = setup();
    const bad = () => run({ id: "a", confirmed: "false" }, { id: "b", blocked: "false" }, { id: "c", sessions: 5 }, { id: "d", sessions: [null] });
    expect(bad).toThrow(/Line 1: confirmed[\s\S]*Line 2: blocked[\s\S]*Line 3: sessions[\s\S]*Line 4: a session/);
    expect(accounts.all(w.db)).toEqual([]);
  });

  test("a name over 64 characters rejects the file, and no name is lost (R-ACC-7)", () => {
    const { w, run } = setup();
    run(rita);
    expect(() => run({ ...rita, name: "x".repeat(65) }, { id: "old-9", email: "tom@company.com" })).toThrow(/Line 1: a name over 64 characters/);
    expect(accounts.get(w.db, "old-1")!.name).toBe("Rita");
    expect(accounts.get(w.db, "old-9")).toBeUndefined();
  });
});

test("a restore makes the database folder of a replacement disk", async () => {
  const w = world();
  open.push(w.close);
  mkdirSync(join(w.dir, "away"));
  const store = folderBackups(join(w.dir, "away"));
  await backup(w.db, w.dir, store, 0);
  await restore({ folder: join(w.dir, "new-disk"), store, lists: [], blocked: [], apply: true, now: w.clock.now });
  expect(await Bun.file(join(w.dir, "new-disk", "login.db")).exists()).toBe(true);
});

test("the host hears of users in full, with where they came from (R-APP-3, R-SRC-1)", async () => {
  const h = await login();
  await h.call("/api/sign-up", { email: "rita@company.com", password: "lighthouse keeper on duty", source: { utm_source: "ad" } });
  const first = h.login.changes(null);
  expect(first.rebuild).toBe(true);
  expect(first.users).toMatchObject([{ email: "rita@company.com", confirmed: false, source: { utm_source: "ad", app: "phone" } }]);
  await h.call("/api/sign-up", { email: "sam@company.com", password: "lighthouse keeper on duty" }, { device: "two" });
  const next = h.login.changes(first.number);
  expect(next.changes.find((c) => c.kind === "new")).toMatchObject({ email: "sam@company.com", confirmed: false, source: { app: "phone", way: "password" } });
});

describe("the project's own say on new accounts holds at every door (R-IN-7)", () => {
  const byCode = async (may: () => boolean) => {
    const h = await login({ hooks: { maySignUp: may } });
    const sent = await h.call("/api/sign-in/code", { email: "new@company.com", purpose: "sign-in" });
    await h.login.tick();
    return { h, sent };
  };

  test("when the code of a sign-in shows there is no account", async () => {
    const { h, sent } = await byCode(() => false);
    expect(sent.ask).toBe("code"); // the same answer as for anybody, before the mailbox is proved
    expect(await h.call("/api/code", { signIn: sent.signIn, code: h.code("new@company.com") })).toMatchObject({ no: "closed_signup" });
    expect(h.login.changes(null).users).toEqual([]);
  });

  test("and again at Create account", async () => {
    let open = true;
    const { h, sent } = await byCode(() => open);
    const asked = await h.call("/api/code", { signIn: sent.signIn, code: h.code("new@company.com") });
    expect(asked.ask).toBe("create");
    open = false;
    expect(await h.call("/api/sign-in/create", { signIn: asked.signIn })).toMatchObject({ no: "closed_signup" });
  });
});

test("on a developer's machine the login's own link has the scheme and port the host is served with", async () => {
  const h = await login({ settings: { domain: "company.localhost", loginHost: "login.company.localhost", apps: [
    { name: "phone", kind: "ios" }, { name: "notes", kind: "host", address: "http://app.company.localhost:4701" }] } });
  await h.call("/api/sign-in/code", { email: "rita@company.com", purpose: "sign-in" });
  await h.login.tick();
  expect(h.mails[0]!.text).toContain("http://login.company.localhost:4701/mail-link#");
});

describe("warnings", () => {
  test("a password of up to 4 characters says that a new device needs a code (R-IN-4, R-BACK-2)", () => {
    expect(warnings(undefined, "a")[0]).toMatchObject({ say: "Easy to guess.", more: "If you continue, a new device will also need a code by email." });
  });

  test("one common password is one way in, and the account says so (R-BACK-2)", async () => {
    const h = await login();
    const made = await h.call("/api/sign-up", { email: "rita@company.com", password: "password123", accept: ["common_password"] });
    await h.login.tick();
    const token = made.done.session.access;
    await h.call("/api/account/confirm/code", { code: h.code("rita@company.com") }, { token });
    expect((await h.call("/api/account", {}, { token })).done.account.only_way).toContain("lose this account");
  });
});

test("each page and form of the login has its own row in the log (R-LOG-1)", async () => {
  const h = await login();
  for (const path of ["/sign-in", "/sign-up", "/forgot"]) await h.login.handle(new Request(`https://app.company.com${path}`, { headers: { "x-forwarded-for": "10.0.0.1" } }));
  await h.login.tick();
  const rows = new Database(join(h.dir, "data", "log.db")).query("SELECT name, result FROM rows WHERE name LIKE 'page %'").all();
  expect(rows).toEqual([{ name: "page /sign-in", result: "200" }, { name: "page /sign-up", result: "200" }, { name: "page /forgot", result: "200" }]);
});

describe("the tryout of 1.6.0", () => {
  test("empty fields are each told what is missing, never that something went wrong (R-IN-4)", async () => {
    const h = await login();
    const said = async (path: string, body: object) => {
      const answer = await h.call(path, body);
      return [answer.field, answer.say];
    };
    const email = ["email", "Enter your email address."];
    expect(await said("/api/sign-in/password", { email: " ", password: "" })).toEqual(email);
    expect(await said("/api/sign-in/password", { email: "rita@company.com", password: "" })).toEqual(["password", "Enter your password."]);
    expect(await said("/api/sign-in/code", { email: "" })).toEqual(email);
    expect(await said("/api/sign-up", { email: "" })).toEqual(email);
    expect(await said("/api/sign-up", { email: "", password: "a passphrase here" })).toEqual(email);
    expect(await said("/api/authenticator/sign-in", { email: "", code: "" })).toEqual(email);
  });

  test("no mail is said to have gone to what cannot receive one (R-IN-4)", async () => {
    const h = await login();
    for (const address of ["not-an-address", "rita@", "@company.com", "rita @company.com", "rita@company..com"])
      for (const [path, body] of [["/api/sign-in/code", {}], ["/api/sign-in/code", { purpose: "reset" }], ["/api/sign-up", {}]] as const)
        expect(await h.call(path, { email: address, ...body })).toMatchObject({ no: "invalid", field: "email", say: "Is this an email address?" });
    // A doubtful address that mail can go to is warned about, and accepted.
    expect((await h.call("/api/sign-up", { email: "rita@localhost" })).ask).toBe("accept");
    expect((await h.call("/api/sign-up", { email: "rita@localhost", accept: ["doubtful_email"] })).ask).toBe("code");
    // With a password the account is the user's to make, but nothing is mailed or promised.
    const before = h.mails.length;
    const made = await h.call("/api/sign-up", { email: "not-an-address", password: "a passphrase here", accept: ["doubtful_email"] }, { device: "other" });
    expect(made.done.session).toMatchObject({ email_unconfirmed: "not-an-address" });
    expect(made.done.session.offer).toBeUndefined();
    expect(made.done.session.said).toBeUndefined();
    const token = made.done.session.access;
    expect(await h.call("/api/account/confirm", {}, { device: "other", token })).toMatchObject({ no: "invalid", field: "email" });
    expect(await h.call("/api/account/email", { email: "still-none", accept: ["doubtful_email"] }, { device: "other", token })).toMatchObject({ no: "invalid", field: "email" });
    await h.login.handle(new Request("https://login.company.com/nothing"));
    expect(h.mails.slice(before)).toHaveLength(0);
  });
});
