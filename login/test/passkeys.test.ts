// Passkeys: adding one, signing in with it, and what is refused (R-IN-2, R-ACC-1, R-ACC-3, R-SEC-6).
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import * as accounts from "../accounts";
import { stepOf, totp } from "../authenticator";
import { openDb } from "../db";
import { passkeyDevice } from "./passkey-device";
import { host, minute } from "./support";
import { closesAfterEach, PASSWORD } from "./web-support";

closesAfterEach();

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

const PHONE = "https://company.com", APP = "https://app.company.com";

async function person(email = "rita@company.com", h?: Awaited<ReturnType<typeof host>>, device = "own") {
  if (!h) {
    const made = await host();
    closing.push(async () => { await made.login.stop(); made.remove(); });
    h = made;
  }
  const made = await h.call("/api/sign-up", { email, password: PASSWORD }, { device });
  await h.login.tick();
  const s = made.done.session as { session: string; access: string; user: string };
  const as = { token: s.access, device };
  expect((await h.call("/api/account/confirm/code", { code: h.code(email) }, as)).done).toEqual({});
  const key = passkeyDevice();
  const add = async (changed = {}, origin = PHONE) => {
    const begun = await h.call("/api/account/passkey/options", {}, as);
    return h.call("/api/account/passkey/add", { credential: key.create(begun.done.options, origin, changed) }, as);
  };
  const signIn = async (changed = {}, origin = PHONE, on = "other") => {
    const begun = await h.call("/api/passkey/options", {}, { device: on });
    const credential = key.sign(begun.done.options, origin, changed);
    return { signIn: begun.done.signIn as string, credential, answer: await h.call("/api/passkey/verify", { signIn: begun.done.signIn, credential }, { device: on }) };
  };
  const sql = (run: (db: ReturnType<typeof openDb>) => void) => {
    const db = openDb(join(h.dir, "data", "login.db"), () => h.at.now);
    run(db);
    db.close();
  };
  return { h, s, as, key, add, signIn, sql };
}

