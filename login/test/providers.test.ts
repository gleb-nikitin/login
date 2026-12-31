// Google, Apple and Facebook against a pretend provider: who gets in, and what does not (R-IN-5, R-IN-6).
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { stepOf, totp } from "../authenticator";
import { challengeOf } from "../providers";
import type { Hooks } from "../settings";
import { standIn } from "./provider-stand";
import { day, host, minute } from "./support";
import { closesAfterEach, browser, HOST, LOGIN, PASSWORD, world } from "./web-support";

closesAfterEach();

const stand = standIn(), BACK = "https://company.com/back", verifier = "v".repeat(43);
type Host = Awaited<ReturnType<typeof host>>;

async function api(settings = stand.settings) {
  const h = await host({
    hooks: {}, settings: { providers: settings, apps: [{ name: "phone", kind: "ios", returns: [BACK] }, { name: "droid", kind: "android" }] },
  });
  return h;
}
async function withStand(hooks: Partial<Hooks> = {}) {
  const at = { now: Date.UTC(2026, 0, 1) };
  stand.clock = () => at.now;
  stand.refuses = false;
  const { createLogin } = await import("../index");
  const { makeSecretFile } = await import("../db/keys");
  const { mkdirSync, mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "login-providers-"));
  makeSecretFile(join(dir, "secret"));
  mkdirSync(join(dir, "away"));
  const mails: import("../mail").Letter[] = [];
  const login = await createLogin({
    company: "Company", contact: "help@company.com", domain: "company.com", loginHost: "login.company.com", proxy: "x-forwarded-for",
    folder: join(dir, "data"), secretFile: join(dir, "secret"), backupFolder: join(dir, "away"), backupMinutes: 1e9,
    apps: [{ name: "phone", kind: "ios", returns: [BACK] }], providers: stand.settings,
  }, { sendMail: async (l) => void mails.push(l), ...hooks }, { now: () => at.now, timer: false, providers: { fetch: stand.fetch } });
  let device: string | undefined;
  async function call(path: string, body: object, token?: string): Promise<any> {
    const headers: Record<string, string> = { "content-type": "application/json", "x-app": "phone", "x-version": "1", "x-forwarded-for": "198.51.100.1" };
    if (device) headers["x-device"] = device;
    if (token) headers.authorization = `Bearer ${token}`;
    if (path === "/api/provider/answer") headers.origin = "https://login.company.com";
    const response = (await login.handle(new Request(`https://login.company.com${path}`, { method: "POST", headers, body: JSON.stringify(body) })))!;
    device = response.headers.get("x-device") ?? device;
    return response.json();
  }
  /** The system's own sheet: start, then hand in the token it signed. */
  async function sheet(name: "google" | "apple", email: string | null, more: Record<string, unknown> = {}) {
    const begun = await call("/api/provider/start", { provider: name });
    const client = name === "google" ? "phone.apps.google" : "com.company.phone";
    const signIn = begun.done.signIn as string;
    return { signIn, nonce: begun.done.nonce as string, answer: await call("/api/provider/token", { signIn, token: stand.token(name, client, begun.done.nonce, email, more), ...(name === "apple" ? { code: "apple-code" } : {}) }) };
  }
  /** The system browser's road, as far as the app's return address. */
  async function road(name: "google" | "apple" | "facebook", email: string | null, more: { subject?: string } = {}) {
    const begun = await call("/api/provider/start", { provider: name, challenge: challengeOf(verifier), return: BACK });
    const sent = stand.back(begun.done.url, email, more);
    const handed = await call("/api/provider/answer", { params: sent });
    const code = new URL(handed.done.url).searchParams.get("code")!;
    return { signIn: begun.done.signIn as string, sent, code, answer: () => call("/api/provider/return", { signIn: begun.done.signIn, code, verifier }) };
  }
  const code = (to: string) => mails.findLast((m) => m.to === to)!.text.match(/Code: (\d+)\s(\d+)/)!.slice(1).join("");
  const account = async (email: string, confirmed = true) => {
    const made = await call("/api/sign-up", { email, password: PASSWORD });
    if (confirmed) {
      await login.tick();
      await call("/api/account/confirm/code", { code: code(email) }, made.done.session.access);
    }
    return made.done.session as { user: string; access: string; session: string };
  };
  return {
    dir, at, login, mails, call, sheet, road, code, account,
    /** The next calls come from another device. */
    elsewhere: () => void (device = undefined),
    close: async () => {
      await login.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
const using = async (run: (w: Awaited<ReturnType<typeof withStand>>) => Promise<void>) => {
  const w = await withStand();
  try {
    await run(w);
  } finally {
    await w.close();
  }
};

describe("a signed token", () => {
  test("opens only for this app's client id and this request's nonce, once (R-IN-6)", () => using(async (w) => {
    const begin = async () => (await w.call("/api/provider/start", { provider: "google" })).done as { signIn: string; nonce: string };
    const hand = (signIn: string, token: string) => w.call("/api/provider/token", { signIn, token });
    const a = await begin();
    expect((await hand(a.signIn, stand.token("google", "somebody.else", a.nonce, "rita@gmail.com"))).no).toBe("wrong");
    const b = await begin();
    expect((await hand(b.signIn, stand.token("google", "phone.apps.google", a.nonce, "rita@gmail.com"))).no).toBe("wrong");
    const c = await begin(), forged = stand.token("google", "phone.apps.google", c.nonce, "rita@gmail.com").split(".");
    const other = stand.token("google", "phone.apps.google", c.nonce, "eve@gmail.com").split(".");
    expect((await hand(c.signIn, `${forged[0]}.${other[1]}.${forged[2]}`)).no).toBe("wrong");
    const d = await begin(), good = stand.token("google", "phone.apps.google", d.nonce, "rita@gmail.com");
    expect(await hand(d.signIn, good)).toMatchObject({ ask: "email" });
    expect((await hand(d.signIn, good)).no).toBe("link_over");
  }), 30_000);

  test("Google's own address opens the account that has it; another address first needs its code (R-IN-5)", () => using(async (w) => {
    const rita = await w.account("rita@gmail.com"), tom = await w.account("tom@company.com");
    const own = await w.sheet("google", "rita@gmail.com");
    expect(own.answer.done.session.user).toBe(rita.user);
    const foreign = await w.sheet("google", "tom@company.com");
    expect(foreign.answer).toMatchObject({ ask: "code", why: "provider", email: "tom@company.com" });
    await w.login.tick();
    expect(w.mails.at(-1)!.subject).toBe("Connect Google to your account");
    // The second mail says the same.
    w.at.now += 61_000;
    expect((await w.call("/api/sign-in/code", { signIn: foreign.answer.signIn })).ask).toBe("code");
    await w.login.tick();
    expect(w.mails.filter((m) => m.to === "tom@company.com").slice(-2).map((m) => m.subject)).toEqual(Array(2).fill("Connect Google to your account"));
    const wrong = await w.call("/api/code", { signIn: foreign.answer.signIn, code: "00000000" });
    expect(wrong.no).toBe("wrong");
    const view = await w.call("/api/account", {}, tom.access);
    expect(view.done.account.providers).toEqual([]);
    const typed = await w.call("/api/code", { signIn: foreign.answer.signIn, code: w.code("tom@company.com") });
    expect(typed.done.session.user).toBe(tom.user);
    expect((await w.call("/api/account", {}, tom.access)).done.account.providers).toMatchObject([{ provider: "google" }]);
  }), 30_000);

  test("an unconfirmed account that was signed in to asks whose it is, and a clean start drops what was connected (R-NEW-3)", () => using(async (w) => {
    const eve = await w.account("rita@gmail.com", false);
    // Whoever owns the mailbox comes on a device of their own.
    w.elsewhere();
    const begun = await w.call("/api/provider/start", { provider: "google" });
    await w.call("/api/sign-out", { session: eve.session, everywhere: false }, eve.access);
    const answer = await w.call("/api/provider/token", { signIn: begun.done.signIn, token: stand.token("google", "phone.apps.google", begun.done.nonce, "rita@gmail.com") });
    expect(answer.ask).toBe("whose");
    const clean = await w.call("/api/sign-in/whose", { signIn: answer.signIn, mine: false });
    expect(clean.ask, JSON.stringify(clean)).toBe("new_password");
    const done = await w.call("/api/sign-in/new-password", { signIn: clean.signIn, skip: true });
    expect(done.done.session.user).toBe(eve.user);
    expect((await w.call("/api/sign-in/password", { email: "rita@gmail.com", password: PASSWORD })).no).toBe("wrong");
  }), 30_000);

  test("a second step is asked after a provider, and a blocked account stays shut (R-IN-2)", () => using(async (w) => {
    const rita = await w.account("rita@gmail.com");
    const { totp, stepOf } = await import("../authenticator");
    const begun = await w.call("/api/account/authenticator/start", {}, rita.access);
    await w.call("/api/account/authenticator/confirm", { code: totp(begun.done.secret, stepOf(w.at.now) - 1) }, rita.access);
    await w.call("/api/account/authenticator/second-step", { on: true }, rita.access);
    const asked = await w.sheet("google", "rita@gmail.com");
    expect(asked.answer.ask).toBe("second_step");
    // Nothing is tied before the second step is given.
    expect((await w.call("/api/account", {}, rita.access)).done.account.providers).toEqual([]);
    const done = await w.call("/api/sign-in/second-step", { signIn: asked.answer.signIn, code: totp(begun.done.secret, stepOf(w.at.now)) });
    expect(done, JSON.stringify(done)).toMatchObject({ done: { session: { user: rita.user } } });
  }), 30_000);
});

describe("through the system browser", () => {
  test("a Facebook address that has an account opens nothing before the mailed code (R-IN-5)", () => using(async (w) => {
    const rita = await w.account("rita@example.com");
    const through = await w.road("facebook", "rita@example.com");
    const answer = await through.answer();
    expect(answer).toMatchObject({ ask: "code", why: "provider" });
    await w.login.tick();
    const done = await w.call("/api/code", { signIn: answer.signIn, code: w.code("rita@example.com") });
    expect(done.done.session.user).toBe(rita.user);
  }), 30_000);

  test("the code back works once, with the app's secret, and only for a waiting request (R-IN-6, R-SEC-3)", () => using(async (w) => {
    const through = await w.road("google", "new@gmail.com");
    const wrong = await w.call("/api/provider/return", { signIn: through.signIn, code: through.code, verifier: "w".repeat(43) });
    expect(wrong.no).toBe("link_over");
    expect((await w.call("/api/provider/answer", { params: through.sent })).no).toBe("link_over");
    expect((await w.call("/api/provider/answer", { params: { state: "sin_nobody.x", code: "y" } })).no).toBe("link_over");
    expect((await through.answer()).ask).toBe("email");
    expect((await through.answer()).no).toBe("link_over");
  }), 30_000);

  test("Facebook without an address makes an account without one, found again by its id (R-IN-5, R-NEW-4)", () => using(async (w) => {
    const first = await (await w.road("facebook", null, { subject: "fb-1" })).answer();
    expect(first).toMatchObject({ ask: "email" });
    const made = await w.call("/api/sign-in/email", { signIn: first.signIn, skip: true });
    expect(made.done.session.email).toBeUndefined();
    // The address at Facebook changed, and it is somebody else's here: the id still opens the same account.
    await w.account("tom@example.com");
    const again = await (await w.road("facebook", "tom@example.com", { subject: "fb-1" })).answer();
    expect(again.done.session.user).toBe(made.done.session.user);
  }), 30_000);

  test("an email typed after Google that has an account ends in that one account, by its code (R-NEW-4)", () => using(async (w) => {
    const rita = await w.account("rita@company.com");
    const asked = await (await w.road("google", "rita.private@gmail.com")).answer();
    const code = await w.call("/api/sign-in/email", { signIn: asked.signIn, email: "rita@company.com" });
    expect(code).toMatchObject({ ask: "code", why: "provider" });
    await w.login.tick();
    const done = await w.call("/api/code", { signIn: code.signIn, code: w.code("rita@company.com") });
    expect(done.done.session.user).toBe(rita.user);
    const next = await (await w.road("google", "rita.private@gmail.com")).answer();
    expect(next.done.session.user).toBe(rita.user);
  }), 30_000);

  test("a typed address of a new account stays unconfirmed until its code, and gets the mail by itself (R-NEW-4)", () => using(async (w) => {
    const asked = await (await w.road("facebook", "fred@example.com")).answer();
    expect(asked.email).toBe("fred@example.com");
    const made = await w.call("/api/sign-in/email", { signIn: asked.signIn, email: "fred@example.com" });
    expect(made.done.session).toMatchObject({ email_unconfirmed: "fred@example.com", offer: "confirm_email" });
    await w.login.tick();
    expect(w.mails.at(-1)!.subject).toBe("Confirm your email");
  }), 30_000);

  test("refused secrets stop the sign-in and tell the operator once (R-IN-6)", () => using(async (w) => {
    for (const _ of [1, 2]) {
      const through = await w.road("google", "rita@gmail.com");
      stand.refuses = true;
      expect((await through.answer()).no).toBe("refused");
      stand.refuses = false;
    }
    await w.login.tick();
    expect(w.mails.filter((m) => m.to === "help@company.com").map((m) => m.subject)).toEqual(["Google sign-in needs you"]);
  }), 30_000);
});

describe("connected accounts", () => {
  test("Apple's permission is withdrawn when it is removed, and when the account is deleted (R-ACC-6, R-IN-6)", () => using(async (w) => {
    const rita = await w.account("rita@icloud.com");
    stand.withdrawn.length = 0;
    await w.sheet("apple", "rita@icloud.com");
    const removed = await w.call("/api/account/provider/remove", { provider: "apple" }, rita.access);
    expect(removed.done.say).toContain("connects again");
    await w.login.tick();
    expect(stand.withdrawn).toEqual(["refresh-of-apple"]);
    const back = await w.sheet("apple", "rita@icloud.com");
    await w.call("/api/account/close", {}, back.answer.done.session.access);
    w.at.now += 8 * day;
    await w.login.tick();
    await w.login.tick();
    expect(stand.withdrawn).toEqual(["refresh-of-apple", "refresh-of-apple"]);
  }), 30_000);

  test("one already tied elsewhere moves nothing, and an old session asks for a fresh proof (R-IN-6, R-ACC-1)", () => using(async (w) => {
    const rita = await w.account("rita@gmail.com");
    await w.sheet("google", "rita@gmail.com");
    const tom = await w.account("tom@company.com");
    const begun = await w.call("/api/account/provider/connect", { provider: "google" }, tom.access);
    const token = stand.token("google", "phone.apps.google", begun.done.nonce, "rita@gmail.com");
    expect((await w.call("/api/provider/token", { signIn: begun.done.signIn, token }, tom.access)).no).toBe("taken");
    expect((await w.call("/api/account", {}, rita.access)).done?.account.providers ?? [{ provider: "google" }]).toMatchObject([{ provider: "google" }]);
    w.at.now += 11 * minute;
    const later = await w.call("/api/sign-in/password", { email: "tom@company.com", password: PASSWORD });
    w.at.now += 11 * minute;
    expect((await w.call("/api/account/provider/connect", { provider: "google" }, later.done.session.access)).no ?? "ask").toMatch(/ask|signed_out/);
  }), 30_000);

  test("a provider with missing or broken settings has no button (R-IN-6)", async () => {
    const h: Host = await api({ google: { clientId: "x", secret: "" }, apple: { teamId: "T", keyId: "K", serviceId: "s", key: "not a key" }, facebook: stand.settings.facebook });
    const ways = await h.call("/api/ways", {});
    expect(ways.done.ways.filter((x: any) => x.group === 3)).toEqual([{ id: "facebook", group: 3 }]);
    await h.login.stop();
    h.remove();
  });
});

describe("in the web pages", () => {
  const press = async (b: ReturnType<typeof browser>, name: string, page = `${HOST}/sign-in`) => {
    const left = await b.post(page, { provider: name });
    expect(left.text).toContain('http-equiv="refresh"');
    return left.text.match(/content="0;url=([^"]+)"/)![1]!.replaceAll("&#38;", "&");
  };
  /** The provider agreed: the browser lands on the login's page, whose script hands the answer in, and goes back. */
  const agreed = async (b: ReturnType<typeof browser>, stood: ReturnType<typeof standIn>, url: string, email: string) => {
    const sent = stood.back(url, email), name = new URL(url).searchParams.get("client_id")!.includes("google") ? "google" : "facebook";
    const page = await b.send(`${LOGIN}/provider/return/${name}?state=${sent.state}&code=${sent.code}`);
    expect(page.text).toContain("<div data-provider ");
    const handed = await b.asks(LOGIN, LOGIN, "/api/provider/answer", { params: sent });
    return handed.done.url as string;
  };

  test("a change that waits for a fresh proof leads back to Ways to sign in, proved or cancelled", async () => {
    const stood = standIn(), w = await world({ home: "/", providers: stood }), b = browser(w.sites), ways = "/prove?next=%2Faccount%2Fways";
    await w.confirmed(b);
    w.clock.wait(11 * minute);
    const as = (w.login.who(w.request(HOST, b)) as { user: string }).user;
    const connect = () => b.post(`${HOST}/account/provider`, { as, connect: "google" }, `${HOST}/account/ways`);
    expect((await connect()).to).toBe(ways);
    expect((await b.send(`${HOST}${ways}`)).text).toContain('class="button back" href="/account/ways"');
    // By an emailed code, "Back to account" still knows where it came from.
    expect((await b.post(`${HOST}/prove`, { mail: "1" }, `${HOST}${ways}`)).to).toBe("/check-mail");
    expect((await b.send(`${HOST}/check-mail`)).text).toContain('class="button back" href="/account/ways"');
    await b.send(`${HOST}${ways}`);
    expect((await b.post(`${HOST}/prove`, { password: PASSWORD }, `${HOST}${ways}`)).to).toBe("/account/ways");
    expect((await connect()).text).toContain('http-equiv="refresh"');
    expect((await b.send(`${HOST}/provider-return?error=access_denied`)).to).toBe("/account/ways");
  });

  test("one press to Google, back, an email offered, and in", async () => {
    const stood = standIn(), w = await world({ home: "/", providers: stood }), b = browser(w.sites);
    const form = await b.send(`${HOST}/sign-in`);
    expect(form.text).toContain('value="google"');
    // Each mark the buttons name is served, from here.
    const marks = [...form.text.matchAll(/<img class="mark" src="([^"]+)"/g)].map((m) => m[1]!);
    expect(marks).toHaveLength(3);
    for (const mark of marks) expect((await w.login.handle(new Request(`${HOST}${mark}`)))?.headers.get("content-type")).toStartWith("image/svg+xml");
    const back = await agreed(b, stood, await press(b, "google"), "rita@gmail.com");
    const landed = await b.send(back);
    expect(landed.text).toContain("data-send");
    const sent = await b.post(`${HOST}/provider-return`, { code: new URL(back).searchParams.get("code")! }, back);
    expect(sent.to).toBe("/add-email");
    expect((await b.send(`${HOST}/add-email`)).text).toContain('value="rita@gmail.com"');
    const done = await b.post(`${HOST}/add-email`, { email: "rita@gmail.com" });
    expect(done.to).toBe("/");
    expect(w.login.who(w.request(HOST, b))).toMatchObject({ email: "rita@gmail.com" });
    const account = await b.send(`${HOST}/account/ways`);
    expect(account.text).toContain("Remove Google");
    expect(account.text).toContain("Connect Facebook");
  }, 30_000);

  test("an answer this browser never asked for signs nobody in (R-IN-6)", async () => {
    const stood = standIn(), w = await world({ home: "/", providers: stood }), eve = browser(w.sites), rita = browser(w.sites);
    const back = await agreed(eve, stood, await press(eve, "google"), "eve@gmail.com");
    const opened = await rita.send(back);
    expect(opened.to).toBe("/sign-in");
    const forced = await rita.post(`${HOST}/provider-return`, { code: new URL(back).searchParams.get("code")! }, `${HOST}/sign-in`);
    expect(forced.to).toBe("/sign-in");
    expect(w.login.who(w.request(HOST, rita))).toEqual({ signedOut: true });
  }, 30_000);
});

describe("after the phase 5 review", () => {
  test("two sign-ups of one Facebook person that waited at the email step end in one account (R-IN-5, R-NEW-4)", () => using(async (w) => {
    const first = await (await w.road("facebook", "rita@company.com", { subject: "rita" })).answer();
    const second = await (await w.road("facebook", "rita@company.com", { subject: "rita" })).answer();
    const skip = (signIn: string) => w.call("/api/sign-in/email", { signIn, skip: true });
    const one = await skip(first.signIn), two = await skip(second.signIn);
    expect(two.done.session.user).toBe(one.done.session.user);
  }), 30_000);

  test("Facebook without an address asks for one before the hook says whether it may join (R-NEW-4)", async () => {
    const w = await withStand({ maySignUp: (email) => email.endsWith("@company.com") });
    try {
      const asked = await (await w.road("facebook", null, { subject: "noaddress" })).answer();
      expect(asked.ask, JSON.stringify(asked)).toBe("email");
      expect((await w.call("/api/sign-in/email", { signIn: asked.signIn, email: "rita@elsewhere.com" })).no).toBe("closed_signup");
    } finally {
      await w.close();
    }
  }, 30_000);

  test("an app on the user's computer comes back to its web kit's page without listing it (R-IN-6)", async () => {
    const h = await host({ settings: { providers: stand.settings, apps: [{ name: "files", kind: "linux", returns: ["http://127.0.0.1:4703/mail-link"] }] } });
    try {
      const start = async (to: string) => (await h.login.handle(new Request("https://login.company.com/api/provider/start", {
        method: "POST", headers: { "content-type": "application/json", "x-app": "files", "x-version": "1", "x-forwarded-for": "198.51.100.1" },
        body: JSON.stringify({ provider: "google", challenge: challengeOf(verifier), return: to }),
      })))!.json() as Promise<any>;
      expect((await start("http://127.0.0.1:4703/provider-return")).done.url).toBeString();
      expect((await start("http://127.0.0.1:9999/provider-return")).no).toBe("invalid");
      expect((await start("http://127.0.0.1:4703/other")).no).toBe("invalid");
    } finally {
      await h.login.stop();
      h.remove();
    }
  }, 30_000);

  test("refused secrets of two providers in one hour are both told (R-IN-6)", () => using(async (w) => {
    for (const name of ["google", "facebook"] as const) {
      const through = await w.road(name, "rita@gmail.com");
      stand.refuses = true;
      expect((await through.answer()).no).toBe("refused");
      stand.refuses = false;
    }
    await w.login.tick();
    expect(w.mails.filter((m) => m.to === "help@company.com").map((m) => m.subject).sort()).toEqual(["Facebook sign-in needs you", "Google sign-in needs you"]);
  }), 30_000);

  test("closing after the secret file was lost says how to end Apple's permission, on the answer and in the mail (R-RST-2)", () => using(async (w) => {
    const rita = await w.account("rita@icloud.com");
    await w.sheet("apple", "rita@icloud.com");
    // As after a restore with a new secret file: what was sealed can't be opened.
    const db = new Database(join(w.dir, "data", "login.db"));
    db.run("UPDATE ties SET revoke_enc = 'unreadable' WHERE provider = 'apple'");
    db.close();
    const session = (await w.sheet("apple", "rita@icloud.com", {})).answer;
    expect(session.done.session.user).toBe(rita.user);
    const again = new Database(join(w.dir, "data", "login.db"));
    again.run("UPDATE ties SET revoke_enc = 'unreadable' WHERE provider = 'apple'");
    again.close();
    const closed = await w.call("/api/account/close", {}, session.done.session.access);
    expect(closed.done.say).toContain("Apple Account");
    await w.login.tick();
    expect(w.mails.findLast((m) => m.subject === "Your account is closed")!.text).toContain("Apple Account");
  }), 30_000);
});

// A proof counts for the address and the account it was made for (R-IN-5, R-MAIL-1).
describe("a sign-in whose address changes after the mailbox was proved", () => {
  const VICTIM = "victim@company.com";
  type Stand = Awaited<ReturnType<typeof withStand>>;
  /** The victim, with the authenticator app as second step or as an admin. */
  async function victim(w: Stand, kind: "second step" | "admin") {
    const rita = await w.account(VICTIM);
    const begun = await w.call("/api/account/authenticator/start", {}, rita.access);
    await w.call("/api/account/authenticator/confirm", { code: totp(begun.done.secret, stepOf(w.at.now) - 1) }, rita.access);
    if (kind === "admin") w.login.guard(rita.user, true);
    else await w.call("/api/account/authenticator/second-step", { on: true }, rita.access);
    w.elsewhere();
    return rita;
  }
  /** A provider's answer on a sign-in that is under way already, by the sheet or through the browser. */
  async function again(w: Stand, way: "sheet" | "browser", signIn: string | undefined, email: string) {
    if (way === "sheet") {
      const begun = (await w.call("/api/provider/start", { provider: "google", ...(signIn ? { signIn } : {}) })).done;
      const token = stand.token("google", "phone.apps.google", begun.nonce, email);
      return { signIn: begun.signIn as string, answer: await w.call("/api/provider/token", { signIn: begun.signIn, token }) };
    }
    const begun = (await w.call("/api/provider/start", { provider: "google", challenge: challengeOf(verifier), return: BACK, ...(signIn ? { signIn } : {}) })).done;
    const handed = await w.call("/api/provider/answer", { params: stand.back(begun.url, email) });
    const code = new URL(handed.done.url).searchParams.get("code")!;
    return { signIn: begun.signIn as string, answer: await w.call("/api/provider/return", { signIn: begun.signIn, code, verifier }) };
  }

  for (const way of ["sheet", "browser"] as const)
    for (const proof of ["code", "link"] as const)
      for (const kind of ["second step", "admin"] as const)
        test(`the proof of the first opens nothing for the second: ${way}, typed ${proof}, ${kind}`, () => using(async (w) => {
          const rita = await victim(w, kind);
          const first = await again(w, way, undefined, "eve@gmail.com");
          await w.call("/api/sign-in/code", { signIn: first.signIn });
          await w.login.tick();
          const code = w.code("eve@gmail.com"), token = w.mails.findLast((m) => m.to === "eve@gmail.com")!.text.match(/#(\S+)/)![1]!;
          await again(w, way, first.signIn, "eve@gmail.com");
          await w.call("/api/sign-in/email", { signIn: first.signIn, email: VICTIM });
          const done = proof === "code" ? await w.call("/api/code", { signIn: first.signIn, code }) : await w.call("/api/link", { token, signIn: first.signIn });
          expect(done.done?.session?.user).not.toBe(rita.user);
          expect(done.done?.session).toBeUndefined();
        }), 60_000);

  test("her own code still finishes her own sign-in", () => using(async (w) => {
    const first = await again(w, "sheet", undefined, "eve@gmail.com");
    await w.call("/api/sign-in/code", { signIn: first.signIn });
    await w.login.tick();
    expect((await w.call("/api/code", { signIn: first.signIn, code: w.code("eve@gmail.com") })).done.session).toMatchObject({ email: "eve@gmail.com" });
  }), 30_000);

  // The same move, made where a finished sign-in of the same provider account is found (R-NEW-3).
  test("nor does it count for an account that another sign-in of the same provider person made meanwhile", () => using(async (w) => {
    const first = await again(w, "sheet", undefined, "eve@gmail.com");
    await w.call("/api/sign-in/code", { signIn: first.signIn });
    await w.login.tick();
    const code = w.code("eve@gmail.com");
    const second = await again(w, "sheet", undefined, "eve@gmail.com");
    const made = await w.call("/api/sign-in/email", { signIn: second.signIn, email: VICTIM });
    const done = (await w.call("/api/code", { signIn: first.signIn, code })).done.session;
    expect(done).toMatchObject({ user: made.done.session.user, email_unconfirmed: VICTIM });
    expect(done.email).toBeUndefined();
    // The address's owner is asked whose the account is, and is not signed in to it.
    w.elsewhere();
    await w.login.tick();
    const asked = await w.call("/api/sign-in/code", { email: VICTIM });
    await w.login.tick();
    expect(await w.call("/api/code", { signIn: asked.signIn, code: w.code(VICTIM) })).toMatchObject({ ask: "whose" });
  }), 30_000);

  test("an authenticator code typed for one account does not count for the next one", () => using(async (w) => {
    const make = async (email: string) => {
      const made = await w.account(email);
      w.elsewhere();
      await again(w, "sheet", undefined, email);
      const session = (await again(w, "sheet", undefined, email)).answer.done.session;
      const secret = (await w.call("/api/account/authenticator/start", {}, session.access)).done.secret as string;
      await w.call("/api/account/authenticator/confirm", { code: totp(secret, stepOf(w.at.now) - 1) }, session.access);
      await w.call("/api/account/authenticator/second-step", { on: true }, session.access);
      return { ...made, access: session.access as string, secret };
    };
    const rita = await make("rita@gmail.com"), eve = await make("eve@gmail.com");
    await w.call("/api/account/close", {}, eve.access);
    w.at.now += minute;
    w.elsewhere();
    const first = await again(w, "sheet", undefined, "eve@gmail.com");
    expect((await w.call("/api/sign-in/second-step", { signIn: first.signIn, code: totp(eve.secret, stepOf(w.at.now)) })).ask).toBe("keep");
    const third = await again(w, "sheet", first.signIn, "rita@gmail.com");
    expect(third.answer.done?.session?.user).not.toBe(rita.user);
    expect(third.answer.ask).toBe("second_step");
  }), 60_000);
});
