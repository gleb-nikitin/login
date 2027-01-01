// A mailed link tapped elsewhere, as an app on "Check your mail" meets it (R-MAIL-2, R-LIM-11).
import { afterEach, describe, expect, test } from "bun:test";
import { host, minute } from "./support";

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
  test("the label is the server's own: the company and the kind of app", async () => {
    const w = await world(), a = await w.waiting();
    expect((await w.link(a.token)).tap).toEqual({ from: "Company on iPhone", system: "iPhone", minutes: 0 });
    // The real thing: a new account's sign-in is not finished by the tap, so the page does not claim it is.
    expect((await w.link(a.token, true)).done.said).toBe("Done. Go back to the app on iPhone to finish signing in.");
    expect((await a.check()).ask).toBe("create");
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
