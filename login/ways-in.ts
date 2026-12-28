// The calls that change who can get in, from the account screen. Each wants a fresh proof (R-ACC-1) and tells of itself (R-ACC-5).
import * as accounts from "./accounts";
import * as activity from "./activity";
import * as authenticator from "./authenticator";
import * as passkeys from "./passkeys";
import * as passwords from "./passwords";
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

/**
 * Why one passkey or the app may not go, or null. An account without a confirmed address keeps a way in (R-ACC-3), and an
 * admin's account keeps a strong proof (R-SEC-6).
 */
function needed(core: Core, account: accounts.Account, without: "passkey" | "app"): Answer | null {
  const keys = passkeys.count(core.db, account.id) - (without === "passkey" ? 1 : 0);
  const app = without !== "app" && !!authenticator.of(core.db, account.id);
  if (account.guardedAt !== null && !keys && !app) return refusal("strong_needed");
  if (account.confirmedAt === null && !keys && !app && !passwords.of(core.db, account.id)) return refusal("last_way");
  return null;
}

export function removeApp(core: Core, caller: Caller): Answer {
  return change(core, caller, (account) => {
    const kept = authenticator.of(core.db, account.id) ? needed(core, account, "app") : null;
    if (kept) return kept;
    if (authenticator.of(core.db, account.id)) told(core, account, "app-removed", "The authenticator app was removed");
    authenticator.remove(core.db, account.id);
    return { done: {} };
  });
}

// --- passkeys (R-IN-2) -------------------------------------------------------

export async function passkeyOptions(core: Core, caller: Caller): Promise<Answer> {
  if (!passkeys.usable(caller.app)) return refusal("refused");
  const may = change(core, caller, () => ({ done: {} }));
  if (!("done" in may)) return may;
  const options = await passkeys.registrationOptions(core, accounts.get(core.db, caller.session!.account)!);
  return change(core, caller, (_, s) => {
    passkeys.keep(core, options.challenge, { purpose: "enroll", session: s.id });
    return { done: { options: options as unknown as Record<string, unknown> } };
  });
}

export async function addPasskey(core: Core, caller: Caller, body: { credential: object; label?: string }): Promise<Answer> {
  let challenge: string | null = null;
  const may = change(core, caller, (_, s) => {
    challenge = passkeys.take(core, body.credential, { purpose: "enroll", session: s.id });
    return { done: {} };
  });
  if (!("done" in may)) return may;
  const made = challenge ? await passkeys.verifyNew(core, body.credential, challenge) : null;
  if (!made) return no("invalid", sentences.passkey_failed);
  // Asked again after the check: a session that ended or switched in between stores nothing (R-SEC-5).
  return change(core, caller, (account, s) => {
    if (!passkeys.add(core.db, account.id, made, body.label?.trim() || s.label)) return no("invalid", sentences.passkey_failed);
    told(core, account, "passkey-added", "A passkey was added");
    return { done: {} };
  });
}

export function removePasskey(core: Core, caller: Caller, body: { id: string }): Answer {
  return change(core, caller, (account) => {
    if (passkeys.get(core.db, body.id)?.accountId !== account.id) return { done: {} };
    const kept = needed(core, account, "passkey");
    if (kept) return kept;
    passkeys.removeOne(core.db, account.id, body.id);
    told(core, account, "passkey-removed", "A passkey was removed");
    return { done: {} };
  });
}
