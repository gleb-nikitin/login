// One sign-in for the web apps, driven as a browser drives it: passes, "Switch from A to B?", another domain, sign-out, and what others may not do.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { minute } from "./support";
import { closesAfterEach, browser, GALLERY, HOST, LOGIN, openLink, PASSWORD, PHOTOS, SHOP, world } from "./web-support";

closesAfterEach();

type World = Awaited<ReturnType<typeof world>>;
type Browser = ReturnType<typeof browser>;
const RITA = "rita@company.com", TOM = "tom@company.com";

const apps = () => world({ home: "/", more: true });
/** A call as an installed app, or anything else, makes it. */
async function call(w: World, path: string, body: object, headers: Record<string, string> = {}) {
  const response = (await w.login.handle(new Request(`${LOGIN}${path}`, {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-version": "1", "x-forwarded-for": "203.0.113.9", ...headers },
  })))!;
  return { headers: response.headers, ...((await response.json()) as any) };
}
/** Rita's installed app, signed in. `open` returns the address it hands to the browser. */
async function installed(w: World) {
  const made = await call(w, "/api/sign-in/password", { email: RITA, password: PASSWORD }, { "x-app": "files" });
  const headers = { "x-app": "files", authorization: `Bearer ${made.done.session.access}` };
  return {
    open: async (app: string, path?: string) => (await call(w, "/api/web/pass", { app, ...(path ? { path } : {}) }, headers)).done.url as string,
    signOut: () => call(w, "/api/sign-out", { refresh: made.done.session.refresh }, { "x-app": "files" }),
  };
}
/** Rita and Tom have accounts; nobody's browser is signed in. */
async function people() {
  const w = await apps(), made = browser(w.sites);
  await w.confirmed(made);
  await browser(w.sites).post(`${HOST}/sign-up`, { way: "password", email: TOM, password: PASSWORD });
  return w;
}
const signIn = (b: Browser, site: string, email = RITA) => b.post(`${site}/sign-in`, { way: "password", email, password: PASSWORD });
const who = (w: World, b: Browser, site: string) => {
  const kit = site === HOST ? w.login : site === PHOTOS ? w.photos : site === GALLERY ? w.gallery! : w.shop!;
  const it = kit.who(w.request(site, b)) as { email?: string; emailUnconfirmed?: string };
  return it.email ?? it.emailUnconfirmed ?? null;
};
const sessions = (w: World) => {
  const db = new Database(join(w.dir, "data", "login.db"), { readonly: true });
  const rows = db.query("SELECT id, account_id, browser_id, ended_at FROM sessions ORDER BY id").all();
  db.close();
  return rows;
};

/** The name and value of the form token and the account on an account page, as its buttons send them. */
const accountForm = async (b: Browser, site: string) => {
  const page = (await b.send(`${site}/account`)).text;
  return { form: page.match(/name="form" value="([^"]+)"/)![1]!, as: page.match(/name="as" value="([^"]+)"/)![1]! };
};

