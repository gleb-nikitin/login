// Accounts: the only file that writes them. One per address; how two addresses are compared.
import * as activity from "./activity";
import * as authenticator from "./authenticator";
import * as changes from "./changes";
import type { Db } from "./db";
import { lowered } from "./db/migrations";
import type { Line } from "./db/import";
import type { Keys } from "./db/keys";
import { forgetDevices } from "./limits";
import { forgetRecoveries } from "./operator";
import { removeFor as removeMails, voidFor } from "./mail-actions";
import * as passkeys from "./passkeys";
import * as passwords from "./passwords";
import { forgetAccount } from "./browser";
import { endAccountSessions, removeSessions } from "./sessions";
import { removeFor as removeSignIns } from "./sign-in";
import type { ListedUser } from "./web/restore-list";

/** One address is the same however it was typed. */
export const normalEmail = (email: string) => email.trim().normalize("NFC").toLowerCase();

export type Source = Partial<Record<"utm_source" | "utm_medium" | "utm_campaign" | "utm_term" | "utm_content" | "referrer", string>>;
export type New = { email: string | null; app: string; way: string; name?: string; confirmed?: boolean; source?: Source; by?: activity.Line["by"]; /** The operator who made it. */ actor?: string };
export type Account = {
  id: string; email: string | null; name: string | null; confirmedAt: number | null; firstInAt: number | null; changedHandsAt: number | null;
  blockedAt: number | null; closedAt: number | null; deleteAt: number | null; deletedAt: number | null; guardedAt: number | null; operatorAt: number | null;
  cleanOnProof: number; createdAt: number | null;
};

const columns = `id, email, name, confirmed_at confirmedAt, first_in_at firstInAt, changed_hands_at changedHandsAt, blocked_at blockedAt,
  closed_at closedAt, delete_at deleteAt, deleted_at deletedAt, guarded_since guardedAt, operator_since operatorAt, clean_on_proof cleanOnProof, created_at createdAt`;
export const get = (db: Db, id: string) => db.get<Account>(`SELECT ${columns} FROM accounts WHERE id = ?`, id);
export const byEmail = (db: Db, email: string) => db.get<Account>(`SELECT ${columns} FROM accounts WHERE email_norm = ?`, normalEmail(email));

export const all = (db: Db) => db.all<Account>(`SELECT ${columns} FROM accounts ORDER BY id`);

const fits = (name: string) => [...name].length <= 64;
/** Sources come from outside: kept as they came, at most 100 characters, and only ever shown as text (R-SRC-1). */
const cut = (text: string | undefined) => (text ? [...text].slice(0, 100).join("") : null);

// --- "Undo this change" (R-ACC-2) -------------------------------------------

const week = 7 * 24 * 60 * 60_000;
export type Undo = { id: string; account: string; email: string; changedAt: number };
type UndoRow = { id: string; account_id: string; email_enc: string; changed_at: number };
const openUndo = "used_at IS NULL AND void_at IS NULL AND expires_at > ?";
const undo = (keys: Keys, r: UndoRow | undefined): Undo | null => {
  const email = r && keys.open("undo", r.email_enc);
  return r && email ? { id: r.id, account: r.account_id, email, changedAt: r.changed_at } : null;
};
/** Worked out from the row, so that the notice can be sent again and the database holds no usable link. */
export const undoToken = (keys: Keys, id: string): string => keys.mac("undo link", id).toString("base64url");

