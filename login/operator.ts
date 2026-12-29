// What operators do (find, block, close, open, new account, recover, status, statistics), the setup link for a lost admin,
// and the guard the host asks for (R-BACK-4, R-SEC-6, R-LOG-2). The only file that writes `recoveries`.
import * as accounts from "./accounts";
import * as activity from "./activity";
import * as authenticator from "./authenticator";
import type { Core } from "./core";
import type { Db } from "./db";
import { warnings } from "./hints";
import { loginOrigin, mayHearAsOperator } from "./letters";
import type { Log } from "./log";
import { voidSetup, type MailActions, type Purpose } from "./mail-actions";
import * as passkeys from "./passkeys";
import * as passwords from "./passwords";
import { sentences } from "./say";
import type { Session } from "./sessions";
import type { Checked } from "./settings";
import { endFor } from "./sign-in";

const hour = 60 * 60_000, day = 24 * hour;
export const recoveryWait = 72 * hour;

/** The session could open the operator pages now: an operator, with the strong proof from the last hour (R-SEC-6). */
export const strongNow = (core: Core, s: Session, account = accounts.get(core.db, s.account)!) =>
  account.guardedAt !== null && s.strongAt !== null && core.db.now() - s.strongAt <= hour;
export const opensOperator = (core: Core, s: Session, account = accounts.get(core.db, s.account)!) =>
  account.operatorAt !== null && strongNow(core, s, account);

/** A mail to every operator who can still sign in; to the contact while there is none. Inside the caller's transaction. */
export function tellOperators(core: Core, letter: string, data?: Record<string, unknown>): void {
  const to = accounts.operators(core.db).flatMap((a) => (mayHearAsOperator(a) ? [a.email!] : []));
  for (const address of to.length ? to : [core.settings.contact])
    core.outbox.queue({ letter, to: address, ...(data ? { data } : {}), expiresAt: core.db.now() + day });
}

// --- the move to a new address (R-BACK-4) -----------------------------------

export type Recovery = { id: string; account: string; emailEnc: string; note: string; askedAt: number; dueAt: number };
const open = "done_at IS NULL AND stopped_at IS NULL";
const columns = "id, account_id account, email_enc emailEnc, note, asked_at askedAt, due_at dueAt";
export const waitingRecoveries = (db: Db) => db.all<Recovery>(`SELECT ${columns} FROM recoveries WHERE ${open} ORDER BY due_at`);
export const recoveryOf = (db: Db, account: string) => db.get<Recovery>(`SELECT ${columns} FROM recoveries WHERE account_id = ? AND ${open}`, account);

/** The user showed they still have the account, or an operator stops it. Inside the caller's transaction. false: none waited. */
export function stopRecovery(db: Db, account: string, by: activity.Line["by"] = "user", actor?: string): boolean {
  const stopped = db.run(`UPDATE recoveries SET stopped_at = ? WHERE account_id = ? AND ${open}`, db.now(), account) > 0;
  if (stopped) activity.write(db, { account, kind: "recover-stopped", by, detail: actor });
  return stopped;
}
/** A restore. Inside the caller's transaction. */
export const stopAll = (db: Db): void => void db.run(`UPDATE recoveries SET stopped_at = ? WHERE ${open}`, db.now());
/** A deleted account (R-ACC-6). Inside the caller's transaction. */
export const forgetRecoveries = (db: Db, account: string): void => void db.run("DELETE FROM recoveries WHERE account_id = ?", account);

/** Every move whose 72 hours are over. */
export function applyRecoveries(core: Core): void {
  for (const due of core.db.all<Recovery>(`SELECT ${columns} FROM recoveries WHERE ${open} AND due_at <= ?`, core.db.now()))
    core.db.tx(() => {
      // It may have become the only operator since it was asked: that one is not moved away.
      if (accounts.onlyOperator(core.db, due.account)) return void stopRecovery(core.db, due.account, "system");
      // Asked again inside: another copy, or the user's code, may have been quicker.
      if (!core.db.run(`UPDATE recoveries SET done_at = ? WHERE id = ? AND ${open}`, core.db.now(), due.id)) return;
      const account = accounts.get(core.db, due.account), email = core.keys.open("recovery", due.emailEnc);
      if (!account || account.deletedAt !== null || !email || accounts.byEmail(core.db, email)) return;
      accounts.voidUndos(core.db, account.id);
      endFor(core.db, account.id);
      accounts.moveTo(core.db, account.id, email);
      if (account.operatorAt !== null) tellOperators(core, "right-changed", { id: account.id, given: false, by: "The move to a new address" });
      activity.write(core.db, { account: account.id, kind: "recover-done", by: "system" });
    });
}

