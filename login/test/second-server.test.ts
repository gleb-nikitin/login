// The second server's kit at size and over time: many sessions in use, sessions that end by time, a replaced key, a lost answer, a failing hook.
import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { createWebKit } from "../web";
import { openStore } from "../web/store";
import { browser, closesAfterEach, LOGIN, PHOTOS, world } from "./web-support";

closesAfterEach();
const day = 24 * 60 * 60_000, RITA = "rita@company.com";
type World = Awaited<ReturnType<typeof world>>;
const signedIn = (w: World, b: ReturnType<typeof browser>) => w.photos.who(w.request(PHOTOS, b));
const user = (w: World, b: ReturnType<typeof browser>) => (signedIn(w, b) as { user?: string }).user;
const quiet = () => spyOn(console, "error").mockImplementation(() => {});
const login = (w: World, sql: string, ...values: (string | number)[]) => {
  const db = new Database(`${w.dir}/data/login.db`);
  try {
    return db.query(sql).all(...values) as Record<string, number | string>[];
  } finally {
    db.close();
  }
};

describe("the changes a second server takes (F10)", () => {
  test("go on with more than 1,000 sessions in use, sent in slices", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b, PHOTOS);
    expect(await w.photos.tick()).toBe(true);
    // Sessions the login never had, as a server's that was out of touch for long.
    const store = openStore(w.file, w.key, w.clock.now);
    const cookies = Array.from({ length: 1500 }, () => randomBytes(32).toString("base64url"));
    cookies.forEach((cookie, i) => store.add(cookie, { session: `ses_gone${i}`, user: "usr_gone", access: "a", refresh: "r", until: 0, confirmed: true }));
    store.close();
    const request = (cookie: string) => new Request(`${PHOTOS}/`, { headers: { cookie: `__Host-login=${cookie}` } });
    for (const cookie of cookies) expect(w.photos.who(request(cookie))).toMatchObject({ user: "usr_gone" });
    user(w, b);
    expect(await w.photos.tick()).toBe(true);
    for (const cookie of cookies) expect(w.photos.who(request(cookie))).toEqual({ signedOut: true });
    expect(user(w, b)).toStartWith("usr_");
  }, 60_000);

  for (const [days, what] of [[31, "31 days unused"], [181, "181 days after signing in"]] as const)
    test(`a session is over there too ${what}, and stays over`, async () => {
      const heard: string[] = [];
      const w = await world({ home: "/", onChange: (c) => void heard.push(c.kind) }), b = browser(w.sites);
      await w.signUp(b, PHOTOS);
      await w.photos.tick();
      const id = (signedIn(w, b) as { session: string }).session;
      // That asked who it is, which counts as use: told now, so that the days below start here.
      await w.photos.tick();
      // The server follows all along, so nothing is read anew: only the session's age is new.
      for (let gone = 0; gone < days; gone += 16) {
        w.clock.wait(Math.min(16, days - gone) * day);
        // Kept in use by the login's count, where only its age is to end it.
        if (days > 180) login(w, "UPDATE sessions SET used_at = ? WHERE id = ? RETURNING id", w.clock.now(), id);
        await w.photos.tick();
      }
      const before = login(w, "SELECT used_at FROM sessions WHERE id = ?", id);
      // Trusted until the login has been told that it was used.
      user(w, b);
      await w.photos.tick();
      expect(signedIn(w, b)).toEqual({ signedOut: true });
      expect(login(w, "SELECT used_at FROM sessions WHERE id = ?", id)).toEqual(before);
      expect(heard).toContain("session_ended");
    });

  test("a hook that throws once is told again, and the sign-out does not wait for it", async () => {
    let fail = true;
    const heard: string[] = [];
    const w = await world({ home: "/", onChange: (c) => {
      if (fail && c.kind === "session_ended") throw new Error("the jobs could not be stopped");
      heard.push(c.kind);
    } });
    const b = browser(w.sites);
    await w.signUp(b, PHOTOS);
    await w.photos.tick();
    const id = (signedIn(w, b) as { session: string }).session;
    login(w, "UPDATE sessions SET ended_at = 1, \"end\" = 'x' WHERE id = ? RETURNING id", id);
    login(w, "INSERT INTO changes (at, kind, account_id, session_id) SELECT ?, 'session-ended', account_id, id FROM sessions WHERE id = ? RETURNING n", w.clock.now(), id);
    const errors = quiet();
    try {
      await w.photos.tick();
      expect(signedIn(w, b)).toEqual({ signedOut: true });
      expect(heard).not.toContain("session_ended");
      expect(errors).toHaveBeenCalled();
      fail = false;
      await w.photos.tick();
      await w.photos.tick();
      expect(heard.filter((kind) => kind === "session_ended")).toHaveLength(1);
    } finally {
      errors.mockRestore();
    }
  });
});

describe("a second server's kept tokens (F10)", () => {
  const kit = (w: World, key: string, fetch: typeof globalThis.fetch) => createWebKit(
    { address: LOGIN, app: "photos", key, origin: PHOTOS, company: "Company", file: w.file, proxy: "x-forwarded-for", home: "/" },
    { fetch, now: w.clock.now, timer: false });

  test("sealed under a replaced key are an ended sign-in, and nothing is thrown", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b, PHOTOS);
    await w.photos.tick();
    const errors = quiet();
    const other = await kit(w, "z".repeat(40), w.network as typeof fetch);
    try {
      expect(other.who(w.request(PHOTOS, b))).toEqual({ signedOut: true });
      const page = await browser({ ...w.sites, [PHOTOS]: (r) => other.handle(r) }).send(`${PHOTOS}/sign-in`);
      expect(page.text).toContain("Sign in");
      const same = browser({ ...w.sites, [PHOTOS]: (r) => other.handle(r) });
      for (const [name, value] of b.jar(PHOTOS)) same.jar(PHOTOS).set(name, value);
      expect((await same.send(`${PHOTOS}/account`)).status).toBeLessThan(500);
      expect(await other.tick()).toBe(false);
      // The old key put back reads them again: nothing was thrown away.
      expect(user(w, b)).toStartWith("usr_");
    } finally {
      await other.stop();
      errors.mockRestore();
    }
  });

  test("a renewal whose answer was lost is asked again as the same device", async () => {
    const w = await world();
    let drop = false, lost = 0;
    const flaky = (async (url: string | URL | Request, init?: RequestInit) => {
      const answer = await (w.network as typeof fetch)(url, init);
      if (drop && String(url).endsWith("/api/refresh")) {
        drop = false;
        lost++;
        throw new Error("the answer was lost");
      }
      return answer;
    }) as typeof fetch;
    const mine = await kit(w, w.key, flaky);
    try {
      const b = browser({ ...w.sites, [PHOTOS]: (r) => mine.handle(r) });
      await w.signUp(b, PHOTOS);
      // The browser forgets the device, as one that clears part of its cookies: the server has to remember it.
      b.jar(PHOTOS).delete("__Host-login-device");
      w.clock.wait(11 * 60_000);
      drop = true;
      await b.send(`${PHOTOS}/account`);
      expect(lost).toBe(1);
      expect((await b.send(`${PHOTOS}/account`)).text).toContain(RITA);
      expect(login(w, "SELECT \"end\" FROM sessions WHERE app = 'photos'").map((r) => r.end ?? "open")).toEqual(["open"]);
    } finally {
      await mine.stop();
    }
  });
});
