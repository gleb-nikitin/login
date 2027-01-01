// The web kit's pages, driven as a browser drives them: in the host, on a second server and in an app of the user's computer.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import * as authenticator from "../authenticator";
import { command } from "../command";
import { rememberSource } from "../web";
import { openStore } from "../web/store";
import { day, hour, minute } from "./support";
import { closesAfterEach, browser, closing, FILES, HOST, LOGIN, openLink, PASSWORD, PHOTOS, world } from "./web-support";

closesAfterEach();

describe("in the host", () => {
  test("sign up is in at once; the mailed code confirms the address (R-NEW-1)", async () => {
    const w = await world(), b = browser(w.sites);
    const made = await w.signUp(b);
    expect(made.to).toBe("/check-mail");
    expect(w.login.who(w.request(HOST, b))).toMatchObject({ emailUnconfirmed: "rita@company.com" });
    const { code } = await w.mail();
    const wrong = await b.post(`${HOST}/account/confirm/code`, { code: "1" }, `${HOST}/check-mail`);
    expect(wrong.text).toContain("That code isn’t right.");
    const right = await b.post(`${HOST}/account/confirm/code`, { code: `${code.slice(0, 4)} ${code.slice(4)}` }, `${HOST}/check-mail`);
    expect(right.to).toBe("/account/profile");
    expect(w.login.who(w.request(HOST, b))).toMatchObject({ email: "rita@company.com" });
  });

  test("a weak password is warned about and accepted with Continue anyway (R-IN-4)", async () => {
    const w = await world(), b = browser(w.sites);
    const form = { way: "password", email: "rita@company.com", password: "password123" };
    const warned = await b.post(`${HOST}/sign-up`, form);
    expect(warned.status).toBe(200);
    expect(warned.text).toContain("Easy to guess.");
    expect(warned.text).toContain("If you continue, a new device will also need a code by email.");
    expect(warned.text).toContain("Continue anyway");
    const accept = warned.text.match(/name="accept" value="([^"]+)"/)![1]!;
    expect((await b.post(`${HOST}/sign-up`, { ...form, accept })).to).toBe("/check-mail");
  });

  test("a field that is left on the sign-up form is answered before any submit, and the sign-in there keeps what was typed (R-IN-4)", async () => {
    const w = await world(), b = browser(w.sites);
    await b.post(`${HOST}/sign-up`, { way: "password", email: "rita@company.com", password: PASSWORD });
    const c = browser(w.sites);
    const ask = async (field: Record<string, string>) => JSON.parse((await c.post(`${HOST}/sign-up/check`, field, `${HOST}/sign-up`)).text);
    expect(await ask({ email: "rita@company.com" })).toEqual({ say: "This email has an account.", signIn: true });
    expect(await ask({ email: "new@company.com" })).toEqual({});
    expect(await ask({ password: "ltybcrj1992" })).toEqual({ say: "Easy to guess." });
    expect(await ask({ password: "quiet river by the old mill" })).toEqual({});
    // Too long is said on leaving the field, as the press would say it.
    expect(await ask({ password: "x".repeat(257) })).toEqual({ say: "Use 256 characters or fewer.", signIn: false });
    expect(await ask({ email: `${"a".repeat(250)}@company.com` })).toEqual({ say: "That address is too long.", signIn: false });
    expect((await c.post(`${HOST}/sign-up/check`, { email: "a@company.com" }, `${HOST}/sign-up`, { origin: "https://elsewhere.example" })).status).toBe(403);
    const refused = await c.post(`${HOST}/sign-up`, { way: "password", email: "rita@company.com", password: PASSWORD });
    expect(refused.text).toContain(`value="${PASSWORD}"`);
    expect(refused.text).toMatch(/This email has an account\. <button[^>]*name="carry"[^>]*formaction="\/sign-in"/);
    const carried = await c.post(`${HOST}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD, carry: "1" });
    expect(carried.status).toBe(200);
    // The page says it was handed what was typed: its script keeps neither field when it is left.
    expect(carried.text).toContain("data-carried");
    // The same form sent once more, as "Back" does after a sign-out: nothing typed comes back and nothing is tried.
    const once = refused.text.match(/name="once" value="([^"]+)"/)![1]!;
    const send = () => c.post(`${HOST}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD, carry: "1", once }, `${HOST}/sign-up`);
    expect((await send()).text).toContain(`value="${PASSWORD}"`);
    const resent = await send();
    expect(resent.status).toBe(200);
    expect(resent.text).not.toContain(PASSWORD);
    expect(resent.text).not.toContain("rita@company.com");
    expect(carried.text).toContain(`value="rita@company.com"`);
    expect(carried.text).toContain(`value="${PASSWORD}"`);
    expect(carried.text).toContain(`action="/sign-in"`);
  });

  test("the Sign in / Sign up switch takes what was typed to the other side, and tries nothing (R-IN-4)", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(browser(w.sites));
    for (const side of ["/sign-up", "/sign-in"]) {
      const there = await b.post(`${HOST}${side}`, { way: "password", email: "rita@company.com", password: PASSWORD, carry: "1" });
      expect(there.status).toBe(200);
      expect(there.text).toContain(`value="rita@company.com"`);
      expect(there.text).toContain(`value="${PASSWORD}"`);
      // Its script asks about what this side has not judged, and keeps neither field when the page is left.
      expect(there.text).toMatch(/<form[^>]*data-carried data-from/);
      // Nothing was tried: the address is taken, and nothing says so yet.
      expect(there.text).not.toContain("This email has an account.");
    }
  });

  test("a form from another origin, without one, or without its token is refused (R-SEC-3)", async () => {
    const w = await world(), b = browser(w.sites);
    const form = { way: "password", email: "rita@company.com", password: PASSWORD };
    for (const origin of [null, "https://evil.company.com", PHOTOS])
      expect((await b.post(`${HOST}/sign-up`, form, undefined, { origin })).status).toBe(403);
    await b.send(`${HOST}/sign-up`);
    expect((await b.send(`${HOST}/sign-up`, { form: { ...form, form: "made-up" } })).status).toBe(403);
    expect(w.mails).toHaveLength(0);
    const page = await b.send(`${HOST}/sign-up`);
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  test("next leads only to a page of this app, and somebody signed in goes straight there (R-WEB-4)", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b);
    for (const next of ["https://evil.example", "//evil.example", "/\\evil.example"])
      expect((await b.send(`${HOST}/sign-in?next=${encodeURIComponent(next)}`)).to).toBe("/");
    expect((await b.send(`${HOST}/sign-up?next=%2Fnotes%2F7`)).to).toBe("/notes/7");
    await b.post(`${HOST}/sign-out`, { as: (w.login.who(w.request(HOST, b)) as { user: string }).user }, `${HOST}/account`);
    expect(w.login.who(w.request(HOST, b))).toEqual({ signedOut: true });
    await b.send(`${HOST}/sign-in?next=%2Fnotes%2F7`);
    const back = await b.post(`${HOST}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD }, `${HOST}/sign-in?next=%2Fnotes%2F7`);
    expect(back.to).toBe("/notes/7");
  });

  test("tags of the address travel with a sign-up, and nothing is stored for them before the submit (R-SRC-1)", async () => {
    const w = await world(), b = browser(w.sites);
    const page = await b.send(`${HOST}/sign-up?utm_source=ad1`, { referer: "https://news.example/article" });
    expect(page.text).toContain('name="utm_source" value="ad1"');
    expect(page.text).toContain('name="referrer" value="https://news.example"');
    expect([...b.jar(HOST).keys()].filter((k) => k !== "__Host-login-form" && k !== "__Host-login-device")).toEqual([]);
  });

  test("an account keeps the tags it came with, by password and by mailed code; a later sign-in changes nothing (R-SRC-1)", async () => {
    const w = await world(), b = browser(w.sites), c = browser(w.sites);
    await b.post(`${HOST}/sign-up`, { way: "password", email: "rita@company.com", password: PASSWORD, utm_source: "ad1" }, `${HOST}/sign-up?utm_source=ad1`);
    await c.post(`${HOST}/sign-up`, { way: "link", email: "tom@company.com", utm_source: "ad2" }, `${HOST}/sign-up?utm_source=ad2`);
    const { code } = await w.mail("tom@company.com");
    await c.post(`${HOST}/code`, { code }, `${HOST}/check-mail`);
    await browser(w.sites).post(`${HOST}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD, utm_source: "ad9" });
    expect(w.tags()).toMatchObject([{ email: "rita@company.com", utm_source: "ad1" }, { email: "tom@company.com", utm_source: "ad2" }]);
  });

  test("a project can keep a landing page's tags for a later sign-up, the first visit's (R-SRC-1)", () => {
    const cookie = rememberSource(new Request(`${HOST}/?utm_source=ad1`, { headers: { referer: "https://news.example/x" } }))!;
    expect(cookie).toStartWith("__Host-login-source=");
    expect(JSON.parse(Buffer.from(cookie.split("=")[1]!.split(";")[0]!, "base64url").toString())).toEqual({ utm_source: "ad1", referrer: "https://news.example" });
    expect(rememberSource(new Request(`${HOST}/?utm_source=ad2`, { headers: { cookie: cookie.split(";")[0]! } }))).toBeNull();
    expect(rememberSource(new Request(`${HOST}/`))).toBeNull();
  });

  test("a mailed link signs in by itself in the browser that asked, and shows only the code elsewhere (R-MAIL-2)", async () => {
    const w = await world(), asked = browser(w.sites), other = browser(w.sites);
    await w.confirmed(asked);
    await asked.post(`${HOST}/sign-out`, { as: (w.login.who(w.request(HOST, asked)) as { user: string }).user }, `${HOST}/account`);
    expect((await asked.post(`${HOST}/sign-in`, { way: "link", email: "rita@company.com" })).to).toBe("/check-mail");
    const { link, code } = await w.mail();
    expect(link.startsWith(`${HOST}/mail-link#`)).toBe(true);
    const opened = await other.send(link.split("#")[0]!);
    expect(opened.headers.get("referrer-policy")).toBe("no-referrer");
    expect((await openLink(other, link)).panel).toContain(code.slice(0, 4));
    expect(w.login.who(w.request(HOST, other))).toEqual({ signedOut: true });
    expect((await asked.send(`${HOST}/waiting?for=step`)).text).toBe("wait");
    expect((await openLink(asked, link)).next).toBe("/");
    expect((await asked.send(`${HOST}/waiting?for=step`)).text).toBe("done");
    expect((await openLink(other, link)).panel).toContain("This code no longer works.");
  });

  test("an account nobody confirmed asks the mailbox's owner whose it is (R-NEW-3)", async () => {
    const w = await world(), stranger = browser(w.sites), owner = browser(w.sites);
    await w.signUp(stranger);
    await owner.post(`${HOST}/sign-in`, { way: "link", email: "rita@company.com" });
    const { code } = await w.mail();
    expect((await owner.post(`${HOST}/code`, { code }, `${HOST}/check-mail`)).to).toBe("/whose");
    expect((await owner.post(`${HOST}/whose`, { mine: "yes" })).to).toBe("/earlier");
    expect((await owner.post(`${HOST}/earlier`, { password: PASSWORD })).to).toBe("/");
    expect(w.login.who(w.request(HOST, stranger))).toHaveProperty("user");
  });

  test("a forgotten password: the old one and every old session end (R-SES-3)", async () => {
    const w = await world(), old = browser(w.sites), b = browser(w.sites);
    await w.confirmed(old);
    await b.post(`${HOST}/forgot`, { email: "rita@company.com" });
    const { code } = await w.mail();
    expect((await b.post(`${HOST}/code`, { code }, `${HOST}/check-mail`)).to).toBe("/new-password");
    expect((await b.post(`${HOST}/new-password`, { password: "another long phrase 42" })).to).toBe("/");
    expect(w.login.who(w.request(HOST, old))).toEqual({ signedOut: true });
    const refused = await old.post(`${HOST}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD });
    expect(refused.text).toContain("Wrong email or password.");
  });

  test("an address without an account: the same screen, and it asks before it makes one (R-IN-3)", async () => {
    const w = await world(), b = browser(w.sites);
    await b.post(`${HOST}/sign-in`, { way: "link", email: "new@company.com" });
    const { code } = await w.mail("new@company.com");
    expect((await b.post(`${HOST}/code`, { code }, `${HOST}/check-mail`)).to).toBe("/create");
    expect((await b.post(`${HOST}/create`, {})).to).toBe("/");
    expect(w.login.who(w.request(HOST, b))).toMatchObject({ email: "new@company.com" });
  });

  test("a form acts only for the account it was made for (R-SES-9)", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b);
    const changed = await b.post(`${HOST}/account/name`, { name: "Eve", as: "usr_somebody_else" }, `${HOST}/account`);
    expect(changed.to).toBe("/account");
    expect((await b.send(`${HOST}/account`)).text).toContain("You switched accounts. Reload this page.");
    expect(w.login.who(w.request(HOST, b))).not.toHaveProperty("name");
  });

  test("changing the password late asks for a fresh proof first (R-ACC-1)", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b);
    const user = (w.login.who(w.request(HOST, b)) as { user: string }).user;
    w.clock.wait(11 * minute);
    const change = { password: "another long phrase 42", as: user };
    expect((await b.post(`${HOST}/account/password`, change, `${HOST}/account`)).to).toBe("/prove?next=%2Faccount%2Fways");
    await b.send(`${HOST}/prove`);
    expect((await b.post(`${HOST}/prove`, { password: PASSWORD }, `${HOST}/account`)).to).toBe("/account");
    expect((await b.post(`${HOST}/account/password`, change, `${HOST}/account`)).to).toBe("/account/ways");
    expect(w.login.who(w.request(HOST, b))).toMatchObject({ user });
  });
});

describe("on a second server", () => {
  test("its own session; a change on the host reaches it with the next question (R-APP-3)", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b);
    await b.send(`${PHOTOS}/sign-in`);
    expect((await b.post(`${PHOTOS}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD })).to).toBe("/");
    const there = () => w.photos.who(w.request(PHOTOS, b));
    const user = (w.login.who(w.request(HOST, b)) as { user: string }).user;
    expect(there()).toMatchObject({ user });
    await w.photos.tick();
    w.login.rename(user, "Rita");
    await w.photos.tick();
    expect(there()).toMatchObject({ name: "Rita" });
    await b.post(`${HOST}/sign-out`, { as: user, everywhere: "1" }, `${HOST}/account`);
    expect(there()).toMatchObject({ user });
    await w.photos.tick();
    expect(there()).toEqual({ signedOut: true });
  });

  test("an hour without an answer: nobody is let in and nobody is signed out (R-SES-6)", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b, PHOTOS);
    await w.photos.tick();
    w.cut(true);
    w.clock.wait(59 * minute);
    await w.photos.tick();
    expect(w.photos.who(w.request(PHOTOS, b))).toHaveProperty("user");
    w.clock.wait(2 * minute);
    expect(w.photos.who(w.request(PHOTOS, b))).toMatchObject({ noAnswer: true });
    const page = await b.send(`${PHOTOS}/account`);
    expect(page.status).toBe(503);
    expect(page.text).toContain("Nothing is lost.");
    w.cut(false);
    await w.photos.tick();
    expect(w.photos.who(w.request(PHOTOS, b))).toHaveProperty("user");
  });

  test("a sign-out that does not get through is finished later (R-SES-7)", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b, PHOTOS);
    await w.photos.tick();
    const user = (w.photos.who(w.request(PHOTOS, b)) as { user: string }).user;
    const page = await b.send(`${PHOTOS}/account`);
    const token = page.text.match(/name="form" value="([^"]+)"/)![1]!;
    w.cut(true);
    expect((await b.send(`${PHOTOS}/sign-out`, { form: { form: token, as: user } })).to).toBe("/sign-in");
    expect(w.photos.who(w.request(PHOTOS, b))).toEqual({ signedOut: true });
    expect((await b.send(`${PHOTOS}/sign-in`)).text).toContain("Signed out of this app only.");
    w.cut(false);
    await w.photos.tick();
    const list = await b.post(`${HOST}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD });
    expect(list.to).toBe("/");
    expect((await b.send(`${HOST}/account`)).text).not.toContain("Last used");
  });

  test("the list for a restore holds every user it was told of (R-RST-4)", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b, PHOTOS);
    await w.photos.tick();
    const list = w.photos.restoreList();
    expect(list.app).toBe("photos");
    expect(list.number).toMatch(/^\d+\.\d+$/);
    expect(list.users).toMatchObject([{ email: "rita@company.com", confirmed: false, closed: false, changedHands: null }]);
    // The same list from the command, for a server that is not running.
    const lines: string[] = [];
    await command(["list", w.file, "photos"], (line) => lines.push(line), async () => { throw new Error("needs no settings"); });
    expect(JSON.parse(lines[0]!)).toEqual(list);
  });
});

describe("in an app on the user's computer", () => {
  test("an iPhone app's button on the login's page reads \"Open iPhone\"", async () => {
    const w = await world({ apps: [{ name: "iphone", title: "Company Login", kind: "ios", returns: ["companyapp://mail-link"] }] });
    const call = await w.login.handle(new Request(`${LOGIN}/api/sign-in/code`, {
      method: "POST", body: JSON.stringify({ email: "rita@company.com" }),
      headers: { "content-type": "application/json", "x-version": "1", "x-app": "iphone", "x-forwarded-for": "203.0.113.9" },
    }));
    expect(call!.status).toBe(200);
    await w.login.tick();
    const [address, token] = (await w.mail()).link.split("#") as [string, string];
    const reader = browser(w.sites);
    await reader.send(address);
    const shown = JSON.parse((await reader.send(address, { form: { token } })).text) as { panel: string };
    expect(shown.panel).toContain(`href="companyapp://mail-link#${token}">Open iPhone</a>`);
  });

  test("the same forms, tokens of its own, and the button on the login's page opens the app (R-MAIL-2)", async () => {
    const w = await world(), app = browser(w.sites), mailReader = browser(w.sites);
    await w.signUp(browser(w.sites));
    expect((await app.post(`${FILES}/sign-in`, { way: "link", email: "rita@company.com" })).to).toBe("/check-mail");
    const { link } = await w.mail();
    expect(link.startsWith(`${LOGIN}/mail-link#`)).toBe(true);
    const [address, token] = link.split("#") as [string, string];
    await mailReader.send(address);
    const shown = JSON.parse((await mailReader.send(address, { form: { token } })).text) as { panel: string };
    expect(shown.panel).toContain(`href="${FILES}/mail-link#${token}"`);
    // The button says what people call the app, not its name in the settings.
    expect(shown.panel).toContain(">Open Company Files</a>");
    // Back leads to where the users sign in, not to the operators' page of the login's host.
    expect(shown.panel).toContain(`href="${HOST}/sign-in"`);
    // The new address is not confirmed yet, so the mailbox's owner is asked whose the account is (R-NEW-3).
    expect((await openLink(app, `${FILES}/mail-link#${token}`)).next).toBe("/whose");
    expect((await app.post(`${FILES}/whose`, { mine: "no" })).to).toBe("/new-password");
    expect((await app.post(`${FILES}/new-password`, { skip: "1" })).to).toBe("/");
    expect(w.files.who(w.request(FILES, app))).toMatchObject({ email: "rita@company.com" });
    w.clock.wait(day + hour);
    expect((await app.send(`${FILES}/account/devices`)).text).toContain("Where you’re signed in");
  });
});

