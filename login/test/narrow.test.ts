// The forms on the narrowest phone, in a real browser: every way and every message stays on its line. Skipped without a browser.
import { afterAll, describe, expect, test } from "bun:test";
import { browsers, open } from "../check-app";
import { sentences } from "../say";
import { host } from "./support";

const chromium = process.env.CHROMIUM ?? browsers.map((n) => Bun.which(n)).find(Boolean);

describe.skipIf(!chromium)("a screen 320 wide", () => {
  const closing: (() => unknown)[] = [];
  afterAll(async () => {
    for (const close of closing.reverse()) await close();
  });

  test("each way is one line, and so is each sentence under a field", async () => {
    let handle: (req: Request) => Promise<Response | null> = async () => null;
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => (await handle(req)) ?? new Response("", { status: 404 }) });
    closing.push(() => server.stop(true));
    const at = `http://app.company.localhost:${server.port}`;
    const h = await host({ settings: {
      domain: "company.localhost", loginHost: "login.company.localhost", apps: [{ name: "notes", kind: "host", address: at }],
    } });
    closing.push(h.remove, () => h.login.stop());
    // The proxy in front writes the address.
    handle = (req) => (req.headers.set("x-forwarded-for", "10.0.0.1"), h.login.handle(req));
    const b = await open(true);
    closing.push(b.close);
    await b.width(320);
    /** How many lines of text each element takes. */
    const lines = (selector: string) => b.run<number[]>(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => {
      const range = document.createRange(); range.selectNodeContents(e);
      return new Set([...range.getClientRects()].filter((r) => r.width > 1).map((r) => Math.round(r.bottom / 8))).size; })`);
    for (const side of ["sign-in", "sign-up"]) {
      await b.go(`${at}/${side}`);
      // Sign-up offers no passkey. Password, chosen at first, has its form on top and no button: no line.
      const passkey = side === "sign-in" ? [1] : [];
      expect(await lines(".ways .button > span"), `the ways on ${side}`).toEqual([0, 1, ...passkey]);
      await b.run(`document.querySelector(".ways input[value=link]").click()`);
      expect(await lines(".ways .button > span"), `the ways on ${side} with the link chosen`).toEqual([1, 1, ...passkey]);
      expect(await lines(".switch .button")).toEqual([1, 1]);
    }
    const said = [
      "Easy to guess.", "Short, so easy to guess.", "This code expired.", "Try again in 15 minutes.", "Try again in 20 hours.", "Is this an email address?",
      sentences.wrong_password, sentences.wrong_code, "No passkey used.", "Passkeys don’t work here.", "This device has one already.", sentences.passkey_unknown, sentences.passkey_failed, sentences.passkey_other, "That took too long. Try again.", sentences.taken, sentences.email_long, sentences.codes_stopped,
    ];
    for (const sentence of said) {
      await b.run(`document.getElementById("email-note").textContent = ${JSON.stringify(sentence)}`);
      expect(await lines("#email-note"), sentence).toEqual([1]);
    }
  }, 60_000);
});