describe("one sign-in for the web apps (R-WEB-1)", () => {
  test("after one sign-in by form, another app of the domain opens signed in; a public page asks meanwhile", async () => {
    const w = await people(), b = browser(w.sites);
    await signIn(b, PHOTOS);
    expect((await b.visit(`${GALLERY}/sign-in`)).url).toBe(`${GALLERY}/`);
    expect(who(w, b, GALLERY)).toBe(RITA);
    await b.visit(`${HOST}/sign-in`);
    expect(who(w, b, HOST)).toBe(RITA);
  });

  test("another listed domain: opening its sign-in goes to the login and straight back; its form sets the browser for the others", async () => {
    const w = await people(), b = browser(w.sites);
    await signIn(b, HOST);
    expect((await b.visit(`${SHOP}/sign-in`)).url).toBe(`${SHOP}/`);
    expect(who(w, b, SHOP)).toBe(RITA);
    const c = browser(w.sites);
    const done = await signIn(c, SHOP);
    await c.visit(new URL(done.to!, SHOP).href);
    await c.visit(`${PHOTOS}/sign-in`);
    expect(who(w, c, PHOTOS)).toBe(RITA);
  });

  test("with nobody signed in, the form of another domain is shown after one round, and stays", async () => {
    const w = await people(), b = browser(w.sites);
    const at = await b.visit(`${SHOP}/sign-in`);
    expect(at.url).toBe(`${SHOP}/sign-in`);
    expect(at.text).toContain('name="password"');
  });

  test("a redirect address handed to another browser changes no account there; in its own it does (review F2)", async () => {
    const w = await people(), rita = browser(w.sites), tom = browser(w.sites), nobody = browser(w.sites);
    for (const site of [HOST, PHOTOS, GALLERY]) await signIn(rita, site);
    await signIn(tom, GALLERY, TOM);
    // Tom's browser is handed the address that puts his sign-in into a browser; Rita's and an empty one open it.
    for (const other of [rita, nobody]) {
      const trip = (await tom.send(`${GALLERY}/login-join?top=1`)).to!;
      const seen = await other.visit(trip);
      expect(seen.question).toBeUndefined();
    }
    for (const site of [HOST, PHOTOS, GALLERY]) expect(who(w, rita, site)).toBe(RITA);
    for (const site of [PHOTOS, GALLERY]) expect(who(w, nobody, site)).toBeNull();
    await rita.visit(`${PHOTOS}/account`);
    expect(who(w, rita, PHOTOS)).toBe(RITA);
    await nobody.visit(`${PHOTOS}/sign-in`);
    expect(who(w, nobody, PHOTOS)).toBeNull();
    // Tom's own browser finishes its own trip, and his other apps follow.
    await tom.visit(`${GALLERY}/login-join?top=1`);
    await tom.visit(`${PHOTOS}/account`);
    expect(who(w, tom, PHOTOS)).toBe(TOM);
  });

  for (const [what, end] of [
    ["Sign out on all devices", async (w: World, b: Browser) => void (await b.post(`${HOST}/sign-out`, { everywhere: "1", ...(await accountForm(b, HOST)) }, `${HOST}/account`))],
    ["Change password", async (w: World, b: Browser) => void (await b.post(`${HOST}/account/password`, { ...(await accountForm(b, HOST)), password: "a harbour full of small boats" }, `${HOST}/account`))],
  ] as const)
    test(`a copy of the login's cookie opens nothing after "${what}", also once the user is signed in again (review F9)`, async () => {
      const w = await people(), rita = browser(w.sites), copy = browser(w.sites);
      for (const site of [HOST, GALLERY]) await signIn(rita, site);
      const take = () => {
        copy.jar(LOGIN).clear();
        for (const [name, value] of rita.jar(LOGIN)) copy.jar(LOGIN).set(name, value);
      };
      take();
      await end(w, rita);
      await copy.visit(`${GALLERY}/account`);
      expect(who(w, copy, GALLERY)).toBeNull();
      await signIn(rita, HOST);
      await copy.visit(`${GALLERY}/account`);
      expect(who(w, copy, GALLERY)).toBeNull();
      // Rita's own browser goes on as before.
      await rita.visit(`${GALLERY}/account`);
      expect(who(w, rita, GALLERY)).toBe(RITA);
    });

  test("a sign-in into an empty browser gives its cookie a new value", async () => {
    const w = await people(), rita = browser(w.sites);
    await signIn(rita, HOST);
    const before = [...rita.jar(LOGIN).values()];
    expect(before).toHaveLength(1);
    await rita.post(`${HOST}/sign-out`, await accountForm(rita, HOST), `${HOST}/account`);
    await signIn(rita, HOST);
    expect([...rita.jar(LOGIN).values()]).not.toEqual(before);
  });

  test("the redirect works once, and only in the browser that began it", async () => {
    const w = await people(), b = browser(w.sites), stranger = browser(w.sites);
    await signIn(b, HOST);
    const trip = (await b.send(`${SHOP}/sign-in`)).to!;
    const answer = await b.asks(LOGIN, LOGIN, "/api/web/trip/open", { trip: new URL(trip).hash.slice(1) });
    expect((await b.asks(LOGIN, LOGIN, "/api/web/trip/open", { trip: new URL(trip).hash.slice(1) })).no).toBe("link_over");
    // Somebody else opens the way back: no value of the app's server is in that browser.
    await stranger.visit(answer.done.url);
    expect(who(w, stranger, SHOP)).toBeNull();
    await b.visit(answer.done.url);
    expect(who(w, b, SHOP)).toBe(RITA);
    const again = browser(w.sites);
    await again.visit(answer.done.url);
    expect(who(w, again, SHOP)).toBeNull();
  });

  test("a mailed link asked for on the other domain signs in there, also after ten wrong codes", async () => {
    const w = await people(), b = browser(w.sites);
    await b.post(`${SHOP}/sign-in`, { way: "link", email: RITA });
    // One mail takes a few wrong codes, so the ten go over two mails and a third brings the link.
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 5; i++) await b.post(`${SHOP}/code`, { code: "00000001" }, `${SHOP}/check-mail`);
      w.clock.wait(minute);
      await b.post(`${SHOP}/resend`, {}, `${SHOP}/check-mail`);
    }
    expect((await b.post(`${SHOP}/code`, { code: (await w.mail()).code }, `${SHOP}/check-mail`)).text).toContain("Open the mailed link here.");
    const { link } = await w.mail();
    const said = await openLink(b, link);
    await b.visit(new URL(said.next!, SHOP).href);
    expect(who(w, b, SHOP)).toBe(RITA);
  });
});

