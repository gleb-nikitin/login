// The web kit's pages, driven as a browser drives them: in the host, on a second server and in an app of the user's computer.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeSecretFile, randomToken } from "../db/keys";
import { openDb } from "../db";
import { backup, folderBackups } from "../db/backup";
import { restore } from "../db/restore";
import { createLogin } from "../index";
import type { Letter } from "../mail";
import { command } from "../command";
import { createWebKit, rememberSource } from "../web";
import { openStore } from "../web/store";
import { day, hour, minute } from "./support";

const HOST = "https://app.company.com", LOGIN = "https://login.company.com", PHOTOS = "https://photos.company.com", FILES = "http://127.0.0.1:4703";
const PASSWORD = "lighthouse keeper on duty";

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
});

type Handle = (req: Request) => Promise<Response | null>;

/** A browser: it keeps cookies per host, and sends the page's own origin with a form. */
function browser(sites: Record<string, Handle>) {
  const jars = new Map<string, Map<string, string>>();
  const jar = (origin: string) => jars.get(origin) ?? jars.set(origin, new Map()).get(origin)!;
  async function send(url: string, init: { form?: Record<string, string>; origin?: string | null; referer?: string } = {}) {
    const at = new URL(url), cookies = jar(at.origin);
    const headers: Record<string, string> = { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0" };
    if (cookies.size) headers.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (init.referer) headers.referer = init.referer;
    let body: string | undefined;
    if (init.form) {
      body = new URLSearchParams(init.form).toString();
      headers["content-type"] = "application/x-www-form-urlencoded";
      if (init.origin !== null) headers.origin = init.origin ?? at.origin;
    }
    const response = (await sites[at.origin]!(new Request(url, { method: init.form ? "POST" : "GET", headers, body })))!;
    for (const line of response.headers.getSetCookie()) {
      const [, name, value] = line.match(/^([^=]+)=([^;]*)/)!;
      if (value) cookies.set(name!, value);
      else cookies.delete(name!);
      expect(line).toContain("__Host-");
      expect(line).toContain("Path=/; HttpOnly; Secure; SameSite=Lax");
    }
    return { status: response.status, to: response.headers.get("location"), text: await response.text(), headers: response.headers };
  }
  /** Opens the page, then posts its form with the token it carries. */
  async function post(url: string, form: Record<string, string>, from?: string, more: { origin?: string | null } = {}) {
    const page = await send(from ?? url);
    const token = page.text.match(/name="form" value="([^"]+)"/)?.[1] ?? page.text.match(/data-link="([^"]+)"/)?.[1] ?? jar(new URL(url).origin).get("__Host-login-form") ?? "";
    return send(url, { form: { form: token, ...form }, ...more });
  }
  return { send, post, jar };
}

async function world(options: { home?: string } = { home: "/" }) {
  const dir = mkdtempSync(join(tmpdir(), "login-web-"));
  let at = Date.UTC(2026, 0, 1);
  const clock = { now: () => at, wait: (ms: number) => void (at += ms) };
  makeSecretFile(join(dir, "secret"));
  mkdirSync(join(dir, "away"));
  const key = randomToken();
  const mails: Letter[] = [];
  const make = () => createLogin({
    company: "Company", contact: "help@company.com", domain: "company.com", loginHost: "login.company.com", proxy: "x-forwarded-for",
    folder: join(dir, "data"), secretFile: join(dir, "secret"), backupFolder: join(dir, "away"), backupMinutes: 1e9,
    apps: [
      { name: "notes", kind: "host", address: HOST },
      { name: "photos", kind: "web", address: PHOTOS, key },
      { name: "files", kind: "linux", returns: [`${FILES}/mail-link`] },
    ],
  }, { sendMail: async (letter) => void mails.push(letter) }, { now: clock.now, timer: false, home: options.home });
  let login = await make();
  /** A backup, then later the server is stopped and that backup put back. */
  const restoreFrom = async (between: () => Promise<void> = async () => {}) => {
    const store = folderBackups(join(dir, "away")), folder = join(dir, "data"), db = openDb(join(folder, "login.db"), clock.now);
    await backup(db, folder, store, 0);
    db.close();
    clock.wait(minute);
    await between();
    await login.stop();
    await restore({ folder, store, lists: [], blocked: [], apply: true, now: clock.now });
    login = await make();
  };
  let away = false;
  const network = async (url: string | URL | Request, init?: RequestInit) => {
    if (away) throw new Error("no route");
    return (await login.handle(new Request(url as string, init)))!;
  };
  const photos = await createWebKit(
    { address: LOGIN, app: "photos", key, origin: PHOTOS, company: "Company", file: join(dir, "photos", "web.db"), proxy: "x-forwarded-for", home: "/" },
    { fetch: network as typeof fetch, now: clock.now, timer: false });
  const files = await createWebKit(
    { address: LOGIN, app: "files", origin: FILES, company: "Company", file: ":memory:", proxy: "none", home: "/" },
    { fetch: network as typeof fetch, now: clock.now, timer: false });
  open.push(async () => {
    await files.stop();
    await photos.stop();
    await login.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const sites = {
    [HOST]: (r: Request) => login.handle(r), [LOGIN]: (r: Request) => login.handle(r),
    [PHOTOS]: (r: Request) => photos.handle(r), [FILES]: (r: Request) => files.handle(r),
  };
  const mail = async (to = "rita@company.com") => {
    await login.tick();
    const letter = mails.findLast((m) => m.to === to)!;
    return { code: letter.text.match(/Code: (\d+)\s(\d+)/)!.slice(1).join(""), link: letter.text.match(/(https?:\/\/\S+#\S+)/)![1]! };
  };
  const signUp = async (b: ReturnType<typeof browser>, site = HOST) =>
    b.post(`${site}/sign-up`, { way: "password", email: "rita@company.com", password: PASSWORD });
  /** Signed up, the address confirmed with the mailed code. */
  const confirmed = async (b: ReturnType<typeof browser>, site = HOST) => {
    await signUp(b, site);
    await b.post(`${site}/account/confirm/code`, { code: (await mail()).code }, `${site}/check-mail`);
  };
  const request = (origin: string, b: ReturnType<typeof browser>) =>
    new Request(`${origin}/`, { headers: { cookie: [...b.jar(origin)].map(([k, v]) => `${k}=${v}`).join("; ") } });
  const tags = () => new Database(join(dir, "data", "login.db")).query("SELECT email, utm_source, signup_way FROM accounts ORDER BY email").all();
  return { tags, dir, restoreFrom, file: join(dir, "photos", "web.db"), get login() { return login; }, photos, files, sites, clock, mails, mail, signUp, confirmed, request, cut: (now: boolean) => (away = now) };
}

/** What a mailed link does in a browser: the page opens, then its script hands the token in. */
async function openLink(b: ReturnType<typeof browser>, link: string) {
  const [address, token] = link.split("#") as [string, string];
  const answer = await b.post(address, { token });
  return JSON.parse(answer.text) as { next?: string; panel?: string };
}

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
    expect(right.to).toBe("/account");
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
    expect((await b.post(`${HOST}/account/password`, change, `${HOST}/account`)).to).toBe("/prove");
    await b.send(`${HOST}/prove`);
    expect((await b.post(`${HOST}/prove`, { password: PASSWORD }, `${HOST}/account`)).to).toBe("/account");
    expect((await b.post(`${HOST}/account/password`, change, `${HOST}/account`)).to).toBe("/account");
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
    // The new address is not confirmed yet, so the mailbox's owner is asked whose the account is (R-NEW-3).
    expect((await openLink(app, `${FILES}/mail-link#${token}`)).next).toBe("/whose");
    expect((await app.post(`${FILES}/whose`, { mine: "no" })).to).toBe("/new-password");
    expect((await app.post(`${FILES}/new-password`, { skip: "1" })).to).toBe("/");
    expect(w.files.who(w.request(FILES, app))).toMatchObject({ email: "rita@company.com" });
    w.clock.wait(day + hour);
    expect((await app.send(`${FILES}/account`)).text).toContain("Where you’re signed in");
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
    const w = await world(), { b, user } = await inBoth(w);
    w.cut(true);
    w.clock.wait(61 * minute);
    expect(w.photos.who(w.request(PHOTOS, b))).toMatchObject({ noAnswer: true });
    const out = await b.post(`${PHOTOS}/sign-out`, { everywhere: "1" }, `${PHOTOS}/account`);
    expect(out.to).toBe("/sign-in");
    expect((await b.send(`${PHOTOS}/sign-in`)).text).toContain("Other devices are NOT signed out. Sign in and try again.");
    expect(w.photos.who(w.request(PHOTOS, b))).toEqual({ signedOut: true });
    w.cut(false);
    await w.photos.tick();
    expect(w.login.who(w.request(HOST, b))).toMatchObject({ user });
  });

  test("everywhere, interrupted when another device ends this sign-in: nothing is queued and nothing claimed (R-SES-7)", async () => {
    const w = await world(), { b, user } = await inBoth(w);
    const files = browser(w.sites);
    await files.post(`${FILES}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD });
    const there = (w.photos.who(w.request(PHOTOS, b)) as { session: string }).session;
    const token = (await b.send(`${PHOTOS}/account`)).text.match(/name="form" value="([^"]+)"/)![1]!;
    w.cut(true);
    const result = await b.send(`${PHOTOS}/sign-out`, { form: { form: token, as: user, everywhere: "1" } });
    expect((await b.send(`${PHOTOS}${result.to}`)).text).toContain("Other devices are NOT signed out.");
    await b.post(`${HOST}/account/devices/end`, { as: user, session: there }, `${HOST}/account`);
    w.cut(false);
    await w.photos.tick();
    w.clock.wait(7 * minute);
    await w.files.tick();
    expect(w.login.who(w.request(HOST, b))).toMatchObject({ user });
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
    expect(saved.to).toBe("/account");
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
    expect((await b.send(`${HOST}/account`)).text).toContain("Until you do, whoever owns that mailbox can take this account.");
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
      const w = await world(), { b } = await inBoth(w);
      const held = await formOf(b, stale);
      // The other app ends the first one's line in the device list.
      const page = (await b.send(`${other}/account`)).text;
      const session = [...page.matchAll(/name="session" value="([^"]+)"/g)].map((m) => m[1]!);
      expect(session).toHaveLength(1);
      await b.post(`${other}/account/devices/end`, { as: held.as, session: session[0]! }, `${other}/account`);
      await b.send(`${stale}/sign-out`, { form: { ...held, everywhere: "1" } });
      expect((await b.send(`${stale}/sign-in`)).text).toContain(AGAIN);
      await w.photos.tick();
      const survivor = other === HOST ? w.login.who(w.request(HOST, b)) : w.photos.who(w.request(PHOTOS, b));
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
    open.push(async () => store.close());
    store.add("cookie", { session: "ses_1", user: "usr_1", access: "a", refresh: "r", until: at, confirmed: false });
    store.end(store.digest("cookie"));
    store.apply({ number: "0.1", changes: [] }, at + 29 * day);
    expect(store.ended("cookie")).toBeTruthy();
    store.apply({ number: "0.1", changes: [] }, at + 31 * day);
    expect(store.ended("cookie")).toBeNull();
  });
});
