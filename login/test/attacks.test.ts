// What a stranger can try, each beside the same thing done by its owner.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stepOf, totp } from "../authenticator";
import { host, minute } from "./support";

const PASSWORD = "lighthouse keeper on duty";
const rita = { email: "rita@company.com", password: PASSWORD };

describe("a stranger", () => {
  test("cannot lock a user out of their own device by flooding, also after a restart (R-SEC-2)", async () => {
    const h = await host();
    await h.call("/api/sign-up", rita);
    for (let i = 0; i < 30; i++) await h.call("/api/sign-in/password", { email: rita.email, password: `guess number ${i}` }, { device: "s", network: `203.0.113.${i % 6}` });
    for (let i = 0; i < 12; i++) await h.call("/api/sign-in/code", { email: rita.email }, { device: `s${i}`, network: "203.0.113.7" });
    for (let i = 0; i < 12; i++) await h.call("/api/code", { signIn: "sin_x.y", code: "00000000" }, { device: "s", network: "203.0.113.7" });
    expect((await h.call("/api/sign-in/password", rita, { device: "unknown", network: "203.0.113.200" })).no).toBe("limit");
    expect((await h.call("/api/sign-in/password", rita)).done.session).toBeDefined();
    await h.login.stop();
    const again = await host({ dir: h.dir, at: h.at });
    again.devices.set("own", h.devices.get("own")!);
    expect((await again.call("/api/sign-in/password", rita)).done.session).toBeDefined();
    await again.login.stop();
    h.remove();
  }, 120_000);

  test("gets no limit of its own by making up a forwarding header; users behind one server have their own", async () => {
    const h = await host();
    const wrong = (network: string, more = {}) => h.call("/api/sign-in/password", { email: "a@company.com", password: "no no no no no" }, { network, ...more });
    for (let i = 0; i < 5; i++) await wrong(`10.0.0.${i}, 203.0.113.9`);
    expect((await wrong("10.9.9.9, 203.0.113.9")).no).toBe("limit");
    // A web app's server speaks for its users, each with an address of their own.
    const behind = (client: string) => wrong("192.0.2.1", { app: "web", key: "w".repeat(40), client });
    expect((await behind("203.0.113.50")).no).toBe("wrong");
    for (let i = 0; i < 5; i++) await behind("203.0.113.51");
    expect((await behind("203.0.113.51")).no).toBe("limit");
    expect((await behind("203.0.113.52")).no).toBe("wrong");
    await h.login.stop();
    h.remove();
  }, 60_000);

  test("is refused as a web app without its key or without the user's address (R-APP-7); the host with both gets in", async () => {
    const h = await host();
    await h.call("/api/sign-up", rita);
    expect((await h.call("/api/sign-in/password", rita, { app: "notes" })).no).toBe("refused");
    expect((await h.call("/api/sign-in/password", rita, { app: "notes", key: h.key })).no).toBe("refused");
    expect((await h.call("/api/sign-in/password", rita, { app: "notes", key: "x".repeat(40), client: "198.51.100.4" })).no).toBe("refused");
    const made = await h.call("/api/sign-in/password", rita, { app: "notes", key: h.key, client: "198.51.100.4" });
    const { user, session, access } = made.done.session;

    // The host asks inside a transaction of its own database, and hears "no" right after the sign-out.
    const own = new Database(join(h.dir, "host.db"));
    const live = () => own.transaction(() => h.login.live({ user, session }))();
    expect(live()).toMatchObject({ user });
    await h.call("/api/sign-out", { refresh: made.done.session.refresh }, { app: "notes", key: h.key });
    expect(live()).toEqual({ signedOut: true });
    expect((await h.call("/api/account", {}, { token: access })).no).toBe("signed_out");
    own.close();
    await h.login.stop();
    h.remove();
  });

  test("an app that sends an old version, or none, never gets in with less (R-APP-8)", async () => {
    const h = await host();
    const made = await h.call("/api/sign-up", { email: "a@company.com", password: "password123", accept: ["common_password"] });
    await h.login.tick();
    await h.call("/api/account/confirm/code", { code: h.code("a@company.com") }, { token: made.done.session.access });
    // The address is confirmed, so this common password on an unknown device also needs a mailed code, which the app can't ask for.
    const headers = { "content-type": "application/json", "x-app": "phone", "x-forwarded-for": "198.51.100.9" };
    const response = await h.login.handle(new Request("https://login.company.com/api/sign-in/password", { method: "POST", headers, body: JSON.stringify({ email: "a@company.com", password: "password123" }) }));
    const answer = (await response!.json()) as Record<string, unknown>;
    expect(answer.done).toBeUndefined();
    expect(answer.no).toBe("update_app");
    await h.login.stop();
    h.remove();
  });

  test("with log.db broken people still sign in (R-LOG-1)", async () => {
    const h = await host();
    await h.login.stop();
    for (const file of ["log.db", "log.db-wal", "log.db-shm"]) rmSync(join(h.dir, "data", file), { force: true });
    writeFileSync(join(h.dir, "data", "log.db"), "this is not a database");
    h.at.now += minute;
    const again = await host({ dir: h.dir, at: h.at });
    expect((await again.call("/api/sign-up", rita)).done.session).toBeDefined();
    await again.login.tick();
    await again.login.stop();
    h.remove();
  });
});