describe("passkeys", () => {
  test("one is added, listed, told of by mail, and signs in with one press", async () => {
    const w = await person();
    expect((await w.add()).done).toEqual({});
    const seen = (await w.h.call("/api/account", {}, w.as)).done.account;
    expect(seen.passkeys).toHaveLength(1);
    await w.h.login.tick();
    expect(w.h.mails.some((m) => m.text.includes("A passkey was added"))).toBe(true);
    const { answer } = await w.signIn();
    expect(answer.done.session).toMatchObject({ user: w.s.user, way: "passkey" });
  });

  test("without user verification, from another site or for another domain it is refused", async () => {
    const w = await person();
    expect((await w.add({ verified: false })).no).toBe("invalid");
    expect((await w.add({ origin: "https://evil.example" })).no).toBe("invalid");
    expect((await w.add({ rpId: "evil.example" })).no).toBe("invalid");
    expect((await w.h.call("/api/account", {}, w.as)).done.account.passkeys).toHaveLength(0);
    expect((await w.add({}, APP)).done).toEqual({});
    expect((await w.signIn({ verified: false })).answer.no).toBe("wrong");
    expect((await w.signIn({ origin: "https://evil.example" })).answer.no).toBe("wrong");
    expect((await w.signIn({ rpId: "evil.example" })).answer.no).toBe("wrong");
    expect((await w.signIn({}, APP)).answer.done).toBeDefined();
  });

  test("an answer works once, and only for the sign-in it was asked for", async () => {
    const w = await person();
    await w.add();
    const first = await w.signIn();
    expect(first.answer.done).toBeDefined();
    const again = await w.h.call("/api/passkey/options", {}, { device: "thief" });
    expect((await w.h.call("/api/passkey/verify", { signIn: again.done.signIn, credential: first.credential }, { device: "thief" })).no).toBe("wrong");
    expect((await w.h.call("/api/passkey/verify", { signIn: first.signIn, credential: first.credential }, { device: "thief" })).no).toBe("link_over");
    // A challenge left for ten minutes is over.
    const late = await w.h.call("/api/passkey/options", {});
    w.h.at.now += 11 * minute;
    expect((await w.h.call("/api/passkey/verify", { signIn: late.done.signIn, credential: w.key.sign(late.done.options, PHONE) })).no).toBe("wrong");
  });

  test("it needs no code: neither the second step nor the common-password check follows", async () => {
    const w = await person();
    await w.add();
    const secret = (await w.h.call("/api/account/authenticator/start", {}, w.as)).done.secret;
    await w.h.call("/api/account/authenticator/confirm", { code: totp(secret, stepOf(w.h.at.now) - 1) }, w.as);
    await w.h.call("/api/account/authenticator/second-step", { on: true }, w.as);
    expect((await w.signIn()).answer.done.session).toBeDefined();
  });

  test("a confirmation by passkey answers a proof, and another account's is turned away", async () => {
    const w = await person();
    await w.add();
    const tom = await person("tom@company.com", w.h, "toms");
    await tom.add();
    w.h.at.now += 9 * minute;
    const later = await w.signIn({}, PHONE, "own");
    w.h.at.now += 9 * minute;
    const access = (await w.h.call("/api/refresh", { refresh: later.answer.done.session.refresh })).done.session.access as string;
    w.h.at.now += 2 * minute;
    expect((await w.h.call("/api/account/passkey/options", {}, { token: access })).ask).toBe("fresh_proof");
    const prove = await w.h.call("/api/account/prove", {}, { token: access });
    expect(prove.done.ways.map((x: { id: string }) => x.id)).toContain("passkey");
    const begun = await w.h.call("/api/passkey/options", { signIn: prove.done.signIn }, { token: access });
    const toms = await w.h.call("/api/passkey/verify", { signIn: prove.done.signIn, credential: tom.key.sign(begun.done.options, PHONE) }, { token: access });
    expect(toms).toMatchObject({ no: "wrong" });
    const again = await w.h.call("/api/passkey/options", { signIn: prove.done.signIn }, { token: access });
    const mine = await w.h.call("/api/passkey/verify", { signIn: prove.done.signIn, credential: w.key.sign(again.done.options, PHONE) }, { token: access });
    expect(mine.done.proved).toBeDefined();
    expect((await w.h.call("/api/account/passkey/options", {}, { token: access })).done).toBeDefined();
  });

  test("a removed one opens nothing; a clean start takes all of them", async () => {
    const w = await person();
    await w.add();
    expect((await w.h.call("/api/account/passkey/remove", { id: w.key.id }, w.as)).done).toEqual({});
    expect((await w.signIn()).answer.no).toBe("wrong");
    await w.add();
    w.sql((db) => db.tx(() => accounts.startClean(db, w.s.user, "user")));
    expect((await w.signIn()).answer.no).toBe("wrong");
  });

  test("the last way of an unconfirmed account and an admin's last strong proof stay (R-ACC-3, R-SEC-6)", async () => {
    const w = await person();
    await w.add();
    w.sql((db) => db.run("UPDATE accounts SET guarded_since = ?", w.h.at.now));
    // A guarded account is changed only after a passkey or app proof.
    const { answer } = await w.signIn({}, PHONE, "own");
    const token = answer.done.session.access as string;
    expect((await w.h.call("/api/account/passkey/remove", { id: w.key.id }, { token })).no).toBe("strong_needed");
    w.sql((db) => db.run("UPDATE accounts SET guarded_since = NULL, confirmed_at = NULL"));
    w.sql((db) => db.run("DELETE FROM passwords"));
    expect((await w.h.call("/api/account/passkey/remove", { id: w.key.id }, { token })).no).toBe("last_way");
  });

  test("a restore with --distrust keeps only the passkeys of accounts nobody confirmed", async () => {
    const w = await person();
    await w.add();
    const tom = await person("tom@company.com", w.h, "toms");
    await tom.add();
    w.sql((db) => {
      db.run("UPDATE accounts SET confirmed_at = NULL WHERE id = ?", tom.s.user);
      db.tx(() => accounts.removeAllSecrets(db));
    });
    expect((await w.signIn()).answer.no).toBe("wrong");
    expect((await tom.signIn()).answer.done).toBeDefined();
  });

  test("the domain says which addresses may use its passkeys", async () => {
    const w = await person();
    const answer = await w.h.login.handle(new Request("https://company.com/.well-known/webauthn"));
    expect((await answer!.json()).origins).toEqual(["https://login.company.com", "https://company.com", "https://app.company.com", "https://web.company.com"]);
  });

  test("\"It was me\" on an unconfirmed account takes its passkey as the earlier way (R-NEW-3)", async () => {
    const w = await person();
    await w.add();
    w.sql((db) => db.run("UPDATE accounts SET confirmed_at = NULL, clean_on_proof = 0"));
    const mailed = await w.h.call("/api/sign-in/code", { email: "rita@company.com" }, { device: "new" });
    await w.h.login.tick();
    const whose = await w.h.call("/api/code", { signIn: mailed.signIn, code: w.h.code("rita@company.com") }, { device: "new" });
    expect(whose.ask).toBe("whose");
    expect((await w.h.call("/api/sign-in/whose", { signIn: mailed.signIn, mine: true }, { device: "new" })).ask).toBe("earlier_way");
    const begun = await w.h.call("/api/passkey/options", { signIn: mailed.signIn }, { device: "new" });
    const done = await w.h.call("/api/passkey/verify", { signIn: mailed.signIn, credential: w.key.sign(begun.done.options, PHONE) }, { device: "new" });
    expect(done.done.session.user).toBe(w.s.user);
  });

  test("an app that cannot show the sheet gets no button and no options", async () => {
    const w = await person();
    expect((await w.h.call("/api/ways", {})).done.ways.map((x: { id: string }) => x.id)).toContain("passkey");
    const h = await host({ settings: { apps: [{ name: "desk", kind: "linux" }] } });
    closing.push(async () => { await h.login.stop(); h.remove(); });
    expect((await h.call("/api/ways", {}, { app: "desk" })).done.ways.map((x: { id: string }) => x.id)).not.toContain("passkey");
    expect((await h.call("/api/passkey/options", {}, { app: "desk" })).no).toBe("refused");
  });
});

