// The authenticator app: setting it up, the second step, the way back (R-IN-2, R-BACK-3, R-LIM-7, R-ACC-1, R-ACC-5).
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import * as authenticator from "../authenticator";
import { openDb } from "../db";
import { day, host, minute } from "./support";
import { closesAfterEach, browser, HOST, PASSWORD, world } from "./web-support";

closesAfterEach();

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

const EMAIL = "rita@company.com";

/** Rita, confirmed, signed in on "own", with the app set up. */
async function rita(secondStep = false) {
  const h = await host();
  closing.push(async () => { await h.login.stop(); h.remove(); });
  let secret = "";
  const code = (back = 0) => authenticator.totp(secret, authenticator.stepOf(h.at.now) - back);
  const made = await h.call("/api/sign-up", { email: EMAIL, password: PASSWORD });
  await h.login.tick();
  const s = made.done.session as { session: string; access: string; user: string };
  expect((await h.call("/api/account/confirm/code", { code: h.code(EMAIL) }, { token: s.access })).done).toEqual({});
  const as = { token: s.access };
  secret = (await h.call("/api/account/authenticator/start", {}, as)).done.secret;
  expect((await h.call("/api/account/authenticator/confirm", { code: code(1) }, as)).done).toEqual({});
  if (secondStep) await h.call("/api/account/authenticator/second-step", { on: true }, as);
  const later = (ms = minute) => { h.at.now += ms; };
  later();
  const back = (typed: string, device = "stranger") => h.call("/api/authenticator/sign-in", { email: EMAIL, code: typed }, { device, network: "203.0.113.9" });
  const sql = (run: (db: ReturnType<typeof openDb>) => void) => {
    const db = openDb(join(h.dir, "data", "login.db"), () => h.at.now);
    run(db);
    db.close();
  };
  const told = async (subject: string) => { await h.login.tick(); return h.mails.filter((m) => m.subject === subject); };
  return { h, s, as, code, back, later, sql, told, secret: () => secret };
}

