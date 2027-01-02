// What keeps the login up and what stops guessing without end: the address, the body, the budget, the day's stop and
// the mail guards (R-APP-7, R-LIM-5, R-LIM-10, R-LIM-11, R-LIM-12).
import { Database } from "bun:sqlite";
import type { Server } from "bun";
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { command } from "../command";
import { openDb } from "../db";
import { openKeys } from "../db/keys";
import { limitBook } from "../limits";
import { address, readBody, requestBudget } from "../front";
import type { Letter } from "../mail";
import { defaults, type Settings } from "../settings";
import { day, host, minute } from "./support";
import { browser, closesAfterEach, HOST, LOGIN, PHOTOS, world } from "./web-support";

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
type Host = Awaited<ReturnType<typeof host>>;

const count = (h: Host, table: string) => {
  const db = new Database(join(h.dir, "data", "login.db"), { readonly: true });
  try {
    return (db.query(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n;
  } finally {
    db.close();
  }
};
const raw = (h: Host, path: string, headers: Record<string, string> = {}, body: BodyInit = "{}", at = "https://login.company.com") =>
  h.login.handle(new Request(`${at}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-app": "phone", "x-version": "1", ...headers }, body }));
const from = (network: string) => ({ "x-forwarded-for": network });
/** Wrong passwords from one network, one address each, a device of nobody's. */
async function guesses(h: Host, n: number, network: string) {
  let last: Record<string, any> = {};
  for (let i = 0; i < n; i++) {
    // 30 in a quarter is the shorter count (R-LIM-5).
    if (i && i % 30 === 0) h.at.now += 16 * minute;
    last = await h.call("/api/sign-in/password", { email: `nobody${i}@elsewhere.org`, password: "not it at all" }, { network, device: `guess${network}` });
  }
  return last;
}
const PASSWORD = "lighthouse keeper on duty";
async function account(h: Host, email = "rita@company.com") {
  const made = await h.call("/api/sign-up", { email, password: PASSWORD }, { network: "192.0.2.1" });
  await h.login.tick();
  await h.call("/api/account/confirm/code", { code: h.code(email) }, { token: made.done.session.access });
  return made.done.session as { user: string; access: string; refresh: string };
}

describe("whose request it is (R-APP-7)", () => {
  test("is one address: the last entry, without a port or brackets", () => {
    expect(address("10.0.0.5, 203.0.113.9")).toBe("203.0.113.9");
    expect(address("203.0.113.9:51234")).toBe("203.0.113.9");
    expect(address("[2001:db8::1]:443")).toBe("2001:db8::1");
    expect(address("2001:db8::1")).toBe("2001:db8::1");
    for (const none of [null, "", "unknown", "203.0.113", "rita"]) expect(address(none)).toBeNull();
  });

  test("a request that did not come through the named proxy is refused, calls and pages alike", async () => {
    const h = await open();
    for (const headers of [{}, from("unknown")] as Record<string, string>[]) {
      expect((await raw(h, "/api/ways", headers))!.status).toBe(403);
      expect((await h.login.handle(new Request("https://app.company.com/sign-in", { headers })))!.status).toBe(403);
      expect((await h.login.handle(new Request("https://login.company.com/undo", { headers })))!.status).toBe(403);
    }
    expect((await raw(h, "/api/ways", from("203.0.113.9:4000")))!.status).toBe(200);
    // Files are served whatever came before them, and the project's own routes are not the login's to refuse.
    expect((await h.login.handle(new Request("https://app.company.com/login-assets/login.css")))!.status).toBe(200);
    expect(await h.login.handle(new Request("https://app.company.com/notes"))).toBeNull();
  });

  test("a server says whose a call that counts a try is, or the call is refused", async () => {
    const h = await open();
    const server = { app: "web", key: "w".repeat(40) };
    expect((await h.call("/api/code", { signIn: "x", code: "1" }, server)).no).toBe("refused");
    expect((await h.call("/api/code", { signIn: "x", code: "1" }, { ...server, client: "not an address" })).no).toBe("refused");
    expect((await h.call("/api/code", { signIn: "x", code: "1" }, { ...server, client: "203.0.113.7" })).no).toBe("link_over");
    expect((await h.call("/api/server/changes", {}, server)).done).toBeDefined();
  });
});

describe("a request costs nothing before it is counted", () => {
  test("no device row until a sign-in, a token that can't be made up, an old token still good", async () => {
    const h = await open();
    for (let i = 0; i < 20; i++) await h.call("/api/ways", {}, { device: `d${i}` });
    expect(count(h, "devices")).toBe(0);
    await account(h);
    expect(count(h, "devices")).toBe(1);
    const token = h.devices.get("own")!;
    const [version, id, random, mark] = token.split(".");
    const forged = [version, id, random, `${mark!.slice(1)}A`].join(".");
    const known = await h.call("/api/sign-in/password", { email: "rita@company.com", password: PASSWORD });
    expect(known.done.session).toBeDefined();
    h.devices.set("thief", forged);
    await h.call("/api/ways", {}, { device: "thief" });
    expect(h.devices.get("thief")).not.toBe(forged);
    // A token of 1.0, known only by its digest.
    const db = new Database(join(h.dir, "data", "login.db"));
    const { openKeys } = await import("../db/keys");
    db.run("UPDATE devices SET token_digest = ?", [openKeys(join(h.dir, "secret")).digest("device", "an-old-token")]);
    db.close();
    h.devices.set("old", "an-old-token");
    await h.call("/api/ways", {}, { device: "old" });
    expect(h.devices.get("old")).toBe("an-old-token");
  });

  test("a body over 64 KB is not read, whatever the request says of its length", async () => {
    let pulled = 0;
    const endless = () => new ReadableStream({ pull(c) { pulled += 16_384; c.enqueue(new Uint8Array(16_384).fill(97)); } });
    expect(await readBody(new Request("https://x.test", { method: "POST", body: endless() }))).toBeNull();
    expect(pulled).toBeLessThan(200_000);
    expect(await readBody(new Request("https://x.test", { method: "POST", body: "a=1" }))).toBe("a=1");
    const h = await open();
    pulled = 0;
    expect(((await (await raw(h, "/api/ways", from("10.0.0.1"), endless()))!.json()) as any).no).toBe("invalid");
    for (const page of ["https://app.company.com/sign-in", "https://login.company.com/undo"]) {
      const headers = { ...from("10.0.0.1"), origin: new URL(page).origin };
      const answer = await h.login.handle(new Request(page, { method: "POST", headers, body: endless() }));
      expect([403, 413]).toContain(answer!.status);
    }
    expect(pulled).toBeLessThan(1_000_000);
  });

  test("passkey sheets nobody finished go with the daily tidying", async () => {
    const h = await open();
    for (let i = 0; i < 3; i++) await h.call("/api/passkey/options", {}, { app: "notes", key: h.key, client: "203.0.113.5" });
    const left = count(h, "sign_ins");
    expect(left).toBe(3);
    h.at.now += 2 * day;
    await h.login.tick();
    expect(count(h, "sign_ins")).toBe(0);
  });
});

describe("requests of one network in a minute (R-LIM-11)", () => {
  test("the budget counts per minute and forgets", () => {
    let at = 0;
    const b = requestBudget(3, () => at, 2);
    expect([b.take("a"), b.take("a"), b.take("a"), b.take("a")]).toEqual([0, 0, 0, minute]);
    expect(b.turnedAway()).toBe(1);
    at += minute;
    expect(b.take("a")).toBe(0);
    b.take("b");
    b.take("c");
    expect(b.size).toBeLessThanOrEqual(2);
  });

  test("one too many is turned away with a time, writes no row, and another network goes on", async () => {
    const h = await open({ settings: { limits: { networkRequestsPerMinute: 5 } } });
    for (let i = 0; i < 5; i++) expect((await raw(h, "/api/ways", from("203.0.113.9")))!.status).toBe(200);
    const over = (await raw(h, "/api/ways", from("203.0.113.9")))!;
    expect(over.status).toBe(429);
    expect(over.headers.get("retry-after")).toBe("60");
    expect(await over.json()).toMatchObject({ no: "limit", say: "Too many requests from here. Try again in a minute.", wait: 60 });
    expect((await raw(h, "/api/ways", from("203.0.113.10")))!.status).toBe(200);
    const page = (await h.login.handle(new Request("https://app.company.com/sign-in", { headers: from("203.0.113.9") })))!;
    expect(page.status).toBe(429);
    expect(await page.text()).toContain("Too many requests from here.");
    await h.login.tick();
    const log = new Database(join(h.dir, "data", "log.db"), { readonly: true });
    expect(log.query("SELECT count(*) n FROM rows WHERE result = 'no:limit' OR result = '429'").get()).toEqual({ n: 0 });
    expect(log.query("SELECT sum(count) n FROM days WHERE result = 'no:limit'").get()).toEqual({ n: 2 });
    log.close();
    h.at.now += minute;
    expect((await raw(h, "/api/ways", from("203.0.113.9")))!.status).toBe(200);
  });

  test("a signed-in call is its account's: a shared address does not stop the signed in", async () => {
    const h = await open({ settings: { limits: { networkRequestsPerMinute: 3 } } });
    const s = await account(h);
    const other = await account(h, "tom@company.com");
    h.at.now += minute;
    for (let i = 0; i < 4; i++) await raw(h, "/api/ways", from("203.0.113.9"));
    const net = { network: "203.0.113.9" };
    for (let i = 0; i < 3; i++) expect((await h.call("/api/account", {}, { ...net, token: s.access })).done).toBeDefined();
    expect((await h.call("/api/account", {}, { ...net, token: s.access })).no).toBe("limit");
    expect((await h.call("/api/account", {}, { ...net, token: other.access })).done).toBeDefined();
    let refresh = other.refresh;
    for (let i = 0; i < 2; i++) refresh = (await h.call("/api/refresh", { refresh }, net)).done.session.refresh;
    expect((await h.call("/api/refresh", { refresh }, net)).no).toBe("limit");
    expect((await h.call("/api/refresh", { refresh: "made.up.token.x" }, net)).no).toBe("limit");
  });

  test("a sign-up of one's own buys no way past the number: its requests stay within the account's", async () => {
    const h = await open({ settings: { limits: { networkRequestsPerMinute: 20 } } });
    const s = await account(h);
    h.at.now += minute;
    let taken = 0;
    for (let i = 0; i < 100; i++) {
      const answer = await h.call("/api/passkey/options", {}, { network: "203.0.113.9", token: s.access });
      if (answer.no === "limit") break;
      taken++;
    }
    expect(taken).toBe(20);
  });

  test("a live sign-in makes any request its account's, sign-out too; a dead or made-up one buys nothing", async () => {
    const h = await open({ settings: { limits: { networkRequestsPerMinute: 3 } } });
    const s = await account(h);
    const net = { network: "203.0.113.9" };
    const tablet = (await h.call("/api/sign-in/password", { email: "rita@company.com", password: PASSWORD }, { network: "192.0.2.7", device: "tablet" })).done.session;
    h.at.now += minute;
    for (let i = 0; i < 3; i++) await raw(h, "/api/ways", from(net.network));
    expect((await h.call("/api/ways", {}, net)).no).toBe("limit");
    expect((await h.call("/api/ways", {}, { ...net, token: "made.up.token.x" })).no).toBe("limit");
    expect((await h.call("/api/sign-out", { refresh: "made.up.token.x" }, net)).no).toBe("limit");
    expect((await h.call("/api/ways", {}, { ...net, token: s.access })).done).toBeDefined();
    expect((await h.call("/api/sign-out", { refresh: s.refresh, everywhere: true }, net)).done).toBeDefined();
    expect((await h.call("/api/refresh", { refresh: tablet.refresh }, { network: "192.0.2.7" })).no).toBe("signed_out");
    // The sign-in that has ended is nobody's again.
    expect((await h.call("/api/ways", {}, { ...net, token: s.access })).no).toBe("limit");
  });

  test("a signed-in browser opens its account page, on either server, and the login's pages, at a busy address", async () => {
    const w = await world({ home: "/", limits: { networkRequestsPerMinute: 40 } }), rita = browser(w.sites), others = browser(w.sites);
    await w.confirmed(rita);
    await rita.visit(`${PHOTOS}/sign-in`);
    w.clock.wait(16 * minute);
    for (let i = 0; i < 40; i++) await others.send(`${HOST}/forgot`);
    for (const address of [`${HOST}/forgot`, `${LOGIN}/trip`, `${PHOTOS}/sign-in`]) expect((await others.send(address)).status).toBe(429);
    const account = await rita.send(`${PHOTOS}/account`);
    expect(account.status).toBe(200);
    expect(account.text).toContain("Your account");
    expect((await rita.send(`${HOST}/account`)).status).toBe(200);
    expect((await rita.send(`${LOGIN}/trip`)).status).toBe(200);
  }, 120_000);

  test("many accounts from one network do not add up without end: ten times the number for the signed in", async () => {
    const h = await open({ settings: { limits: { networkRequestsPerMinute: 3 } } });
    const all = [];
    for (let i = 0; i < 12; i++) {
      all.push(await account(h, `p${i}@company.com`));
      h.at.now += 21_000;
    }
    let taken = 0;
    for (const s of all) for (let i = 0; i < 3; i++) taken += (await h.call("/api/account", {}, { network: "203.0.113.9", token: s.access })).done ? 1 : 0;
    expect(taken).toBe(30);
  }, 120_000);

  test("IPv6: one /48 has one budget of four times the number, however many /64 it uses", async () => {
    const h = await open({ settings: { limits: { networkRequestsPerMinute: 5 } } });
    let taken = 0;
    for (let i = 0; i < 100; i++) if ((await raw(h, "/api/ways", from(`2001:db8:1:${i.toString(16)}::1`)))!.status === 200) taken++;
    expect(taken).toBe(20);
    expect((await raw(h, "/api/ways", from("2001:db8:2::1")))!.status).toBe(200);
    for (let i = 0; i < 100; i++) await h.login.handle(new Request("https://app.company.com/sign-in", { headers: from(`2001:db8:3:${i.toString(16)}::1`) }));
    expect((await h.login.handle(new Request("https://app.company.com/sign-in", { headers: from("2001:db8:3:999::1") })))!.status).toBe(429);
  });

  test("without a proxy, a request whose server was not handed over is refused, not counted as everybody's", async () => {
    const h = await open({ settings: { proxy: "none" } });
    const call = () => raw(h, "/api/ways");
    expect((await call())!.status).toBe(403);
    expect((await h.login.handle(new Request("https://app.company.com/sign-in")))!.status).toBe(403);
    const server = { requestIP: () => ({ address: "203.0.113.9", family: "IPv4", port: 1 }) } as unknown as Server<unknown>;
    const request = new Request("https://login.company.com/api/ways", { method: "POST", headers: { "content-type": "application/json", "x-app": "phone", "x-version": "1" }, body: "{}" });
    expect((await h.login.handle(request, server))!.status).toBe(200);
  });

  test("a server's calls count against the user's address it passes on, and its pages say so", async () => {
    const w = await world(), photos = browser(w.sites);
    for (let i = 0; i < 700; i++) await w.login.handle(new Request(`${LOGIN}/api/ways`, { method: "POST", headers: { "content-type": "application/json", "x-app": "files", "x-forwarded-for": "198.51.100.7" }, body: "{}" }));
    // The browser of the tests sits at 198.51.100.7, and so does the call the Photos server makes for it.
    const page = await photos.send(`${PHOTOS}/sign-up`);
    expect(page.status).toBe(429);
    expect(page.text).toContain("Too many requests from here.");
    expect(page.headers.get("retry-after")).toBeTruthy();
  }, 120_000);

  test("a forgotten tab stops asking", async () => {
    const script = await Bun.file(join(import.meta.dir, "..", "web", "assets", "enhance.js")).text();
    expect(script).toContain("document.hidden");
    expect(script).toContain("dataset.minutes");
  });
});

describe("a network with many wrong tries (R-LIM-10)", () => {
  test("its new devices type no password for up to a day; everything else goes on", async () => {
    const h = await open();
    const rita = await account(h);
    await h.call("/api/sign-in/password", { email: "rita@company.com", password: PASSWORD }, { network: "203.0.113.9", device: "hers" });
    h.at.now += minute;
    expect((await guesses(h, 100, "203.0.113.9")).no).toBe("wrong");
    h.at.now += 16 * minute;
    const stopped = await h.call("/api/sign-in/password", { email: "rita@company.com", password: PASSWORD }, { network: "203.0.113.9", device: "new" });
    expect(stopped).toMatchObject({ no: "limit", also: "Too many wrong tries from here. Get a code by email.", field: "password" });
    expect(stopped.say).toMatch(/^Try again in \d+ hours\.$/);
    // Another network, her own device there, the mailed code and link, and whoever is signed in.
    expect((await h.call("/api/sign-in/password", { email: "rita@company.com", password: PASSWORD }, { network: "203.0.113.10", device: "new" })).done).toBeDefined();
    expect((await h.call("/api/sign-in/password", { email: "rita@company.com", password: PASSWORD }, { network: "203.0.113.9", device: "hers" })).done).toBeDefined();
    const asked = await h.call("/api/sign-in/code", { email: "rita@company.com" }, { network: "203.0.113.9", device: "new" });
    await h.login.tick();
    expect((await h.call("/api/code", { signIn: asked.signIn, code: h.code("rita@company.com") }, { network: "203.0.113.9", device: "new" })).done).toBeDefined();
    expect((await h.call("/api/refresh", { refresh: rita.refresh }, { network: "203.0.113.9" })).done).toBeDefined();
    // The app's code on its own is a typed secret too.
    expect((await h.call("/api/authenticator/sign-in", { email: "rita@company.com", code: "000000" }, { network: "203.0.113.9", device: "newer" })).no).toBe("limit");
    h.at.now += day;
    expect((await h.call("/api/sign-in/password", { email: "rita@company.com", password: PASSWORD }, { network: "203.0.113.9", device: "newest" })).done).toBeDefined();
  }, 240_000);

  test("a trusted network is left out, and the command on the server lifts one", async () => {
    const h = await open({ settings: { trustedNetworks: ["198.18.0.0/15"], limits: { networkWrongPerDay: 3 } } });
    await account(h);
    await guesses(h, 5, "198.18.0.7");
    expect((await h.call("/api/sign-in/password", { email: "rita@company.com", password: PASSWORD }, { network: "198.18.0.7", device: "new" })).done).toBeDefined();
    await guesses(h, 3, "203.0.113.9");
    const rita = () => h.call("/api/sign-in/password", { email: "rita@company.com", password: PASSWORD }, { network: "203.0.113.9", device: "another" });
    expect((await rita()).no).toBe("limit");
    const settings = { company: "Company", contact: "help@company.com", domain: "company.com", loginHost: "login.company.com", proxy: "x-forwarded-for",
      folder: join(h.dir, "data"), secretFile: join(h.dir, "secret"), backupFolder: join(h.dir, "away"), apps: [{ name: "phone", kind: "ios" }] } as Settings;
    const said: string[] = [];
    const load = async () => ({ settings: (await import("../settings")).check(settings, { sendMail: async () => {} }), hooks: { sendMail: async (_: Letter) => {} } });
    await command(["lift", "203.0.113.9"], (line) => said.push(line), load);
    expect(said[0]).toContain("Lifted");
    expect((await rita()).done).toBeDefined();
    await expect(command(["lift", "the office"], () => {}, load)).rejects.toThrow("address");
  }, 120_000);

  test("a trusted network's wrong tries stop nobody, show nowhere and warn nobody", async () => {
    for (const trustedNetworks of [["127.0.0.0/8"], ["198.51.100.0/24"]]) {
      const h = await open({ settings: { trustedNetworks, limits: { networkWrongPerDay: trustedNetworks[0]!.startsWith("127") ? 1 : 2, networkRequestsPerMinute: 1000 } } });
      await account(h);
      const from = trustedNetworks[0]!.replace(/0\/\d+$/, "7");
      await guesses(h, 3, from);
      expect((await h.call("/api/sign-in/password", { email: "rita@company.com", password: PASSWORD }, { network: from, device: "new" })).done).toBeDefined();
      h.at.now += 2 * minute;
      await h.login.tick();
      expect(h.mails.filter((m) => m.subject === "Sign-in is being held back for some networks")).toHaveLength(0);
      const db = openDb(join(h.dir, "data", "login.db"));
      expect(limitBook(db, openKeys(join(h.dir, "secret")), { ...defaults, networkWrongPerDay: 1 }, trustedNetworks).stopped24()).toBe(0);
      db.close();
    }
  }, 120_000);

  test("IPv6: a /48 is counted as well, at four times the number", async () => {
    const h = await open({ settings: { limits: { networkWrong: 2, networkWrongPerDay: 100 } } });
    const wrong = (network: string) => h.call("/api/sign-in/password", { email: `x${network}@elsewhere.org`, password: "not it" }, { network, device: network });
    for (let i = 0; i < 8; i++) expect((await wrong(`2001:db8:1:${i}::1`)).no).toBe("wrong");
    expect((await wrong("2001:db8:1:99::1")).no).toBe("limit");
    expect((await wrong("2001:db8:2:99::1")).no).toBe("wrong");
  });

  test("the operators are told, once an hour, and the count is shown", async () => {
    const h = await open({ settings: { limits: { networkWrongPerDay: 3, networkRequestsPerMinute: 1000 } } });
    await guesses(h, 3, "203.0.113.9");
    h.at.now += minute;
    await h.login.tick();
    h.at.now += 2 * minute;
    await h.login.tick();
    const told = h.mails.filter((m) => m.subject === "Sign-in is being held back for some networks");
    expect(told).toHaveLength(1);
    expect(told[0]!.to).toBe("help@company.com");
    expect(told[0]!.text).toContain("1 networks are stopped now");
  });
});

describe("mail cannot be used up by strangers (R-LIM-5, R-LIM-12)", () => {
  test("a hundred requests a day from one network, for every address", async () => {
    const h = await open({ settings: { limits: { networkMailsPerDay: 4, networkMails: 100 } } });
    await account(h);
    const ask = (email: string) => h.call("/api/sign-in/code", { email }, { network: "203.0.113.9", device: "stranger" });
    for (let i = 0; i < 4; i++) expect((await ask(`m${i}@elsewhere.org`)).ask).toBe("code");
    for (const email of ["late@elsewhere.org", "rita@company.com"]) {
      const over = await ask(email);
      expect(over).toMatchObject({ no: "limit", also: "Too many requests from here." });
      expect(over.say).toMatch(/^Try again in \d+ hours\.$/);
    }
  });

  test("a send again that a day's number refuses leaves the mail that came usable", async () => {
    for (const settings of [{ limits: { networkMailsPerDay: 1 } }, { mailsADay: 1 }]) {
      const h = await open({ settings });
      const net = { network: "203.0.113.9", device: "new" };
      const first = await h.call("/api/sign-up", { email: "new@elsewhere.org" }, net);
      await h.login.tick();
      const code = h.code("new@elsewhere.org");
      h.at.now += 30_000;
      expect((await h.call("/api/sign-in/code", { signIn: first.signIn }, net)).no).toBe("limit");
      await h.login.tick();
      expect(h.mails.filter((m) => m.to === "new@elsewhere.org")).toHaveLength(1);
      expect((await h.call("/api/code", { signIn: first.signIn, code }, net)).no).toBeUndefined();
    }
  });

  test("the operators hear once when four fifths of the day's number are gone", async () => {
    const h = await open({ settings: { mailsADay: 10 } });
    for (let i = 0; i < 9; i++) {
      await h.call("/api/sign-in/code", { email: `m${i}@elsewhere.org` }, { network: `203.0.113.${i}`, device: `s${i}` });
      await h.login.tick();
    }
    h.at.now += 2 * 60 * minute;
    await h.login.tick();
    await h.login.tick();
    expect(h.mails.filter((m) => m.subject === "The day's mail is nearly used up")).toHaveLength(1);
  });

  test("a sign-up attempt counts, also for an address that has an account (R-LIM-5)", async () => {
    const h = await open({ settings: { limits: { networkAccounts: 3 } } });
    await account(h);
    const probe = () => h.call("/api/sign-up", { email: "rita@company.com", password: PASSWORD }, { network: "203.0.113.9", device: "probe" });
    for (let i = 0; i < 3; i++) expect((await probe()).no).toBe("taken");
    expect((await probe()).no).toBe("limit");
  });
});

describe("right passwords keep nobody else out (R-LIM-13)", () => {
  test("accounts of one's own, pressed from one address, leave room for others, and Busy is no wrong try", async () => {
    const h = await open({ settings: { limits: { networkAccounts: 100, networkMails: 100 } } });
    await account(h);
    const theirs = Array.from({ length: 8 }, (_, i) => `their${i}@elsewhere.org`);
    for (const [i, email] of theirs.entries()) await h.call("/api/sign-up", { email, password: PASSWORD }, { network: `192.0.2.${i + 10}` });
    const press = Array.from({ length: 80 }, (_, i) =>
      h.call("/api/sign-in/password", { email: theirs[i % 8]!, password: PASSWORD }, { network: i % 2 ? "203.0.113.1" : "203.0.113.2", device: `their${i % 8}` }));
    const rita = await h.call("/api/sign-in/password", { email: "rita@company.com", password: PASSWORD }, { network: "198.51.100.9" });
    expect(rita.done).toBeDefined();
    const answers = await Promise.all(press);
    expect(answers.filter((a) => a.say === "Busy. Try again in a moment.").length).toBeGreaterThan(0);
    expect(count(h, "tries WHERE what IN ('wrong', 'password-row', 'password-hour')")).toBe(0);
  }, 120_000);

  test("Busy does not end the run of wrong passwords", async () => {
    const h = await open();
    await account(h);
    const net = { network: "203.0.113.9", device: "stranger" };
    const wrong = () => h.call("/api/sign-in/password", { email: "rita@company.com", password: "not it at all" }, net);
    for (let i = 0; i < 4; i++) expect((await wrong()).no).toBe("wrong");
    // Eight places of this network are taken while the next try for this address asks.
    const others = Array.from({ length: 8 }, (_, i) => h.call("/api/sign-in/password", { email: `n${i}@elsewhere.org`, password: "not it at all" }, net));
    expect((await wrong()).say).toBe("Busy. Try again in a moment.");
    await Promise.all(others);
    expect((await wrong()).no).toBe("wrong");
    expect((await wrong()).no).toBe("limit");
  }, 60_000);
});

describe("a sign-up's mail and an unconfirmed account's notices are counted (R-LIM-4 to R-LIM-6)", () => {
  const net = (network: string, device = network) => ({ network, device });
  const signUp = (h: Host, email: string, network = "203.0.113.9") => h.call("/api/sign-up", { email, password: PASSWORD }, net(network));
  const sent = async (h: Host, to?: string) => {
    for (let i = 0; i < 3; i++) await h.login.tick();
    return h.mails.filter((m) => !to || m.to === to).length;
  };

  test("over a network's mails the account is made, the answer says the letter waits, and it can be sent later", async () => {
    const h = await open({ settings: { limits: { networkMails: 2 } } });
    for (const i of [0, 1]) expect((await signUp(h, `m${i}@elsewhere.org`)).done.session.offer).toBe("confirm_email");
    const third = (await signUp(h, "new@elsewhere.org")).done.session;
    expect(third).toMatchObject({ said: "We couldn’t send the confirmation mail now. Send it later from your account.", email_unconfirmed: "new@elsewhere.org" });
    expect(third.offer).toBeUndefined();
    expect(await sent(h)).toBe(2);
    // Its own device counts by its network as long as nobody confirmed the address.
    expect((await h.call("/api/account/confirm", {}, { ...net("203.0.113.9"), token: third.access })).no).toBe("limit");
    h.at.now += 16 * minute;
    const later = await h.call("/api/sign-in/password", { email: "new@elsewhere.org", password: PASSWORD }, net("198.51.100.2", "203.0.113.9"));
    expect((await h.call("/api/account/confirm", {}, { ...net("198.51.100.2", "203.0.113.9"), token: later.done.session.access })).ask).toBe("code");
    expect(await sent(h, "new@elsewhere.org")).toBe(1);
  });

  test("sign-ups with made-up addresses use no more of the company's day than one network may", async () => {
    const h = await open({ settings: { mailsADay: 20, limits: { networkMailsPerDay: 3 } } });
    for (let i = 0; i < 10; i++) expect((await signUp(h, `m${i}@elsewhere.org`)).done).toBeDefined();
    expect(await sent(h)).toBe(3);
    expect((await h.call("/api/sign-in/code", { email: "rita@company.com" }, net("198.51.100.2"))).ask).toBe("code");
  }, 20_000); // ten password hashings: about 5 s, which is the runner's own default

  test("the company's last mail is promised once, whether or not it has left yet", async () => {
    for (const leaves of [true, false]) {
      const h = await open({ settings: { mailsADay: 1 } });
      const first = (await signUp(h, "first@elsewhere.org")).done.session;
      if (leaves) await sent(h);
      const second = (await signUp(h, "second@elsewhere.org", "198.51.100.2")).done.session;
      expect(first.offer).toBe("confirm_email");
      expect(second.offer).toBeUndefined();
      expect(second.said).toContain("Send it later");
      await sent(h);
      // The other mail there is tells the operators that the day's number is nearly gone (R-LIM-12).
      expect(h.mails.filter((m) => m.to.endsWith("@elsewhere.org"))).toHaveLength(1);
    }
  });

  test("a mail that never leaves keeps its place in the day, for that day", async () => {
    const h = await open({ settings: { mailsADay: 2 }, send: async () => { throw new Error("away"); } });
    const ask = (email: string, network: string) => h.call("/api/sign-in/code", { email }, net(network));
    expect((await ask("first@elsewhere.org", "203.0.113.9")).ask).toBe("code");
    expect((await ask("second@elsewhere.org", "198.51.100.2")).ask).toBe("code");
    await h.login.tick();
    h.at.now += 11 * minute;
    await h.login.tick();
    expect((await ask("third@elsewhere.org", "192.0.2.3")).say).toBe("No more mail today.");
    h.at.now += 24 * 60 * minute;
    expect((await ask("third@elsewhere.org", "192.0.2.3")).ask).toBe("code");
  });

  test("a code that runs out while its sender is still answering keeps its place", async () => {
    const started = Promise.withResolvers<void>(), answer = Promise.withResolvers<void>();
    const h = await open({ settings: { mailsADay: 2 }, send: async () => { started.resolve(); await answer.promise; } });
    const ask = (email: string, network: string) => h.call("/api/sign-in/code", { email }, net(network));
    expect((await ask("first@elsewhere.org", "203.0.113.9")).ask).toBe("code");
    const sending = h.login.tick();
    await started.promise;
    h.at.now += 11 * minute;
    // Of a day of two, one place is left, not two. (With a day of one, the operators' warning would fill it anyway.)
    expect((await ask("second@elsewhere.org", "198.51.100.2")).ask).toBe("code");
    expect((await ask("third@elsewhere.org", "192.0.2.3")).say).toBe("No more mail today.");
    answer.resolve();
    await sending;
  });

  test("a password changed again and again mails an unconfirmed address five times in a quarter, and no more of the day", async () => {
    const h = await open({ settings: { mailsADay: 8 } });
    const token = (await signUp(h, "victim@elsewhere.org")).done.session.access as string;
    let as = token;
    for (let i = 0; i < 12; i++) {
      const changed = await h.call("/api/account/password", { password: `${PASSWORD} ${i}` }, { ...net("203.0.113.9"), token: as });
      expect(changed.done).toBeDefined();
      as = changed.done.session?.access ?? as;
    }
    // The confirmation, and five notices asked from the account's own device (R-LIM-4).
    expect(await sent(h, "victim@elsewhere.org")).toBe(6);
    expect((await h.call("/api/sign-in/code", { email: "rita@company.com" }, net("198.51.100.2"))).ask).toBe("code");
  }, 60_000);

  test("a confirmed address gets every notice", async () => {
    const h = await open();
    const made = await account(h);
    let as = made.access;
    for (let i = 0; i < 8; i++) {
      const changed = await h.call("/api/account/password", { password: `${PASSWORD} ${i}` }, { token: as, network: "192.0.2.1" });
      expect(changed.done).toBeDefined();
      as = changed.done.session?.access ?? as;
    }
    await sent(h);
    expect(h.mails.filter((m) => m.subject === "Password changed")).toHaveLength(8);
  }, 60_000);
});

test("on the pages, a sign-up whose mail may not go lands on the account and says so (R-NEW-1)", async () => {
  const w = await world({ home: "/", limits: { networkMails: 1 } });
  await browser(w.sites).post(`${HOST}/sign-up`, { way: "password", email: "other@elsewhere.org", password: PASSWORD });
  const b = browser(w.sites);
  const to = (await w.signUp(b)).to!;
  expect(to).toBe("/account");
  expect((await b.send(`${HOST}${to}`)).text).toContain("Send it later from your account.");
  const again = await b.post(`${HOST}/account/confirm`, { as: (w.login.who(w.request(HOST, b)) as { user: string }).user }, `${HOST}/account`);
  expect((await b.send(`${HOST}${again.to}`)).text).toContain("Try again in");
}, 60_000);
