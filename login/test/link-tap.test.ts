// A mailed link tapped elsewhere, as an app on "Check your mail" meets it (R-MAIL-2, R-LIM-11).
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { host, minute } from "./support";
import { browser, closesAfterEach, HOST, openLink, PHOTOS, world as sites } from "./web-support";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function world() {
  const h = await host();
  close = async () => { await h.login.stop(); h.remove(); };
  /** A sign-in of the phone app that shows "Check your mail", and the mail it sent. */
  const waiting = async (email = "rita@company.com", device = "own") => {
    const asked = await h.call("/api/sign-in/code", { email, purpose: "sign-in" }, { device });
    const signIn = asked.signIn as string;
    const check = (more = {}) => h.call("/api/sign-in/check", { signIn }, { device, ...more });
    await check();
    await h.login.tick();
    const mail = h.mails.findLast((m) => m.to === email)!;
    return { signIn, check, token: mail.text.match(/#(\S+)/)![1]!, code: h.code(email) };
  };
  const link = (token: string, tap?: boolean) => h.call("/api/link", tap ? { token, tap } : { token }, { device: "browser" });
  return { h, waiting, link };
}

describe("a link tapped elsewhere", () => {
  test("the label is the server's own: the app's name and its kind", async () => {
    const w = await world(), a = await w.waiting();
    expect((await w.link(a.token)).tap).toEqual({ from: "phone on iPhone", system: "iPhone", minutes: 0 });
    // The real thing: a new account's sign-in is not finished by the tap, so the page does not claim it is.
    expect((await w.link(a.token, true)).done.said).toBe("Done. Go back to the app on iPhone to finish signing in.");
    expect((await a.check()).ask).toBe("create");
  });

  test("each app is named by its title, or else its name", async () => {
    const h = await host({ settings: { apps: [{ name: "phone", title: "Login Preview", kind: "ios" }, { name: "notes", kind: "ios" }] } });
    close = async () => { await h.login.stop(); h.remove(); };
    const named: string[] = [];
    for (const app of ["phone", "notes"]) {
      const { signIn } = await h.call("/api/sign-in/code", { email: `${app}@company.com` }, { app });
      await h.call("/api/sign-in/check", { signIn }, { app });
      await h.login.tick();
      named.push((await h.call("/api/link", { token: h.mails.at(-1)!.text.match(/#(\S+)/)![1]! }, { app })).tap.from);
    }
    expect(named).toEqual(["Login Preview on iPhone", "notes on iPhone"]);
  });

  test("Back gives the sign-in up: a page still open on its mail signs nobody in", async () => {
    const w = await world(), a = await w.waiting();
    expect((await w.link(a.token)).tap).toBeDefined();
    expect((await a.check({})).ask).toBe("wait");
    expect((await w.h.call("/api/sign-in/check", { signIn: a.signIn, back: true }, { device: "own" })).done).toEqual({});
    expect((await w.link(a.token, true)).no).toBe("link_over");
    expect((await w.h.call("/api/code", { signIn: a.signIn, code: a.code })).no).toBe("link_over");
    expect((await a.check()).no).toBe("link_over");
  });

  test("a lost answer is not waited for: asked again, the app starts over", async () => {
    const w = await world(), a = await w.waiting();
    await w.link(a.token, true);
    expect((await a.check()).ask).toBe("create");
    expect(await a.check()).toMatchObject({ no: "link_over", say: "That sign-in is over. Start again." });
    // A new mail on the same sign-in is waited for as before.
    await w.h.call("/api/sign-in/code", { signIn: a.signIn });
    expect((await a.check()).ask).toBe("wait");
  });

  test("a mail sent before this release shows its code, and the sign-in goes on", async () => {
    const w = await world(), a = await w.waiting();
    const db = new Database(`${w.h.dir}/data/login.db`);
    db.run("UPDATE sign_ins SET given = json_remove(given, '$.from')");
    db.close();
    expect(await w.link(a.token)).toEqual({ ask: "show_code", code: a.code });
    expect((await w.h.call("/api/code", { signIn: a.signIn, code: a.code })).ask).toBe("create");
  });

  test("the code typed after the tap goes on too", async () => {
    const w = await world(), a = await w.waiting();
    await w.link(a.token, true);
    expect((await w.h.call("/api/code", { signIn: a.signIn, code: a.code })).ask).toBe("create");
  });

  test("a superseded or expired link does nothing", async () => {
    const w = await world(), a = await w.waiting();
    await w.h.call("/api/sign-in/code", { signIn: a.signIn });
    expect((await w.link(a.token)).no).toBe("link_over");
    expect((await w.link(a.token, true)).no).toBe("link_over");
    expect((await a.check()).ask).toBe("wait");
    const b = await w.waiting("tom@company.com", "tom");
    w.h.at.now += 11 * minute;
    expect((await w.link(b.token, true)).no).toBe("link_over");
    expect((await b.check()).ask).toBe("wait");
  });

  test("only the holder of the secret, in its own app, is told anything", async () => {
    const w = await world(), a = await w.waiting();
    await w.link(a.token, true);
    expect((await w.h.call("/api/sign-in/check", { signIn: `${a.signIn}x` })).no).toBe("link_over");
    expect((await w.h.call("/api/sign-in/check", { signIn: a.signIn }, { app: "web", key: "w".repeat(40), client: "198.51.100.9" })).no).toBe("link_over");
    expect((await a.check()).ask).toBe("create");
  });

  test("waiting screens use up no network's calls, and made-up secrets do (R-LIM-11)", async () => {
    const w = await world();
    const three = [await w.waiting("a@company.com", "a"), await w.waiting("b@company.com", "b"), await w.waiting("c@company.com", "c")];
    for (let n = 0; n < 300; n++) for (const one of three) expect((await one.check()).ask).toBe("wait");
    expect((await w.h.call("/api/ways", {})).done).toBeDefined();
    let last: Record<string, any> = {};
    for (let n = 0; n < 700; n++) last = await w.h.call("/api/sign-in/check", { signIn: "sin_made.up" });
    expect(last.flood).toBe(true);
  });
});

describe("a web page that waits", () => {
  closesAfterEach();
  const email = "rita@company.com";
  const asked = async (site: string, settings: Record<string, unknown> = {}) => {
    const w = await sites(settings), b = browser(w.sites), other = browser(w.sites);
    expect((await b.post(`${site}/sign-in`, { email, way: "link" })).to).toBe("/check-mail");
    const waiting = () => b.post(`${site}/waiting?for=step`, {}, `${site}/check-mail`);
    expect((await waiting()).text).toBe("wait");
    return { w, b, other, waiting };
  };

  test("Back gives the sign-in up; opening the form in another tab does not", async () => {
    const { w, b, other, waiting } = await asked(HOST);
    const { link } = await w.mail(), [address, token] = link.split("#");
    await b.send(`${HOST}/sign-in`);
    expect((await openLink(other, link)).panel).toContain("data-tap");
    expect((await waiting()).text).toBe("wait");
    expect((await b.post(`${HOST}/back`, {}, `${HOST}/check-mail`)).to).toBe("/sign-in");
    const pressed = JSON.parse((await other.post(address!, { token: token!, tap: "1" })).text);
    expect(pressed.panel ?? pressed.say).not.toContain("signed in");
    expect((await b.send(`${HOST}/check-mail`)).to).toBe("/sign-in");
  });

  test("a second web app out of reach for a moment keeps its screen", async () => {
    const { w, b, waiting } = await asked(PHOTOS);
    w.cut(true);
    expect((await waiting()).text).toBe("wait");
    w.cut(false);
    expect((await b.send(`${PHOTOS}/check-mail`)).status).toBe(200);
  });

  test("a sign-in that is over stops the waiting with words", async () => {
    const { w, waiting } = await asked(HOST);
    w.clock.wait(31 * minute);
    expect((await waiting()).text).toBe("over\nThat sign-in is over. Start again.");
  });

  test("the host's waiting screen uses up no network's calls", async () => {
    const { w, waiting } = await asked(HOST, { limits: { networkRequestsPerMinute: 20 } });
    // 20 a minute in all: the page's own first question and one every 3 seconds.
    for (let n = 1; n < 20; n++, w.clock.wait(3000)) expect((await waiting()).status).toBe(200);
  });
});
