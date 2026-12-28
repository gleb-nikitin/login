// The pages on the login's own host name: a mailed link that opened no app, and the jump from another listed domain.
import type { Server } from "bun";
import type { api } from "../api";
import type { Core } from "../core";
import type { Log } from "../log";
import { asset } from "../web/kit";
import { ASSETS } from "../web/html";
import { mailLink } from "./mail-link";
import { jump } from "./jump";
import { setupPage } from "./setup";
import { undoPage } from "./undo";
import { providerReturn } from "./provider-return";

export function loginPages(core: Core, calls: ReturnType<typeof api>, log: Log) {
  const link = mailLink(core, calls, log), trip = jump(core, log), undo = undoPage(core, calls, log), back = providerReturn(core, log);
  const setup = setupPage(core, log);
  return async function (req: Request, server?: Server<unknown>): Promise<Response | null> {
    const path = new URL(req.url).pathname;
    if (path.startsWith(ASSETS)) return asset(path, core.settings.stylesheet);
    return (await link(req, server)) ?? (await undo(req, server)) ?? (await setup(req, server)) ?? (await back(req, server)) ?? trip(req, server);
  };
}
