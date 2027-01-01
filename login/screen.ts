// The account screen and the calls on it that change nothing about who gets in.
import * as accounts from "./accounts";
import { title, type Name } from "./providers";
import * as activity from "./activity";
import { recoveryOf } from "./operator";
import * as authenticator from "./authenticator";
import type { Caller, Core } from "./core";
import { hints } from "./hints";
import * as passkeys from "./passkeys";
import * as passwords from "./passwords";
import { no, refusal, sentences, type Answer } from "./say";
import type { Session } from "./sessions";

/** R-ACC-5: what a user reads of what happened. */
export const said: Record<string, string> = {
  "account-made": "Account created", "account-made-again": "Account restored", "address-confirmed": "Email confirmed",
  "signed-in": "Signed in", "password-changed": "Password changed", "name-changed": "Name changed", "changed-hands": "Removed the earlier ways to sign in",
  "passkey-added": "Added a passkey", "passkey-removed": "Removed a passkey", "app-added": "Added an authenticator app", "app-removed": "Removed the authenticator app", "second-step-on": "Turned the second step on",
  "second-step-off": "Turned the second step off", "wrong-app-code": "Someone tried a wrong authenticator code",
  "closed": "Closed the account", "address-changed": "Email changed", "address-undone": "Undid the change of email", "secured": "Secured the account", "reopened": "Took the account back", "blocked": "Blocked by an operator", "provider-added": "Connected another account", "provider-removed": "Removed a connected account", "imported": "Account moved here",
  "unblocked": "Unblocked by an operator", "signed-out-by-operator": "Signed out by an operator", "signed-out-by-app": "Signed out everywhere by the app’s admin", "operator-given": "Made an operator",
  "operator-removed": "No longer an operator", "guarded": "Marked as an admin account", "unguarded": "No longer an admin account",
  "setup-used": "Set up a sign-in with a setup link", "recover-asked": "An operator began moving the account to another address",
  "recover-stopped": "The move to another address was stopped", "recover-done": "Moved to another address",
};

/** One line for each installed app, and one for each browser with all its web apps (R-SES-3). This session stands for its browser. */
function lines(sessions: Session[], current: string): Session[] {
  const own = sessions.find((d) => d.id === current)?.browser;
  const seen = new Set<string>();
  return sessions.filter((d) => {
    if (!d.browser) return true;
    if (d.browser === own) return d.id === current;
    return !seen.has(d.browser) && !!seen.add(d.browser);
  });
}

export function view(core: Core, caller: Caller): Answer {
  const s = caller.session!, a = accounts.get(core.db, s.account)!, confirmed = a.confirmedAt !== null;
  const kept = passwords.of(core.db, a.id), password = !!kept;
  // R-BACK-2: whoever can get in by one thing only is told before it is lost. A common password is no second way.
  const app = authenticator.of(core.db, a.id);
  const keys = passkeys.of(core.db, a.id);
  const ties = accounts.ties(core.db, a.id);
  // A provider that answers for the mailbox is the same way as the mailbox (R-BACK-2).
  const apart = ties.filter((t) => !(t.vouched && t.email && a.email && accounts.normalEmail(t.email) === accounts.normalEmail(a.email)));
  const only = (!kept || !!kept.common) && !app && !keys.length;
  const oneWay = !only ? null
    : confirmed && !apart.length ? "If you lose this mailbox, you lose this account."
    : !confirmed && ties.length === 1 ? `If you lose your ${title[ties[0]!.provider as Name]} account, you lose this account.` : null;
  const move = recoveryOf(core.db, a.id);
  return {
    done: {
      account: {
        user: a.id, ...(a.name ? { name: a.name } : {}), ...(a.email ? (confirmed ? { email: a.email } : { email_unconfirmed: a.email }) : {}),
        password, passkeys: keys.map((k) => ({ id: k.id, label: k.label, added: k.addedAt })), authenticator: { on: !!app, second_step: !!app?.secondStep }, providers: ties.map((t) => ({ provider: t.provider, added: t.addedAt, ...(t.email ? { email: t.email } : {}) })),
        ...(oneWay ? { only_way: oneWay } : {}), ...(move ? { moves_at: move.dueAt } : {}),
        devices: lines(core.sessions.list(a.id), s.id).map((d) => ({ session: d.id, label: d.label, app: d.app, used: d.usedAt, current: d.id === s.id })),
        activity: activity.list(core.db, a.id).map((line) => ({ at: line.at, text: said[line.kind] ?? line.kind })),
        hints: hints(),
      },
    },
  };
}

export function name(core: Core, caller: Caller, body: { name: string }): Answer {
  const ok = core.db.tx(() => accounts.rename(core.db, caller.session!.account, body.name.trim(), "user"));
  return ok ? { done: {} } : no("invalid", sentences.name_long, { field: "name" });
}

export function endDevice(core: Core, caller: Caller, body: { session: string }): Answer {
  return core.db.tx(() => {
    const other = core.sessions.find(body.session);
    // Only a line of this account's own list.
    if (other && other.account !== caller.session!.account) return refusal("refused");
    if (other?.browser) core.sessions.endInBrowser(other.browser, "signed-out", { account: other.account });
    else if (other) core.sessions.end(other.id, "signed-out");
    return { done: {} };
  });
}
