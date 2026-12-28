// Enter in any field of any form does that form's main thing, in a real browser: not a provider's button, not a typo's fix.
import { afterAll, describe, expect, test } from "bun:test";
import { open } from "../check-app";
import type { Warning } from "../hints";
import * as view from "../web/views";
import { host } from "./support";

const chromium = process.env.CHROMIUM ?? ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"].map((n) => Bun.which(n)).find(Boolean);

const look = { company: "Company" }, f = { token: "t" }, as = { ...f, as: "usr_1" };
const providers = ["google", "apple", "facebook"];
const typo: Warning = { id: "doubtful_email", field: "email", say: "Did you mean gmail.com?", use: "rita@gmail.com" };
const weak: Warning = { id: "common_password", field: "password", say: "Easy to guess." };
const entry = { ...f, query: "", source: { utm_source: "x" }, signUp: true, passkey: true, providers };
const user = {
  user: "usr_1", email: "rita@company.com", password: true, authenticator: { on: false, second_step: false }, passkeys: [], providers: [], devices: [], activity: [],
};

/** Every form with a field to press Enter in. */
const pages: Record<string, () => string> = {
  "sign in with a password": () => view.signIn(look, entry),
  "sign in by email link": () => view.signIn(look, { ...entry, way: "link" }),
  "sign in, typo in the address": () => view.signIn(look, { ...entry, email: "rita@gmial.com", warnings: [typo] }),
  "sign up with a password": () => view.signUp(look, entry),
  "sign up by email link": () => view.signUp(look, { ...entry, way: "link" }),
  "sign up, weak password": () => view.signUp(look, { ...entry, email: "rita@company.com", password: "1", warnings: [weak] }),
  "sign up, typo and weak password": () => view.signUp(look, { ...entry, email: "rita@gmial.com", password: "1", warnings: [typo, weak] }),
  "forgot password": () => view.forgot(look, f),
  "forgot password, typo": () => view.forgot(look, { ...f, email: "rita@gmial.com", warnings: [typo] }),
  "check your mail": () => view.checkMail(look, { ...f, email: "rita@company.com", purpose: "sign-in" }),
  "confirm the new address": () => view.checkMail(look, { ...f, email: "rita@company.com", purpose: "new-address", old: "r@company.com" }),
  "second step": () => view.secondStep(look, { ...f, account: false }),
  "authenticator app alone": () => view.byApp(look, f),
  "set up the app": () => view.setupApp(look, { ...as, secret: "ABCD", uri: "otpauth://x", qr: "<svg/>" }),
  "it was me": () => view.earlierWay(look, { ...f, email: "rita@company.com", providers }),
  "new password": () => view.newPassword(look, { ...f, email: "rita@company.com", reset: false }),
  "new password, weak": () => view.newPassword(look, { ...f, email: "rita@company.com", reset: true, password: "1", warning: weak }),
  "add an email": () => view.addEmail(look, { ...f, email: "" }),
  "add an email, typo": () => view.addEmail(look, { ...f, email: "rita@gmial.com", warning: typo }),
  "account": () => view.account(look, { ...f, a: user, home: "/", providers }),
  "account, weak password": () => view.account(look, { ...f, a: user, home: "/", providers, password: "1", warning: weak }),
  "confirm it's you": () => view.prove(look, { ...f, email: "rita@company.com", password: true, providers }),
  "change email": () => view.changeEmail(look, { ...as, old: "r@company.com" }),
  "change email, typo": () => view.changeEmail(look, { ...as, old: "r@company.com", email: "rita@gmial.com", warnings: [typo] }),
  "replace the old password": () => view.oldPasswordWorks(look, { ...as, email: "rita@company.com" }),
};

describe.skipIf(!chromium)("Enter in a field", () => {
  const closing: (() => unknown)[] = [];
  afterAll(async () => {
    for (const close of closing.reverse()) await close();
  });

  test("presses the main button of every form", async () => {
    const h = await host({});
    closing.push(h.remove, () => h.login.stop());
    const names = Object.keys(pages);
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => {
      const at = /^\/page\/(\d+)$/.exec(new URL(req.url).pathname);
      if (at) return new Response(pages[names[Number(at[1])]!]!(), { headers: { "content-type": "text/html; charset=utf-8" } });
      return (await h.login.handle(req)) ?? new Response("", { status: 404 });
    } });
    closing.push(() => server.stop(true));
    const b = await open(true);
    closing.push(b.close);
    const fields = `input:not([type=hidden]):not([type=radio]):not([hidden])`;
    const wrong: string[] = [];
    let pressed = 0;
    for (const [i, name] of names.entries()) {
      await b.go(`http://127.0.0.1:${server.port}/page/${i}`);
      const count = await b.run<number>(`(() => { addEventListener("submit", (e) => { e.preventDefault(); window.said = e.submitter; }, true);
        return document.querySelectorAll("form ${fields}").length; })()`);
      expect(count, name).toBeGreaterThan(0);
      for (let n = 0; n < count; n++) {
        await b.run(`(() => { window.said = null; document.querySelectorAll("form ${fields}")[${n}].focus(); })()`);
        await b.enter();
        const got = await b.run<{ field: string; said: string | null; main: string }>(`(() => {
          const input = document.querySelectorAll("form ${fields}")[${n}];
          const main = input.form.querySelector(".button.main") ?? input.form.querySelector("button:not([formnovalidate]):not(.unseen)");
          const press = (b) => b && b.name + "=" + b.value;
          return { field: input.name, said: press(window.said), main: press(main) }; })()`);
        pressed++;
        if (got.said !== got.main) wrong.push(`${name}, ${got.field}: Enter pressed ${got.said}, not ${got.main}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(pressed).toBeGreaterThan(30);
  }, 120_000);
});