// --- what an operator does ---------------------------------------------------

export const isOperator = (core: Core, account: string) => (accounts.get(core.db, account)?.operatorAt ?? null) !== null;
export const search = (core: Core, text: string) => accounts.search(core.db, text);

/** A sentence for the page: what was done, or why not. */
export type Outcome = { said: string } | { error: string };

/** One action, in one transaction, by a session that could open the operator pages at that moment. */
function act(core: Core, by: Session, work: (operator: string) => Outcome): Outcome {
  return core.db.tx(() => {
    const s = core.sessions.live(by.account, by.id);
    return s && opensOperator(core, s) ? work(s.account) : { error: "Confirm it’s you again." };
  });
}
/** The account an action is about, or why it cannot be. */
function about(core: Core, id: string, work: (a: accounts.Account) => Outcome): Outcome {
  const a = accounts.get(core.db, id);
  return a && a.deletedAt === null ? work(a) : { error: "There is no such account." };
}
const last: Outcome = { error: sentences.last_operator };

export const block = (core: Core, by: Session, id: string) => act(core, by, (operator) => about(core, id, (a) => {
  if (accounts.onlyOperator(core.db, a.id)) return last;
  if (!accounts.block(core.db, a.id, operator)) return { error: "It is blocked already." };
  // It may be younger than the last backup: a restore is told of it from these mails (R-RST-1).
  tellOperators(core, "blocked", { id: a.id, at: core.db.now(), by: nameOfAccount(core, operator) });
  return { said: "Blocked." };
}));
export const unblock = (core: Core, by: Session, id: string) => act(core, by, (operator) => about(core, id, (a) =>
  accounts.unblock(core.db, a.id, operator) ? { said: "Unblocked." } : { error: "It is not blocked." }));
export const signOutAll = (core: Core, by: Session, id: string) => act(core, by, (operator) => about(core, id, (a) => {
  core.sessions.endAccount(a.id, "operator");
  activity.write(core.db, { account: a.id, kind: "signed-out-by-operator", by: "operator", detail: operator });
  return { said: "Signed out everywhere." };
}));

export const close = (core: Core, by: Session, id: string) => act(core, by, (operator) => about(core, id, (a) => {
  if (a.closedAt !== null) return { error: "It is closed already." };
  if (accounts.onlyOperator(core.db, a.id)) return last;
  endFor(core.db, a.id);
  const deleteAt = accounts.close(core.db, a.id, "operator", operator);
  if (a.email) core.outbox.queue({ letter: "account-closed", to: a.email, data: { deleteAt }, expiresAt: core.db.now() + day });
  return { said: "Closed. It is deleted in 7 days unless taken back." };
}));
export const reopen = (core: Core, by: Session, id: string) => act(core, by, (operator) => about(core, id, (a) => {
  if (a.closedAt === null) return { error: "It is open already." };
  accounts.reopen(core.db, a.id, "operator", operator);
  return { said: "Opened." };
}));
/** Only a closed account a restore left over (R-RST-2): every other one is deleted by itself on its day. */
export const remove = (core: Core, by: Session, id: string) => act(core, by, () => about(core, id, (a) => {
  if (a.closedAt === null || a.deleteAt !== null) return { error: "Only an account a restore left closed is deleted by hand." };
  if (accounts.onlyOperator(core.db, a.id)) return last;
  accounts.erase(core.db, a.id);
  return { said: "Deleted." };
}));

/** Right and guard need a confirmed address and a passkey or an authenticator app already there (R-SEC-6). */
function mayBeGuarded(core: Core, a: accounts.Account): string | null {
  if (a.confirmedAt === null) return "The email is not confirmed yet.";
  if (!passkeys.count(core.db, a.id) && !authenticator.of(core.db, a.id)) return "Add a passkey or app first.";
  return null;
}
export const setOperator = (core: Core, by: Session, id: string, on: boolean) => act(core, by, (operator) => about(core, id, (a) => {
  if (on) {
    const why = a.blockedAt || a.closedAt ? "The account is blocked or closed." : mayBeGuarded(core, a);
    if (why) return { error: why };
  } else if (accounts.onlyOperator(core.db, a.id)) return last;
  const was = a.operatorAt !== null;
  // The mail goes before the right does, so that who loses it hears of it too.
  if (was && !on) tellOperators(core, "right-changed", { id: a.id, given: false, by: nameOfAccount(core, operator) });
  accounts.setRights(core.db, a.id, { operator: on }, "operator", operator);
  if (!was && on) tellOperators(core, "right-changed", { id: a.id, given: true, by: nameOfAccount(core, operator) });
  return { said: on ? "This account is an operator now." : "No longer an operator." };
}));