/** The old address is held from now on. Inside the caller's transaction. */
export function addUndo(db: Db, keys: Keys, account: string, old: string): string {
  const id = db.newId("und");
  db.run("INSERT INTO undos (id, account_id, email_enc, email_norm, link_digest, changed_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id, account, keys.seal("undo", old), normalEmail(old), keys.digest("link", undoToken(keys, id)), db.now(), db.now() + week);
  return id;
}
export const undoByToken = (db: Db, keys: Keys, token: string): Undo | null =>
  undo(keys, db.get<UndoRow>(`SELECT * FROM undos WHERE link_digest = ? AND ${openUndo}`, keys.digest("link", token), db.now()));
export const undoById = (db: Db, keys: Keys, id: string): Undo | null =>
  undo(keys, db.get<UndoRow>(`SELECT * FROM undos WHERE id = ? AND ${openUndo}`, id, db.now()));
/** The open undo that holds this address. */
export const holder = (db: Db, keys: Keys, email: string): Undo | null =>
  undo(keys, db.get<UndoRow>(`SELECT * FROM undos WHERE email_norm = ? AND ${openUndo} ORDER BY changed_at DESC`, normalEmail(email), db.now()));
/** Another account has this address, may still take it back, or is being moved to it (R-BACK-4). */
export const taken = (db: Db, email: string, except: string | null = null): boolean => {
  const norm = normalEmail(email), own = byEmail(db, email);
  if (own && own.id !== except) return true;
  return !!db.get(`SELECT 1 FROM undos WHERE email_norm = ? AND account_id IS NOT ? AND ${openUndo}`, norm, except, db.now())
    || !!db.get("SELECT 1 FROM recoveries WHERE email_norm = ? AND account_id IS NOT ? AND done_at IS NULL AND stopped_at IS NULL", norm, except);
};
/** This one is used; those of later changes go with it, an earlier one stays open. Inside the caller's transaction. */
export function spendUndo(db: Db, u: Undo): boolean {
  if (!db.run(`UPDATE undos SET used_at = ? WHERE id = ? AND ${openUndo}`, db.now(), u.id, db.now())) return false;
  db.run(`UPDATE undos SET void_at = ? WHERE account_id = ? AND changed_at >= ? AND used_at IS NULL AND void_at IS NULL`, db.now(), u.account, u.changedAt);
  return true;
}
/** A restore, or an account that starts clean: no link holds or returns anything. Inside the caller's transaction. */
export const voidUndos = (db: Db, account: string | null = null): void =>
  void db.run("UPDATE undos SET void_at = ? WHERE (? IS NULL OR account_id = ?) AND used_at IS NULL AND void_at IS NULL", db.now(), account, account);
export const pruneUndos = (db: Db): void => void db.run("DELETE FROM undos WHERE expires_at <= ?", db.now() - 30 * 24 * 60 * 60_000);

// --- accounts at providers (R-IN-5) -------------------------------------------

export type Tie = { provider: string; subject: string; account: string; email: string | null; vouched: number; addedAt: number; revoke: string | null };
const tie = "SELECT provider, subject, account_id account, email, vouched, added_at addedAt, revoke_enc revoke FROM ties";
export const tieOf = (db: Db, provider: string, subject: string) => db.get<Tie>(`${tie} WHERE provider = ? AND subject = ?`, provider, subject);
export const ties = (db: Db, account: string) => db.all<Tie>(`${tie} WHERE account_id = ? ORDER BY added_at, provider`, account);
/** `revoke`: Apple's token and client id, sealed. false: tied already. Inside the caller's transaction. */
export function addTie(db: Db, t: { provider: string; subject: string; account: string; email?: string; vouched: boolean; revoke?: string }): boolean {
  if (tieOf(db, t.provider, t.subject)) return false;
  db.run("INSERT INTO ties (provider, subject, account_id, email, vouched, added_at, revoke_enc) VALUES (?, ?, ?, ?, ?, ?, ?)",
    t.provider, t.subject, t.account, t.email ?? null, +t.vouched, db.now(), t.revoke ?? null);
  return true;
}
/** A later sign-in brings a newer token, also after a restore without the secret file. */
export const keepRevoke = (db: Db, provider: string, subject: string, revoke: string): void =>
  void db.run("UPDATE ties SET revoke_enc = ? WHERE provider = ? AND subject = ?", revoke, provider, subject);
/** The tie goes, and Apple's permission is queued to be withdrawn. Inside the caller's transaction. */
export function untie(db: Db, t: Tie): void {
  if (t.revoke) db.run("INSERT INTO revocations (id, revoke_enc, next_at) VALUES (?, ?, ?)", db.newId("rev"), t.revoke, db.now());
  db.run("DELETE FROM ties WHERE provider = ? AND subject = ?", t.provider, t.subject);
}
const untieAll = (db: Db, account: string) => ties(db, account).forEach((t) => untie(db, t));
/** R-RST-3: where the mailbox is proved, it is the way back, and every provider is taken off. Elsewhere the provider may be all there is. */
export const untieConfirmed = (db: Db): void =>
  db.all<Tie>(`${tie} WHERE account_id IN (SELECT id FROM accounts WHERE confirmed_at IS NOT NULL)`).forEach((t) => untie(db, t));
export const revocationsDue = (db: Db) =>
  db.all<{ id: string; revoke: string; tries: number }>("SELECT id, revoke_enc revoke, tries FROM revocations WHERE next_at <= ?", db.now());
/** `done`: withdrawn, or given up. Otherwise it is tried again, later each time. */
export function revoked(db: Db, id: string, done: boolean): void {
  if (done) db.run("DELETE FROM revocations WHERE id = ?", id);
  else db.run("UPDATE revocations SET tries = tries + 1, next_at = ? + 60000 * (1 << MIN(tries, 10)) WHERE id = ?", db.now(), id);
}

// --- the account -------------------------------------------------------------

/** Inside the caller's transaction. null: the address already has an account, or is held for one. */
export function create(db: Db, a: New): string | null {
  if (a.email !== null && taken(db, a.email)) return null;
  const id = db.newId("usr"), s = a.source ?? {};
  const name = a.name && fits(a.name) ? a.name : null;
  db.run(`INSERT INTO accounts (id, email, email_norm, name, name_lower, confirmed_at, created_at, signup_app, signup_way,
            utm_source, utm_medium, utm_campaign, utm_term, utm_content, referrer) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, a.email?.trim() ?? null, a.email === null ? null : normalEmail(a.email), name, name && lowered(name),
    a.confirmed ? db.now() : null, db.now(), a.app, a.way,
    cut(s.utm_source), cut(s.utm_medium), cut(s.utm_campaign), cut(s.utm_term), cut(s.utm_content), cut(s.referrer));
  changes.add(db, { kind: "new", account: id });
  activity.write(db, { account: id, kind: "account-made", by: a.by ?? "user", detail: a.actor });
  return id;
}

/** The first proof through the mailbox confirms the address (R-NEW-2). */
export function confirm(db: Db, id: string): void {
  if (db.run("UPDATE accounts SET confirmed_at = ? WHERE id = ? AND confirmed_at IS NULL", db.now(), id)) {
    changes.add(db, { kind: "address", account: id });
    activity.write(db, { account: id, kind: "address-confirmed", by: "user" });
  }
}

/** Somebody got in, for the first time or again (R-NEW-3 asks only whether anybody ever did). */
export const signedIn = (db: Db, id: string): void => void db.run("UPDATE accounts SET first_in_at = ? WHERE id = ? AND first_in_at IS NULL", db.now(), id);

/** false: longer than 64 characters (R-ACC-7). Empty takes the name away. */
export function rename(db: Db, id: string, name: string, by: activity.Line["by"]): boolean {
  if (!fits(name)) return false;
  if (db.run("UPDATE accounts SET name = ?, name_lower = ? WHERE id = ? AND name IS NOT ?", name || null, name ? lowered(name) : null, id, name || null)) {
    changes.add(db, { kind: "renamed", account: id });
    activity.write(db, { account: id, kind: "name-changed", by });
  }
  return true;
}

/**
 * R-NEW-3: what the earlier person had set up opens nothing any more. Inside the caller's transaction.
 */
export function startClean(db: Db, id: string, by: activity.Line["by"], keep?: "app"): void {
  passwords.remove(db, id);
  if (keep !== "app") authenticator.remove(db, id);
  passkeys.remove(db, id);
  untieAll(db, id);
  voidFor(db, id);
  forgetDevices(db, id);
  voidUndos(db, id);
  endAccountSessions(db, id, "changed-hands");
  db.run("UPDATE accounts SET changed_hands_at = ?, clean_on_proof = 0, operator_since = NULL, guarded_since = NULL WHERE id = ?", db.now(), id);
  changes.add(db, { kind: "changed-hands", account: id });
  activity.write(db, { account: id, kind: "changed-hands", by });
}

/** R-ACC-6: only the id and the time stay. Inside the caller's transaction. */
export function erase(db: Db, id: string): void {
  passwords.remove(db, id);
  authenticator.remove(db, id);
  passkeys.remove(db, id);
  untieAll(db, id);
  voidFor(db, id);
  forgetDevices(db, id);
  endAccountSessions(db, id, "deleted");
  removeSessions(db, id);
  forgetAccount(db, id);
  // Its mail records and what a sign-in kept of it go too (R-ACC-6).
  const email = get(db, id)?.email;
  removeMails(db, id, email ?? null);
  removeSignIns(db, id);
  db.run("DELETE FROM undos WHERE account_id = ?", id);
  forgetRecoveries(db, id);
  activity.erase(db, id);
  db.run(`INSERT INTO accounts (id, deleted_at) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET deleted_at = excluded.deleted_at,
            email = NULL, email_norm = NULL, name = NULL, name_lower = NULL, confirmed_at = NULL, first_in_at = NULL, changed_hands_at = NULL,
            blocked_at = NULL, closed_at = NULL, delete_at = NULL, operator_since = NULL, guarded_since = NULL, clean_on_proof = 0,
            created_at = NULL, utm_source = NULL, utm_medium = NULL, utm_campaign = NULL, utm_term = NULL, utm_content = NULL,
            referrer = NULL, signup_app = NULL, signup_way = NULL`, id, db.now());
  changes.add(db, { kind: "deleted", account: id });
}

/** An operator takes a block back. false: it was not blocked. */
export function unblock(db: Db, id: string, operator?: string): boolean {
  if (!db.run("UPDATE accounts SET blocked_at = NULL WHERE id = ? AND blocked_at IS NOT NULL", id)) return false;
  changes.add(db, { kind: "unblocked", account: id });
  activity.write(db, { account: id, kind: "unblocked", by: "operator", detail: operator });
  return true;
}

// --- operator right and guard (R-SEC-6) --------------------------------------

export const operators = (db: Db) => db.all<Account>(`SELECT ${columns} FROM accounts WHERE operator_since IS NOT NULL AND deleted_at IS NULL ORDER BY operator_since`);
/** The last operator who can still sign in cannot be closed, blocked or lose the right, or nobody but the server's command could help. */
export const onlyOperator = (db: Db, id: string): boolean => {
  const all = operators(db);
  return all.some((o) => o.id === id) && !all.some((o) => o.id !== id && !o.blockedAt && !o.closedAt);
};
/** Inside the caller's transaction, which has checked who may get what. An operator is guarded too. */
export function setRights(db: Db, id: string, rights: { operator?: boolean; guarded?: boolean }, by: activity.Line["by"], actor?: string): void {
  const was = get(db, id)!;
  const operator = rights.operator ?? was.operatorAt !== null, guarded = operator || (rights.guarded ?? was.guardedAt !== null);
  if (operator === (was.operatorAt !== null) && guarded === (was.guardedAt !== null)) return;
  db.run("UPDATE accounts SET operator_since = ?, guarded_since = ? WHERE id = ?",
    operator ? was.operatorAt ?? db.now() : null, guarded ? was.guardedAt ?? db.now() : null, id);
  const kind = operator !== (was.operatorAt !== null) ? (operator ? "operator-given" : "operator-removed") : guarded ? "guarded" : "unguarded";
  activity.write(db, { account: id, kind, by, detail: actor });
}

/** Matched by id, or by a part of the address or the name. */
export function search(db: Db, text: string, limit = 50): Account[] {
  const like = `%${normalEmail(text).replace(/[\\%_]/g, "\\$&")}%`;
  return db.all<Account>(`SELECT ${columns} FROM accounts WHERE deleted_at IS NULL AND (id = ? OR email_norm LIKE ? ESCAPE '\\'
      OR name_lower LIKE ? ESCAPE '\\' OR lower(name) LIKE ? ESCAPE '\\') ORDER BY email_norm, id LIMIT ?`, text.trim(), like, like, like, limit);
}
/** Closed with no day for deletion: what a restore left for an operator (R-RST-2). */
export const waitingForOperator = (db: Db): Account[] =>
  db.all<Account>(`SELECT ${columns} FROM accounts WHERE closed_at IS NOT NULL AND delete_at IS NULL AND deleted_at IS NULL ORDER BY id`);
/** Those signed up since then, one line per account, for the statistics. A deleted account no longer counts. */
export const signUps = (db: Db, from: number) =>
  db.all<{ utm_source: string | null; referrer: string | null; utm_campaign: string | null; signup_app: string | null; signup_way: string | null }>(
    "SELECT utm_source, referrer, utm_campaign, signup_app, signup_way FROM accounts WHERE created_at >= ? AND deleted_at IS NULL", from);

/** Moved by an operator: the account opens for the new mailbox alone, and starts clean at its first proof (R-BACK-4). */
export function moveTo(db: Db, id: string, email: string): void {
  startClean(db, id, "operator");
  takeAddress(db, id, email, false);
  db.run("UPDATE accounts SET clean_on_proof = 1 WHERE id = ?", id);
}

/** A restore: operator right and guard go from everybody, the host admin gives them again (R-RST-2). */
export const takeRights = (db: Db): void => void db.run("UPDATE accounts SET operator_since = NULL, guarded_since = NULL");

/** The address an account has from now on. The caller has checked that nobody else has it. */
export function takeAddress(db: Db, id: string, email: string | null, confirmed: boolean): void {
  db.run("UPDATE accounts SET email = ?, email_norm = ?, confirmed_at = ? WHERE id = ?",
    email?.trim() ?? null, email === null ? null : normalEmail(email), email !== null && confirmed ? db.now() : null, id);
  changes.add(db, { kind: "address", account: id });
}

export function reopen(db: Db, id: string, by: activity.Line["by"] = "system", actor?: string): void {
  db.run("UPDATE accounts SET closed_at = NULL, delete_at = NULL WHERE id = ?", id);
  changes.add(db, { kind: "reopened", account: id });
  activity.write(db, { account: id, kind: "reopened", by, detail: actor });
}

/** R-ACC-6: closed now, deleted in seven days unless taken back. Returns that day. Inside the caller's transaction. */
export function close(db: Db, id: string, by: activity.Line["by"] = "user", actor?: string): number {
  const deleteAt = db.now() + week;
  db.run("UPDATE accounts SET closed_at = ?, delete_at = ? WHERE id = ?", db.now(), deleteAt, id);
  voidFor(db, id);
  endAccountSessions(db, id, "closed");
  changes.add(db, { kind: "closed", account: id });
  activity.write(db, { account: id, kind: "closed", by, detail: actor });
  return deleteAt;
}
const dueNow = "delete_at <= ? AND closed_at IS NOT NULL AND deleted_at IS NULL";
/** Closed accounts whose day has come. */
export const due = (db: Db): string[] => db.all<{ id: string }>(`SELECT id FROM accounts WHERE ${dueNow}`, db.now()).map((a) => a.id);
export const isDue = (db: Db, id: string): boolean => !!db.get(`SELECT 1 FROM accounts WHERE id = ? AND ${dueNow}`, id, db.now());

/** Closed with no day for its deletion: it waits for an operator. */
export function holdClosed(db: Db, id: string): void {
  db.run("UPDATE accounts SET closed_at = ?, delete_at = NULL WHERE id = ?", db.now(), id);
  endAccountSessions(db, id, "closed");
  changes.add(db, { kind: "closed", account: id });
  activity.write(db, { account: id, kind: "closed", by: "system" });
}
/** No closed account is deleted by itself any more. Returns them all. */
export function holdAllClosed(db: Db): string[] {
  db.run("UPDATE accounts SET delete_at = NULL WHERE closed_at IS NOT NULL AND deleted_at IS NULL");
  return db.all<{ id: string }>("SELECT id FROM accounts WHERE closed_at IS NOT NULL AND deleted_at IS NULL ORDER BY id").map((a) => a.id);
}

/**
 * An account made after the backup, under its id and with its name, the mailbox its only way in (R-RST-4).
 * Nobody had confirmed the address: it starts clean at its first proof.
 */
export function makeAgain(db: Db, user: ListedUser): void {
  const s = user.source ?? {}, email = user.email || null, name = user.name && fits(user.name) ? user.name : null;
  db.run(`INSERT INTO accounts (id, email, email_norm, name, name_lower, confirmed_at, first_in_at, changed_hands_at, clean_on_proof, created_at,
            signup_app, signup_way, utm_source, utm_medium, utm_campaign, utm_term, utm_content, referrer)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    user.id, email?.trim() ?? null, email === null ? null : normalEmail(email), name, name && lowered(name),
    email !== null && user.confirmed ? db.now() : null, user.confirmed ? db.now() : null, user.changedHands, +!user.confirmed, s.made ?? null,
    s.app ?? null, s.way ?? null, cut(s.utm_source), cut(s.utm_medium), cut(s.utm_campaign), cut(s.utm_term), cut(s.utm_content), cut(s.referrer));
  changes.add(db, { kind: "new", account: user.id, detail: changes.OLD });
  activity.write(db, { account: user.id, kind: "account-made-again", by: "system" });
  if (user.closed || email === null) holdClosed(db, user.id);
}

/** false: no such account, or blocked already. */
export function block(db: Db, id: string, operator?: string): boolean {
  if (!db.run("UPDATE accounts SET blocked_at = ? WHERE id = ? AND blocked_at IS NULL AND deleted_at IS NULL", db.now(), id)) return false;
  endAccountSessions(db, id, "blocked");
  changes.add(db, { kind: "blocked", account: id });
  activity.write(db, { account: id, kind: "blocked", by: "operator", detail: operator });
  return true;
}

/** R-RST-3, a stolen database: nothing in it that somebody types opens anything. */
export function removeAllSecrets(db: Db): void {
  passwords.removeAll(db);
  authenticator.removeAll(db);
  passkeys.removeAll(db);
  untieConfirmed(db);
}

/** What the host is told of an account's sign-up (R-SRC-1). */
export function sourceOf(db: Db, id: string) {
  const r = db.get<Record<string, string | number | null>>(
    `SELECT created_at made, signup_app app, signup_way way, utm_source, utm_medium, utm_campaign, utm_term, utm_content, referrer
     FROM accounts WHERE id = ?`, id);
  return r ? (Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null)) as NonNullable<ListedUser["source"]>) : undefined;
}

