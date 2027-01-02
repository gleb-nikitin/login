// What an app that brings its users over, and signs them in through its own server, needs of the login.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { command } from "../command";
import * as passwords from "../passwords";
import { check } from "../settings";
import { asker, host } from "./support";
import { browser, closesAfterEach, HOST, LOGIN, openLink, PASSWORD, PHOTOS, SHOP, world } from "./web-support";

const COMMON = "password123";
const EMAIL = "rita@company.com";

async function login() {
  const h = await host();
  const settings = { company: "Company", contact: "help@company.com", domain: "company.com", loginHost: "login.company.com", proxy: "none",
    folder: join(h.dir, "data"), secretFile: join(h.dir, "secret"), backupFolder: join(h.dir, "away"), apps: [{ name: "phone", kind: "ios" as const }] };
  const bring = async (line: object) => {
    const file = join(h.dir, "users.jsonl");
    await Bun.write(file, JSON.stringify(line) + "\n");
    await command(["import", file], () => {}, async () => ({ settings: check(settings, { sendMail: async () => {} }), hooks: { sendMail: async () => {} } }));
  };
  const end = async () => {
    await h.login.stop();
    h.remove();
  };
  return { ...h, bring, end };
}
const signIn = (h: Awaited<ReturnType<typeof login>>, device: string, network: string) =>
  h.call("/api/sign-in/password", { email: EMAIL, password: COMMON }, { device, network });

describe("a common password brought in by an import (R-IN-2)", () => {
  test("is asked for no mailed code on any new device, and is still no second way in (R-BACK-2)", async () => {
    const h = await login();
    await h.bring({ id: "usr_rita", email: EMAIL, confirmed: true, password: await passwords.hash(COMMON, asker()) });
    const first = await signIn(h, "one", "203.0.113.1");
    expect(first.done.session).toBeDefined();
    const second = await signIn(h, "two", "203.0.113.2");
    expect(second.done.session).toBeDefined();
    await h.login.tick();
    expect(h.mails.filter((m) => m.text.includes("Code:"))).toEqual([]);
    const account = await h.call("/api/account", {}, { device: "one", token: first.done.session.access });
    expect(account.done.account.only_way).toContain("lose this account");
    await h.end();
  });

  test("the same password set at the login is still asked, also after an import", async () => {
    const h = await login();
    await h.bring({ id: "usr_rita", email: EMAIL, confirmed: true, password: await passwords.hash(COMMON, asker()) });
    const own = await signIn(h, "own", "203.0.113.1");
    const changed = await h.call("/api/account/password", { password: COMMON, accept: ["common_password"] }, { device: "own", token: own.done.session.access });
    expect(changed.done.session).toBeDefined();
    expect(await signIn(h, "new", "203.0.113.3")).toMatchObject({ ask: "code", why: "common_password" });
    await h.end();
  });
});