/** The host's admins of the company's apps (R-SEC-6). No operator right comes with it. */
export function guard(core: Core, user: string, on: boolean): { ok: true } | { ok: false; why: string } {
  return core.db.tx(() => {
    const a = accounts.get(core.db, user);
    if (!a || a.deletedAt !== null) return { ok: false as const, why: "There is no such account." };
    const why = on ? mayBeGuarded(core, a) : a.operatorAt !== null ? "An operator’s account stays guarded." : null;
    if (why) return { ok: false as const, why };
    accounts.setRights(core.db, a.id, { guarded: on }, "system");
    return { ok: true as const };
  });
}

/** An account for somebody who has none. Its mail waits for their first sign-in (R-NEW-2). */
export function newAccount(core: Core, by: Session, app: string, o: { email: string; name: string; accept: string[] }): Outcome & { id?: string; warnings?: ReturnType<typeof warnings> } {
  const email = o.email.trim(), name = o.name.trim();
  if (!email) return { error: "Enter their email address." };
  if (Buffer.byteLength(email) > 254) return { error: sentences.email_long };
  if ([...name].length > 64) return { error: sentences.name_long };
  const found = warnings(email, undefined, o.accept);
  if (found.length) return { error: found[0]!.say, warnings: found };
  let id: string | null = null;
  const done = act(core, by, (operator) => {
    id = accounts.create(core.db, { email, app, way: "operator", ...(name ? { name } : {}), by: "operator", actor: operator });
    if (!id) return { error: sentences.taken };
    core.outbox.queue({ letter: "account-ready", to: email, expiresAt: core.db.now() + 7 * day });
    return { said: "Account made. They have been mailed." };
  });
  return { ...done, ...(id ? { id } : {}) };
}

