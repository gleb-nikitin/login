// The login's page behind "Undo this change": one button, pressed by whoever got the old address's mail (R-ACC-2).
import type { Server } from "bun";
import { labelOf, type api } from "../api";
import { readBody } from "../front";
import { door } from "./door";
import type { Caller, Core } from "../core";
import type { Log } from "../log";
import { type Look } from "../web/html";
import * as view from "../web/views";

export function undoPage(core: Core, calls: ReturnType<typeof api>, log: Log) {
  const look: Look = { company: core.settings.company };
  const host = core.settings.apps.find((a) => a.kind === "host");
  const home = host && "address" in host ? host.address.replace(/\/$/, "") : "";
  const app = host ?? core.settings.apps[0]!;
  const headers = {
    "cache-control": "no-store", "referrer-policy": "same-origin", "x-frame-options": "DENY", "content-type": "text/html; charset=utf-8",
    "content-security-policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
  };

  return async function (req: Request, server?: Server<unknown>): Promise<Response | null> {
    const url = new URL(req.url);
    if (url.pathname !== "/undo") return null;
    const at = door(core, log, req, server, "page /undo");
    if (at instanceof Response) return at;
    if (req.method !== "POST") {
      log.record({ app: "login", name: "page /undo", result: "200", ms: 0 });
      return new Response(view.undoChange(look, { home }), { headers });
    }
    // Only this page's own form.
    if (req.headers.get("origin") !== url.origin && req.headers.get("origin") !== `https://${url.host}`) return new Response("Refused", { status: 403 });
    const caller: Caller = {
      app, version: 1, device: core.limits.device(undefined).id, network: at.network,
      label: labelOf(app, req.headers.get("user-agent") ?? ""), session: null,
    };
    const sent = await readBody(req);
    if (sent === null) return new Response("Refused", { status: 413 });
    const answer = await calls.inside("/api/undo", { token: new URLSearchParams(sent).get("token") ?? "" }, caller);
    return new Response(view.undone(look, { home, error: "no" in answer ? answer.say : undefined }), { headers, status: "no" in answer ? 410 : 200 });
  };
}