describe("a pass (R-WEB-2)", () => {
  test("an installed app opens a web app signed in, at the page it names; the pass works once, and twice ends what it started", async () => {
    const w = await people(), b = browser(w.sites), url = await (await installed(w)).open("photos", "/account");
    expect((await b.visit(url)).url).toBe(`${PHOTOS}/account`);
    expect(who(w, b, PHOTOS)).toBe(RITA);
    const thief = browser(w.sites);
    expect((await thief.visit(url)).said).toBeDefined();
    expect(who(w, thief, PHOTOS)).toBeNull();
    // The second use ends the session the first one started: the server hears of it.
    await w.login.tick();
    w.clock.wait(minute);
    await w.photos.tick();
    expect(who(w, b, PHOTOS)).toBeNull();
  });

  test("older than 60 seconds, or from an app that has signed out, it gives nothing", async () => {
    const w = await people(), app = await installed(w);
    const old = await app.open("photos");
    w.clock.wait(61_000);
    const b = browser(w.sites);
    await b.visit(old);
    expect(who(w, b, PHOTOS)).toBeNull();
    const left = await app.open("photos");
    await app.signOut();
    await b.visit(left);
    expect(who(w, b, PHOTOS)).toBeNull();
  });

  for (const target of [PHOTOS, SHOP])
    test(`Rita's pass where Tom is signed in asks first: "Stay" changes nothing, "Switch" signs Tom out everywhere there (${new URL(target).hostname})`, async () => {
      const w = await people(), b = browser(w.sites), app = await installed(w);
      // Tom is signed in only in Gallery.
      await signIn(b, GALLERY, TOM);
      const name = target === PHOTOS ? "photos" : "shop";
      const url = await app.open(name);
      const asked = await b.visit(url);
      expect(asked.question).toBe(`Switch from ${TOM} to ${RITA}?`);
      expect(who(w, b, GALLERY)).toBe(TOM);
      const second = await app.open(name);
      await b.visit(second, false);
      expect(who(w, b, GALLERY)).toBe(TOM);
      expect(who(w, b, target)).toBeNull();
      // The pass of a "Stay" is worth nothing.
      expect((await browser(w.sites).visit(second)).said).toBeDefined();
      await b.visit(await app.open(name), true);
      expect(who(w, b, target)).toBe(RITA);
      await w.gallery!.tick();
      expect(who(w, b, GALLERY)).toBeNull();
    });

  test("a question left open for more than a minute still works; with nobody, or Rita herself, nothing is asked", async () => {
    const w = await people(), b = browser(w.sites), app = await installed(w);
    await signIn(b, GALLERY, TOM);
    const url = await app.open("photos"), page = await b.send(url);
    const data = (n: string) => page.text.match(new RegExp(`data-${n}="([^"]*)"`))![1]!;
    const asked = await b.asks(PHOTOS, LOGIN, "/api/web/browser/ask", { app: "photos", pass: new URL(url).hash.slice(1) });
    expect(asked.ask).toBe("switch");
    w.clock.wait(3 * minute);
    const taken = await b.send(`${PHOTOS}/login-pass`, { form: { form: data("form"), next: "/", switch: asked.switch, go: "1" } });
    expect(JSON.parse(taken.text)).toEqual({ next: "/" });
    expect(who(w, b, PHOTOS)).toBe(RITA);
    expect((await b.visit(await app.open("gallery"))).question).toBeUndefined();
    expect((await browser(w.sites).visit(await app.open("photos"))).question).toBeUndefined();
  });

  test("in a web app a pass opened, changing the password asks for a sign-in first", async () => {
    const w = await people(), b = browser(w.sites);
    await b.visit(await (await installed(w)).open("photos"));
    const answer = await b.post(`${PHOTOS}/account/password`, { as: (w.photos.who(w.request(PHOTOS, b)) as { user: string }).user, password: "another long phrase 42" }, `${PHOTOS}/account`);
    expect(answer.to).toBe("/prove?next=%2Faccount%2Fways");
  });
});

