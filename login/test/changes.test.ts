// A new address and its undo, "Secure my account", closing and taking back (R-ACC-2, R-ACC-4, R-ACC-6).
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import * as accounts from "../accounts";
import { stepOf, totp } from "../authenticator";
import { openDb } from "../db";
import { backup, folderBackups } from "../db/backup";
import { restore } from "../db/restore";
import { passkeyDevice } from "./passkey-device";
import * as view from "../web/views";
import { day, host, minute } from "./support";
import { closesAfterEach, browser, HOST, LOGIN, openLink, PASSWORD, PHOTOS, SHOP, world } from "./web-support";

closesAfterEach();

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

const EMAIL = "rita@company.com", NEW = "rita@new.example";

/** Rita, confirmed, signed in on "own". */
async function rita(confirm = true) {
  const h = await host();
  closing.push(async () => { await h.login.stop(); h.remove(); });
  const made = await h.call("/api/sign-up", { email: EMAIL, password: PASSWORD });
  await h.login.tick();
  const s = made.done.session as { session: string; access: string; user: string; refresh: string };
  const as = { token: s.access };
  if (confirm) expect((await h.call("/api/account/confirm/code", { code: h.code(EMAIL) }, as)).done).toEqual({});
  const later = (ms: number) => { h.at.now += ms; };
  const signIn = (email = EMAIL, password = PASSWORD, device = "own") => h.call("/api/sign-in/password", { email, password }, { device });
  const change = async (to = NEW, token = s.access) => {
    const asked = await h.call("/api/account/email", { email: to }, { token });
    await h.login.tick();
    const done = asked.ask === "code" ? await h.call("/api/account/email/code", { code: h.code(to) }, { token }) : asked;
    await h.login.tick();
    return { asked, done };
  };
  const notice = (to = EMAIL) => h.mails.findLast((m) => m.to === to && m.subject === "Your email address was changed")!;
  const undo = async (to = EMAIL) => h.call("/api/undo", { token: notice(to).text.match(/\/undo#(\S+)/)![1]! }, { device: "elsewhere" });
  const account = () => {
    const db = openDb(join(h.dir, "data", "login.db"), () => h.at.now);
    const found = accounts.get(db, s.user)!;
    db.close();
    return found;
  };
  /** A passkey added now, and a fresh sign-in with it. */
  const key = passkeyDevice();
  const addPasskey = async (token = s.access) => {
    const begun = await h.call("/api/account/passkey/options", {}, { token });
    expect((await h.call("/api/account/passkey/add", { credential: key.create(begun.done.options, "https://company.com") }, { token })).done).toEqual({});
  };
  const byPasskey = async () => {
    const begun = await h.call("/api/passkey/options", {});
    return h.call("/api/passkey/verify", { signIn: begun.done.signIn, credential: key.sign(begun.done.options, "https://company.com") });
  };
  return { h, s, as, later, signIn, change, notice, undo, account, addPasskey, byPasskey };
}

describe("a new address", () => {
  test("replaces the old one once proved; the old one is told and can take it back", async () => {
    const w = await rita();
    const { asked, done } = await w.change();
    expect(asked).toMatchObject({ ask: "code", undo: true });
    expect(done.done).toEqual({});
    expect(w.account().email).toBe(NEW);
    expect(w.notice().text).toContain("https://login.company.com/undo#");
    expect((await w.signIn(EMAIL)).no).toBe("wrong");
    expect((await w.undo()).done).toEqual({});
    expect(w.account()).toMatchObject({ email: EMAIL });
    // Everything signed in is out, and the password is gone.
    expect((await w.h.call("/api/account", {}, w.as)).no).toBe("signed_out");
    expect((await w.signIn()).no).toBe("wrong");
    await w.h.login.tick();
    expect(w.h.mails.findLast((m) => m.to === NEW)!.subject).toBe("Your email address was changed back");
    expect((await w.undo()).no).toBe("undo_over");
  });

  test("for seven days nobody else takes the old one, and a code asked for there brings the notice", async () => {
    const w = await rita();
    await w.change();
    expect((await w.h.call("/api/sign-up", { email: EMAIL, password: PASSWORD }, { device: "x" })).no).toBe("taken");
    w.later(minute);
    const sent = w.h.mails.length;
    expect((await w.h.call("/api/sign-in/code", { email: EMAIL }, { device: "x" })).ask).toBe("code");
    await w.h.login.tick();
    expect(w.h.mails.length).toBe(sent + 1);
    expect(w.h.mails.at(-1)!.text).toContain("/undo#");
    expect(w.h.mails.at(-1)!.text).not.toContain("Code:");
    w.later(7 * day);
    expect((await w.undo()).no).toBe("undo_over");
    expect((await w.h.call("/api/sign-up", { email: EMAIL, password: PASSWORD }, { device: "x" })).done).toBeDefined();
  });

  test("of two accounts taking one address at once, one wins", async () => {
    const w = await rita();
    const other = await w.h.call("/api/sign-up", { email: "sam@company.com", password: PASSWORD }, { device: "sam" });
    const sam = { token: other.done.session.access as string, device: "sam" };
    expect((await w.h.call("/api/account/email", { email: NEW }, w.as)).ask).toBe("code");
    await w.h.login.tick();
    const first = w.h.code(NEW);
    expect((await w.h.call("/api/account/email", { email: NEW }, sam)).ask).toBe("code");
    await w.h.login.tick();
    const second = w.h.code(NEW);
    expect((await w.h.call("/api/account/email/code", { code: second }, sam)).done).toEqual({});
    expect((await w.h.call("/api/account/email/code", { code: first }, w.as)).no).toBeDefined();
    expect(w.account().email).toBe(EMAIL);
    expect((await w.h.call("/api/account/email", { email: NEW }, w.as)).no).toBe("taken");
  });

  test("a confirmation code does not change the address, nor the other way round", async () => {
    const w = await rita(false);
    const confirm = w.h.code(EMAIL);
    await w.change().catch(() => undefined);
    expect(w.account().email).toBe(NEW);
    // The confirmation of the old address is over with the change.
    expect((await w.h.call("/api/account/confirm/code", { code: confirm }, w.as)).done).toBeUndefined();
  });

  test("no undo where nobody had confirmed the old address", async () => {
    const w = await rita(false);
    const { asked } = await w.change();
    expect(asked.undo).toBe(false);
    expect(w.notice().text).not.toContain("/undo#");
    w.later(minute);
    expect((await w.h.call("/api/sign-up", { email: EMAIL, password: PASSWORD }, { device: "x" })).done).toBeDefined();
  });

  test("a passkey added just before goes with the undo; a week-old one stays and leaves no undo when it made the change", async () => {
    const young = await rita();
    await young.addPasskey();
    young.later(minute);
    await young.change();
    expect((await young.undo()).done).toEqual({});
    expect((await young.byPasskey()).no).toBe("wrong");

    const old = await rita();
    await old.addPasskey();
    old.later(8 * day);
    const inNow = await old.byPasskey();
    const { asked } = await old.change(NEW, inNow.done.session.access);
    expect(asked.undo).toBe(false);
    expect(old.notice().text).not.toContain("/undo#");

    // The same old passkey, the change made with the password: there is an undo and the passkey stays.
    const kept = await rita();
    await kept.addPasskey();
    kept.later(8 * day);
    const again = await kept.signIn();
    expect((await kept.change(NEW, again.done.session.access)).asked.undo).toBe(true);
    expect((await kept.undo()).done).toEqual({});
    expect((await kept.byPasskey()).done).toBeDefined();
  });

  test("an old app on top of the password leaves no undo; a code from it alone leaves one", async () => {
    for (const alone of [false, true]) {
      const w = await rita();
      const secret = (await w.h.call("/api/account/authenticator/start", {}, w.as)).done.secret as string;
      const code = (back = 0) => totp(secret, stepOf(w.h.at.now) - back);
      expect((await w.h.call("/api/account/authenticator/confirm", { code: code(1) }, w.as)).done).toEqual({});
      await w.h.call("/api/account/authenticator/second-step", { on: true }, w.as);
      w.later(8 * day);
      let inNow;
      if (alone) inNow = await w.h.call("/api/authenticator/sign-in", { email: EMAIL, code: code() });
      else {
        const asked = await w.signIn();
        inNow = await w.h.call("/api/sign-in/second-step", { signIn: asked.signIn, code: code() });
      }
      expect((await w.change(NEW, inNow.done.session.access)).asked.undo).toBe(alone);
    }
  });

  test("after two changes the first address can still undo both", async () => {
    const w = await rita();
    await w.change();
    w.later(minute);
    await w.change("third@new.example");
    expect((await w.undo(EMAIL)).done).toEqual({});
    expect(w.account().email).toBe(EMAIL);
    // The undo of the later change went with it.
    expect((await w.undo(NEW)).no).toBe("undo_over");
  });

  test("an undo reopens an account closed since", async () => {
    const w = await rita();
    await w.change();
    expect((await w.h.call("/api/account/close", {}, w.as)).done).toBeDefined();
    expect((await w.undo()).done).toEqual({});
    expect(w.account()).toMatchObject({ email: EMAIL, closedAt: null, deleteAt: null });
  });

  test("the link proves it in the app that asked", async () => {
    const w = await rita();
    await w.h.call("/api/account/email", { email: NEW }, w.as);
    await w.h.login.tick();
    const token = w.h.mails.findLast((m) => m.to === NEW)!.text.match(/#(\S+)/)![1]!;
    expect((await w.h.call("/api/link", { token }, { device: "x" })).ask).toBe("show_code");
    expect((await w.h.call("/api/link", { token }, w.as)).done).toEqual({});
    expect(w.account().email).toBe(NEW);
  });
});

describe("Secure my account", () => {
  test("ends the others and the password, keeps this one and the passkeys", async () => {
    const w = await rita();
    await w.addPasskey();
    const other = await w.signIn(EMAIL, PASSWORD, "other");
    const done = await w.h.call("/api/account/secure", {}, w.as);
    expect(done.done.account).toMatchObject({ password: false, passkeys: [{}] });
    expect(done.done.account.devices.length).toBe(1);
    expect((await w.h.call("/api/account", {}, { token: other.done.session.access })).no).toBe("signed_out");
    expect((await w.h.call("/api/account", {}, w.as)).done).toBeDefined();
    await w.h.login.tick();
    expect(w.h.mails.at(-1)!.subject).toBe("Your ways to sign in changed");
  });
});

describe("\"Secure my account\" does what the screen said (R-ACC-4)", () => {
  test("a confirmation between the screen and the press, or during the fresh proof, changes nothing", async () => {
    const h = await host();
    closing.push(async () => { await h.login.stop(); h.remove(); });
    const made = await h.call("/api/sign-up", { email: EMAIL, password: PASSWORD });
    const as = { token: made.done!.session.access as string };
    await h.login.tick();
    const code = h.code(EMAIL);
    const other = await h.call("/api/sign-in/password", { email: EMAIL, password: PASSWORD }, { device: "other" });
    expect((await h.call("/api/account/confirm/code", { code }, as)).done).toEqual({});
    const stale = await h.call("/api/account/secure", { password: "stays" }, as);
    expect(stale).toMatchObject({ no: "refused", field: "password" });
    expect((await h.call("/api/account", {}, as)).done!.account).toMatchObject({ password: true });
    expect((await h.call("/api/account", {}, { token: other.done!.session.access })).done).toBeDefined();
    expect((await h.call("/api/account/secure", { password: "goes" }, as)).done!.account).toMatchObject({ password: false });
  });

  test("an unconfirmed account told the password goes is not left with one; an older app says nothing and is served", async () => {
    const h = await host();
    closing.push(async () => { await h.login.stop(); h.remove(); });
    const made = await h.call("/api/sign-up", { email: EMAIL, password: PASSWORD });
    const as = { token: made.done!.session.access as string };
    expect(await h.call("/api/account/secure", { password: "goes" }, as)).toMatchObject({ no: "refused", field: "password" });
    expect((await h.call("/api/account/secure", { password: "stays" }, as)).done!.account).toMatchObject({ password: true });
    expect((await h.call("/api/account/secure", {}, as)).done!.account).toMatchObject({ password: true });
  });
});

describe("closing", () => {
  test("mails the day; taken back on day six, gone on day seven, and the address then makes a new account", async () => {
    const w = await rita();
    const closed = await w.h.call("/api/account/close", {}, w.as);
    expect(closed.done.deleteAt).toBe(w.h.at.now + 7 * day);
    await w.h.login.tick();
    expect(w.h.mails.at(-1)!.text).toContain("8 January 2026");
    expect((await w.h.call("/api/account", {}, w.as)).no).toBe("signed_out");
    w.later(6 * day);
    const asked = await w.signIn();
    expect(asked.ask).toBe("keep");
    // "Leave it closed" signs nobody in and changes nothing.
    expect((await w.h.call("/api/sign-in/keep", { signIn: asked.signIn, keep: false })).done).toEqual({});
    expect((await w.h.call("/api/sign-in/keep", { signIn: asked.signIn, keep: true })).no).toBe("link_over");
    const again = await w.signIn();
    expect((await w.h.call("/api/sign-in/keep", { signIn: again.signIn, keep: true })).done.session.user).toBe(w.s.user);

    const token = (await w.signIn()).done.session.access as string;
    await w.h.call("/api/account/close", {}, { token });
    w.later(7 * day);
    await w.h.login.tick();
    expect(w.account()).toMatchObject({ email: null, deletedAt: w.h.at.now });
    const next = await w.h.call("/api/sign-up", { email: EMAIL, password: PASSWORD });
    expect(next.done.session.user).not.toBe(w.s.user);
  });

  test("on the day itself nothing opens it, also before the chore has run", async () => {
    const w = await rita();
    await w.h.call("/api/account/close", {}, w.as);
    w.later(7 * day);
    expect((await w.signIn()).no).toBe("deleted");
  });
});

test("a restore leaves no undo, and the address it held is free", async () => {
  const w = await rita();
  await w.change();
  const store = folderBackups(join(w.h.dir, "away")), folder = join(w.h.dir, "data");
  const db = openDb(join(folder, "login.db"), () => w.h.at.now);
  await backup(db, folder, store, 0);
  db.close();
  await w.h.login.stop();
  await restore({ folder, store, lists: [], blocked: [], apply: true, now: () => w.h.at.now });
  const after = await host({ dir: w.h.dir, at: w.h.at });
  closing.push(async () => after.login.stop());
  const token = w.notice().text.match(/\/undo#(\S+)/)![1]!;
  expect((await after.call("/api/undo", { token })).no).toBe("undo_over");
  expect((await after.call("/api/sign-up", { email: EMAIL, password: PASSWORD }, { device: "x" })).done).toBeDefined();
});

// --- the web kit's pages -----------------------------------------------------

describe("the pages", () => {
  const form = (text: string) => ({ as: text.match(/name="as" value="([^"]+)"/)![1]! });

  test("change the address with the code, then undo it on the login's page", async () => {
    const w = await world(), b = browser(w.sites);
    await w.confirmed(b);
    const page = await b.send(`${HOST}/account/email`);
    expect(page.text).toContain("Back to account");
    const sent = await b.post(`${HOST}/account/email`, { ...form(page.text), email: NEW }, `${HOST}/account/email`);
    expect(sent.to).toBe("/check-mail");
    const check = await b.send(`${HOST}/check-mail`);
    expect(check.text).toContain("Your address stays rita@company.com");
    expect(check.text).toContain("good for 7 days");
    const done = await b.post(`${HOST}/account/email/code`, { code: (await w.mail(NEW)).code }, `${HOST}/check-mail`);
    expect(done.to).toBe("/account/profile");
    expect((await b.send(`${HOST}/account`)).text).toContain(NEW);

    await w.login.tick();
    const link = w.mails.findLast((m) => m.to === EMAIL)!.text.match(/(https:\/\/\S+\/undo#\S+)/)![1]!;
    expect(link).toStartWith(`${LOGIN}/undo#`);
    const [address, token] = link.split("#") as [string, string];
    const other = browser(w.sites);
    expect((await other.send(address)).text).toContain("Undo this change?");
    const undone = await other.send(address, { form: { token } });
    expect(undone.text).toContain("Change undone");
    expect(undone.text).toContain(`href="${HOST}/sign-in?way=link"`);
    expect((await other.send(address, { form: { token } })).text).toContain("This link no longer works.");
    expect((await other.send(address, { form: { token }, origin: "https://evil.example" })).status).toBe(403);
  });

  test("the mailed link to a new address changes it in the browser that asked", async () => {
    const w = await world(), b = browser(w.sites);
    await w.confirmed(b);
    const page = await b.send(`${HOST}/account/email`);
    await b.post(`${HOST}/account/email`, { ...form(page.text), email: NEW }, `${HOST}/account/email`);
    expect(await openLink(b, (await w.mail(NEW)).link)).toEqual({ next: "/account/profile" });
    expect((await b.send(`${HOST}/account`)).text).toContain("Your email is changed.");
  });

  test("secure, close, and keep it", async () => {
    const w = await world(), b = browser(w.sites);
    await w.confirmed(b);
    const secure = await b.send(`${HOST}/account/secure`);
    expect((await b.post(`${HOST}/account/secure`, form(secure.text), `${HOST}/account/secure`)).to).toBe("/account/ways");
    expect((await b.send(`${HOST}/account`)).text).toContain("Everything else is signed out.");
    expect((await b.send(`${HOST}/account/ways`)).text).toContain("Set password");

    const ask = await b.send(`${HOST}/account/close`);
    expect(ask.text).toContain("deleted after 7 days");
    const closed = await b.post(`${HOST}/account/close`, form(ask.text), `${HOST}/account/close`);
    expect(closed.text).toContain("Your account is closed");
    expect(closed.text).toContain("8 January 2026");
    expect((await b.send(`${HOST}/account`)).to).toBe("/sign-in?next=%2Faccount");
    expect((await b.send(`${HOST}/account/close`)).to).toBe("/sign-in?next=%2Faccount%2Fclose");

    await b.post(`${HOST}/sign-in`, { way: "link", email: EMAIL });
    const asked = await b.post(`${HOST}/code`, { code: (await w.mail()).code }, `${HOST}/check-mail`);
    expect(asked.to).toBe("/keep");
    expect((await b.send(`${HOST}/keep`)).text).toContain("Keep your account?");
    const kept = await b.post(`${HOST}/keep`, { keep: "yes" });
    expect(kept.to).toBe("/");
    expect((await b.send(`${HOST}/account`)).status).toBe(200);
  });

  test("the same on a web app's own server", async () => {
    const w = await world(), b = browser(w.sites);
    await w.confirmed(b, PHOTOS);
    const page = await b.send(`${PHOTOS}/account/email`);
    await b.post(`${PHOTOS}/account/email`, { ...form(page.text), email: NEW }, `${PHOTOS}/account/email`);
    const done = await b.post(`${PHOTOS}/account/email/code`, { code: (await w.mail(NEW)).code }, `${PHOTOS}/check-mail`);
    expect(done.to).toBe("/account/profile");
    expect((await b.send(`${PHOTOS}/account`)).text).toContain(NEW);
    const secure = await b.send(`${PHOTOS}/account/secure`);
    expect((await b.post(`${PHOTOS}/account/secure`, form(secure.text), `${PHOTOS}/account/secure`)).to).toBe("/account/ways");
    const ask = await b.send(`${PHOTOS}/account/close`);
    const closed = await b.post(`${PHOTOS}/account/close`, form(ask.text), `${PHOTOS}/account/close`);
    expect(closed.text).toContain("Your account is closed");
    expect((await b.send(`${PHOTOS}/account`)).to).toBe("/sign-in?next=%2Faccount");
  });
});

describe("review of phase 4", () => {
  // As a browser posts it: the page's hidden fields.
  const form = (text: string) => {
    const promised = text.match(/name="promised" value="([^"]+)"/)?.[1];
    return { as: text.match(/name="as" value="([^"]+)"/)![1]!, ...(promised ? { promised } : {}) };
  };
  test("Secure my account ends the other web app of the same browser too (R-SES-1, R-ACC-4)", async () => {
    const w = await world(), b = browser(w.sites);
    await w.confirmed(b);
    await b.visit(`${PHOTOS}/account`);
    expect(w.photos.who(w.request(PHOTOS, b)).signedOut).toBeFalsy();
    const secure = await b.send(`${HOST}/account/secure`);
    expect(secure.text).toContain("your other apps in this browser too");
    await b.post(`${HOST}/account/secure`, form(secure.text), `${HOST}/account/secure`);
    w.clock.wait(31_000);
    await w.photos.tick();
    const held = w.request(PHOTOS, b);
    expect(w.photos.who(held).signedOut).toBe(true);
    expect(w.login.who(w.request(HOST, b)).signedOut).toBeFalsy();
  });

  test("an unconfirmed account is told its password still works, and can replace it there (R-ACC-4)", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b);
    const before = await b.send(`${HOST}/account/secure`);
    expect(before.text).toContain("Your password keeps working until you set a new one");
    expect(before.text).not.toContain("switched off");
    const secured = await b.post(`${HOST}/account/secure`, form(before.text), `${HOST}/account/secure`);
    const after = await b.visit(new URL(secured.to!, HOST).href);
    expect(after.text).toContain("Your old password still works until you replace it.");
    // What the form on that page posts, to the address it names.
    expect(after.text).toContain('action="/account/password"');
    const changed = await b.post(`${HOST}/account/password`, { ...form(after.text), password: "a harbour full of small boats" }, `${HOST}/account`);
    expect(changed.to).toBe("/account/ways");
    // Back and reload: what was said once, and is no longer true, is not said again.
    const again = await b.visit(new URL(secured.to!, HOST).href);
    expect(again.url).toBe(`${HOST}/account`);
    expect(again.text).not.toContain("Your old password still works");
    const other = browser(w.sites);
    expect((await other.post(`${HOST}/sign-in`, { way: "password", email: EMAIL, password: PASSWORD })).text).toContain("Wrong");
  });

  test("a page that said the password stays does nothing once the address is confirmed (R-ACC-4)", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b);
    const before = await b.send(`${HOST}/account/secure`);
    expect(before.text).toContain("Your password keeps working until you set a new one");
    await openLink(b, (await w.mail()).link);
    const stale = await b.post(`${HOST}/account/secure`, form(before.text), `${HOST}/account/secure`);
    // Shown again where it was pressed, saying why, with what a press does now.
    const now = stale;
    expect(now.text).toContain("nothing was done");
    expect(now.text).toContain("Your password is switched off.");
    const other = browser(w.sites);
    expect((await other.post(`${HOST}/sign-in`, { way: "password", email: EMAIL, password: PASSWORD })).text).not.toContain("Wrong");
    await b.post(`${HOST}/account/secure`, form(now.text), `${HOST}/account/secure`);
    expect((await browser(w.sites).post(`${HOST}/sign-in`, { way: "password", email: EMAIL, password: PASSWORD })).text).toContain("Wrong");
  });

  test("an unconfirmed user who secures the account and goes back stays signed in to the other apps (R-WEB-1)", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b);
    const before = await b.send(`${HOST}/account/secure`);
    const secured = await b.post(`${HOST}/account/secure`, form(before.text), `${HOST}/account/secure`);
    await b.visit(new URL(secured.to!, HOST).href);
    await b.visit(`${PHOTOS}/sign-in`);
    expect((w.photos.who(w.request(PHOTOS, b)) as { emailUnconfirmed?: string }).emailUnconfirmed).toBe(EMAIL);
  });

  for (const [where, site, drops] of [["a further domain", SHOP, false], ["a browser that drops a page's cookie", HOST, true]] as const)
    test(`what was done is still said after the sign-in's round trip, on ${where}`, async () => {
      const w = await world({ home: "/", more: true }), b = browser(w.sites, { drops });
      await w.confirmed(b, site);
      await b.visit(`${site}/account`);
      /** Posts the form and follows the page to where it stays. */
      const act = async (path: string, fields: Record<string, string>, from: string) =>
        b.visit(new URL((await b.post(`${site}${path}`, { ...form((await b.send(`${site}${from}`)).text), ...fields }, `${site}${from}`)).to!, site).href);
      const secured = await act("/account/secure", {}, "/account/secure");
      expect(secured.url).toBe(`${site}/account/ways`);
      expect(secured.text).toContain("Everything else is signed out.");
      expect((await act("/account/password", { password: "a harbour full of small boats" }, "/account")).text).toContain("Password saved.");
    });

  test("a deleted account leaves no session row behind (R-ACC-6)", async () => {
    const w = await rita();
    await w.h.call("/api/account/close", {}, w.as);
    const rows = () => {
      const db = openDb(join(w.h.dir, "data", "login.db"), () => w.h.at.now);
      const found = db.get<{ n: number }>("SELECT COUNT(*) n FROM sessions WHERE account_id = ?", w.s.user)!.n;
      db.close();
      return found;
    };
    expect(rows()).toBeGreaterThan(0);
    w.later(8 * day);
    await w.h.login.tick();
    expect(rows()).toBe(0);
  });

  test("the tab that asked for a new address finishes when another tab confirmed it (R-MAIL-2)", async () => {
    const w = await world(), b = browser(w.sites);
    await w.confirmed(b);
    const page = await b.send(`${HOST}/account/email`);
    await b.post(`${HOST}/account/email`, { ...form(page.text), email: NEW }, `${HOST}/account/email`);
    expect((await b.send(`${HOST}/waiting?for=address`)).text).toBe("wait");
    await openLink(b, (await w.mail(NEW)).link);
    expect((await b.send(`${HOST}/waiting?for=address`)).text).toBe("done");
  });

  test("an account come back to by passkey is not named blank (R-ACC-6)", () => {
    expect(view.keepAccount({ company: "Company" }, { token: "t", email: "" })).toContain("This account is closed and will be deleted.");
  });
});
