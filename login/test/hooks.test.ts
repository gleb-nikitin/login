// What a project's hooks may do (its own words, what follows a new account) and the files that name its native apps.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { command } from "../command";
import { domainFile } from "../domain-files";
import { check, type Mail, type NewAccount, type Settings } from "../settings";
import { scripted } from "../words";
import { host, minute, world } from "./support";
import * as changes from "../changes";
import { openDb } from "../db";
import { closesAfterEach, browser, PASSWORD } from "./web-support";
import { passkeyDevice } from "./passkey-device";

closesAfterEach();

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});
async function open(options: Parameters<typeof host>[0] = {}) {
  const h = await host(options);
  closing.push(async () => { await h.login.stop(); h.remove(); });
  return h;
}
const page = async (h: Awaited<ReturnType<typeof host>>, path: string) =>
  (await (await h.login.handle(new Request(`https://app.company.com${path}`, { headers: { "x-forwarded-for": "10.0.0.1" } })))!.text());

const CERT = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, "0")).join(":").toUpperCase();
const apps: Settings["apps"] = [
  { name: "phone", kind: "ios", id: "com.company.phone", signer: "ABCDE12345", returns: ["https://app.company.com/phone/link"] },
  { name: "droid", kind: "android", id: "com.company.droid", signer: CERT },
  { name: "notes", kind: "host", address: "https://app.company.com", key: "k".repeat(40) },
];
const APPLE = "/.well-known/apple-app-site-association", ANDROID = "/.well-known/assetlinks.json";

describe("the files that name native apps", () => {
  test("the company's domain names them for passkeys, the host of a link for mailed links", async () => {
    const h = await open({ settings: { apps } });
    const get = async (url: string) => {
      const answer = await h.login.handle(new Request(url, { headers: { "x-forwarded-for": "10.0.0.1" } }));
      return answer && answer.headers.get("content-type")?.startsWith("application/json") ? await answer.json() : null;
    };
    expect(await get(`https://company.com${APPLE}`)).toEqual({ webcredentials: { apps: ["ABCDE12345.com.company.phone"] } });
    expect(await get(`https://app.company.com${APPLE}`)).toEqual(
      { applinks: { details: [{ appIDs: ["ABCDE12345.com.company.phone"], components: [{ "/": "/phone/link" }] }] } });
    expect(await get(`https://company.com${ANDROID}`)).toEqual([{
      relation: ["delegate_permission/common.get_login_creds"],
      target: { namespace: "android_app", package_name: "com.company.droid", sha256_cert_fingerprints: [CERT] },
    }]);
    expect(await get(`https://app.company.com${ANDROID}`)).toBeNull();
    // The web's own file names no app.
    const web = await get("https://company.com/.well-known/webauthn");
    expect(web.origins.every((o: string) => o.startsWith("https://"))).toBe(true);
  });

  test("an Android app whose certificate is named shows a passkey, and one without does not", async () => {
    const named = await open({ settings: { apps } }), bare = await open({ settings: { apps: [{ name: "droid", kind: "android" }] } });
    const ids = async (h: typeof named) => (await h.call("/api/ways", { side: "sign-in" }, { app: "droid" })).done.ways.map((w: { id: string }) => w.id);
    expect(await ids(named)).toContain("passkey");
    expect(await ids(bare)).not.toContain("passkey");
  });

  test("an Android app adds a passkey and signs in with it", async () => {
    const h = await open({ settings: { apps } }), key = passkeyDevice();
    const origin = `android:apk-key-hash:${Buffer.from(CERT.replaceAll(":", ""), "hex").toString("base64url")}`;
    const made = await h.call("/api/sign-up", { email: "rita@company.com", password: PASSWORD }, { app: "droid" });
    const as = { app: "droid", token: made.done.session.access };
    await h.login.tick();
    await h.call("/api/account/confirm/code", { code: h.code("rita@company.com") }, as);
    const begun = await h.call("/api/account/passkey/options", {}, as);
    expect((await h.call("/api/account/passkey/add", { credential: key.create(begun.done.options, origin) }, as)).done).toEqual({});
    const asked = await h.call("/api/passkey/options", {}, { app: "droid", device: "other" });
    const answer = await h.call("/api/passkey/verify", { signIn: asked.done.signIn, credential: key.sign(asked.done.options, origin) }, { app: "droid", device: "other" });
    expect(answer.done.session).toMatchObject({ way: "passkey" });
  });

  test("the command writes them for a server that does not serve those names", async () => {
    const h = await open();
    const settings = { company: "Company", contact: "help@company.com", domain: "company.com", loginHost: "login.company.com", proxy: "none", folder: h.dir,
      secretFile: join(h.dir, "secret"), backupFolder: join(h.dir, "away"), apps };
    const hooks = { sendMail: async () => {} }, said: string[] = [];
    await command(["domain-files", join(h.dir, "out")], (line) => said.push(line), async () => ({ settings: check(settings, hooks), hooks }));
    const read = (name: string, path: string) => JSON.parse(readFileSync(join(h.dir, "out", name, path), "utf8"));
    expect(read("company.com", APPLE).webcredentials.apps).toEqual(["ABCDE12345.com.company.phone"]);
    expect(read("app.company.com", APPLE).applinks.details).toHaveLength(1);
    expect(read("company.com", ANDROID)).toHaveLength(1);
    expect(domainFile({ settings: check(settings, hooks) }, "other.com", APPLE)).toBeNull();
    expect(said).toHaveLength(4);
    // A second run into the same folder is refused: a removed app's file must not stay.
    await expect(command(["domain-files", join(h.dir, "out")], () => {}, async () => ({ settings: check(settings, hooks), hooks }))).rejects.toThrow("not empty");
  });

  test("a team id or fingerprint of the wrong shape stops the start", async () => {
    const hooks = { sendMail: async () => {} };
    const settings = (app: Settings["apps"][number]): Settings => ({
      company: "C", contact: "h@c.com", domain: "company.com", loginHost: "login.company.com", proxy: "none", folder: "/x", secretFile: "/s",
      backupFolder: "/b", apps: [app],
    });
    expect(() => check(settings({ name: "a", kind: "ios", id: "com.c.a", signer: "short" }), hooks)).toThrow("team id");
    expect(() => check(settings({ name: "a", kind: "android", id: "com.c.a", signer: "AB:CD" }), hooks)).toThrow("fingerprints");
    expect(() => check(settings({ name: "a", kind: "android", signer: CERT }), hooks)).toThrow("apps.a.id");
    expect(() => check(settings({ name: "a", kind: "linux", id: "a", signer: "x" }), hooks)).toThrow("only for");
  });
});