describe("sign-out in a browser (R-SES-3, R-SES-7)", () => {
  test("\"Sign out\" in one web app, sent twice, ends the others too, and none signs in again by itself", async () => {
    const w = await people(), b = browser(w.sites);
    await signIn(b, PHOTOS);
    await b.visit(`${GALLERY}/sign-in`);
    const page = (await b.send(`${PHOTOS}/account`)).text;
    const form = { form: page.match(/name="form" value="([^"]+)"/)![1]!, as: page.match(/name="as" value="([^"]+)"/)![1]! };
    await b.send(`${PHOTOS}/sign-out`, { form });
    await b.send(`${PHOTOS}/sign-out`, { form });
    await w.gallery!.tick();
    for (const site of [PHOTOS, GALLERY]) {
      expect((await b.visit(`${site}/sign-in`)).url).toBe(`${site}/sign-in`);
      expect(who(w, b, site)).toBeNull();
    }
  });

  test("not confirmed yet: nothing signs in by itself after a reload; Tom who signs in meanwhile stays when it arrives twice", async () => {
    const w = await people(), b = browser(w.sites);
    await signIn(b, PHOTOS);
    const page = (await b.send(`${PHOTOS}/account`)).text;
    const form = { form: page.match(/name="form" value="([^"]+)"/)![1]!, as: page.match(/name="as" value="([^"]+)"/)![1]! };
    w.cut(true);
    await b.send(`${PHOTOS}/sign-out`, { form });
    w.cut(false);
    // The login still counts the browser as Rita's: the page must not take that up.
    expect((await b.visit(`${PHOTOS}/sign-in`)).url).toBe(`${PHOTOS}/sign-in`);
    expect(who(w, b, PHOTOS)).toBeNull();
    const done = await signIn(b, GALLERY, TOM);
    await b.visit(new URL(done.to!, GALLERY).href);
    await w.photos.tick();
    w.clock.wait(minute);
    await w.photos.tick();
    await w.gallery!.tick();
    expect((await b.visit(`${GALLERY}/`)).url).toBe(`${GALLERY}/`);
    expect(who(w, b, GALLERY)).toBe(TOM);
  });
});