// A passkey proves its own account and nothing about an address: a mailbox proved on the same sign-in for another one
// must not come along (R-NEW-3).
test("a mail proof of one address does not confirm the passkey's account", async () => {
  const h = await host();
  closing.push(async () => { await h.login.stop(); h.remove(); });
  const made = await h.call("/api/sign-up", { email: "victim@company.com", password: PASSWORD }, { device: "eve" });
  const as = { token: made.done.session.access as string, device: "eve" }, key = passkeyDevice();
  const begun = await h.call("/api/account/passkey/options", {}, as);
  expect((await h.call("/api/account/passkey/add", { credential: key.create(begun.done.options, PHONE) }, as)).done).toEqual({});

  const own = await h.call("/api/sign-in/code", { email: "eve@example.org" }, { device: "eve2" });
  await h.login.tick();
  expect((await h.call("/api/code", { signIn: own.done?.signIn ?? own.signIn, code: h.code("eve@example.org") }, { device: "eve2" })).ask).toBe("create");
  const options = await h.call("/api/passkey/options", { signIn: own.signIn }, { device: "eve2" });
  const answer = await h.call("/api/passkey/verify", { signIn: own.signIn, credential: key.sign(options.done.options, PHONE) }, { device: "eve2" });
  expect(answer.done.session.email_unconfirmed).toBe("victim@company.com");
}, 60_000);

test("sign-up offers no passkey, on pages and to apps; sign-in does (R-IN-2)", async () => {
  const made = await host();
  closing.push(async () => { await made.login.stop(); made.remove(); });
  const ways = async (side: string) => (await made.call("/api/ways", { side })).done.ways.map((w: { id: string }) => w.id);
  expect(await ways("sign-up")).not.toContain("passkey");
  expect(await ways("sign-in")).toContain("passkey");
  const page = async (path: string) =>
    (await (await made.login.handle(new Request(`${APP}${path}`, { headers: { "x-forwarded-for": "10.0.0.1" } })))!.text());
  expect(await page("/sign-up")).not.toContain("data-passkey");
  expect(await page("/sign-in")).toContain("data-passkey=\"new\"");
  // Pressed, the passkey has a pane of its own beside the list, with a second try.
  expect(await page("/sign-in")).toContain("data-for=\"passkey\"");
  expect(await page("/sign-up")).not.toContain("data-for=\"passkey\"");
  // A form answered with a fault is the same form: still none.
  const form = await made.login.handle(new Request(`${APP}/sign-up`, { headers: { "x-forwarded-for": "10.0.0.1" } }));
  const token = (await form!.text()).match(/name="form" value="([^"]+)"/)![1]!;
  const again = await made.login.handle(new Request(`${APP}/sign-up`, { method: "POST",
    headers: { "x-forwarded-for": "10.0.0.1", origin: APP, cookie: form!.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") },
    body: new URLSearchParams({ form: token, email: "" }) }));
  const text = await again!.text();
  expect(text).toContain("Enter your email address.");
  expect(text).not.toContain("data-passkey");
});