/** Signed up and confirmed in the host, then signed in on the second server from the same browser. */
async function inBoth(w: Awaited<ReturnType<typeof world>>) {
  const b = browser(w.sites);
  await w.confirmed(b);
  await b.post(`${PHOTOS}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD });
  await w.photos.tick();
  const who = w.photos.who(w.request(PHOTOS, b)) as { user: string };
  return { b, user: who.user };
}

/** The same account in a second browser: another device. */
async function elsewhere(w: Awaited<ReturnType<typeof world>>, site: string) {
  const c = browser(w.sites);
  await c.post(`${site}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD });
  return c;
}

describe("sign-out that the login has not heard of (R-SES-7)", () => {
  test("ending a device without an answer says that it is still signed in", async () => {
    const w = await world(), { b, user } = await inBoth(w);
    const host = w.login.who(w.request(HOST, b)) as { session: string };
    w.cut(true);
    const answer = await b.post(`${PHOTOS}/account/devices/end`, { as: user, session: host.session }, `${PHOTOS}/sign-in`);
    expect(answer.text).toContain("That device is still signed in.");
    expect(answer.text).not.toContain("Signed out on that device.");
    expect(w.login.who(w.request(HOST, b))).toMatchObject({ user });
  });

  test("everywhere, after an hour offline: said at once as not done, and never sent later", async () => {
    const w = await world(), { b, user } = await inBoth(w), other = await elsewhere(w, HOST);
    w.cut(true);
    w.clock.wait(61 * minute);
    expect(w.photos.who(w.request(PHOTOS, b))).toMatchObject({ noAnswer: true });
    const out = await b.post(`${PHOTOS}/sign-out`, { everywhere: "1" }, `${PHOTOS}/account`);
    expect(out.to).toBe("/sign-in");
    expect((await b.send(`${PHOTOS}/sign-in`)).text).toContain("Other devices are NOT signed out. Sign in and try again.");
    expect(w.photos.who(w.request(PHOTOS, b))).toEqual({ signedOut: true });
    w.cut(false);
    await w.photos.tick();
    expect(w.login.who(w.request(HOST, other))).toMatchObject({ user });
    // This browser's own sign-ins end with the one of this app (R-SES-3).
    expect(w.login.who(w.request(HOST, b))).toEqual({ signedOut: true });
  });

  test("everywhere, interrupted when another device ends this sign-in: nothing is queued and nothing claimed (R-SES-7)", async () => {
    const w = await world(), { b, user } = await inBoth(w), other = await elsewhere(w, HOST);
    const files = browser(w.sites);
    await files.post(`${FILES}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD });
    const there = (w.photos.who(w.request(PHOTOS, b)) as { session: string }).session;
    const token = (await b.send(`${PHOTOS}/account`)).text.match(/name="form" value="([^"]+)"/)![1]!;
    w.cut(true);
    const result = await b.send(`${PHOTOS}/sign-out`, { form: { form: token, as: user, everywhere: "1" } });
    expect((await b.send(`${PHOTOS}${result.to}`)).text).toContain("Other devices are NOT signed out.");
    await other.post(`${HOST}/account/devices/end`, { as: user, session: there }, `${HOST}/account`);
    w.cut(false);
    await w.photos.tick();
    w.clock.wait(7 * minute);
    await w.files.tick();
    expect(w.login.who(w.request(HOST, other))).toMatchObject({ user });
    expect(w.files.who(w.request(FILES, files))).toMatchObject({ user });
    const db = new Database(w.file, { readonly: true });
    expect(db.query("SELECT count(*) AS n FROM sessions WHERE sign_out IS NOT NULL").get()).toEqual({ n: 0 });
    db.close();
  });
});

describe("an app on the user's computer", () => {
  const inFiles = async () => {
    const w = await world(), b = browser(w.sites);
    await w.confirmed(b);
    await b.post(`${FILES}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD });
    expect(w.files.who(w.request(FILES, b))).toMatchObject({ email: "rita@company.com" });
    const user = (w.login.who(w.request(HOST, b)) as { user: string }).user;
    await b.post(`${HOST}/sign-out`, { as: user, everywhere: "1" }, `${HOST}/account`);
    return { w, b };
  };

  test("hears of a sign-out everywhere within its next check", async () => {
    const { w, b } = await inFiles();
    w.clock.wait(6 * minute);
    await w.files.tick();
    expect(w.files.who(w.request(FILES, b))).toEqual({ signedOut: true });
  });

  test("leaves the signed-in page as soon as a call says so, and does not guess while offline", async () => {
    const { w, b } = await inFiles();
    expect((await b.send(`${FILES}/account`)).to).toBe("/sign-in");
    expect(w.files.who(w.request(FILES, b))).toEqual({ signedOut: true });
    const other = await world(), c = browser(other.sites);
    await other.confirmed(c);
    await c.post(`${FILES}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD });
    other.cut(true);
    other.clock.wait(61 * minute);
    await other.files.tick();
    expect(other.files.who(other.request(FILES, c))).toMatchObject({ noAnswer: true });
  });
});

describe("what a second server keeps in step", () => {
  test("the address, unconfirmed and then confirmed (R-APP-3)", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b, PHOTOS);
    expect(w.photos.who(w.request(PHOTOS, b))).toMatchObject({ emailUnconfirmed: "rita@company.com" });
    await w.photos.tick();
    await b.post(`${PHOTOS}/account/confirm/code`, { code: (await w.mail()).code }, `${PHOTOS}/check-mail`);
    await w.photos.tick();
    expect(w.photos.restoreList().users).toMatchObject([{ email: "rita@company.com", confirmed: true }]);
  });

  test("changing the password keeps this browser signed in and ends the others (R-SES-3)", async () => {
    const w = await world(), { b, user } = await inBoth(w);
    const saved = await b.post(`${PHOTOS}/account/password`, { as: user, password: "a brand new long phrase" }, `${PHOTOS}/account`);
    expect(saved.to).toBe("/account/ways");
    await w.photos.tick();
    w.clock.wait(minute);
    await w.photos.tick();
    expect(w.photos.who(w.request(PHOTOS, b))).toMatchObject({ user });
    expect(w.login.who(w.request(HOST, b))).toEqual({ signedOut: true });
  });

  test("after a restore it says so once, and nothing imported before is imported again (R-RST-2, R-IMP-1)", async () => {
    const w = await world(), { b } = await inBoth(w);
    await w.restoreFrom();
    await w.photos.tick();
    expect(w.photos.who(w.request(PHOTOS, b))).toEqual({ signedOut: true });
    expect((await b.send(`${PHOTOS}/sign-in`)).text).toContain("We restored a backup from 00:00");
    expect((await b.send(`${PHOTOS}/sign-in`)).text).not.toContain("We restored a backup");
  });
});

describe("after a sign-up", () => {
  test("the way back says account, leads there and signs nobody out; nothing else does the same", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b);
    const page = await b.send(`${HOST}/check-mail`);
    expect(page.text).toContain('class="button back" href="/account"');
    expect(page.text).not.toContain("Back to sign up");
    expect(page.text).not.toContain(">Continue<");
    expect(w.login.who(w.request(HOST, b))).toMatchObject({ emailUnconfirmed: "rita@company.com" });
  });

  test("an unconfirmed account says what that means; the code field has no length limit (R-NEW-1, R-MAIL-5)", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b);
    const account = (await b.send(`${HOST}/account`)).text;
    expect(account).toContain("Until you do, whoever owns that mailbox can take this account.");
    expect(account).not.toContain("Not confirmed");
    expect((await b.send(`${HOST}/check-mail`)).text).not.toContain("maxlength");
  });

  test("with nothing set, a signed-in user comes to the host's own page and the account screen does not link to itself", async () => {
    const w = await world({}), b = browser(w.sites);
    await w.confirmed(b);
    expect((await b.send(`${HOST}/sign-in`)).to).toBe("/");
    expect((await b.send(`${HOST}/account`)).text).toContain('class="button back" href="/"');
  });
});

describe("what a page claims", () => {
  const AGAIN = "Other devices are NOT signed out. Sign in and try again.";
  /** The token and user id of an account page opened while still signed in. */
  const formOf = async (b: ReturnType<typeof browser>, site: string) => {
    const page = (await b.send(`${site}/account`)).text;
    return { form: page.match(/name="form" value="([^"]+)"/)![1]!, as: page.match(/name="as" value="([^"]+)"/)![1]! };
  };

  for (const [stale, other] of [[HOST, PHOTOS], [PHOTOS, HOST]] as const)
    test(`"Sign out on all devices" from a sign-in already ended claims nothing (${new URL(stale).hostname})`, async () => {
      const w = await world(), b = browser(w.sites);
      await w.confirmed(b);
      const first = await elsewhere(w, stale), second = await elsewhere(w, other);
      await w.photos.tick();
      const held = await formOf(first, stale);
      const line = w[stale === HOST ? "login" : "photos"].who(w.request(stale, first)) as { session: string };
      // Another device ends the first one's line in the device list.
      await second.post(`${other}/account/devices/end`, { as: held.as, session: line.session }, `${other}/account`);
      await first.send(`${stale}/sign-out`, { form: { ...held, everywhere: "1" } });
      expect((await first.send(`${stale}/sign-in`)).text).toContain(AGAIN);
      await w.photos.tick();
      const survivor = other === HOST ? w.login.who(w.request(HOST, second)) : w.photos.who(w.request(PHOTOS, second));
      expect(survivor).toMatchObject({ user: held.as });
    });

  test("the restore notice waits for the sign-in form, past the tab's check and the account page (R-RST-2)", async () => {
    const w = await world(), { b } = await inBoth(w);
    await w.restoreFrom();
    await w.photos.tick();
    for (const site of [HOST, PHOTOS]) {
      expect((await b.send(`${site}/waiting?for=account`)).text).toBe("ended");
      expect((await b.send(`${site}/account`)).to).toStartWith("/sign-in");
      expect((await b.send(`${site}/sign-in`)).text).toContain("We restored a backup from 00:00");
      expect((await b.send(`${site}/sign-in`)).text).not.toContain("We restored a backup");
    }
  });

  test("the account page says so while the login can't be reached, and comes back", async () => {
    const w = await world(), { b } = await inBoth(w);
    w.cut(true);
    const page = await b.send(`${PHOTOS}/account`);
    expect(page.status).toBe(503);
    expect(page.text).toContain("check your sign-in right now");
    expect(page.text).toContain("Try again");
    w.cut(false);
    expect((await b.send(`${PHOTOS}/account`)).status).toBe(200);
  });

  test("a limit says how long in one short line, and what else to do apart from it", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b);
    const c = browser(w.sites);
    let page = "";
    for (let i = 0; i < 6; i++) page = (await c.post(`${HOST}/sign-in`, { way: "password", email: "rita@company.com", password: "not it at all" })).text;
    expect(page).toContain('id="password-note" aria-live="polite">Try again in 15 minutes.</div>');
    expect(page).toContain('<p class="quiet also" role="status">Or get a code by email.</p>');
  });

  test("a view of a form is counted by name, apart from the lookups a submit makes (R-LOG-1)", async () => {
    const w = await world(), b = browser(w.sites);
    for (const path of ["/sign-in", "/sign-up", "/forgot"]) await b.send(`${PHOTOS}${path}`);
    await b.post(`${PHOTOS}/sign-in`, { way: "password", email: "nobody@company.com", password: "not it at all" });
    await w.login.tick();
    const rows = new Database(join(w.dir, "data", "log.db")).query("SELECT name, count(*) n FROM rows WHERE app = 'photos' AND name LIKE '/api/ways%' GROUP BY name ORDER BY name").all();
    expect(rows).toEqual([
      { name: "/api/ways", n: 1 }, { name: "/api/ways forgot", n: 1 }, { name: "/api/ways sign-in", n: 2 }, { name: "/api/ways sign-up", n: 1 },
    ]);
  });

  test("an ended sign-in whose browser never returns leaves no row for good", () => {
    let at = Date.UTC(2026, 0, 1);
    const store = openStore(":memory:", "k".repeat(40), () => at);
    closing.push(async () => store.close());
    store.add("cookie", { session: "ses_1", user: "usr_1", access: "a", refresh: "r", until: at, confirmed: false });
    store.end(store.digest("cookie"));
    store.apply({ number: "0.1", changes: [] }, at + 29 * day);
    expect(store.ended("cookie")).toBeTruthy();
    store.apply({ number: "0.1", changes: [] }, at + 31 * day);
    expect(store.ended("cookie")).toBeNull();
  });
});

// The guide's own routes decide by `who` alone, so `who` keeps R-SEC-3 for them.
describe("a change sent with the cookie from another address of the domain (review F11)", () => {
  test("is from nobody, for the host and for a second server; the app's own page and a plain visit are still the user", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b);
    await b.post(`${PHOTOS}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD });
    for (const [site, who] of [[HOST, (r: Request) => w.login.who(r)], [PHOTOS, (r: Request) => w.photos.who(r)]] as const) {
      const cookie = [...b.jar(site)].map(([k, v]) => `${k}=${v}`).join("; ");
      const ask = (method: string, origin?: string) => who(new Request(`${site}/notes`, { method, headers: { cookie, ...(origin ? { origin } : {}) } }));
      for (const method of ["POST", "PUT", "DELETE"]) {
        expect(ask(method, "https://people.company.com")).toEqual({ signedOut: true });
        expect(ask(method)).toEqual({ signedOut: true });
        expect(ask(method, site)).toMatchObject({ emailUnconfirmed: "rita@company.com" });
      }
      expect(ask("GET")).toMatchObject({ emailUnconfirmed: "rita@company.com" });
    }
  });
});

