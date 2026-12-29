// The login's page behind a setup link: its script hands the token in and adds a passkey or an authenticator app (R-SEC-6).
import type { Server } from "bun";
import type { Core } from "../core";
import { readBody } from "../front";
import { door } from "./door";
import type { Log } from "../log";
import * as authenticator from "../authenticator";
import * as operator from "../operator";
import * as passkeys from "../passkeys";
import { labelOf } from "../api";
import { sentences } from "../say";
import { uriOf } from "../ways-in";
import { ASSETS, back, esc, field, page, qrOf, title, type Look } from "../web/html";
import { keyHelp } from "../web/views";

const headers = {
  "cache-control": "no-store", "referrer-policy": "same-origin", "x-frame-options": "DENY",
  "content-security-policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
};

export function setupPage(core: Core, log: Log) {
  const look: Look = { company: core.settings.company };
  const host = core.settings.apps.find((a) => a.kind === "host") ?? core.settings.apps[0]!;
  const home = "address" in host ? host.address.replace(/\/$/, "") : "";

  const over = () => Response.json({ panel: `${back(`${home}/sign-in`, "sign in")}${title("This link no longer works")}<p>Ask for a new one.</p>` }, { headers });
  const done = (operatorNow: boolean) => Response.json({
    panel: `${title("Done")}<p>${operatorNow ? "You are an operator." : "Your account is ready."} Other ways of this kind are removed and every sign-in has ended.</p>
<a class="button main" href="${esc(home)}/sign-in${operatorNow ? "?next=%2Foperator" : ""}">Sign in</a>`,
  }, { headers });
  const choose = (email: string) => Response.json({
    panel: `${title("Set up your sign-in")}<p>For <strong>${esc(email)}</strong>. Add a passkey or an authenticator app. Older ones of both kinds are removed.</p>
<button type="button" class="button main" data-setup="passkey" hidden>Add a passkey</button><p class="message" role="alert" data-said></p>
<button type="button" class="button" data-setup="app">Set up an authenticator app</button>`,
  }, { headers });

  return async function (req: Request, server?: Server<unknown>): Promise<Response | null> {
    const url = new URL(req.url);
    if (url.pathname !== "/setup") return null;
    const at = door(core, log, req, server, "page /setup");
    if (at instanceof Response) return at;
    if (req.method !== "POST") {
      log.record({ app: "login", name: "page /setup", result: "200", ms: 0 });
      return new Response(page(look, "Set up your sign-in", `<div data-setup-page>${title("One moment")}<noscript><p class="notice" role="alert">This page needs scripts.</p></noscript></div>`,
        { head: `\n<script type="module" src="${ASSETS}setup.js"></script>` }), { headers: { ...headers, "content-type": "text/html; charset=utf-8" } });
    }
    // Only this page's own script.
    if (req.headers.get("origin") !== url.origin && req.headers.get("origin") !== `https://${url.host}`) return new Response("Refused", { status: 403 });
    const sent = await readBody(req);
    if (sent === null) return over();
    const data = new URLSearchParams(sent), what = data.get("do"), token = data.get("token") ?? "";
    const found = operator.setupFor(core, token);
    if (!found) return over();
    // Fixed names, and nothing that was typed (R-LOG-1).
    if (["open", "app", "confirm", "passkey-begin", "passkey"].includes(what ?? "")) log.record({ app: "login", name: `form /setup ${what}`, result: "200", ms: 0 });
    const { account } = found, action = core.mails.peek(token)!;
    const appPanel = (secret: string, error?: string) => {
      const uri = uriOf(core.settings.company, account.email!, secret);
      return Response.json({
        panel: `<button type="button" class="button back" data-setup="back"><span aria-hidden="true">‹</span> Back to choices</button>${title("Set up your authenticator app")}<p>Scan this with your app, or type the key. Then type the code it shows.</p>
<div class="qr-box">${qrOf(uri).replace("<svg", '<svg class="qr" role="img" aria-label="QR code for your authenticator app"')}</div>
<p class="key"><code>${esc(secret.match(/.{1,4}/g)!.join(" "))}</code></p>
${keyHelp(secret)}<p class="quiet">Turn on the app’s backup.</p>
<form data-setup="confirm"><input type="hidden" name="secret" value="${esc(secret)}">${field({ name: "code", label: "Code from the app", code: true, autocomplete: "one-time-code", focus: true, invalid: !!error, note: esc(error ?? "") })}
<button class="button main">Finish</button></form>`,
      }, { headers });
    };

    if (what === "open") return choose(account.email!);
    if (what === "app") return appPanel(core.db.tx(() => authenticator.begin(core.db, core.keys, account.id)));
    if (what === "confirm") {
      const result = operator.finishSetup(core, token, { code: data.get("code") ?? "" });
      if (!result) return over();
      return "wrong" in result ? appPanel(data.get("secret") ?? "", sentences.wrong_code) : done(result.operator);
    }
    if (what === "passkey-begin") {
      const options = await passkeys.registrationOptions(core, account);
      core.db.tx(() => passkeys.keep(core, options.challenge, { purpose: "enroll", session: action.id }));
      return Response.json({ options }, { headers });
    }
    if (what === "passkey") {
      const failed = () => Response.json({ say: sentences.passkey_failed }, { headers });
      let credential: unknown;
      try {
        credential = JSON.parse(data.get("credential") ?? "");
      } catch {
        return failed();
      }
      const challenge = core.db.tx(() => passkeys.take(core, credential, { purpose: "enroll", session: action.id }));
      const made = challenge ? await passkeys.verifyNew(core, credential, challenge) : null;
      if (!made) return failed();
      const result = operator.finishSetup(core, token, { passkey: made, label: labelOf(host, req.headers.get("user-agent") ?? "") });
      return !result || "wrong" in result ? over() : done(result.operator);
    }
    return over();
  };
}
