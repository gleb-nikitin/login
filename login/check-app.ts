// Tries a finished web app in a headless browser: sign up, sign out, sign in, the addresses, a narrow screen.
// `bun login/check-app.ts https://app.company.com` — it makes one account with a made-up address and says which.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const browsers = ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"];

/** A headless browser with one page, driven over its own protocol. */
export async function open(sandbox: boolean) {
  const program = process.env.CHROMIUM ?? browsers.map((name) => Bun.which(name)).find(Boolean);
  if (!program) throw new Error("No chromium found. Install one, or name it in CHROMIUM.");
  const profile = mkdtempSync(join(tmpdir(), "check-app-"));
  const process_ = Bun.spawn([program, "--headless=new", ...(sandbox ? [] : ["--no-sandbox"]), "--remote-debugging-port=0",
    "--no-first-run", "--disable-gpu", `--user-data-dir=${profile}`, "about:blank"], { stdout: "ignore", stderr: "pipe" });
  // The browser says on its error output where to reach it.
  let said = "", address: string | undefined;
  const reader = process_.stderr.getReader();
  for (;;) {
    const { value: part, done } = await reader.read();
    if (done) break;
    said += new TextDecoder().decode(part);
    address = said.match(/DevTools listening on ws:\/\/([^/]+)/)?.[1];
    if (address) break;
  }
  if (!address) {
    rmSync(profile, { recursive: true, force: true });
    if (sandbox) return open(false);
    throw new Error(`The browser did not start: ${said.slice(0, 500)}`);
  }
  let page: { webSocketDebuggerUrl: string } | undefined;
  for (let i = 0; i < 50 && !page; i++) {
    await Bun.sleep(100);
    page = await fetch(`http://${address}/json/list`).then((r) => r.json()).then((list) => (list as any[]).find((t) => t.type === "page"), () => undefined);
  }
  const socket = new WebSocket(page!.webSocketDebuggerUrl);
  await new Promise((done) => (socket.onopen = done));
  let count = 0;
  const waiting = new Map<number, (value: any) => void>(), errors: string[] = [];
  socket.onmessage = (event) => {
    const m = JSON.parse(String(event.data));
    if (m.id) waiting.get(m.id)?.(m.result ?? m.error);
    else if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  const send = (method: string, params: object = {}) => new Promise<any>((done) => {
    waiting.set(++count, done);
    socket.send(JSON.stringify({ id: count, method, params }));
  });
  await send("Page.enable");
  await send("Runtime.enable");
  const run = async <T>(code: string) => (await send("Runtime.evaluate", { expression: code, awaitPromise: true, returnByValue: true })).result?.value as T;
  async function settle() {
    await Bun.sleep(300);
    for (let i = 0; i < 60 && (await run("document.readyState")) !== "complete"; i++) await Bun.sleep(100);
    await Bun.sleep(300);
  }
  return {
    errors, run, settle,
    /** The Enter key, as a person presses it in the focused field. */
    async enter() {
      const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
      await send("Input.dispatchKeyEvent", { type: "keyDown", ...key, text: "\r" });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
      await settle();
    },
    width: (width: number) => send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 500 }),
    async go(url: string) {
      await send("Page.navigate", { url });
      await settle();
    },
    close() {
      socket.close();
      process_.kill();
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

export async function checkApp(app: string, say: (line: string) => void): Promise<number> {
  const at = app.replace(/\/$/, ""), email = `check-${Date.now()}@example.com`, password = `check ${crypto.randomUUID()}`;
  const b = await open(true);
  let failed = 0;
  const check = (ok: boolean, what: string) => {
    say(`${ok ? "ok  " : "FAIL"} ${what}`);
    if (!ok) failed++;
  };
  const path = () => b.run<string>("location.pathname");
  const pressEnter = async (values: Record<string, string>) => {
    await b.run(`(() => { for (const [id, value] of Object.entries(${JSON.stringify(values)})) { const e = document.getElementById(id); e.value = value; e.focus(); } })()`);
    await b.enter();
  };
  const selected = () => b.run<string>(`document.querySelector('nav.switch [aria-current="page"]')?.textContent ?? ""`);
  const submit = async (selector: string, values: Record<string, string> = {}) => {
    await b.run(`(() => { for (const [id, value] of Object.entries(${JSON.stringify(values)})) document.getElementById(id).value = value;
      document.querySelector(${JSON.stringify(selector)}).click(); })()`);
    await b.settle();
  };
  try {
    await b.width(1200);
    for (const [address, side] of [["/sign-in", "Sign in"], ["/sign-up", "Sign up"]] as const) {
      await b.go(at + address);
      check((await selected()) === side, `${address} opens with "${side}" selected`);
    }
    await b.go(`${at}/sign-up`);
    await submit("form.picker .button.main", { email, password });
    check((await path()) !== "/sign-up", `sign-up as ${email} goes on`);
    await b.go(`${at}/account`);
    const shows = `document.body.innerText + [...document.querySelectorAll("input:not([type=hidden]):not([hidden])")].map((i) => i.value).join(" ")`;
    check((await b.run<string>(shows)).includes(email), "the account screen shows the address");
    const signOut = `form[action="/sign-out"]:not(:has([name=everywhere],[name=then])) button`;
    await b.go(`${at}/account/devices`);
    await submit(signOut);
    check((await path()) === "/sign-in", "signing out leads to the form");
    await b.go(`${at}/account`);
    check((await path()) === "/sign-in", "the account screen is closed after signing out");
    await b.go(`${at}/sign-in`);
    await submit("form.picker .button.main", { email, password: "not the password" });
    check((await b.run<string>(`document.getElementById("password-note")?.textContent ?? ""`)) !== "", "a wrong password is said under the field");
    await pressEnter({ email, password });
    check((await path()) !== "/sign-in", "signing in with the password and Enter goes on");
    await b.go(`${at}/account/devices`);
    await submit(signOut);
    for (const address of ["/sign-in", "/sign-up", "/forgot"]) {
      await b.width(320);
      await b.go(at + address);
      check(await b.run<boolean>("document.documentElement.scrollWidth <= innerWidth"), `${address} fits a screen 320 wide`);
    }
    for (const address of ["/sign-in", "/forgot"]) {
      const response = await fetch(at + address);
      const headers = [...response.headers].map(([k, v]) => `${k}: ${v}`).join("\n");
      check(response.headers.get("content-security-policy")?.includes("frame-ancestors 'none'") ?? false, `${address} can't be framed`);
      check(!/^x-powered-by:/im.test(headers), `${address} names no software in its headers`);
    }
    check(b.errors.length === 0, `no script errors${b.errors.length ? `: ${b.errors.join("; ")}` : ""}`);
  } finally {
    b.close();
  }
  return failed;
}

if (import.meta.main) {
  const app = process.argv[2];
  if (!app) {
    console.error("bun login/check-app.ts <address of a web app with the login's forms>");
    process.exit(2);
  }
  process.exit((await checkApp(app, console.log)) ? 1 : 0);
}
