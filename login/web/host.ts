// The web kit inside the host: its pages call the login in the same process, and a cookie holds the session.
import type { Server } from "bun";
import * as accounts from "../accounts";
import { labelOf, type api } from "../api";
import { addressOf } from "../front";
import { loginOrigin } from "../letters";
import type { Caller, Core } from "../core";
import * as signIn from "../sign-in";
import type { Session } from "../sessions";
import type { Log } from "../log";
import { operatorPages } from "../pages/operator";
import type { App } from "../settings";
import { onDomain, signOutAgain, type Port } from "./kit";

type HostApp = Extract<App, { kind: "host" }>;

/** `alone`: the operator pages on the login's own host name, where that is another one than the host's. */
export function hostPort(core: Core, calls: ReturnType<typeof api>, log: Log, app: HostApp, look: { oneLine?: boolean; home?: string; alone?: string }): Port {
  const operators = operatorPages(core, log, app.name);
  // The operator pages answer where the address is the login's own host name, and nowhere else (R-SEC-7).
  const theirs = !!look.alone || new URL(app.address).hostname === core.settings.loginHost;
  return {
    operator: {
      is: (held) => operators.is(held.ref as Session),
      at: theirs ? "/operator" : `${loginOrigin(core)}/operator`,
      page: theirs ? ({ held, ...ask }) => operators.page({ ...ask, session: held.ref as Session, as: held.user }) : undefined,
    },
    seen: (name, status, ms) => log.record({ app: app.name, name, result: String(status), ms }),
    look: { company: core.settings.company, stylesheet: core.settings.stylesheet, oneLine: look.oneLine, ...(look.alone ? { solo: true } : {}) },
    origin: look.alone ?? app.address.replace(/\/$/, ""),
    home: look.alone ? "/operator" : look.home ?? "/",
    network: (req: Request, server?: Server<unknown>) => addressOf(core.settings.proxy, req, server),
    take(who, name, account) {
      const ms = core.budget.take(who, account);
      if (ms) log.refused(app.name, name);
      return ms;
    },
    holding: (secret) => signIn.holding(core, { app } as Caller, secret),
    fault: (name, kind, place) => log.record({ app: app.name, name, result: "500", ms: 0, requestId: core.db.newId("req"), fault: kind, place }),

    web: look.alone ? undefined : {
      app: app.name,
      login: () => loginOrigin(core),
      sameDomain: onDomain(new URL(app.address).hostname, core.settings.domain),
      async endOwn(held) {
        core.db.tx(() => core.sessions.end(held.session, "signed-in-again"));
      },
    },
    async call(path, body, person, held) {
      const device = core.limits.device(person.device);
      const session = held ? core.sessions.live(held.user, held.session) : null;
      if (calls.needsSession(path) && !session) return { answer: { no: "signed_out", say: "Please sign in again." } };
      const caller: Caller = { app, version: 1, device: device.id, network: person.network, label: labelOf(app, person.agent), session };
      return { answer: await calls.inside(path, body, caller), device: device.token };
    },

    async held(cookie) {
      const found: Session | null = core.sessions.byCookie(cookie);
      if (!found) {
        const why = signIn.signedOut(core, cookie);
        return { gone: "no" in why && why.no === "restored" ? why.say.replace("{time}", new Date(why.at!).toISOString().slice(11, 16)) : undefined };
      }
      const a = accounts.get(core.db, found.account)!;
      return {
        user: a.id, session: found.id, ...(a.name ? { name: a.name } : {}),
        ...(a.email ? (a.confirmedAt !== null ? { email: a.email } : { emailUnconfirmed: a.email }) : {}), ref: found,
      };
    },
    keep: (session) => session.cookie as string,
    openLink(token) {
      const named = core.settings.apps.find((a) => a.name === core.mails.peek(token)?.app);
      const back = named && !("address" in named) ? named.returns?.[0] : undefined;
      return back ? { name: named!.name, address: `${back}#${token}` } : undefined;
    },

    async signOut(held, _cookie, everywhere, person) {
      // The login is in this process: it always knows who is here.
      if (!held) return;
      const { answer } = await this.call("/api/sign-out", { session: held.session, everywhere }, person, held);
      if (everywhere && "no" in answer) return signOutAgain;
    },
  };
}
