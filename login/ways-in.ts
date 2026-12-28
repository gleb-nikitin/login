// The calls that change who can get in, from the account screen. Each wants a fresh proof (R-ACC-1) and tells of itself (R-ACC-5).
import * as accounts from "./accounts";
import * as activity from "./activity";
import * as authenticator from "./authenticator";
import type { Caller, Core } from "./core";
import { no, refusal, sentences, type Answer } from "./say";
import type { Session } from "./sessions";
import { fresh } from "./sign-in";
import { qrOf } from "./web/html";

/** One change, in one transaction, by a session that still holds and has proved itself lately. */
function change(core: Core, caller: Caller, make: (account: accounts.Account, session: Session) => Answer): Answer {
  return core.db.tx(() => {
    const s = core.sessions.live(caller.session!.account, caller.session!.id);
    if (!s) return refusal("signed_out");
    const account = accounts.get(core.db, s.account)!;
    if (!fresh(core, s, account)) return { ask: "fresh_proof" };
    return make(account, s);
  });
}

/** An activity line, and a mail that says where to secure the account. */
export function told(core: Core, account: accounts.Account, kind: string, what: string): void {
  activity.write(core.db, { account: account.id, kind, by: "user" });
  if (account.email) core.outbox.queue({ letter: "way-changed", to: account.email, data: { what }, expiresAt: core.db.now() + 24 * 60 * 60_000 });
}

// --- the authenticator app (R-BACK-3) ----------------------------------------

/** What an authenticator app reads from the picture or the key. */
export function uriOf(company: string, email: string, secret: string): string {
  const name = encodeURIComponent(company);
  return `otpauth://totp/${name}:${encodeURIComponent(email)}?secret=${secret}&issuer=${name}`;
}

export function startApp(core: Core, caller: Caller): Answer {
  return change(core, caller, (account) => {
    // The way back is the address and a code, so there must be an address.
    if (!account.email) return no("invalid", sentences.needs_email);
    const secret = authenticator.begin(core.db, core.keys, account.id);
    const uri = uriOf(core.settings.company, account.email, secret);
    return { done: { secret, uri, qr: qrOf(uri) } };
  });
}

export function confirmApp(core: Core, caller: Caller, body: { code: string }): Answer {
  return change(core, caller, (account) => {
    if (!authenticator.finish(core.db, core.keys, account.id, body.code)) return no("wrong", sentences.wrong_code, { field: "code" });
    told(core, account, "app-added", "An authenticator app was added");
    return { done: {} };
  });
}

export function secondStep(core: Core, caller: Caller, body: { on: boolean }): Answer {
  return change(core, caller, (account) => {
    const app = authenticator.of(core.db, account.id);
    if (!app) return refusal("refused");
    if (app.secondStep !== body.on) {
      authenticator.setSecondStep(core.db, account.id, body.on);
      told(core, account, body.on ? "second-step-on" : "second-step-off", `The second step was turned ${body.on ? "on" : "off"}`);
    }
    return { done: body.on ? { say: sentences.mailbox_still_opens } : {} };
  });
}

export function removeApp(core: Core, caller: Caller): Answer {
  return change(core, caller, (account) => {
    if (authenticator.of(core.db, account.id)) told(core, account, "app-removed", "The authenticator app was removed");
    authenticator.remove(core.db, account.id);
    return { done: {} };
  });
}