// What an intruder left behind must be worth nothing after the owner acts (R-ACC-4, R-SES-3).
describe("a device that once knew the password", () => {
  const COMMON = "password123";
  const change = { password: COMMON, accept: ["common_password"] };
  async function rita() {
    const h = await host();
    const made = await h.call("/api/sign-up", { email: "rita@company.com", password: PASSWORD });
    await h.login.tick();
    const token = made.done.session.access as string;
    await h.call("/api/account/confirm/code", { code: h.code("rita@company.com") }, { token });
    const intruder = await h.call("/api/sign-in/password", { email: "rita@company.com", password: PASSWORD }, { device: "intruder", network: "203.0.113.9" });
    expect(intruder.done.session).toBeDefined();
    return { h, token, made };
  }
  /** A common password on a device that is not the user's asks for a mailed code (R-IN-2). */
  const tries = (h: Awaited<ReturnType<typeof host>>, device: string) => h.call("/api/sign-in/password", { email: "rita@company.com", password: COMMON }, { device, network: "203.0.113.9" });

  const acts: [string, (w: Awaited<ReturnType<typeof rita>>) => Promise<unknown>][] = [
    ['"Secure my account"', async ({ h, token }) => {
      await h.call("/api/account/secure", {}, { token });
      expect((await h.call("/api/account/password", change, { token })).done).toBeDefined();
    }],
    ["a new password", async ({ h, token }) => expect((await h.call("/api/account/password", change, { token })).done).toBeDefined()],
    ['"Sign out on all devices"', async ({ h, token, made }) => {
      expect((await h.call("/api/account/password", change, { token })).done).toBeDefined();
      // The intruder signs in once more, with the new password and its mailed code, and is known again.
      const asked = await tries(h, "intruder");
      await h.login.tick();
      expect((await h.call("/api/code", { signIn: asked.signIn, code: h.code("rita@company.com") }, { device: "intruder" })).done.session).toBeDefined();
      const own = await h.call("/api/sign-in/password", { email: "rita@company.com", password: COMMON });
      await h.call("/api/sign-out", { refresh: own.done.session.refresh, everywhere: true });
    }],
  ];
  for (const [what, act] of acts)
    test(`is a new device after ${what}; the one that did it is not`, async () => {
      const w = await rita();
      await act(w);
      expect((await tries(w.h, "intruder")).ask).toBe("code");
      expect((await tries(w.h, "own")).done.session).toBeDefined();
      await w.h.login.stop();
      w.h.remove();
    }, 60_000);

  test("a browser that only opened a pass is not known by it", async () => {
    const { h, token } = await rita();
    await h.call("/api/account/password", change, { token });
    const server = { app: "web", key: "w".repeat(40), client: "203.0.113.9", device: "browser" };
    const own = await h.call("/api/sign-in/password", { email: "rita@company.com", password: COMMON });
    const made = await h.call("/api/web/pass", { app: "web" }, { token: own.done.session.access });
    const taken = await h.call("/api/web/pass/take", { pass: made.done.pass }, server);
    expect((await h.call("/api/web/pass/trade", { code: taken.done.code }, server)).done.session).toBeDefined();
    expect((await h.call("/api/sign-in/password", { email: "rita@company.com", password: COMMON }, server)).ask).toBe("code");
    await h.login.stop();
    h.remove();
  }, 60_000);
});

