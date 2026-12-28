// The login's page on the way from another listed domain and back: it asks by script, and says "Switch from A to B?" if that is due (R-WEB-1, R-WEB-2).
import type { Core } from "../core";
import type { Log } from "../log";
import type { Look } from "../web/html";
import * as view from "../web/views";

export function jump(core: Core, log: Log) {
  const look: Look = { company: core.settings.company };
  const host = core.settings.apps.find((a) => a.kind === "host");
  return function (req: Request): Response | null {
    if (new URL(req.url).pathname !== "/trip" || req.method !== "GET") return null;
    log.record({ app: "login", name: "page /trip", result: "200", ms: 0 });
    return new Response(view.jump(look, host && "address" in host ? host.address.replace(/\/$/, "") : ""), {
      headers: {
        "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
        "content-security-policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
      },
    });
  };
}