/** The mailbox and everything else lost. Both addresses hear the day, 72 hours ahead (R-BACK-4). */
export const recover = (core: Core, by: Session, id: string, to: string, note: string, accept: string[] = []): Outcome & { warnings?: ReturnType<typeof warnings> } => {
  let found: ReturnType<typeof warnings> = [];
  const out = act(core, by, (operator) => about(core, id, (a) => {
    const email = to.trim();
    if (accounts.onlyOperator(core.db, a.id)) return last;
    if (!email || !email.includes("@") || Buffer.byteLength(email) > 254) return { error: "Enter the new email address." };
    if (!note.trim()) return { error: "Say what shows they are the owner." };
    if (recoveryOf(core.db, a.id)) return { error: "A move is waiting already." };
    if (accounts.taken(core.db, email, a.id) || (a.email && accounts.normalEmail(a.email) === accounts.normalEmail(email))) return { error: sentences.taken };
    // The same second look as for a new account: after 72 hours the account belongs to that mailbox.
    found = warnings(email, undefined, accept);
    if (found.length) return { error: found[0]!.say };
    const dueAt = core.db.now() + recoveryWait, move = core.db.newId("rcv");
    core.db.run("INSERT INTO recoveries (id, account_id, email_enc, email_norm, note, asked_at, due_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      move, a.id, core.keys.seal("recovery", email), accounts.normalEmail(email), note.trim().slice(0, 1000), core.db.now(), dueAt);
    activity.write(core.db, { account: a.id, kind: "recover-asked", by: "operator", detail: operator });
    if (a.email) core.outbox.queue({ letter: "recover-old", to: a.email, data: { move, dueAt }, expiresAt: dueAt });
    core.outbox.queue({ letter: "recover-new", to: email, data: { move, dueAt }, expiresAt: dueAt });
    tellOperators(core, "move-asked", { id: a.id, move, dueAt, by: nameOfAccount(core, operator) });
    return { said: "Both addresses have been mailed. The move happens in 72 hours." };
  }));
  return { ...out, ...(found.length ? { warnings: found } : {}) };
};

/** An operator stops a move that waits: a mistyped address, or a request that was not the owner's. */
export const stopMove = (core: Core, by: Session, id: string) => act(core, by, (operator) => about(core, id, (a) =>
  stopRecovery(core.db, a.id, "operator", operator) ? { said: "The move is stopped." } : { error: "No move is waiting." }));

// --- what the pages show -----------------------------------------------------

/** One account for its page. Tags of a sign-up stand here as they came, shown as text (R-SRC-1). */
export function userPage(core: Core, id: string) {
  const a = accounts.get(core.db, id);
  if (!a || a.deletedAt !== null) return null;
  const app = authenticator.of(core.db, a.id), recovery = recoveryOf(core.db, a.id);
  return {
    account: a,
    password: !!passwords.of(core.db, a.id),
    passkeys: passkeys.of(core.db, a.id).map((p) => ({ label: p.label, added: p.addedAt })),
    app: app ? { added: app.addedAt, secondStep: app.secondStep } : null,
    providers: accounts.ties(core.db, a.id).map((t) => ({ provider: t.provider, email: t.email, added: t.addedAt })),
    devices: core.sessions.list(a.id).map((s) => ({ label: s.label, app: s.app, used: s.usedAt })),
    source: accounts.sourceOf(core.db, a.id) ?? {},
    // Who did it, by name: the history keeps the operator's id.
    history: activity.list(core.db, a.id).map((h) => ({ ...h, operator: h.by === "operator" && h.detail ? nameOfAccount(core, h.detail) : undefined })),
    pastMoves: core.db.all<Recovery & { stopped: number | null }>(`SELECT ${columns}, stopped_at stopped FROM recoveries WHERE account_id = ? AND (done_at IS NOT NULL OR stopped_at IS NOT NULL) ORDER BY asked_at DESC`, a.id)
      .map((r) => ({ email: core.keys.open("recovery", r.emailEnc) ?? "", note: r.note, asked: r.askedAt, stopped: r.stopped !== null })),
    recovery: recovery ? { email: core.keys.open("recovery", recovery.emailEnc) ?? "", note: recovery.note, due: recovery.dueAt } : null,
  };
}
export type UserPage = NonNullable<ReturnType<typeof userPage>>;

const nameOfAccount = (core: Core, id: string) => accounts.get(core.db, id)?.email ?? id;

export function statusPage(core: Core) {
  const number = (key: string) => Number(core.db.meta(key) ?? 0);
  return {
    migration: core.db.get<{ n: number }>("SELECT max(number) n FROM migrations")!.n,
    backupAt: number("backup_ok_at") || null,
    restoredFrom: number("restored_from") || null,
    mails: core.outbox.state(),
    networks: core.limits.stopped24(),
    operators: accounts.operators(core.db),
    waiting: accounts.waitingForOperator(core.db),
    recoveries: waitingRecoveries(core.db).map((r) => ({ account: r.account, email: nameOfAccount(core, r.account), due: r.dueAt })),
  };
}
export type StatusPage = ReturnType<typeof statusPage>;

/** Counts and no people. A source or campaign has its name only if the settings list it (R-LOG-2). */
export function statistics(core: Core, log: Log, days: number) {
  // Whole UTC days, today and those before it: one start for the sign-ups, the counts and the places of faults.
  const from = (Math.floor(core.db.now() / day) - (days - 1)) * day;
  const labels = new Set(core.settings.sourceLabels);
  const label = (came: string | null) => (!came ? "unknown" : labels.has(came) ? came : "other");
  const signUps = accounts.signUps(core.db, from);
  const tally = (of: (s: (typeof signUps)[number]) => string) => {
    const counts = new Map<string, number>();
    for (const s of signUps) counts.set(of(s), (counts.get(of(s)) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  };
  const seen = log.summary(from);
  const sum = (of: typeof seen.counts) => of.reduce((n, c) => n + c.count, 0);
  return {
    days,
    total: signUps.length,
    source: tally((s) => label(s.utm_source || s.referrer)),
    campaign: tally((s) => label(s.utm_campaign)),
    app: tally((s) => s.signup_app ?? "unknown"),
    way: tally((s) => s.signup_way ?? "unknown"),
    formOpened: sum(seen.counts.filter((c) => c.name === "/api/ways sign-up")),
    calls: seen.counts.reduce((map, c) => map.set(`${c.app} ${c.name}`, (map.get(`${c.app} ${c.name}`) ?? 0) + c.count), new Map<string, number>()),
    ranInto: seen.counts.filter((c) => c.result.startsWith("no:")).map((c) => ({ name: c.name, result: c.result.slice(3), count: c.count })),
    faults: seen.counts.filter((c) => c.fault).reduce((map, c) => map.set(c.fault, (map.get(c.fault) ?? 0) + c.count), new Map<string, number>()),
    places: days <= 30 ? seen.faults : [],
    /** Where and when are known only as far back as the rows go. */
    placesFrom: days <= 30 ? seen.rowsFrom : null,
  };
}
export type Statistics = ReturnType<typeof statistics>;

// --- the setup link (R-SEC-6) -------------------------------------------------

type ForLink = { db: Db; mails: MailActions; settings: Checked };
const setupPurposes: Purpose[] = ["setup", "setup-operator"];

/**
 * For whoever has the server's command line: a link that adds a passkey or an authenticator app, once, within 30 minutes.
 * With `operator` it gives the right and makes the account if there is none. It is printed, never mailed.
 */
export function setupLink(core: ForLink, email: string, operator: boolean): { link: string } | { error: string } {
  const host = core.settings.apps.find((a) => a.kind === "host") ?? core.settings.apps[0]!;
  return core.db.tx(() => {
    let id = accounts.byEmail(core.db, email)?.id;
    if (!id) {
      if (!operator) return { error: "There is no account with this address. Only --operator makes one." };
      const made = accounts.create(core.db, { email: email.trim(), app: host.name, way: "operator", by: "operator" });
      if (!made) return { error: "Another account may still take this address back." };
      id = made;
    }
    const a = accounts.get(core.db, id)!;
    if (a.blockedAt || a.closedAt) return { error: "The account is blocked or closed." };
    voidSetup(core.db, a.id);
    const made = core.mails.create({ purpose: operator ? "setup-operator" : "setup", email: a.email!, app: host.name, account: a.id });
    return { link: `${loginOrigin(core)}/setup#${made.token}` };
  });
}

/** The account a setup link is for, while it works. Looking spends nothing. */
export function setupFor(core: Core, token: string): { account: accounts.Account; operator: boolean } | null {
  const action = core.mails.peek(token);
  const account = action && setupPurposes.includes(action.purpose) ? accounts.get(core.db, action.account!) : undefined;
  return account && account.email && account.deletedAt === null && !account.blockedAt && !account.closedAt
    ? { account, operator: action!.purpose === "setup-operator" } : null;
}

/** The first right code of a new authenticator app, or the passkey just made. Null: the link is over. */
export function finishSetup(
  core: Core, token: string, added: { code: string } | { passkey: NonNullable<Awaited<ReturnType<typeof passkeys.verifyNew>>>; label: string },
): { operator: boolean } | { wrong: true } | null {
  return core.db.tx(() => {
    const found = setupFor(core, token);
    if (!found) return null;
    const { id, confirmedAt } = found.account;
    if ("code" in added && !authenticator.finish(core.db, core.keys, id, added.code)) return { wrong: true as const };
    if (!core.mails.useLink(token)) return null;
    // Nobody had proved the address: what an earlier person set up goes (R-NEW-3).
    if (confirmedAt === null) accounts.startClean(core.db, id, "operator", "code" in added ? "app" : undefined);
    accounts.confirm(core.db, id);
    // Only what was added counts from now on.
    passkeys.remove(core.db, id);
    if ("passkey" in added) {
      authenticator.remove(core.db, id);
      passkeys.add(core.db, id, added.passkey, added.label);
    }
    core.sessions.endAccount(id, "setup");
    endFor(core.db, id);
    accounts.setRights(core.db, id, found.operator ? { operator: true } : { guarded: true }, "operator");
    // Operators who are there already hear of one made on the server.
    if (found.operator && found.account.operatorAt === null && accounts.operators(core.db).some((a) => a.id !== id))
      tellOperators(core, "right-changed", { id, given: true, by: "A setup link on the server" });
    activity.write(core.db, { account: id, kind: "setup-used", by: "operator" });
    core.outbox.queue({ letter: "way-changed", to: found.account.email!, data: { what: "A sign-in was set up with a setup link" }, expiresAt: core.db.now() + day });
    return { operator: found.operator };
  });
}