export const letAddressGo = (db: Db, id: string): void => void db.run("UPDATE accounts SET email_norm = NULL WHERE id = ?", id);

/** Nobody has signed in to it or changed it here since an import brought it (R-IMP-1). A deleted id is never taken again. */
export const untouched = (db: Db, id: string): boolean =>
  !!db.get("SELECT 1 FROM replaceable r JOIN accounts a ON a.id = r.account_id WHERE r.account_id = ? AND a.deleted_at IS NULL", id);
/** An import brought it. Inside the caller's transaction; whatever happens to the account afterwards ends this. */
export const imported = (db: Db, id: string): void => void db.run("INSERT OR IGNORE INTO replaceable (account_id) VALUES (?)", id);
/** Used or changed here: an import leaves it as it is. */
export const used = (db: Db, id: string): void => void db.run("DELETE FROM replaceable WHERE account_id = ?", id);
/** After a restore nobody knows what happened to an account since, so no import replaces any. */
export const allUsed = (db: Db): void => void db.run("DELETE FROM replaceable");

/** One account as a line of an import file has it, new or again. Its address has been let go by the caller. */
export function take(db: Db, a: Exclude<Line, { deleted: true }>, hasBeenIn: boolean): void {
  const s = a.source ?? {}, email = a.email?.trim() || null, name = a.name && fits(a.name) ? a.name : null;
  db.run(`INSERT INTO accounts (id, email, email_norm, name, name_lower, confirmed_at, first_in_at, created_at, blocked_at,
            signup_app, signup_way, utm_source, utm_medium, utm_campaign, utm_term, utm_content, referrer)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (id) DO UPDATE SET email = excluded.email, email_norm = excluded.email_norm, name = excluded.name, name_lower = excluded.name_lower,
            confirmed_at = excluded.confirmed_at, first_in_at = excluded.first_in_at, created_at = excluded.created_at,
            blocked_at = excluded.blocked_at, signup_app = excluded.signup_app, signup_way = excluded.signup_way,
            utm_source = excluded.utm_source, utm_medium = excluded.utm_medium, utm_campaign = excluded.utm_campaign,
            utm_term = excluded.utm_term, utm_content = excluded.utm_content, referrer = excluded.referrer`,
    a.id, email, email === null ? null : normalEmail(email), name, name && lowered(name),
    email !== null && a.confirmed ? db.now() : null, hasBeenIn ? db.now() : null, s.made ?? null, a.blocked ? db.now() : null,
    s.app ?? null, s.way ?? null, cut(s.utm_source), cut(s.utm_medium), cut(s.utm_campaign), cut(s.utm_term), cut(s.utm_content), cut(s.referrer));
}
