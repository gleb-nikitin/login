// The calls that change who can get in, from the account screen. Each wants a fresh proof (R-ACC-1) and tells of itself (R-ACC-5).
import * as accounts from "./accounts";
import * as activity from "./activity";
import * as authenticator from "./authenticator";
import * as passkeys from "./passkeys";
import * as passwords from "./passwords";
import type { Caller, Core } from "./core";
import { stopRecovery } from "./operator";
import { view } from "./screen";
import { limited, no, refusal, sentences, type Answer } from "./say";
import type { Session } from "./sessions";
import { forgetDevices } from "./limits";
import { canReceive, warnings } from "./hints";
import { endByHand } from "./letters";
import { voidAt, voidFor, voidOfSession } from "./mail-actions";
import { endFor, fresh, mayMail, noMailbox, notice } from "./sign-in";
import { qrOf } from "./web/html";

/** One change, in one transaction, by a session that still holds and has proved itself lately. */
export function change(core: Core, caller: Caller, make: (account: accounts.Account, session: Session) => Answer): Answer {
  return core.db.tx(() => {
    const s = core.sessions.live(caller.session!.account, caller.session!.id);
    if (!s) return refusal("signed_out");
    const account = accounts.get(core.db, s.account)!;
    if (!fresh(core, s, account)) return { ask: "fresh_proof" };
    return make(account, s);
  });
}

/** An activity line, and a mail that says where to secure the account. */
export function told(core: Core, caller: Caller, account: accounts.Account, kind: string, what: string): void {
  activity.write(core.db, { account: account.id, kind, by: "user" });
  notice(core, caller, account, { letter: "way-changed", data: { what } });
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
    told(core, caller, account, "app-added", "An authenticator app was added");
    return { done: {} };
  });
}