describe("a project's own words", () => {
  const words = (s: string) => (({
    "Sign in": "Anmelden", "Email": "E-Mail", "Wrong email or password.": "Falsch <b>.", "Sign in with": "Weiter mit",
    "Forgot password": "Passwort vergessen", "Show password": "Zeigen", "We can't find that": "",
  }) as Record<string, string>)[s];

  test("are on the pages, the title and in the answers apps show", async () => {
    const h = await open({ hooks: { words } });
    const html = await page(h, "/sign-in");
    expect(html).toContain("<title>Anmelden · Company</title>");
    expect(html).toContain(">E-Mail</label>");
    expect(html).toContain("Weiter mit");
    expect(html).not.toContain(">Forgot password<");
    await h.call("/api/sign-up", { email: "rita@company.com", password: PASSWORD });
    const answer = await h.call("/api/sign-in/password", { email: "rita@company.com", password: "not that one at all" });
    expect(answer.say).toBe("Falsch <b>.");
    // On the host's own form too, and there it stands as text, never as markup.
    const b = browser({ "https://app.company.com": (r) => h.login.handle(r) });
    await b.send("https://app.company.com/sign-in");
    const shown = await b.post("https://app.company.com/sign-in", { way: "password", email: "rita@company.com", password: "not that one at all" });
    expect(shown.text).toContain("Falsch &lt;b&gt;.");
  });

  test("are in the scripts the pages load, and every listed sentence is one a script writes", async () => {
    const h = await open({ hooks: { words } });
    const script = await (await h.login.handle(new Request("https://app.company.com/login-assets/enhance.js")))!.text();
    expect(script).toContain('"Zeigen"');
    const all = ["enhance", "passkey", "setup", "sso"].map((n) => readFileSync(join(import.meta.dir, "..", "web", "assets", `${n}.js`), "utf8")).join("\n");
    for (const sentence of scripted) expect(all, sentence).toContain(JSON.stringify(sentence));
  });

  test("a hook that throws leaves ours", async () => {
    const h = await open({ hooks: { words: () => { throw new Error("broken"); } } });
    expect(await page(h, "/sign-in")).toContain(">Email</label>");
  });
});

