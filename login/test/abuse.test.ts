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
  test("over a network's day of mails, an address with an account is still mailed, others not, and all read the same (R-LIM-5)", async () => {
    const h = await open({ settings: { limits: { networkMailsPerDay: 4, networkMails: 100 } } });
    await account(h);
    const ask = (email: string, purpose?: "reset") => h.call("/api/sign-in/code", { email, ...(purpose ? { purpose } : {}) }, { network: "203.0.113.9", device: "shared" });
    const within = await ask("m0@elsewhere.org");
    for (let i = 1; i < 4; i++) await ask(`m${i}@elsewhere.org`);
    h.at.now += minute;
    await h.login.tick();
    const before = h.mails.length;
    const unknown = await ask("late@elsewhere.org"), known = await ask("rita@company.com", "reset");
    // The same answer for both, the one within the number gave, and the word that mail is slow.
    for (const answer of [unknown, known]) expect(Object.keys(answer).sort()).toEqual([...Object.keys(within), "also"].sort());
    await h.login.tick();
    expect(h.mails.slice(before).map((m) => m.to)).toEqual(["rita@company.com"]);
    expect((await h.call("/api/code", { signIn: known.signIn, code: h.code("rita@company.com") }, { network: "203.0.113.9", device: "shared" })).no).toBeUndefined();
  });

  test("over a network's day of mails, every form that waits for one says mail is slow, account or not (R-LIM-12)", async () => {
    const h = await open({ settings: { limits: { networkMailsPerDay: 1 } } });
    await account(h);
    const net = { network: "203.0.113.9", device: "shared" };
    expect((await h.call("/api/sign-in/code", { email: "first@elsewhere.org" }, net)).also).toBeUndefined();
    const slow = "Mail is slow today. If nothing comes, use a password or another way.";
    for (const email of ["new@elsewhere.org", "rita@company.com"]) {
      expect((await h.call("/api/sign-up", { email }, net)).also).toBe(slow);
      const asked = await h.call("/api/sign-in/code", { email }, net);
      expect(asked.also).toBe(slow);
      expect((await h.call("/api/sign-in/code", { signIn: asked.signIn }, net)).also).toBe(slow);
    }
  });

  test("the last fifth of the day is for accounts that exist, the screen says the same to all, the operators hear once", async () => {
    const h = await open({ settings: { mailsADay: 10 } });
    await account(h);
    for (let i = 0; i < 9; i++) {
      await h.call("/api/sign-in/code", { email: `m${i}@elsewhere.org` }, { network: `203.0.113.${i}`, device: `s${i}` });
      await h.login.tick();
    }
    const strangers = () => h.mails.filter((m) => m.to.endsWith("@elsewhere.org")).length;
    const sent = strangers();
    expect(sent).toBeLessThan(9);
    const unknown = await h.call("/api/sign-in/code", { email: "late@elsewhere.org" }, { network: "203.0.113.90", device: "late" });
    const known = await h.call("/api/sign-in/code", { email: "rita@company.com" }, { network: "203.0.113.91", device: "late2" });
    for (const answer of [unknown, known]) expect(answer).toMatchObject({ ask: "code", also: "Mail is slow today. If nothing comes, use a password or another way." });
    const before = h.mails.length;
    h.at.now += minute;
    await h.login.tick();
    await h.login.tick();
    expect(h.mails.slice(before).map((m) => m.to)).toContain("rita@company.com");
    expect(strangers()).toBe(sent);
    h.at.now += 2 * 60 * minute;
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
