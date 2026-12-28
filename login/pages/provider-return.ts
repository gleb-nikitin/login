// Where Google, Apple and Facebook send the browser back. Opening it changes nothing: its script hands the answer in (R-SEC-3).
import type { Server } from "bun";
import type { Core } from "../core";
import { readBody } from "../front";
import { door } from "./door";
import type { Log } from "../log";
import { headersOf } from "../web/kit";
import * as view from "../web/views";

export function providerReturn(core: Core, log: Log) {
  const host = core.settings.apps.find((a) => a.kind === "host");
  const home = host && "address" in host ? host.address.replace(/\/$/, "") : "";

  return async function (req: Request, server?: Server<unknown>): Promise<Response | null> {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/provider/return/")) return null;
    const at = door(core, log, req, server, "page /provider/return");
    if (at instanceof Response) return at;
    // Apple posts a form; the others come with a query.
    const posted = req.method === "POST" ? await readBody(req) : "";
    if (posted === null) return new Response("Refused", { status: 413 });
    const sent = req.method === "POST" ? new URLSearchParams(posted) : url.searchParams;
    const params = Object.fromEntries(["state", "code", "error"].flatMap((k) => (sent.has(k) ? [[k, sent.get(k)!]] : [])));
    log.record({ app: "login", name: "page /provider/return", result: "200", ms: 0 });
    return new Response(view.providerAnswer({ company: core.settings.company }, { home, params: JSON.stringify(params) }), { headers: headersOf("same-origin") });
  };
}