describe("pages that never end nowhere (review F15, F32)", () => {
  test("a mailed link still signs in after the form was opened again", async () => {
    const w = await world(), b = browser(w.sites);
    await w.confirmed(b);
    const later = browser(w.sites);
    await later.post(`${HOST}/sign-in?next=/notes`, { way: "link", email: "rita@company.com" });
    const { link } = await w.mail();
    await later.send(`${HOST}/sign-in`);
    expect((await openLink(later, link)).next).toBe("/notes");
    expect((await later.send(`${HOST}/account`)).status).toBe(200);
  });
  test("another address asked for from the plain form does not inherit the page", async () => {
    const w = await world(), b = browser(w.sites);
    await w.confirmed(b);
    const later = browser(w.sites);
    await later.post(`${HOST}/sign-in?next=/notes`, { way: "link", email: "max@company.com" });
    await later.post(`${HOST}/sign-in`, { way: "link", email: "rita@company.com" });
    expect((await openLink(later, (await w.mail()).link)).next).toBe("/");
  });

  test("a form's cookie is kept a day longer at every page, and a refused form is a page with a way back", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b, HOST);
    const page = await b.send(`${HOST}/account`);
    expect(page.headers.getSetCookie().some((c) => c.startsWith("__Host-login-form=") && c.includes("Max-Age=86400"))).toBe(true);
    b.jar(HOST).delete("__Host-login-form");
    const refused = await b.send(`${HOST}/sign-out`, { form: { form: "old" } });
    expect(refused.status).toBe(403);
    expect(refused.text).toContain("This page was open too long");
    expect(refused.text).toContain('href="/account"><span aria-hidden="true">‹</span> Back to account');
    expect((await b.send(`${HOST}/account`)).status).toBe(200);
    const script = await b.send(`${HOST}/mail-link`, { form: { form: "old", token: "x" } });
    expect(JSON.parse(script.text).say).toContain("This request was refused.");
  });

  test("a link opened in another browser has a way back", async () => {
    const w = await world(), b = browser(w.sites);
    await w.confirmed(b);
    const asked = browser(w.sites);
    await asked.post(`${HOST}/sign-in`, { way: "link", email: "rita@company.com" });
    const said = await openLink(browser(w.sites), (await w.mail()).link);
    expect(said.panel).toContain("Back to sign in");
  });

  test("the cursor stands in the field that has the error", async () => {
    const w = await world(), b = browser(w.sites);
    const page = (await b.post(`${HOST}/sign-in`, { way: "password", email: "", password: "x" })).text;
    expect(page).toMatch(/id="email"[^>]* autofocus/);
    expect(page).not.toMatch(/id="password"[^>]* autofocus/);
  });

  test("tags are remembered for 30 days (R-SRC-1)", () => {
    expect(rememberSource(new Request(`${HOST}/?utm_source=news`))).toContain(`Max-Age=${30 * 24 * 60 * 60}`);
  });
});

