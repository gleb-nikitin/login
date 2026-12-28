// Where Google, Apple and Facebook send the browser back. Opening it changes nothing: its script hands the answer in (R-SEC-3).
import type { Core } from "../core";
import type { Log } from "../log";
import { headersOf } from "../web/kit";
import * as view from "../web/views";

export function providerReturn(core: Core, log: Log) {
  const host = core.settings.apps.find((a) => a.kind === "host");
  const home = host && "address" in host ? host.address.replace(/\/$/, "") : "";

  return async function (req: Request): Promise<Response | null> {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/provider/return/")) return null;
    // Apple posts a form; the others come with a query.
    const sent = req.method === "POST" ? new URLSearchParams((await req.text()).slice(0, 20_000)) : url.searchParams;
    const params = Object.fromEntries(["state", "code", "error"].flatMap((k) => (sent.has(k) ? [[k, sent.get(k)!]] : [])));
    log.record({ app: "login", name: "page /provider/return", result: "200", ms: 0 });
    return new Response(view.providerAnswer({ company: core.settings.company }, { home, params: JSON.stringify(params) }), { headers: headersOf("same-origin") });
  };
}
