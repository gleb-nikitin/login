// A tab left open on the account while the browser moved on: the warning covers the whole page. Skipped without a browser.
import { afterAll, describe, expect, test } from "bun:test";
import { browsers, open } from "../check-app";
import { host } from "./support";

const chromium = process.env.CHROMIUM ?? browsers.map((n) => Bun.which(n)).find(Boolean);

describe.skipIf(!chromium)("a stale account tab", () => {
  const closing: (() => unknown)[] = [];
  afterAll(async () => {
    for (const close of closing.reverse()) await close();
  });

  test("shows only the warning and Reload, on a phone and on a wide screen (R-SES-9)", async () => {
    let handle: (req: Request) => Promise<Response | null> = async () => null;
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => (await handle(req)) ?? new Response("", { status: 404 }) });
    closing.push(() => server.stop(true));
    const at = `http://app.company.localhost:${server.port}`;
    const h = await host({ settings: {
      domain: "company.localhost", loginHost: "login.company.localhost", apps: [{ name: "notes", kind: "host", address: at }],
    } });
    closing.push(h.remove, () => h.login.stop());
    handle = (req) => (req.headers.set("x-forwarded-for", "10.0.0.1"), h.login.handle(req));
    const b = await open(true);
    closing.push(b.close);
    await b.go(`${at}/sign-up`);
    await b.run(`(() => { document.getElementById("email").value = "rita@company.com"; document.getElementById("password").value = "lighthouse keeper on duty";
      document.querySelector("form.picker .button.main").click(); })()`);
    await b.settle();
    for (const width of [390, 1000]) {
      for (const address of ["/account", "/account/ways"]) {
        await b.width(width);
        await b.go(at + address);
        expect(await b.run<string>("location.pathname")).toBe(address);
        // As if the tab came back to the front after another account took this browser.
        await b.run(`(() => { document.querySelector("[data-account]").dataset.account = "usr_earlier"; document.dispatchEvent(new Event("visibilitychange")); })()`);
        await Bun.sleep(500);
        const seen = await b.run<string[]>(`[...document.querySelectorAll("main a, main button, main input, main p, main h1, main h2")].filter((e) => e.getClientRects().length).map((e) => e.textContent.trim())`);
        expect(seen, `${address} at ${width}`).toEqual(["You switched accounts. Reload this page.", "Reload"]);
      }
    }
  }, 60_000);
});
