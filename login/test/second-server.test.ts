// The second server's kit at size and over time: many sessions in use, sessions that end by time, a replaced key, a lost answer, a failing hook.
import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { createWebKit } from "../web";
import { openStore } from "../web/store";
import { browser, closesAfterEach, HOST, LOGIN, PASSWORD, PHOTOS, world } from "./web-support";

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
      // Twice: by this server as it ends the sign-in, and as the login's own change. Once taken, neither comes again.
      expect(heard.filter((kind) => kind === "session_ended")).toHaveLength(2);
      await w.photos.tick();
      expect(heard.filter((kind) => kind === "session_ended")).toHaveLength(2);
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

describe("the changes a second server takes, when a later answer is lost", () => {
  test("a sign-in the login says is over ends at once, and the hook is told", async () => {
    const heard: string[] = [];
    const w = await world();
    let drop = false;
    const flaky = (async (url: string | URL | Request, init?: RequestInit) => {
      const answer = await (w.network as typeof fetch)(url, init);
      if (drop && String(url).endsWith("/api/refresh")) throw new Error("the answer was lost");
      return answer;
    }) as typeof fetch;
    const mine = await createWebKit(
      { address: LOGIN, app: "photos", key: w.key, origin: PHOTOS, company: "Company", file: w.file, proxy: "x-forwarded-for", home: "/",
        onChange: (c) => void (c.kind === "session_ended" && heard.push(c.session!)) },
      { fetch: flaky, now: w.clock.now, timer: false });
    const who = (b: ReturnType<typeof browser>) => mine.who(w.request(PHOTOS, b)) as { user?: string; session?: string; signedOut?: boolean };
    const rita = browser(w.sites), sam = browser(w.sites);
    await w.signUp(rita, PHOTOS);
    await sam.post(`${HOST}/sign-up`, { way: "password", email: "sam@company.com", password: PASSWORD });
    await sam.visit(`${PHOTOS}/sign-in`);
    expect(who(sam).user).toStartWith("usr_");
    await mine.tick();
    const id = who(rita).session!;
    // Over at the login with no change to say so, as by time; and a change of Sam's that asks about Sam's sign-in.
    login(w, "UPDATE sessions SET ended_at = 1, \"end\" = 'x' WHERE id = ? RETURNING id", id);
    login(w, "INSERT INTO changes (at, kind, account_id) SELECT ?, 'user-ended', id FROM accounts WHERE email = 'sam@company.com' RETURNING n", w.clock.now());
    drop = true;
    const errors = quiet();
    try {
      who(rita);
      expect(await mine.tick()).toBe(false);
    } finally {
      errors.mockRestore();
      drop = false;
    }
    expect(who(rita)).toEqual({ signedOut: true });
    expect(heard).toContain(id);
    expect(await mine.tick()).toBe(true);
    expect(who(rita)).toEqual({ signedOut: true });
    await mine.stop();
  });
});