describe("the authenticator app", () => {
  test("RFC 6238's own values", () => {
    const secret = authenticator.base32(Buffer.from("12345678901234567890"));
    expect(authenticator.totp(secret, authenticator.stepOf(59_000))).toBe("287082");
    expect(authenticator.totp(secret, authenticator.stepOf(1111111109_000))).toBe("081804");
    expect(authenticator.totp(secret, authenticator.stepOf(20000000000_000))).toBe("353130");
  });

  test("each half minute opens once, the one before works, an older one does not", async () => {
    const w = await rita();
    const used = w.code();
    expect((await w.back(used)).done).toBeDefined();
    expect((await w.back(used)).no).toBe("wrong");
    expect((await w.back(w.code(1))).no).toBe("wrong");
    w.later();
    expect((await w.back(w.code(2))).no).toBe("wrong");
    expect((await w.back(w.code(1))).done.session).toMatchObject({ way: "authenticator", offer: "new_password" });
  });

  test("the second step follows the password; a mailed code and a reset get in without it", async () => {
    const w = await rita(true);
    const asked = await w.h.call("/api/sign-in/password", { email: EMAIL, password: PASSWORD }, { device: "new" });
    expect(asked.ask).toBe("second_step");
    expect((await w.h.call("/api/sign-in/second-step", { signIn: asked.signIn, code: "000000" }, { device: "new" })).no).toBe("wrong");
    // A mailed code asked for instead still leaves the app's code to type.
    await w.h.call("/api/sign-in/code", { signIn: asked.signIn }, { device: "new" });
    expect((await w.h.call("/api/sign-in/second-step", { signIn: asked.signIn, code: w.code() }, { device: "new" })).done.session.user).toBe(w.s.user);
    const mailed = await w.h.call("/api/sign-in/code", { email: EMAIL }, { device: "third" });
    await w.h.login.tick();
    const inByMail = await w.h.call("/api/code", { signIn: mailed.signIn, code: w.h.code(EMAIL) }, { device: "third" });
    expect(inByMail.done.session.offer).toBe("second_step_off");
    // Without a password nothing was proved for the app's code to add to.
    const bare = await w.h.call("/api/sign-in/code", { email: EMAIL }, { device: "fourth" });
    expect((await w.h.call("/api/sign-in/second-step", { signIn: bare.signIn, code: w.code() }, { device: "fourth" })).no).toBe("link_over");
  });

  test("five wrong codes a day stop each use in its own count; the other ways go on (R-LIM-7)", async () => {
    const w = await rita(true);
    for (let i = 0; i < 5; i++) expect((await w.back("000000")).no).toBe("wrong");
    expect((await w.back(w.code())).no).toBe("limit");
    // The second step and the user's own device are counted apart.
    const asked = await w.h.call("/api/sign-in/password", { email: EMAIL, password: PASSWORD }, { device: "new" });
    expect((await w.h.call("/api/sign-in/second-step", { signIn: asked.signIn, code: w.code() }, { device: "new" })).done).toBeDefined();
    w.later();
    expect((await w.back(w.code(), "own")).done).toBeDefined();
    w.later(day);
    expect((await w.back(w.code())).done).toBeDefined();
  });

  test("a stranger's wrong code is mailed once a day, the user's own is not (R-ACC-5)", async () => {
    const w = await rita();
    await w.back("000000", "own");
    expect(await w.told("A wrong authenticator code")).toHaveLength(0);
    await w.back("000000");
    await w.back("000000");
    expect(await w.told("A wrong authenticator code")).toHaveLength(1);
    w.later(day + minute);
    await w.back("000000");
    expect(await w.told("A wrong authenticator code")).toHaveLength(2);
    // Nobody hears of an address without an account or without an app.
    await w.h.call("/api/authenticator/sign-in", { email: "nobody@company.com", code: "000000" }, { device: "stranger" });
    await w.h.login.tick();
    expect(w.h.mails.filter((m) => m.to === "nobody@company.com")).toHaveLength(0);
  });

  test("a guarded account does not open with the app alone; only the mail says why (R-BACK-3)", async () => {
    const w = await rita();
    w.sql((db) => db.run("UPDATE accounts SET guarded_since = ?", w.h.at.now));
    const right = await w.back(w.code()), wrong = await w.back("000000");
    expect({ ...right, request: 0 }).toEqual({ ...wrong, request: 0 });
    expect((await w.told("A wrong authenticator code"))[0]!.text).toContain("also when the code is right");
  });

  test("changing the app needs a fresh proof, and setting it up again keeps the old one until the new one works", async () => {
    const w = await rita(true);
    w.later(11 * minute);
    const signed = await w.h.call("/api/sign-in/password", { email: EMAIL, password: PASSWORD });
    const step = await w.h.call("/api/sign-in/second-step", { signIn: signed.signIn, code: w.code() });
    const as = { token: step.done.session.access };
    const old = w.secret();
    w.later();
    const next = (await w.h.call("/api/account/authenticator/start", {}, as)).done.secret;
    expect(next).not.toBe(old);
    expect((await w.back(authenticator.totp(old, authenticator.stepOf(w.h.at.now)))).done).toBeDefined();
    w.later();
    expect((await w.h.call("/api/account/authenticator/confirm", { code: authenticator.totp(next, authenticator.stepOf(w.h.at.now)) }, as)).done).toEqual({});
    expect((await w.h.call("/api/account", {}, as)).done.account.authenticator).toEqual({ on: true, second_step: true });
    w.later(11 * minute);
    const again = await w.h.call("/api/sign-in/password", { email: EMAIL, password: PASSWORD });
    const late = await w.h.call("/api/sign-in/second-step", { signIn: again.signIn, code: authenticator.totp(next, authenticator.stepOf(w.h.at.now)) });
    w.later(11 * minute);
    const stale = await w.h.call("/api/refresh", { refresh: late.done.session.refresh });
    for (const path of ["start", "remove"]) expect((await w.h.call(`/api/account/authenticator/${path}`, {}, { token: stale.done.session.access })).ask).toBe("fresh_proof");
  });

  test("on a guarded account a password alone is no fresh proof (R-SEC-6)", async () => {
    const w = await rita();
    w.sql((db) => db.run("UPDATE accounts SET guarded_since = ?", w.h.at.now));
    const signed = await w.h.call("/api/sign-in/password", { email: EMAIL, password: PASSWORD });
    expect((await w.h.call("/api/account/authenticator/remove", {}, { token: signed.done.session.access })).ask).toBe("fresh_proof");
  });

  test("each change is mailed and in the history; removing the app turns the step off", async () => {
    const w = await rita(true);
    expect((await w.told("Your ways to sign in changed")).map((m) => m.text.split("\n")[0])).toEqual([
      "An authenticator app was added on your Company account.", "The second step was turned on on your Company account.",
    ]);
    await w.h.call("/api/account/authenticator/remove", {}, w.as);
    expect((await w.h.call("/api/account", {}, w.as)).done.account).toMatchObject({ authenticator: { on: false, second_step: false } });
    expect((await w.h.call("/api/sign-in/password", { email: EMAIL, password: PASSWORD })).done).toBeDefined();
    expect((await w.h.call("/api/account/authenticator/second-step", { on: true }, w.as)).no).toBe("refused");
  });
});