// Rules that could be taken out with every other test green (review F29).
describe("what the owner of an account relies on", () => {
  /** A new access token for the same sign-in: it is as old a proof as before. */
  const later = async (h: Awaited<ReturnType<typeof host>>, refresh: string, minutes: number) => {
    h.at.now += minutes * minute;
    const next = (await h.call("/api/refresh", { refresh })).done.session;
    return { token: next.access as string, refresh: next.refresh as string };
  };
  async function signedUp(confirm = true) {
    const h = await host();
    const made = await h.call("/api/sign-up", rita);
    await h.login.tick();
    const session = made.done.session as { access: string; refresh: string; user: string };
    if (confirm) await h.call("/api/account/confirm/code", { code: h.code(rita.email) }, { token: session.access });
    return { h, session, as: { token: session.access } };
  }
  const end = async (h: Awaited<ReturnType<typeof host>>) => (await h.login.stop(), h.remove());

  test('"It was someone else" leaves the earlier person nothing that opens the account (R-NEW-3)', async () => {
    const { h, session, as } = await signedUp(false);
    const secret = (await h.call("/api/account/authenticator/start", {}, as)).done.secret as string;
    await h.call("/api/account/authenticator/confirm", { code: totp(secret, stepOf(h.at.now) - 1) }, as);
    const owner = { device: "owner", network: "203.0.113.5" };
    const asked = await h.call("/api/sign-in/code", { email: rita.email }, owner);
    await h.login.tick();
    expect((await h.call("/api/code", { signIn: asked.signIn, code: h.code(rita.email) }, owner)).ask).toBe("whose");
    await h.call("/api/sign-in/whose", { signIn: asked.signIn, mine: false }, owner);
    expect((await h.call("/api/account", {}, as)).no).toBe("signed_out");
    expect((await h.call("/api/refresh", { refresh: session.refresh })).no).toBe("signed_out");
    expect((await h.call("/api/sign-in/password", rita)).no).toBe("wrong");
    h.at.now += minute;
    expect((await h.call("/api/authenticator/sign-in", { email: rita.email, code: totp(secret, stepOf(h.at.now)) })).done).toBeUndefined();
    await end(h);
  }, 60_000);

  test("every change of a way in, of the address or of the account asks for a proof from the last 10 minutes (R-ACC-1)", async () => {
    const { h, session } = await signedUp();
    const calls: [string, object][] = [
      ["password", { password: "another long passphrase" }], ["passkey/options", {}], ["passkey/add", { credential: {}, label: "a" }],
      ["passkey/remove", { id: "x" }], ["authenticator/start", {}], ["authenticator/confirm", { code: "000000" }], ["authenticator/second-step", { on: true }],
      ["authenticator/remove", {}], ["email", { email: "new@company.com" }], ["provider/connect", { provider: "google" }],
      ["provider/remove", { provider: "google" }], ["secure", {}], ["close", {}],
    ];
    const as = await later(h, session.refresh, 11);
    for (const [call, body] of calls) expect([call, (await h.call(`/api/account/${call}`, body, as)).ask]).toEqual([call, "fresh_proof"]);
    await end(h);
  }, 60_000);

  test("changing the password is no new proof: the 10 minutes run on from the sign-in", async () => {
    const { h, session } = await signedUp();
    const changed = await h.call("/api/account/password", { password: "another long passphrase" }, await later(h, session.refresh, 9));
    const as = await later(h, changed.done.session.refresh, 2);
    expect((await h.call("/api/account/password", { password: "a third long passphrase" }, as)).ask).toBe("fresh_proof");
    await end(h);
  }, 60_000);

  test("a sign-in on a new device is mailed, one on a known device is not (R-ACC-5)", async () => {
    const { h } = await signedUp();
    const mails = () => h.mails.filter((m) => m.text.includes("Signed in on")).length;
    await h.call("/api/sign-in/password", rita);
    await h.login.tick();
    expect(mails()).toBe(0);
    await h.call("/api/sign-in/password", rita, { device: "new", network: "203.0.113.8" });
    await h.login.tick();
    expect(mails()).toBe(1);
    await end(h);
  }, 60_000);

  test("a web app's own session gets a pass to its own app only; an installed app's to any (R-APP-5)", async () => {
    const server = { app: "web", key: "w".repeat(40), client: "198.51.100.1" };
    const { h, as } = await signedUp();
    const web = await h.call("/api/sign-in/password", rita, server);
    const from = { ...server, token: web.done.session.access as string };
    expect((await h.call("/api/web/pass", { app: "notes" }, from)).no).toBe("refused");
    expect((await h.call("/api/web/pass", { app: "web" }, from)).done.url).toContain("web.company.com");
    // Also where the caller claims to be an installed app, whose name anyone can send.
    expect((await h.call("/api/web/pass", { app: "notes" }, { token: from.token, app: "phone" })).no).toBe("refused");
    expect((await h.call("/api/web/pass", { app: "notes" }, as)).done.url).toContain("app.company.com");
    await end(h);
  }, 60_000);

  test('"Switch from A to B?" names the account offered by no address that nobody confirmed', async () => {
    const server = { app: "web", key: "w".repeat(40), client: "198.51.100.1" };
    const { h, as } = await signedUp();
    const other = await h.call("/api/sign-up", { email: "boss@company.com", password: PASSWORD }, { device: "their" });
    const mine = await h.call("/api/web/pass", { app: "web" }, as);
    const taken = await h.call("/api/web/pass/take", { pass: mine.done.pass }, server);
    const open = await h.call("/api/web/pass/trade", { code: taken.done.code }, server);
    const theirs = await h.call("/api/web/pass", { app: "web" }, { token: other.done.session.access, device: "their" });
    const asked = await h.call("/api/web/pass/take", { pass: theirs.done.pass, session: open.done.session.session }, server);
    expect(asked).toMatchObject({ ask: "switch", from: rita.email, to: "another account" });
    await end(h);
  }, 60_000);
});