describe("what others may not do (R-SEC-3)", () => {
  test("a page that is not registered, or another app's, gets no answer and plants nothing, under a look-alike cookie name either", async () => {
    const w = await people(), b = browser(w.sites);
    await signIn(b, PHOTOS);
    const cookie = [...b.jar(LOGIN)].map(([k, v]) => `${k}=${v}`).join("; ");
    const before = sessions(w);
    for (const origin of ["https://evil.company.com", "https://photos.company.com.evil.test", GALLERY, "null"]) {
      const answer = await call(w, "/api/web/browser/ask", { app: "photos" }, { origin, cookie });
      expect(answer.done).toBeUndefined();
      expect(answer.headers.get("set-cookie")).toBeNull();
      if (origin !== GALLERY) expect(answer.headers.get("access-control-allow-origin")).toBeNull();
    }
    const alike = await call(w, "/api/web/browser/ask", { app: "photos" }, { origin: PHOTOS, cookie: cookie.replace("__Host-login-browser", "login-browser") });
    expect(alike.done).toEqual({ signedOut: true });
    expect(sessions(w)).toEqual(before);
  });

  test("opening any address without its script signs nobody in or out and spends nothing", async () => {
    const w = await people(), b = browser(w.sites), app = await installed(w);
    await signIn(b, GALLERY, TOM);
    const url = await app.open("photos"), trip = (await b.send(`${SHOP}/sign-in`)).to!;
    const before = sessions(w), jar = [...b.jar(LOGIN)];
    for (const at of [url, trip, `${PHOTOS}/login-pass`, `${PHOTOS}/login-join?next=%2F`, `${PHOTOS}/login-trip?code=x`, `${PHOTOS}/sign-out`, `${HOST}/sign-out`, `${LOGIN}/trip`, `${PHOTOS}/login-config`]) await b.send(at);
    expect(sessions(w)).toEqual(before);
    expect([...b.jar(LOGIN)]).toEqual(jar);
    // The script's own request, from any other origin, is refused.
    const pass = new URL(url).hash.slice(1);
    expect((await call(w, "/api/web/browser/ask", { app: "photos", pass }, { origin: GALLERY })).no).toBe("refused");
    expect((await call(w, "/api/web/trip/open", { trip: new URL(trip).hash.slice(1) }, { origin: PHOTOS })).no).toBe("refused");
    // Both are still good.
    expect((await browser(w.sites).visit(url)).url).toBe(`${PHOTOS}/`);
  });
});

describe("the question holds for whom it named (review of 004bee8)", () => {
  const signOut = async (b: Browser, site: string) => void (await b.send(`${site}/sign-out`, { form: await accountForm(b, site) }));

  for (const [name, target] of [["photos", PHOTOS], ["shop", SHOP]] as const) {
    test(`Tom signs out while asked: "Stay" never opens Rita (${name})`, async () => {
      const w = await people(), b = browser(w.sites), app = await installed(w);
      await signIn(b, GALLERY, TOM);
      let asked = false;
      await b.visit(await app.open(name), async () => {
        asked = true;
        await signOut(b, GALLERY);
        return false;
      });
      expect(asked).toBe(true);
      expect(who(w, b, target)).toBeNull();
    });

    test(`somebody else signed in while asked: "Switch" does not sign them out (${name})`, async () => {
      const w = await people(), b = browser(w.sites), app = await installed(w), CY = "cy@company.com";
      await browser(w.sites).post(`${HOST}/sign-up`, { way: "password", email: CY, password: PASSWORD });
      await signIn(b, GALLERY, TOM);
      const at = await b.visit(await app.open(name), async (question) => {
        expect(question).toBe(`Switch from ${TOM} to ${RITA}?`);
        await signIn(b, GALLERY, CY);
        await b.visit(`${GALLERY}/`);
        return true;
      });
      expect(at.said).toBeDefined();
      expect(who(w, b, target)).toBeNull();
      await w.gallery!.tick();
      expect(who(w, b, GALLERY)).toBe(CY);
    });
  }

  test("asked by the app itself, about its own session: somebody else there since is not switched away", async () => {
    const w = await people(), b = browser(w.sites), app = await installed(w), CY = "cy@company.com";
    await browser(w.sites).post(`${HOST}/sign-up`, { way: "password", email: CY, password: PASSWORD });
    await signIn(b, PHOTOS, TOM);
    const page = await b.send(await app.open("photos"));
    const form = page.text.match(/data-form="([^"]+)"/)![1]!;
    const url = await app.open("photos");
    const take = async (fields: Record<string, string>) => JSON.parse((await b.send(`${PHOTOS}/login-pass`, { form: { form, next: "/", ...fields } })).text);
    const first = await take({ pass: new URL(url).hash.slice(1) });
    expect(first.ask.from).toBe(TOM);
    await signIn(b, PHOTOS, CY);
    expect((await take({ switch: first.ask.switch, go: "1" })).say).toBeDefined();
    expect(who(w, b, PHOTOS)).toBe(CY);
  });
});