describe("the authenticator app, in the web pages", () => {
  test("set up, second step, the way back", async () => {
    const w = await world(), b = browser(w.sites);
    await w.confirmed(b);
    const user = () => (w.login.who(w.request(HOST, b)) as { user: string }).user;
    const app = (form: Record<string, string>) => b.post(`${HOST}/account/authenticator`, { as: user(), ...form }, `${HOST}/account`);

    const page = await app({ do: "start" });
    expect(page.text).toContain("data:image/svg+xml,");
    const secret = page.text.match(/data-copy="([A-Z2-7]+)"/)![1]!;
    const code = () => authenticator.totp(secret, authenticator.stepOf(w.clock.now()));
    const uri = page.text.match(/name="uri" value="([^"]+)"/)![1]!.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
    const wrong = await app({ do: "confirm", secret, uri, code: "000000" });
    expect(wrong.status).toBe(422);
    expect(wrong.text).toContain("That code isn’t right.");
    expect(wrong.text).toContain(`data-copy="${secret}"`);
    expect((await app({ do: "confirm", secret, uri, code: code() })).to).toBe("/account/ways");
    expect((await app({ do: "second-step", on: "1" })).to).toBe("/account/ways");
    expect((await b.send(`${HOST}/account`)).text).toContain("Your mailbox still opens this account.");

    await b.post(`${HOST}/sign-out`, { as: user() }, `${HOST}/account`);
    w.clock.wait(minute);
    const sign = await b.post(`${HOST}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD });
    expect(sign.to).toBe("/second-step");
    expect((await b.post(`${HOST}/second-step`, { code: "000000" })).text).toContain("That code isn’t right.");
    expect((await b.post(`${HOST}/second-step`, { code: code() })).to).toContain("/");
    expect(w.login.who(w.request(HOST, b))).toMatchObject({ email: "rita@company.com" });

    await b.post(`${HOST}/sign-out`, { as: user() }, `${HOST}/account`);
    w.clock.wait(minute);
    expect((await b.send(`${HOST}/forgot`)).text).toContain('href="/authenticator"');
    const back = await b.post(`${HOST}/authenticator`, { email: "rita@company.com", code: code() });
    expect(back.to).toBe("/account/ways");
    expect((await b.send(`${HOST}/account`)).text).toContain("You came in with your authenticator app.");
  });
});