export function secondStep(core: Core, caller: Caller, body: { on: boolean }): Answer {
  return change(core, caller, (account) => {
    const app = authenticator.of(core.db, account.id);
    if (!app) return refusal("refused");
    if (app.secondStep !== body.on) {
      authenticator.setSecondStep(core.db, account.id, body.on);
      told(core, caller, account, body.on ? "second-step-on" : "second-step-off", `The second step was turned ${body.on ? "on" : "off"}`);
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
  if (account.confirmedAt === null && !keys && !app && !passwords.of(core.db, account.id) && !accounts.ties(core.db, account.id).length) return refusal("last_way");
  return null;
}

export function removeApp(core: Core, caller: Caller): Answer {
  return change(core, caller, (account) => {
    const kept = authenticator.of(core.db, account.id) ? needed(core, account, "app") : null;
    if (kept) return kept;
    if (authenticator.of(core.db, account.id)) told(core, caller, account, "app-removed", "The authenticator app was removed");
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
    told(core, caller, account, "passkey-added", "A passkey was added");
    return { done: {} };
  });
}

export function removePasskey(core: Core, caller: Caller, body: { id: string }): Answer {
  return change(core, caller, (account) => {
    if (passkeys.get(core.db, body.id)?.accountId !== account.id) return { done: {} };
    const kept = needed(core, account, "passkey");
    if (kept) return kept;
    passkeys.removeOne(core.db, account.id, body.id);
    told(core, caller, account, "passkey-removed", "A passkey was removed");
    return { done: {} };
  });
}

// --- the address (R-ACC-2) ----------------------------------------------------

const week = 7 * 24 * 60 * 60_000;

/**
 * Whether the old address will get "Undo this change". Not where nobody had confirmed it, and not when the change is
 * proved with a passkey, or the app on top of another proof, that the account has had for a week: that is its user,
 * leaving a mailbox. After an app code alone, which can be guessed, it stays.
 */
function undoable(core: Core, account: accounts.Account, session: Session): boolean {
  if (!account.email || account.confirmedAt === null) return false;
  const { passkey, app, password, mail, provider } = session.provedBy, old = (since: number | undefined) => since !== undefined && core.db.now() - since >= week;
  return !(old(passkey) || (old(app) && (password || mail || provider)));
}

export async function newAddress(core: Core, caller: Caller, body: { email: string; accept?: string[] }): Promise<Answer> {
  const email = body.email.trim();
  if (!email) return no("invalid", sentences.email_missing, { field: "email" });
  if (Buffer.byteLength(email) > 254) return no("invalid", sentences.email_long, { field: "email" });
  // The change is made by a mail to the new address.
  if (!canReceive(email)) return noMailbox();
  return change(core, caller, (account, s) => {
    const doubts = warnings(email, undefined, body.accept);
    if (doubts.length) return { ask: "accept", warnings: doubts };
    if (account.email && accounts.normalEmail(account.email) === accounts.normalEmail(email)) return { done: {} };
    const slow = mayMail(core, caller, email);
    if (slow) return slow;
    if (accounts.taken(core.db, email, account.id)) return refusal("taken", "email");
    // A newer request of this session cancels the older one.
    voidOfSession(core.db, s.id, "new-address");
    const made = core.mails.create({ purpose: "new-address", email, app: caller.app.name, device: caller.device, account: account.id, session: s.id });
    core.outbox.queue({
      letter: "code", to: email, action: made.id, expiresAt: core.db.now() + core.limits.of.mailLife["new-address"],
      data: { token: made.token, code: made.code, purpose: "new-address", app: caller.app.name },
    });
    return { ask: "code", undo: undoable(core, account, s) };
  });
}

/** The new address is proved: it replaces the old one in one step. Inside the caller's transaction. */
export function changeAddress(core: Core, session: Session, email: string): Answer {
  const account = accounts.get(core.db, session.account)!;
  if (accounts.taken(core.db, email, account.id)) return refusal("taken", "email");
  const old = account.email, undo = undoable(core, account, session) ? accounts.addUndo(core.db, core.keys, account.id, old!) : undefined;
  voidFor(core.db, account.id);
  if (old) voidAt(core.db, old);
  voidAt(core.db, email);
  endFor(core.db, account.id);
  accounts.takeAddress(core.db, account.id, email, true);
  // Whoever can change the address still has the account: a move an operator began does not go on (R-BACK-4).
  stopRecovery(core.db, account.id);
  activity.write(core.db, { account: account.id, kind: "address-changed", by: "user" });
  if (old) core.outbox.queue({ letter: "address-changed", to: old, data: undo ? { undo } : {}, expiresAt: core.db.now() + 24 * 60 * 60_000 });
  return { done: {} };
}

export async function newAddressCode(core: Core, caller: Caller, body: { code: string }): Promise<Answer> {
  const s = caller.session!, account = accounts.get(core.db, s.account)!;
  const taken = core.limits.take("code", account.email ?? account.id,
    { network: caller.network, device: caller.device, known: core.limits.isKnown(caller.device, account.id) });
  if ("limit" in taken) return taken.limit === "R-LIM-2" ? refusal("codes_stopped", "code") : limited(taken, "code");
  return core.db.tx(() => {
    const now = core.sessions.live(s.account, s.id);
    if (!now) return refusal("signed_out");
    const used = core.mails.useCode({ session: s.id, purpose: "new-address" }, body.code);
    if (!used.ok) {
      if (!used.none) return no("wrong", sentences.wrong_code, { field: "code" });
      taken.right();
      return refusal("link_over", "code");
    }
    taken.right();
    return changeAddress(core, now, used.action.email);
  });
}

/**
 * "Undo this change", from its link alone. The old address is back, everything signed in is signed out, and the password
 * and every way in that had not been there for a week when the address was changed go: a thief adds one first.
 */
export function undo(core: Core, body: { token: string }): Answer {
  return core.db.tx(() => {
    const u = accounts.undoByToken(core.db, core.keys, body.token);
    const account = u && accounts.get(core.db, u.account);
    if (!u || !account || account.deletedAt !== null || accounts.taken(core.db, u.email, account.id) || !accounts.spendUndo(core.db, u))
      return refusal("undo_over");
    const changed = account.email, young = u.changedAt - week;
    passwords.remove(core.db, account.id);
    // A guarded account keeps passkeys and app: nobody could add one without having one (R-SEC-6).
    if (account.guardedAt === null) {
      for (const key of passkeys.of(core.db, account.id)) if (key.addedAt > young) passkeys.removeOne(core.db, account.id, key.id);
      const app = authenticator.of(core.db, account.id);
      if (app && app.addedAt > young) authenticator.remove(core.db, account.id);
    }
    for (const t of accounts.ties(core.db, account.id)) if (t.addedAt > young) accounts.untie(core.db, t);
    voidFor(core.db, account.id);
    voidAt(core.db, u.email);
    endFor(core.db, account.id);
    forgetDevices(core.db, account.id);
    core.sessions.endAccount(account.id, "undone");
    accounts.takeAddress(core.db, account.id, u.email, true);
    if (account.closedAt !== null) accounts.reopen(core.db, account.id, "user");
    activity.write(core.db, { account: account.id, kind: "address-undone", by: "user" });
    // The other address is told, without an undo.
    if (changed) core.outbox.queue({ letter: "address-undone", to: changed, expiresAt: core.db.now() + 24 * 60 * 60_000 });
    return { done: {} };
  });
}

// --- the move an operator began (R-BACK-4) --------------------------------------

/** Whoever can prove the account afresh stops its move to another address. None waiting: the screen says so by itself. */
export function stopMove(core: Core, caller: Caller): Answer {
  return change(core, caller, (account) => {
    stopRecovery(core.db, account.id);
    return view(core, caller);
  });
}

// --- "Secure my account" and closing (R-ACC-4, R-ACC-6) ------------------------

export function secure(core: Core, caller: Caller, body: { password?: "stays" | "goes" }): Answer {
  return change(core, caller, (account, s) => {
    // The screen said what happens to the password. Compared here, where nothing can confirm the address in between.
    const stays = account.confirmedAt === null;
    if (body.password && passwords.of(core.db, account.id) && (body.password === "stays") !== stays) return no("refused", sentences.account_changed, { field: "password" });
    core.sessions.endOthers(account.id, s.id, "secured");
    core.limits.forget(account.id, s.device);
    endFor(core.db, account.id);
    voidFor(core.db, account.id);
    // Without a confirmed address the password may be the only way in: it works until a new one is set.
    if (!stays) passwords.remove(core.db, account.id);
    told(core, caller, account, "secured", "Everything else was signed out");
    return view(core, caller);
  });
}

export function close(core: Core, caller: Caller): Answer {
  return change(core, caller, (account) => {
    if (accounts.onlyOperator(core.db, account.id)) return no("refused", sentences.last_operator);
    endFor(core.db, account.id);
    const deleteAt = accounts.close(core.db, account.id);
    notice(core, caller, account, { letter: "account-closed", data: { deleteAt } });
    return { done: { deleteAt, ...(endByHand(core, account.id) ? { say: sentences.apple_by_hand } : {}) } };
  });
}