describe("a server sends the confirmation mail for its user (R-NEW-1, R-MAIL-2)", () => {
  closesAfterEach();

  /** Rita, signed up through the host's own server, which holds the pair and no token; her first mail is long gone. */
  async function rita() {
    const h = await host();
    const server = { app: "notes", key: h.key, client: "198.51.100.20" };
    const made = await h.call("/api/sign-up", { email: EMAIL, password: PASSWORD }, server);
    const { user, session } = made.done.session as { user: string; session: string };
    await h.login.tick();
    h.mails.length = 0;
    const send = () => h.call("/api/server/confirm", { user, session }, server);
    const confirmed = () => h.login.live({ user, session }) as { email?: string; emailUnconfirmed?: string };
    const sites = { [HOST]: h.login.handle, [LOGIN]: h.login.handle };
    const mailed = async () => {
      h.at.now += 60_000;
      expect(await send()).toEqual({ done: { sent: true } });
      await h.login.tick();
      return h.mails.at(-1)!.text.match(/(https:\/\/\S+#\S+)/)![1]!;
    };
    const end = async () => {
      await h.login.stop();
      h.remove();
    };
    return { h, server, user, session, send, confirmed, sites, mailed, end };
  }
  const signIn = (b: ReturnType<typeof browser>, email = EMAIL, site = HOST) => b.post(`${site}/sign-in`, { email, way: "password", password: PASSWORD });

  test("one mail for an unconfirmed address, none for a confirmed one, and only with the key and a live pair of the app", async () => {
    const r = await rita(), { h, user, session } = r;
    expect((await h.call("/api/server/confirm", { user, session }, { app: "notes", client: "198.51.100.20" })).no).toBe("refused");
    expect((await h.call("/api/server/confirm", { user, session }, { app: "phone", client: "198.51.100.20" })).no).toBe("refused");
    // Another server's key reaches no session of this app, and a pair that does not belong together is none.
    expect((await h.call("/api/server/confirm", { user, session }, { app: "web", key: "w".repeat(40), client: "198.51.100.20" })).no).toBe("signed_out");
    expect((await h.call("/api/server/confirm", { user: "usr_other", session }, r.server)).no).toBe("signed_out");
    await h.login.tick();
    expect(h.mails).toEqual([]);
    const link = await r.mailed();
    expect(h.mails.map((m) => m.to)).toEqual([EMAIL]);
    expect(link).toStartWith(`${HOST}/mail-link#`);
    await openLink(browser(r.sites), link);
    expect(r.confirmed().emailUnconfirmed).toBe(EMAIL);
    const b = browser(r.sites);
    await openLink(b, link);
    await signIn(b);
    expect(r.confirmed().email).toBe(EMAIL);
    h.mails.length = 0;
    expect(await r.send()).toEqual({ done: { sent: false, say: "This email is confirmed already." } });
    await h.login.tick();
    expect(h.mails.filter((m) => m.text.includes("Code:"))).toEqual([]);
    await h.call("/api/sign-out", { session }, { app: "notes", key: h.key });
    expect((await r.send()).no).toBe("signed_out");
    await r.end();
  });

  test("the mails count against the same limits as the user's own asking", async () => {
    const r = await rita();
    let last: Record<string, any> = {};
    for (let n = 0; n < 30 && last.no === undefined; n++) last = await r.send();
    expect(last.no).toBe("limit");
    await r.end();
  });

  test("the link where nobody is signed in leads to a confirmed address after that account's sign-in, not before", async () => {
    const r = await rita(), b = browser(r.sites), link = await r.mailed();
    const { panel } = await openLink(b, link);
    expect(panel).toContain("Sign in to confirm");
    expect(panel).toContain(`/sign-in?email=${encodeURIComponent(EMAIL)}`);
    expect(r.confirmed().emailUnconfirmed).toBe(EMAIL);
    const answer = await signIn(b);
    expect(answer.to).toBe("/account/profile");
    expect(r.confirmed().email).toBe(EMAIL);
    expect((await b.send(`${HOST}/account/profile`)).text).toContain("Your email is confirmed.");
    await r.end();
  });

  test("another account's sign-in confirms nothing", async () => {
    const r = await rita(), b = browser(r.sites), link = await r.mailed();
    await b.post(`${HOST}/sign-up`, { way: "password", email: "tom@company.com", password: PASSWORD });
    const { panel } = await openLink(b, link);
    expect(panel).toContain("Another account is signed in here");
    expect(r.confirmed().emailUnconfirmed).toBe(EMAIL);
    await r.end();
  });

  test("a session that a pass opened confirms nothing until its user shows it's them", async () => {
    const r = await rita(), b = browser(r.sites), link = await r.mailed();
    // As somebody who made the account with another's address would send it to them: a link that signs their browser in.
    const own = await r.h.call("/api/sign-in/password", { email: EMAIL, password: PASSWORD });
    const pass = await r.h.call("/api/web/pass", { app: "notes" }, { token: own.done.session.access });
    await b.visit(pass.done.url);
    const { panel } = await openLink(b, link);
    expect(panel).toContain("/prove?next=");
    expect(r.confirmed().emailUnconfirmed).toBe(EMAIL);
    await b.post(`${HOST}/prove`, { way: "password", password: PASSWORD });
    expect(r.confirmed().email).toBe(EMAIL);
    await r.end();
  });

  test("the session the server names confirms nothing either when a pass opened it", async () => {
    const r = await rita(), h = r.h;
    let named: { user: string; session: string } | undefined;
    const app = async (req: Request) => {
      if (new URL(req.url).pathname !== "/send-again") return h.login.handle(req);
      const who = h.login.who(req);
      if (who.signedOut) return new Response("signed out", { status: 400 });
      named = { user: who.user, session: who.session };
      return Response.json(await h.call("/api/server/confirm", named, r.server));
    };
    const b = browser({ [HOST]: app, [LOGIN]: h.login.handle });
    const own = await h.call("/api/sign-in/password", { email: EMAIL, password: PASSWORD });
    const pass = await h.call("/api/web/pass", { app: "notes" }, { token: own.done.session.access });
    await b.visit(pass.done.url);
    h.at.now += 60_000;
    expect(JSON.parse((await b.send(`${HOST}/send-again`)).text)).toEqual({ done: { sent: true } });
    await h.login.tick();
    const { panel } = await openLink(b, h.mails.at(-1)!.text.match(/(https:\/\/\S+#\S+)/)![1]!);
    expect(panel).toContain("/prove?next=");
    expect(h.login.live(named!)).toMatchObject({ emailUnconfirmed: EMAIL });
    await r.end();
  });

  test("each confirmation replaces the one before it for that session, the sign-up's and the user's own too", async () => {
    const r = await rita(), { h } = r;
    const db = new Database(join(h.dir, "data", "login.db"), { readonly: true });
    const waiting = () => db.query<{ n: number }, [string]>(
      "SELECT count(*) AS n FROM mail_actions WHERE session_id = ? AND purpose = 'confirm' AND spent_at IS NULL AND void_at IS NULL").get(r.session)!.n;
    expect(waiting()).toBe(1);
    for (let n = 0; n < 2; n++) {
      await r.mailed();
      expect(waiting()).toBe(1);
    }
    db.close();
    await r.end();
  });

  test("a browser where its user signed in themselves confirms at once", async () => {
    const r = await rita(), b = browser(r.sites), link = await r.mailed();
    await signIn(b);
    await openLink(b, link);
    expect(r.confirmed().email).toBe(EMAIL);
    await r.end();
  });

  test("a confirmation the user's own app asked for is still finished only where it was asked", async () => {
    const r = await rita(), b = browser(r.sites);
    const own = await r.h.call("/api/sign-in/password", { email: EMAIL, password: PASSWORD });
    await r.h.call("/api/account/confirm", {}, { token: own.done.session.access });
    await r.h.login.tick();
    await signIn(b);
    const { panel } = await openLink(b, r.h.mails.at(-1)!.text.match(/(https:\/\/\S+#\S+)/)![1]!);
    expect(panel).toContain("Type this code where you started");
    expect(r.confirmed().emailUnconfirmed).toBe(EMAIL);
    await r.end();
  });

  test("signed in on another web app, the link's sign-in still shows its form, on this domain and another", async () => {
    for (const app of [PHOTOS, SHOP]) {
      const w = await world({ home: "/", more: true }), name = app === PHOTOS ? "photos" : "shop";
      const headers = { "content-type": "application/json", "x-app": name, "x-app-key": app === PHOTOS ? w.key : w.keys.shop, "x-client-address": "198.51.100.20", "x-version": "1" };
      const call = async (path: string, body: object) =>
        (await (await w.login.handle(new Request(`${LOGIN}${path}`, { method: "POST", headers, body: JSON.stringify(body) })))!.json()) as any;
      const made = await call("/api/sign-up", { email: EMAIL, password: PASSWORD });
      const { user, session } = made.done.session;
      await w.login.tick();
      w.mails.length = 0;
      w.clock.wait(60_000);
      expect(await call("/api/server/confirm", { user, session })).toEqual({ done: { sent: true } });
      await w.login.tick();
      const b = browser(w.sites);
      await signIn(b, EMAIL, HOST);
      const link = w.mails.at(-1)!.text.match(/(https:\/\/\S+#\S+)/)![1]!;
      const { panel } = await openLink(b, link);
      expect(panel).toContain("Sign in to confirm");
      // Neither the page nor its script signs the browser in by itself.
      const form = await b.visit(`${app}/sign-in?email=${encodeURIComponent(EMAIL)}`);
      expect(form.url).toStartWith(`${app}/sign-in?`);
      expect(form.text).toContain('name="password"');
      expect(JSON.parse((await b.send(`${app}/login-config`)).text).ask).toBe(false);
      await signIn(b, EMAIL, app);
      expect(w.login.live({ user, session })).toMatchObject({ email: EMAIL });
    }
  });

  test("a second web app's link is finished by the sign-in on its own pages", async () => {
    const w = await world();
    const headers = { "content-type": "application/json", "x-app": "photos", "x-app-key": w.key, "x-client-address": "198.51.100.20", "x-forwarded-for": "192.0.2.10", "x-version": "1" };
    const call = async (path: string, body: object) =>
      (await (await w.login.handle(new Request(`${LOGIN}${path}`, { method: "POST", headers, body: JSON.stringify(body) })))!.json()) as any;
    const { user, session } = (await call("/api/sign-up", { email: EMAIL, password: PASSWORD })).done.session;
    await w.mail();
    w.clock.wait(60_000);
    expect(await call("/api/server/confirm", { user, session })).toEqual({ done: { sent: true } });
    const { link } = await w.mail();
    const b = browser(w.sites);
    expect((await openLink(b, link)).panel).toContain("Sign in to confirm");
    expect((await signIn(b, EMAIL, PHOTOS)).to).toBe("/account/profile");
    expect(w.login.live({ user, session })).toMatchObject({ email: EMAIL });
  });
});

describe("a server ends every session of one of its users (R-APP-4)", () => {
  const server = (h: Awaited<ReturnType<typeof host>>) => ({ app: "notes", key: h.key, client: "198.51.100.20" });

  test("by the user's id, the other apps' sessions too, and the host's changes say so", async () => {
    const h = await host(), asHost = server(h);
    const made = await h.call("/api/sign-up", { email: EMAIL, password: PASSWORD }, asHost);
    const { user, session } = made.done.session as { user: string; session: string };
    const phone = await h.call("/api/sign-in/password", { email: EMAIL, password: PASSWORD });
    const seen = h.login.changes(null).number;
    const end = (more: object) => h.call("/api/server/sign-out", { user }, more);
    expect((await end({ app: "notes" })).no).toBe("refused");
    expect((await end({ app: "phone" })).no).toBe("refused");
    // Another server's app, which this user never used.
    expect((await end({ app: "web", key: "w".repeat(40) })).no).toBe("refused");
    expect(h.login.live({ user, session })).toMatchObject({ user });
    expect((await h.call("/api/account", {}, { token: phone.done.session.access })).done).toBeDefined();

    expect(await end(asHost)).toEqual({ done: {} });
    expect(h.login.live({ user, session })).toEqual({ signedOut: true });
    expect((await h.call("/api/refresh", { refresh: phone.done.session.refresh })).no).toBe("signed_out");
    expect(h.login.changes(seen).changes).toContainEqual(expect.objectContaining({ kind: "user_ended", user }));
    // With nothing left to end it says the same.
    expect(await end(asHost)).toEqual({ done: {} });
    await h.login.stop();
    h.remove();
  });

  test("one of its sessions signs out everywhere with the host's key, as before (R-SES-7)", async () => {
    const h = await host(), asHost = server(h);
    const made = await h.call("/api/sign-up", { email: EMAIL, password: PASSWORD }, asHost);
    const phone = await h.call("/api/sign-in/password", { email: EMAIL, password: PASSWORD });
    expect(await h.call("/api/sign-out", { session: made.done.session.session, everywhere: true }, asHost)).toEqual({ done: {} });
    expect((await h.call("/api/refresh", { refresh: phone.done.session.refresh })).no).toBe("signed_out");
    await h.login.stop();
    h.remove();
  });
});

test("the `words` hook replaces the sentence of the close page", async () => {
  const theirs = "Sign in within a week to keep it, together with your notes.";
  const h = await host({ hooks: { words: (s) => (s === "It is deleted after 7 days. Sign in before then to keep it." ? theirs : undefined) } });
  const b = browser({ [HOST]: h.login.handle, [LOGIN]: h.login.handle });
  await b.post(`${HOST}/sign-up`, { way: "password", email: EMAIL, password: PASSWORD });
  expect((await b.send(`${HOST}/account/close`)).text).toContain(theirs);
  await h.login.stop();
  h.remove();
});

describe("a server with all users ends the sessions of one who never signed in to it (R-APP-4, R-APP-5)", () => {
  const other = "o".repeat(40);
  const server = async (allUsers: boolean, ...more: object[]) => {
    const h = await host({ settings: { apps: [{ name: "phone", kind: "ios" },
      { name: "notes", kind: "host", address: "https://app.company.com", key: "k".repeat(40), allUsers },
      { name: "web", kind: "web", address: "https://web.company.com", key: other, allUsers }] } });
    const file = join(h.dir, "users.jsonl");
    const rita = { id: "usr_rita", email: EMAIL, confirmed: true, password: await passwords.hash(PASSWORD, asker()) };
    await Bun.write(file, [rita, ...more].map((line) => JSON.stringify(line) + "\n").join(""));
    const settings = { company: "Company", contact: "help@company.com", domain: "company.com", loginHost: "login.company.com", proxy: "none",
      folder: join(h.dir, "data"), secretFile: join(h.dir, "secret"), backupFolder: join(h.dir, "away"), apps: [{ name: "phone", kind: "ios" as const }] };
    await command(["import", file], () => {}, async () => ({ settings: check(settings, { sendMail: async () => {} }), hooks: { sendMail: async () => {} } }));
    const phone = await h.call("/api/sign-in/password", { email: EMAIL, password: PASSWORD });
    const end = (user: string, app = "notes") => h.call("/api/server/sign-out", { user }, { app, key: app === "notes" ? h.key : other, client: "198.51.100.20" });
    const refresh = () => h.call("/api/refresh", { refresh: phone.done.session.refresh });
    return { ...h, end, refresh };
  };

  for (const app of ["notes", "web"])
    test(`a user with only a phone session is signed out, and the server's changes say so (${app})`, async () => {
      const h = await server(true);
      const changes = async (after?: string) =>
        (await h.call("/api/server/changes", { after }, { app, key: app === "notes" ? h.key : other, client: "198.51.100.20" })).done;
      const seen = (await changes()).number;
      expect(await h.end("usr_rita", app)).toEqual({ done: {} });
      expect((await h.refresh()).no).toBe("signed_out");
      expect((await changes(seen)).changes).toContainEqual(expect.objectContaining({ kind: "user_ended", user: "usr_rita" }));
      expect((await h.end("usr_nobody", app)).no).toBe("refused");
      await h.login.stop();
      h.remove();
    });

  test("without all users it is refused, and the phone stays signed in", async () => {
    const h = await server(false);
    for (const app of ["notes", "web"]) expect((await h.end("usr_rita", app)).no).toBe("refused");
    expect((await h.refresh()).done.session).toBeDefined();
    await h.login.stop();
    h.remove();
  });

  test("a deleted account's id is refused", async () => {
    // As an import brings it: the id alone.
    const h = await server(true, { id: "usr_gone", deleted: true });
    expect((await h.end("usr_gone")).no).toBe("refused");
    await h.login.stop();
    h.remove();
  });
});
