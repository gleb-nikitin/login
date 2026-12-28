// The example host: the login built into a company's own server, with a web app, an API of its own and a test mailbox.
import { createLogin } from "../login";
import { esc } from "../login/web/html";
import { page } from "./page";
import { pretendProviders } from "./providers";
import { hostAt, loginAt, photosAt, ports, settings } from "./settings";

const mails: { to: string; subject: string; text: string; at: Date }[] = [];
// Nobody has keys at Google, Apple or Facebook here: pretend ones answer. A real project gives its own keys in the settings.
const pretend = pretendProviders(loginAt, loginAt);
// A real project sends the mail here. The example keeps it, so it can be read at /mailbox.
const login = await createLogin({ ...settings, providers: pretend.settings }, {
  sendMail: async (letter) => void mails.unshift({ ...letter, at: new Date() }),
}, { home: "/", providers: pretend.options });

const linked = (text: string) => esc(text).replace(/https?:\/\/[^\s<]+/g, (url) => `<a class="as-link" href="${url}">Open the link</a>`);

Bun.serve({
  hostname: "127.0.0.1",
  port: ports.host,
  async fetch(req, server) {
    const answer = await login.handle(req, server); // first, before anything that reads or logs a request
    if (answer) return answer;

    const pretended = pretend.answer(req);
    if (pretended) return pretended;

    const url = new URL(req.url);
    const it = login.who(req);
    // The company's own API: the login says who it is, the company decides what they may see.
    if (url.pathname === "/api/notes")
      return it.signedOut ? Response.json({ error: "signed_out" }, { status: 401 }) : Response.json({ user: it.user, notes: ["Buy milk"] });
    if (url.pathname === "/mailbox")
      return page("Test mailbox", `<p>Every mail the login would send.</p><a class="button" href="/mailbox">Refresh</a>
<ul class="plain">${mails.map((m) => `<li><span class="quiet">To ${esc(m.to)} · ${m.at.toISOString().slice(11, 16)} UTC</span><br><strong>${esc(m.subject)}</strong><br><span>${linked(m.text).replace(/\n/g, "<br>")}</span></li>`).join("")}</ul>`);
    if (url.pathname === "/") {
      return page("Notes", it.signedOut
        ? `<p>Notes are for signed-in people.</p><a class="button main" href="/sign-in">Sign in</a><a class="button" href="/sign-up">Sign up</a>`
        : `<p>Hello${it.name ? `, ${esc(it.name)}` : ""}. Your user id is <code>${esc(it.user)}</code>.</p><a class="button" href="/account">Your account</a><a class="button" href="${photosAt}/">Open Photos</a>`, it.signedOut);
    }
    return new Response("Not found", { status: 404 });
  },
});

console.log(`Notes, the host: ${hostAt}\nTest mailbox:    ${hostAt}/mailbox\nThe login:       ${loginAt}`);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void login.stop().then(() => process.exit()));