describe("expiry is counted from the last use (R-SES-2)", () => {
  const atSecondServer = (w: World) => login(w, "SELECT \"end\" FROM sessions WHERE app = 'photos'");

  test("uses that only the second server sees are kept apart, the session's row follows once a day, and tidying keeps it", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b, PHOTOS);
    await w.photos.tick();
    const row = () => login(w, "SELECT used_at FROM sessions WHERE app = 'photos'")[0]?.used_at;
    const used = async () => {
      await w.photos.tick();
      expect(user(w, b)).toStartWith("usr_");
      await w.photos.tick();
    };
    await used();
    const first = row();
    w.clock.wait(60 * 60_000);
    await used();
    expect(row()).toBe(first!);
    expect(login(w, "SELECT at FROM seen")).toEqual([{ at: w.clock.now() }]);
    for (let days = 0; days < 80; days += 20) {
      w.clock.wait(20 * day);
      await used();
      expect(row()).toBe(w.clock.now());
    }
    // 30 days after the row was last brought up, less an hour: the last use, an hour later than the row, decides.
    w.clock.wait(60 * 60_000);
    await used();
    w.clock.wait(30 * day - 60_000);
    await used();
  });

  test("a use four minutes after signing in counts 30 days later, less a minute", async () => {
    const w = await world(), b = browser(w.sites);
    await w.signUp(b, PHOTOS);
    await w.photos.tick();
    w.clock.wait(4 * 60_000);
    expect(user(w, b)).toStartWith("usr_");
    await w.photos.tick();
    w.clock.wait(30 * day - 60_000);
    await w.photos.tick();
    expect(user(w, b)).toStartWith("usr_");
    await w.photos.tick();
    expect(user(w, b)).toStartWith("usr_");
    expect(atSecondServer(w)).toHaveLength(1);
  });

  test("a person who stays active is not signed out when sessions idle out after 2 minutes", async () => {
    const w = await world({ home: "/", limits: { sessionIdle: 120_000 } }), b = browser(w.sites);
    await w.signUp(b, PHOTOS);
    await w.photos.tick();
    for (let i = 0; i < 40; i++) {
      w.clock.wait(15_000);
      expect(user(w, b)).toStartWith("usr_");
      await w.photos.tick();
    }
    // And one who stops is out after those 2 minutes, however often the server asks.
    w.clock.wait(121_000);
    await w.photos.tick();
    user(w, b);
    await w.photos.tick();
    expect(signedIn(w, b)).toEqual({ signedOut: true });
  });

  test("a use made while the call is under way is named in the next", async () => {
    const w = await world();
    let during = () => {};
    const kit = await createWebKit(
      { address: LOGIN, app: "photos", key: w.key, origin: PHOTOS, company: "Company", file: w.file, proxy: "x-forwarded-for", home: "/" },
      { now: w.clock.now, timer: false, fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        if (String(url).endsWith("/api/server/changes")) during();
        return (w.network as typeof fetch)(url, init);
      }) as typeof fetch });
    try {
      const mine = browser({ ...w.sites, [PHOTOS]: (r) => kit.handle(r) });
      await w.signUp(mine, PHOTOS);
      const use = () => void kit.who(w.request(PHOTOS, mine));
      const at = () => login(w, `SELECT max(used_at, coalesce((SELECT at FROM seen WHERE session_id = sessions.id), 0)) AS at
        FROM sessions WHERE app = 'photos'`)[0]!.at;
      use();
      during = () => { during = () => {}; use(); };
      await kit.tick();
      w.clock.wait(60_000);
      await kit.tick();
      expect(at()).toBe(w.clock.now());
    } finally {
      await kit.stop();
    }
  });
});

describe("the change hook does not hold the changes back (R-SES-5)", () => {
  test("\"sign out on all devices\" arrives while the hook is busy, and the hook still hears in order", async () => {
    const heard: string[] = [];
    let release = () => {}, hold = false;
    const busy = new Promise<void>((done) => (release = done));
    const w = await world({ home: "/", onChange: async (c) => {
      heard.push(c.kind);
      if (hold) await busy;
    } });
    const b = browser(w.sites);
    await w.signUp(b, PHOTOS);
    const account = (signedIn(w, b) as { user: string }).user, change = (kind: string) =>
      login(w, "INSERT INTO changes (at, kind, account_id) VALUES (?, ?, ?) RETURNING n", w.clock.now(), kind, account);
    await w.photos.tick();
    heard.length = 0;
    hold = true;
    change("renamed");
    const first = w.photos.tick();
    while (!heard.length) await Bun.sleep(5);
    login(w, "UPDATE sessions SET ended_at = 1, \"end\" = 'x' WHERE account_id = ? RETURNING id", account);
    change("user-ended");
    const second = w.photos.tick();
    for (let i = 0; i < 200 && user(w, b); i++) await Bun.sleep(5);
    expect(signedIn(w, b)).toEqual({ signedOut: true });
    expect(heard).toEqual(["renamed"]);
    release();
    await Promise.all([first, second]);
    await w.photos.tick();
    // The login's changes in their order; this server's own word of the end comes between them.
    expect(heard.filter((kind) => kind !== "session_ended")).toEqual(["renamed", "user_ended"]);
    expect(heard).toContain("session_ended");
  });

  test("the login's changes keep their order over two pages, and the end is heard", async () => {
    const heard: string[] = [];
    const w = await world({ home: "/", onChange: (c) => void heard.push(c.kind) }), b = browser(w.sites), other = browser(w.sites);
    await w.signUp(b, PHOTOS);
    await other.post(`${HOST}/sign-up`, { way: "password", email: "sam@company.com", password: PASSWORD });
    const { user: account, session: id } = signedIn(w, b) as { user: string; session: string };
    await w.photos.tick();
    await w.photos.tick();
    heard.length = 0;
    // A full page of another app's changes, so that the two of this user are on the next.
    login(w, `WITH RECURSIVE i(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM i WHERE i < 1000)
      INSERT INTO changes (at, kind, account_id) SELECT ?, 'renamed', (SELECT id FROM accounts WHERE email = 'sam@company.com') FROM i RETURNING n`, w.clock.now());
    login(w, "INSERT INTO changes (at, kind, account_id) VALUES (?, 'renamed', ?) RETURNING n", w.clock.now(), account);
    login(w, "UPDATE sessions SET ended_at = 1, \"end\" = 'ended-by-app' WHERE id = ? RETURNING id", id);
    login(w, "INSERT INTO changes (at, kind, account_id, session_id) VALUES (?, 'session-ended', ?, ?) RETURNING n", w.clock.now(), account, id);
    user(w, b);
    await w.photos.tick();
    expect(signedIn(w, b)).toEqual({ signedOut: true });
    await w.photos.tick();
    // Twice here: by this server as it ends the sign-in, and as the login's own change, which follows the new name.
    expect(heard).toEqual(["session_ended", "renamed", "session_ended"]);
  });
});

