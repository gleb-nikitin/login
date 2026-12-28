// The example's Linux app: the web kit run on the user's own computer, shown in a window of its own.
import { createWebKit } from "../login/web";
import { esc } from "../login/web/html";
import { page } from "./page";
import { filesAt, loginAt, ports } from "./settings";

const kit = await createWebKit({
  address: loginAt, app: "files", origin: filesAt, company: "Company",
  // In memory: without a key store a sign-in lasts until the app is closed.
  file: ":memory:", proxy: "none", home: "/",
});

Bun.serve({
  hostname: "127.0.0.1",
  port: ports.files,
  async fetch(req, server) {
    // Only this computer's own window asks here, under this name.
    if (new URL(req.url).host !== new URL(filesAt).host) return new Response("Refused", { status: 403 });
    const answer = await kit.handle(req, server);
    if (answer) return answer;

    const url = new URL(req.url);
    if (url.pathname !== "/") return new Response("Not found", { status: 404 });
    const it = kit.who(req);
    return page("Files", !("user" in it)
      ? `<p>Sign in to see your files.</p><a class="button main" href="/sign-in">Sign in</a><a class="button" href="/sign-up">Sign up</a>`
      : `<p>Hello${it.name ? `, ${esc(it.name)}` : ""}. Your user id is <code>${esc(it.user)}</code>.</p><a class="button" href="/account">Your account</a>`);
  },
});

console.log(`Files, a Linux app: ${filesAt}`);
if (!process.env.NO_WINDOW) {
  const browser = ["chromium", "chromium-browser", "google-chrome"].map((name) => Bun.which(name)).find(Boolean);
  if (browser && process.env.DISPLAY) Bun.spawn([browser, `--app=${filesAt}`], { stdout: "ignore", stderr: "ignore" });
}
