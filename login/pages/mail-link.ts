// The login's own page for a mailed link that opened no app: the code to type, and a button that opens the app (R-MAIL-2).
import type { Server } from "bun";
import { labelOf, type api } from "../api";
import { openName } from "../sign-in";
import { readBody } from "../front";
import { door } from "./door";
import type { Caller, Core } from "../core";
import type { Log } from "../log";
import { parseCookies } from "../web/kit";
import { type Look } from "../web/html";
import * as view from "../web/views";

/** `anywhere`: the caller has matched the address, one an app claims for its links. */
export function mailLink(core: Core, calls: ReturnType<typeof api>, log: Log, anywhere = false) {
  const look: Look = { company: core.settings.company };
  const host = core.settings.apps.find((a) => a.kind === "host");
  const home = host && "address" in host ? host.address.replace(/\/$/, "") : "";

  return async function (req: Request, server?: Server<unknown>): Promise<Response | null> {
    const url = new URL(req.url);
    if (!anywhere && url.pathname !== "/mail-link") return null;
    const at = door(core, log, req, server, "page /mail-link");
    if (at instanceof Response) return at;
    const headers = {
      "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
      "content-security-policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
    };
    if (req.method !== "POST") log.record({ app: "login", name: "page /mail-link", result: "200", ms: 0 });
    if (req.method !== "POST")
      return new Response(view.linkOpened(look, { token: "page" }), { headers: { ...headers, "content-type": "text/html; charset=utf-8" } });

    // Only this page's own script asks, and nothing here signs this browser in: there is no sign-in or session to hand in.
    // A press of the page's button (`tap`) signs in the app that asked.
    if (req.headers.get("origin") !== url.origin && req.headers.get("origin") !== `https://${url.host}`) return new Response("Refused", { status: 403 });
    const sent = await readBody(req);
    if (sent === null) return new Response("Refused", { status: 413 });
    const data = new URLSearchParams(sent), token = data.get("token") ?? "", tap = data.has("tap");
    const found = core.mails.peek(token);
    // The login page asks as the app the mail was made for, and gets back the code or a sentence.
    const app = core.settings.apps.find((a) => a.name === found?.app) ?? core.settings.apps[0]!;
    const caller: Caller = {
      app, version: 1, device: core.limits.device(parseCookies(req)["__Host-login-device"]).id, network: at.network,
      label: labelOf(app, req.headers.get("user-agent") ?? ""), session: null,
    };
    const answer = await calls.inside("/api/link", tap ? { token, tap } : { token }, caller);
    // A claimed https address would lead back to this page, so only an app's own scheme gets the button.
    const back = app.kind !== "host" && app.kind !== "web" ? app.returns?.find((r) => !r.startsWith("https://")) : undefined;
    const said = "done" in answer ? (answer.done as { said?: string }).said : undefined;
    const panel = said ? view.linkTapped(said, home)
      : "ask" in answer && answer.ask === "show_code"
      ? answer.tap ? view.linkTap(answer.tap, home)
        : view.linkCode(answer.code!, back ? { name: openName(app, caller.label), address: `${back}#${token}` } : undefined, home)
      : view.linkSaid("no" in answer ? answer.say : "Open this mail on the device where you are signing in.", home);
    return Response.json({ panel }, { headers });
  };
}