describe("what a page says of a field", () => {
  test("no mail is said to have gone to something that is no address, on any form that sends one", async () => {
    const w = await world(), b = browser(w.sites);
    for (const [path, form] of [["/sign-in", { way: "link" }], ["/sign-up", { way: "link" }], ["/forgot", {}]] as const) {
      const page = await b.post(`${HOST}${path}`, { ...form, email: "not-an-address" });
      expect(page.to).toBeNull();
      expect(page.text).toContain('id="email-note" aria-live="polite">Is this an email address?');
      expect(page.text).not.toContain("Continue anyway");
    }
    expect(w.mails).toHaveLength(0);
  });

  test("a warned password keeps the words of the usual button, for when it is changed", async () => {
    const w = await world(), b = browser(w.sites);
    const warned = await b.post(`${HOST}/sign-up`, { way: "password", email: "rita@company.com", password: "password123" });
    expect(warned.text).toContain('repick" name="accept" value="common_password"><span class="anyway">Continue anyway</span><span class="usual">');
    expect(warned.text).toContain('<span data-for="password">Create account</span>');
  });
});

describe("what a press is answered with", () => {
  const form = (text: string) => ({ as: text.match(/name="as" value="([^"]+)"/)![1]! });
  const signedIn = async () => {
    const w = await world(), b = browser(w.sites);
    await w.confirmed(b);
    const get = async (path: string) => (await b.send(`${HOST}${path}`)).text;
    const press = async (path: string, fields: Record<string, string>, from = "/account/profile") =>
      b.post(`${HOST}${path}`, { ...form(await get(from)), ...fields }, `${HOST}${from}`);
    return { w, b, get, press };
  };

  test("a save is answered on its button, and nowhere else says it", async () => {
    const { get, press } = await signedIn();
    for (const [path, fields, section, words] of [
      ["/account/name", { name: "Rita" }, "/account/profile", "Name saved"],
      ["/account/password", { password: "a harbour full of small boats" }, "/account/ways", "Password saved"],
    ] as const) {
      expect((await press(path, fields, section)).to).toBeDefined();
      const page = await get(section);
      // The page holds what a press does; only the script shows what happened, on a button that takes no press.
      expect(page).toContain(`data-done="${words}">${words.startsWith("Name") ? "Save name" : "Change password"}</button>`);
      expect(page).not.toContain('class="notice" role="status"');
      // Said once: the next look at the page is at rest.
      expect(await get(section)).not.toContain("data-done");
    }
  });

  test("a button never carries a past word over what its press does, such as turning the second step off (R-IN-2)", async () => {
    const { w, get, press } = await signedIn();
    await press("/account/authenticator", { do: "start" }, "/account/ways").then(async (page) => {
      const value = (name: string) => page.text.match(new RegExp(`name="${name}" value="([^"]+)"`))![1]!.replaceAll("&amp;", "&");
      await press("/account/authenticator", { do: "confirm", secret: value("secret"), uri: value("uri"), code: authenticator.totp(value("secret"), authenticator.stepOf(w.clock.now())) }, "/account/ways");
    });
    await press("/account/authenticator", { do: "second-step", on: "1" }, "/account/ways");
    expect(await get("/account/ways")).toContain('data-done="Second step on" data-usual="Turn the second step off">Turn the second step off</button>');
  });

  test("a new address waits in Profile, under the field, with its code and what is wrong with it", async () => {
    const { w, b, get, press } = await signedIn();
    expect((await press("/account/email", { email: "new@company.com" })).to).toBe("/account/profile");
    expect((await b.send(`${HOST}/check-mail`)).to).toBe("/account/profile");
    const waiting = await get("/account/profile");
    for (const part of ["We sent a link and a code to <strong>new@company.com</strong>", 'data-waiting="address"', "Confirm new email", "Send again", ">Save email</button>"]) expect(waiting).toContain(part);
    const wrong = await press("/account/email/code", { code: "1" });
    expect(wrong.text).toContain('id="code-note" aria-live="polite">');
    expect(wrong.text).toContain("Confirm new email");
    expect((await press("/resend", {})).to).toBe("/account/profile");
    const again = await get("/account/profile");
    expect(again).toContain('data-done="Sent" data-usual="Send again">Send again</button>');
    expect(again).toContain("Only the newest mail works.");
    await press("/account/email/code", { code: (await w.mail("new@company.com")).code });
    const saved = await get("/account/profile");
    expect(saved).toContain('value="new@company.com"');
    expect(saved).toContain('data-done="Email saved">Save email</button>');
    expect(saved).not.toContain("Confirm new email");
  });

  test("a bad or doubtful address is said under the field in Profile", async () => {
    const { press } = await signedIn();
    const bad = await press("/account/email", { email: "not-an-address" });
    expect(bad.text).toContain('id="email-note" aria-live="polite">Is this an email address?');
    expect(bad.text).toContain('data-saved="rita@company.com"');
    const typo = await press("/account/email", { email: "rita@gmial.com" });
    expect(typo.text).toContain("Continue anyway");
    expect(typo.text).toContain('value="rita@gmial.com"');
    expect(typo.text).not.toContain("<h1 class=\"heading\">Change email");
  });

  test("Devices: Sign out, a space, then all devices and another account", async () => {
    const { get } = await signedIn();
    const page = await get("/account/devices");
    const at = [">Sign out</button>", 'class="stack apart"', ">Sign out on all devices</button>", ">Use another account</button>"].map((part) => page.indexOf(part));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });
});