describe("a project's own mails", () => {
  test("its subject and text are sent, with the code and link as given", async () => {
    const got: Mail[] = [];
    const h = await open({ hooks: { mail: (m) => (got.push(m), { subject: "Hallo", text: `Code ${m.code} oder ${m.link}` }) } });
    await h.call("/api/sign-in/code", { email: "rita@company.com" });
    await h.login.tick();
    expect(h.mails[0]!.subject).toBe("Hallo");
    expect(h.mails[0]!.text).toBe(`Code ${got[0]!.code} oder ${got[0]!.link}`);
    expect(got[0]).toMatchObject({ kind: "code", purpose: "sign-in", company: "Company" });
  });

  test("a text that lost the code is not sent: ours is", async () => {
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    const h = await open({ hooks: { mail: () => ({ subject: "Hi", text: "Nothing here." }) } });
    await h.call("/api/sign-in/code", { email: "rita@company.com" });
    await h.login.tick();
    expect(h.mails[0]!.text).toContain("Code: ");
    quiet.mockRestore();
  });
});

describe("what follows a new account", () => {
  test("the hook hears of it once, with where it came from, and again until it succeeds", async () => {
    const heard: NewAccount[] = [];
    let fails = 1;
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    const at = { now: Date.UTC(2026, 0, 1) };
    const h = await open({ at, hooks: { newAccount: (a) => { if (fails-- > 0) throw new Error("no"); heard.push(a); } } });
    const made = await h.call("/api/sign-up", { email: "rita@company.com", password: PASSWORD, source: { utm_source: "ad" } });
    await h.login.tick();
    expect(heard).toHaveLength(0);
    await h.login.tick();
    expect(heard).toHaveLength(0);
    at.now += 2 * minute;
    await h.login.tick();
    await h.login.tick();
    expect(heard).toEqual([{ user: made.done.session.user, email: "rita@company.com", confirmed: false, app: "phone", way: "password", source: expect.objectContaining({ utm_source: "ad" }) }]);
    quiet.mockRestore();
  });

  test("an account that was imported is not new", async () => {
    const heard: NewAccount[] = [];
    const h = await open({ hooks: { newAccount: (a) => void heard.push(a) } });
    const file = join(h.dir, "users.jsonl");
    await Bun.write(file, JSON.stringify({ id: "usr_old", email: "old@company.com" }) + "\n");
    const settings = { company: "Company", contact: "help@company.com", domain: "company.com", loginHost: "login.company.com", proxy: "none",
      folder: join(h.dir, "data"), secretFile: join(h.dir, "secret"), backupFolder: join(h.dir, "away"), apps: [{ name: "phone", kind: "ios" as const }] };
    const hooks = { sendMail: async () => {} };
    await command(["import", file], () => {}, async () => ({ settings: check(settings, hooks), hooks }));
    await h.login.tick();
    expect(heard).toHaveLength(0);
  });
});

describe("a project's own stylesheet", () => {
  test("follows ours, from a file beside the folder; a missing one stops the start", async () => {
    const h = await open();
    const sheet = join(h.dir, "theme.css");
    await Bun.write(sheet, ".card{border-radius:0}\n");
    const themed = await open({ settings: { stylesheet: sheet } });
    const answer = (await themed.login.handle(new Request("https://app.company.com/login-assets/login.css")))!;
    expect(answer.headers.get("content-type")).toContain("text/css");
    expect(await answer.text()).toEndWith("\n.card{border-radius:0}\n");
    await expect(host({ settings: { stylesheet: join(h.dir, "none.css") } })).rejects.toThrow("stylesheet");
  });
});

