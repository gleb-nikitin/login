// Before the login's own pages read anything: the request came through your proxy, and its network has not asked too often.
import type { Server } from "bun";
import { COOKIE } from "../browser";
import { addressOf } from "../front";
import type { Core } from "../core";
import type { Log } from "../log";
import { parseCookies } from "../web/kit";
import * as view from "../web/views";
import { accountIn } from "../web-calls";

/** The answer to a request these pages don't take, or null and whose it is. */
export function door(core: Core, log: Log, req: Request, server: Server<unknown> | undefined, name: string): Response | { network: string } {
  const who = addressOf(core.settings.proxy, req, server);
  if (who === null) return new Response("This request was refused.", { status: 403 });
  const ms = core.budget.take(who, accountIn(core, parseCookies(req)[COOKIE]));
  if (!ms) return { network: who };
  log.refused("login", name);
  return tooMany({ company: core.settings.company }, ms);
}

export const tooMany = (look: Parameters<typeof view.busy>[0], ms: number): Response =>
  new Response(view.busy(look), {
    status: 429,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "retry-after": String(Math.max(1, Math.ceil(ms / 1000))) },
  });
