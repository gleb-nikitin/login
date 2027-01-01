// The web kit's pages, driven as a browser drives them: the host, further web apps and an app of the user's computer.
import { Database } from "bun:sqlite";
import { afterEach, expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "bun";
import { makeSecretFile, randomToken } from "../db/keys";
import { openDb } from "../db";
import { backup, folderBackups } from "../db/backup";
import { restore } from "../db/restore";
import { createLogin } from "../index";
import type { Letter } from "../mail";
import type { Settings } from "../settings";
import { createWebKit } from "../web";
import { minute } from "./support";
import type { standIn } from "./provider-stand";

export const HOST = "https://app.company.com", LOGIN = "https://login.company.com", PHOTOS = "https://photos.company.com", FILES = "http://127.0.0.1:4703";
export const GALLERY = "https://gallery.company.com", SHOP = "https://shop.company.de";
export const PASSWORD = "lighthouse keeper on duty";

/** What to close after the test. */
export const closing: (() => Promise<void>)[] = [];
/** Every test file that makes a world calls this once: a hook made here at import would reach the first file only. */
export const closesAfterEach = () => afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

type Handle = (req: Request) => Promise<Response | null>;

/** A browser: it keeps cookies per host, and sends the page's own origin with a form. */
export function browser(sites: Record<string, Handle>, kind: { drops?: boolean } = {}) {
  // What WebKit does on a first visit: a cookie set by a page's request to the login is not kept.
  const jars = new Map<string, Map<string, string>>();
  const jar = (origin: string) => jars.get(origin) ?? jars.set(origin, new Map()).get(origin)!;
  async function send(url: string, init: { form?: Record<string, string>; origin?: string | null; referer?: string } = {}) {
    const at = new URL(url), cookies = jar(at.origin);
    // The proxy in front writes the address.
    const headers: Record<string, string> = { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0", "x-forwarded-for": "198.51.100.7" };
    if (cookies.size) headers.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (init.referer) headers.referer = init.referer;
    let body: string | undefined;
    if (init.form) {
      body = new URLSearchParams(init.form).toString();
      headers["content-type"] = "application/x-www-form-urlencoded";
      if (init.origin !== null) headers.origin = init.origin ?? at.origin;
    }
    // null: the address is the app's own, not the login's.
    const response = (await sites[at.origin]!(new Request(url, { method: init.form ? "POST" : "GET", headers, body }))) ?? new Response("The app's own page.");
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
    const answer = await submit(url, form, from, more);
    if (answer.to?.startsWith("/login-join")) answer.to = await joined(new URL(answer.to, url).href);
    return answer;
  }
  /** What a page's script sends to the login: its own origin, and the login's cookie. */
  async function asks(from: string, login: string, path: string, body: object) {
    const cookies = jar(login);
    const response = (await sites[login]!(new Request(`${login}${path}`, {
      method: "POST", body: JSON.stringify(body),
      headers: {
        origin: from, "x-forwarded-for": "198.51.100.7", "content-type": "application/json", "x-version": "1", ...("app" in body ? { "x-app": String(body.app) } : {}),
        ...(cookies.size ? { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
      },
    })))!;
    for (const line of response.headers.getSetCookie()) {
      const [, name, value] = line.match(/^([^=]+)=([^;]*)/)!;
      if (!kind.drops || cookies.has(name!) || from === login) cookies.set(name!, value!);
    }
    return (await response.json()) as any;
  }
  /** After a sign-in by form: the page tells the login which account this browser has, then goes on. */
  async function joined(url: string): Promise<string> {
    const page = await send(url);
    if (page.to) return page.to;
    const data = (name: string) => page.text.match(new RegExp(`data-${name}="([^"]*)"`))![1]!.replaceAll("&amp;", "&");
    await asks(new URL(url).origin, data("login"), "/api/web/browser/set", { app: data("app"), pass: data("pass") });
    return goOn(new URL(url).origin, data("login"), data("app"), data("next"));
  }
  async function goOn(origin: string, login: string, app: string, next: string): Promise<string> {
    const seen = await asks(origin, login, "/api/web/browser/ask", { app });
    return seen.done?.pass ? next : `/login-join?top=1&next=${encodeURIComponent(next)}`;
  }
  async function submit(url: string, form: Record<string, string>, from?: string, more: { origin?: string | null } = {}) {
    const page = await send(from ?? url);
    const token = page.text.match(/name="form" value="([^"]+)"/)?.[1] ?? page.text.match(/data-link="([^"]+)"/)?.[1] ?? jar(new URL(url).origin).get("__Host-login-form") ?? "";
    return send(url, { form: { form: token, ...form }, ...more });
  }
  /**
   * Opens an address and does what the pages' script does there, until a page stays. `go` answers "Switch from A to B?";
   * without it the question is returned.
   */
  async function visit(url: string, go?: boolean | ((question: string) => Promise<boolean>)): Promise<{ url: string; text: string; question?: string; said?: string }> {
    for (let hops = 0; hops < 8; hops++) {
      const page = await send(url), at = new URL(url);
      const goTo = (next: string) => void (url = new URL(next, url).href);
      if (page.to) {
        goTo(page.to);
        continue;
      }
      const data = (name: string) => page.text.match(new RegExp(`data-${name}="([^"]*)"`))?.[1]?.replaceAll("&amp;", "&") ?? "";
      const own = async (path: string, fields: Record<string, string>) => JSON.parse((await send(at.origin + path, { form: fields })).text) as any;
      const question = (from: string, to: string) => ({ url, text: page.text, question: `Switch from ${from} to ${to}?` });
      /** The user's answer; a function acts while the question is open. */
      const reply = async (q: { from: string; to: string }) => (typeof go === "function" ? go(`Switch from ${q.from} to ${q.to}?`) : go!);
      const said = (say: string) => ({ url, text: page.text, said: say });
      let taken: any;
      if (page.text.includes("<div data-join ")) {
        goTo(await joined(url));
        continue;
      }
      if (page.text.includes("<div data-jump ")) {
        const trip = at.hash.slice(1);
        let answer = await asks(at.origin, at.origin, "/api/web/trip/open", { trip });
        if (answer.ask && go === undefined) return question(answer.from, answer.to);
        if (answer.ask) answer = await asks(at.origin, at.origin, "/api/web/trip/open", { trip, go: await reply(answer) });
        if (!answer.done) return said(answer.say);
        goTo(answer.done.url);
        continue;
      }
      if (page.text.includes("<div data-arrive ")) {
        const take = (fields: Record<string, string>) => own("/login-pass", { form: data("form"), next: data("next"), ...fields });
        const pass = at.hash.slice(1);
        if (!data("same")) taken = await take({ pass, trip: "1" });
        else {
          const asked = await asks(at.origin, data("login"), "/api/web/browser/ask", { app: data("app"), pass });
          if (asked.no) return said(asked.say);
          if (!asked.done?.pass && !asked.ask) return said("We can't check who is signed in here.");
          if (asked.ask && go === undefined) return question(asked.from, asked.to);
          let said_go = true;
          taken = await take(asked.ask ? { switch: asked.switch, go: (said_go = await reply(asked)) ? "1" : "" } : { pass });
          if (taken.ask && go === undefined) return question(taken.ask.from, taken.ask.to);
          if (taken.ask) taken = await take({ switch: taken.ask.switch, go: (said_go = await reply(taken.ask)) ? "1" : "" });
          if (taken.next && said_go) taken.next = await goOn(at.origin, data("login"), data("app"), taken.next);
        }
      } else if (page.text.includes("<div data-return=")) {
        taken = await own("/login-trip", { form: data("return"), code: at.searchParams.get("code") ?? "" });
      } else if (page.text.includes("<span data-ask ")) {
        const config = JSON.parse((await send(`${at.origin}/login-config`)).text);
        if (!config.ask) return { url, text: page.text };
        const asked = await asks(at.origin, config.login, "/api/web/browser/ask", { app: config.app });
        if (!asked.done?.pass) return { url, text: page.text };
        const next = at.searchParams.get("next") ?? (page.text.includes("<form") ? config.home : at.pathname + at.search);
        taken = await own("/login-pass", { form: config.form, next, pass: asked.done.pass });
        if (!taken.next) return { url, text: page.text };
      } else return { url, text: page.text };
      if (!taken.next) return said(taken.say);
      goTo(taken.next);
    }
    throw new Error(`goes round in circles at ${url}`);
  }
  return { send, post, jar, asks, joined, visit };
}

export async function world(options: { home?: string; more?: boolean; onChange?: (change: { kind: string; user: string }) => void; providers?: ReturnType<typeof standIn>; limits?: Settings["limits"]; apps?: Settings["apps"] } = { home: "/" }) {
  const dir = mkdtempSync(join(tmpdir(), "login-web-"));
  let at = Date.UTC(2026, 0, 1);
  const clock = { now: () => at, wait: (ms: number) => void (at += ms) };
  makeSecretFile(join(dir, "secret"));
  mkdirSync(join(dir, "away"));
  const key = randomToken(), keys = { gallery: randomToken(), shop: randomToken() };
  const mails: Letter[] = [];
  let mailDown = false;
  const make = () => createLogin({
    company: "Company", contact: "help@company.com", domain: "company.com", moreDomains: options.more ? ["company.de"] : [], loginHost: "login.company.com", proxy: "x-forwarded-for",
    folder: join(dir, "data"), secretFile: join(dir, "secret"), backupFolder: join(dir, "away"), backupMinutes: 1e9,
    apps: [
      { name: "notes", kind: "host", address: HOST },
      { name: "photos", kind: "web", address: PHOTOS, key },
      { name: "files", title: "Company Files", kind: "linux", returns: [`${FILES}/mail-link`] },
      ...(options.apps ?? []),
      ...(options.more ? [{ name: "gallery", kind: "web" as const, address: GALLERY, key: keys.gallery }, { name: "shop", kind: "web" as const, address: SHOP, key: keys.shop }] : []),
    ],
    providers: options.providers?.settings,
    limits: options.limits,
  }, { sendMail: async (letter) => {
    if (mailDown) throw new Error("The mail service is away.");
    mails.push(letter);
  } }, { now: clock.now, timer: false, home: options.home, providers: options.providers && { fetch: options.providers.fetch } });
  if (options.providers) options.providers.clock = clock.now;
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
    // The login's proxy writes the caller's address over whatever came.
    const request = new Request(url as string, init);
    request.headers.set("x-forwarded-for", "192.0.2.10");
    return (await login.handle(request))!;
  };
  const photos = await createWebKit(
    { address: LOGIN, app: "photos", key, origin: PHOTOS, company: "Company", file: join(dir, "photos", "web.db"), proxy: "x-forwarded-for", home: "/", onChange: options.onChange },
    { fetch: network as typeof fetch, now: clock.now, timer: false });
  const files = await createWebKit(
    { address: LOGIN, app: "files", origin: FILES, company: "Company", file: ":memory:", proxy: "none", home: "/" },
    { fetch: network as typeof fetch, now: clock.now, timer: false });
  const extra = async (app: keyof typeof keys, origin: string) => createWebKit(
    { address: LOGIN, app, key: keys[app], origin, company: "Company", file: join(dir, app, "web.db"), proxy: "x-forwarded-for", home: "/" },
    { fetch: network as typeof fetch, now: clock.now, timer: false });
  const gallery = options.more ? await extra("gallery", GALLERY) : undefined, shop = options.more ? await extra("shop", SHOP) : undefined;
  closing.push(async () => {
    await gallery?.stop();
    await shop?.stop();
    await files.stop();
    await photos.stop();
    await login.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  // The app on the user's computer has no proxy: its server says who connected.
  const direct = { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } as unknown as Server<unknown>;
  const sites = {
    [HOST]: (r: Request) => login.handle(r), [LOGIN]: (r: Request) => login.handle(r),
    [PHOTOS]: (r: Request) => photos.handle(r), [FILES]: (r: Request) => files.handle(r, direct),
    ...(options.more ? { [GALLERY]: (r: Request) => gallery!.handle(r), [SHOP]: (r: Request) => shop!.handle(r) } : {}),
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
  return { tags, dir, restoreFrom, file: join(dir, "photos", "web.db"), get login() { return login; }, photos, files, gallery, shop, key, keys, network, sites, clock, mails, mail, signUp, confirmed, request, cut: (now: boolean) => (away = now), mailOut: (now: boolean) => (mailDown = now) };
}

/** What a mailed link does in a browser: the page opens, then its script hands the token in. */
export async function openLink(b: ReturnType<typeof browser>, link: string) {
  const [address, token] = link.split("#") as [string, string];
  const answer = await b.post(address, { token });
  const said = JSON.parse(answer.text) as { next?: string; panel?: string };
  if (said.next?.startsWith("/login-join")) said.next = await b.joined(new URL(said.next, address).href);
  return said;
}