describe("a password forgotten before the address was confirmed", () => {
  test("is replaced without claiming somebody else made the account", async () => {
    const h = await open();
    const made = await h.call("/api/sign-up", { email: "rita@company.com", password: PASSWORD });
    const b = browser({ "https://app.company.com": (r) => h.login.handle(r), "https://login.company.com": (r) => h.login.handle(r) });
    const at = "https://app.company.com";
    await b.post(`${at}/forgot`, { email: "rita@company.com" });
    await h.login.tick();
    expect((await b.post(`${at}/code`, { code: h.code("rita@company.com") }, `${at}/check-mail`)).to).toBe("/whose");
    const asked = (await b.send(`${at}/whose`)).text;
    expect(asked).toContain("Is this account yours?");
    expect(asked.match(/already/g)).toHaveLength(1);
    expect((await b.post(`${at}/whose`, { mine: "yes" })).to).toBe("/earlier");
    expect((await b.send(`${at}/earlier`)).text).toContain("I don’t remember it");
    expect((await b.post(`${at}/whose`, { mine: "no" }, `${at}/earlier`)).to).toBe("/new-password");
    await b.post(`${at}/new-password`, { password: "a brand new passphrase here" });
    expect((await h.call("/api/sign-in/password", { email: "rita@company.com", password: PASSWORD })).no).toBeDefined();
    const back = await h.call("/api/sign-in/password", { email: "rita@company.com", password: "a brand new passphrase here" });
    expect(back.done.session.user).toBe(made.done.session.user);
  });
});

describe("the hook after a new account, under load", () => {
  test("one that never answers holds up no mail, and stopping doesn't wait for it", async () => {
    const h = await open({ hooks: { newAccount: () => new Promise<void>(() => {}) } });
    await h.call("/api/sign-up", { email: "rita@company.com", password: PASSWORD });
    void h.login.tick();
    await Bun.sleep(20);
    await h.call("/api/sign-in/code", { email: "tom@company.com" });
    void h.login.tick();
    for (let i = 0; i < 100 && !h.mails.some((m) => m.to === "tom@company.com"); i++) await Bun.sleep(10);
    expect(h.mails.some((m) => m.to === "tom@company.com")).toBe(true);
  });

  test("an account written while the list is read is handed out, then or next", () => {
    const w = world();
    const other = openDb(join(w.dir, "login.db"), w.clock.now);
    let late = true;
    // Another server writes right after whichever of the two reads comes first.
    const between = <T>(read: T) => {
      if (late) (late = false), other.tx(() => changes.add(other, { kind: "new", account: "usr_late" }));
      return read;
    };
    const db = {
      ...w.db,
      get: ((sql: string, ...args: never[]) => between(w.db.get(sql, ...args))) as typeof w.db.get,
      all: ((sql: string, ...args: never[]) => between(w.db.all(sql, ...args))) as typeof w.db.all,
    };
    w.db.tx(() => changes.add(w.db, { kind: "new", account: "usr_first" }));
    const one = changes.madeSince(db, 0), two = changes.madeSince(db, one.last);
    expect([...one.made, ...two.made].map((m) => m.account)).toEqual(["usr_first", "usr_late"]);
    other.close();
    w.close();
  });
});

describe("an address an app claims for its mailed links", () => {
  test("shows the code in a browser without the app", async () => {
    const h = await open({ settings: { apps: [
      { name: "phone", kind: "ios", returns: ["https://app.company.com/phone/link"] },
      { name: "mac", kind: "macos", returns: ["https://files.company.com/open"] },
      { name: "notes", kind: "host", address: "https://app.company.com" },
    ] } });
    for (const [app, path, at] of [["phone", "/phone/link", "https://app.company.com"], ["mac", "/open", "https://files.company.com"]] as const) {
      const email = `${app}@company.com`;
      await h.call("/api/sign-in/code", { email }, { app });
      await h.login.tick();
      const link = h.mails.findLast((m) => m.to === email)!.text.match(/(https:\/\/\S+)#(\S+)/)!;
      expect(link[1]).toBe(at + path);
      const page = (await h.login.handle(new Request(link[1]!, { headers: { "x-forwarded-for": "10.0.0.1" } })))!;
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("data-link");
      expect((await h.login.handle(new Request(`${at}/login-assets/enhance.js`)))!.status).toBe(200);
      const opened = (await h.login.handle(new Request(link[1]!, { method: "POST", headers: { origin: at, "x-forwarded-for": "10.0.0.1" }, body: new URLSearchParams({ form: "page", token: link[2]! }) })))!;
      expect((await opened.json()).panel).toContain("Type this code where you started");
    }
  });
});