describe("a browser that drops the cookie a page's request set (R-WEB-1, review of 004bee8)", () => {
  test("after a sign-in by form, and after a pass, the browser goes to the login itself: the question and sign-out work", async () => {
    const w = await people(), app = await installed(w);
    for (const first of ["form", "pass"] as const) {
      const b = browser(w.sites, { drops: true });
      if (first === "form") {
        const done = await signIn(b, GALLERY, TOM);
        await b.visit(new URL(done.to!, GALLERY).href);
      } else {
        const tom = await call(w, "/api/sign-in/password", { email: TOM, password: PASSWORD }, { "x-app": "files" });
        const made = await call(w, "/api/web/pass", { app: "gallery" }, { "x-app": "files", authorization: `Bearer ${tom.done.session.access}` });
        await b.visit(made.done.url);
      }
      expect(who(w, b, GALLERY)).toBe(TOM);
      expect(b.jar(LOGIN).size).toBeGreaterThan(0);
      expect((await b.visit(await app.open("photos"))).question).toBe(`Switch from ${TOM} to ${RITA}?`);
    }
  });
});

describe("a sign-out that arrives late (R-SES-7, review of 004bee8)", () => {
  test("it ends what was signed in before it was pressed, and nothing signed in after", async () => {
    const w = await people(), b = browser(w.sites);
    await signIn(b, PHOTOS);
    await b.visit(`${GALLERY}/sign-in`);
    const form = await accountForm(b, PHOTOS);
    w.clock.wait(1000);
    w.cut(true);
    await b.send(`${PHOTOS}/sign-out`, { form });
    w.cut(false);
    w.clock.wait(1000);
    const done = await signIn(b, PHOTOS);
    await b.visit(new URL(done.to ?? "/", PHOTOS).href);
    await w.photos.tick();
    w.clock.wait(minute);
    await w.photos.tick();
    await w.gallery!.tick();
    expect(who(w, b, PHOTOS)).toBe(RITA);
    // The other app's session came from the sign-in that was signed out.
    expect(who(w, b, GALLERY)).toBeNull();
  });
});

describe("what the other server's hook hears (R-APP-3, review of 004bee8)", () => {
  for (const days of [0, 31])
    test(`an account that changed hands is told once, also after ${days} days away`, async () => {
      const told: string[] = [];
      const w = await world({ home: "/", onChange: (c) => void (c.kind === "changed_hands" && told.push(c.user)) });
      const earlier = browser(w.sites);
      await w.signUp(earlier, PHOTOS);
      const user = (w.photos.who(w.request(PHOTOS, earlier)) as { user: string }).user;
      await w.photos.tick();
      // The mailbox's owner comes, and it was someone else who made the account.
      const owner = browser(w.sites);
      await owner.post(`${HOST}/sign-in`, { way: "link", email: RITA });
      await owner.post(`${HOST}/code`, { code: (await w.mail()).code }, `${HOST}/check-mail`);
      await owner.post(`${HOST}/whose`, { mine: "no" });
      w.clock.wait(days * 24 * 60 * minute + minute);
      await w.photos.tick();
      await w.photos.tick();
      expect(told).toEqual([user]);
    });
});
