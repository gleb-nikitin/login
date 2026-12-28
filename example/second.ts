// The example's second server: a web app elsewhere, with sessions of its own and the changes of its users.
import { join } from "node:path";
import { createWebKit } from "../login/web";
import { esc } from "../login/web/html";
import { page } from "./page";
import { data, loginAt, photosAt, photosKey, ports } from "./settings";

const kit = await createWebKit({
  address: loginAt, app: "photos", key: photosKey, origin: photosAt, company: "Company",
  file: join(data, "photos", "web.db"), proxy: "none", home: "/",
});

Bun.serve({
  hostname: "127.0.0.1",
  port: ports.photos,
  async fetch(req, server) {
    const answer = await kit.handle(req, server);
    if (answer) return answer;

    const url = new URL(req.url);
    const it = kit.who(req);
    if (url.pathname === "/api/photos")
      return "user" in it ? Response.json({ user: it.user, photos: [] }) : Response.json({ error: "signed_out" }, { status: 401 });
    if (url.pathname !== "/") return new Response("Not found", { status: 404 });
    if (it.noAnswer) return page("Photos", `<p>${esc(it.say)}</p>`);
    return page("Photos", it.signedOut
      ? `<p>Photos are for signed-in people.</p><a class="button main" href="/sign-in">Sign in</a><a class="button" href="/sign-up">Sign up</a>`
      : `<p>Hello${it.name ? `, ${esc(it.name)}` : ""}. Your user id is <code>${esc(it.user)}</code>.</p><a class="button" href="/account">Your account</a>`, it.signedOut);
  },
});

console.log(`Photos, on its own server: ${photosAt}`);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void kit.stop().then(() => process.exit()));