describe("what the change hook is told (R-APP-3)", () => {
  type Heard = { kind: string; user: string; name?: string; email?: string; session?: string };
  const kept = (w: World) => {
    const db = new Database(w.file);
    try {
      return db.query<{ change: string }, []>("SELECT change FROM untold").all().map((r) => r.change).join("\n");
    } finally {
      db.close();
    }
  };

  test("no name or address waits in the queue, and a user deleted meanwhile has none when it is told", async () => {
    let fail = true;
    const heard: Heard[] = [];
    const w = await world({ home: "/", onChange: (c) => {
      if (fail) throw new Error("not now");
      heard.push(c);
    } }), b = browser(w.sites);
    await w.signUp(b, PHOTOS);
    const account = user(w, b)!, change = (kind: string) =>
      login(w, "INSERT INTO changes (at, kind, account_id) VALUES (?, ?, ?) RETURNING n", w.clock.now(), kind, account);
    const errors = quiet();
    try {
      await w.photos.tick();
      login(w, "UPDATE accounts SET name = 'Rita Moreno' WHERE id = ? RETURNING id", account);
      change("renamed");
      await w.photos.tick();
      expect(kept(w)).toContain("renamed");
      expect(kept(w)).not.toContain("Rita");
      expect(kept(w)).not.toContain(RITA);
      change("deleted");
      await w.photos.tick();
      fail = false;
      await w.photos.tick();
      expect(heard.map((c) => c.kind)).toContain("renamed");
      expect(heard.map((c) => c.kind)).toContain("deleted");
      expect(JSON.stringify(heard)).not.toContain("Rita");
      expect(JSON.stringify(heard)).not.toContain(RITA);
    } finally {
      errors.mockRestore();
    }
  });

  test("a name is the one of the moment the hook is called", async () => {
    const heard: Heard[] = [];
    const w = await world({ home: "/", onChange: (c) => void heard.push(c) }), b = browser(w.sites);
    await w.signUp(b, PHOTOS);
    await w.photos.tick();
    const account = user(w, b)!;
    login(w, "UPDATE accounts SET name = 'Rose' WHERE id = ? RETURNING id", account);
    login(w, "INSERT INTO changes (at, kind, account_id) VALUES (?, 'renamed', ?) RETURNING n", w.clock.now(), account);
    heard.length = 0;
    await w.photos.tick();
    expect(heard).toMatchObject([{ kind: "renamed", user: account, name: "Rose", email: RITA }]);
  });

  for (const [what, end] of [
    ["that the login has already tidied away", (w: World) => login(w, "DELETE FROM sessions WHERE app = 'photos' RETURNING id")],
    ["of a blocked user", (w: World) => login(w, "INSERT INTO changes (at, kind, account_id) SELECT ?, 'blocked', account_id FROM sessions WHERE app = 'photos' RETURNING n", w.clock.now())],
    ["after a restore", (w: World) => login(w, "INSERT OR REPLACE INTO meta (key, value) VALUES ('epoch', '7') RETURNING key")],
  ] as const)
    test(`the end of a sign-in ${what} is told`, async () => {
      const heard: Heard[] = [];
      const w = await world({ home: "/", onChange: (c) => void heard.push(c) }), b = browser(w.sites);
      await w.signUp(b, PHOTOS);
      await w.photos.tick();
      const id = (signedIn(w, b) as { session: string }).session;
      end(w);
      w.clock.wait(1_000);
      await w.photos.tick();
      await w.photos.tick();
      expect(signedIn(w, b)).toEqual({ signedOut: true });
      expect(heard.filter((c) => c.kind === "session_ended").map((c) => c.session)).toEqual([id]);
    });

  test("signing out on the second server is told", async () => {
    const heard: Heard[] = [];
    const w = await world({ home: "/", onChange: (c) => void heard.push(c) }), b = browser(w.sites);
    await w.signUp(b, PHOTOS);
    await w.photos.tick();
    const id = (signedIn(w, b) as { session: string }).session;
    await b.post(`${PHOTOS}/sign-out`, { as: user(w, b)! }, `${PHOTOS}/account`);
    await w.photos.tick();
    expect(signedIn(w, b)).toEqual({ signedOut: true });
    expect(heard.filter((c) => c.kind === "session_ended").map((c) => c.session)).toContain(id);
  });
});
