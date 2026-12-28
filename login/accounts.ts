// Accounts: the only file that writes them. One per address; how two addresses are compared.
import * as activity from "./activity";
import * as authenticator from "./authenticator";
import * as changes from "./changes";
import type { Db } from "./db";
import type { Line } from "./db/import";
import { forgetDevices } from "./limits";
import { voidFor } from "./mail-actions";
import * as passkeys from "./passkeys";
import * as passwords from "./passwords";
import { endAccountSessions } from "./sessions";
import type { ListedUser } from "./web/restore-list";

/** One address is the same however it was typed. */
export const normalEmail = (email: string) => email.trim().normalize("NFC").toLowerCase();

export type Source = Partial<Record<"utm_source" | "utm_medium" | "utm_campaign" | "utm_term" | "utm_content" | "referrer", string>>;
export type New = { email: string | null; app: string; way: string; name?: string; confirmed?: boolean; source?: Source };
export type Account = {
  id: string; email: string | null; name: string | null; confirmedAt: number | null; firstInAt: number | null; changedHandsAt: number | null;
  blockedAt: number | null; closedAt: number | null; deleteAt: number | null; deletedAt: number | null; guardedAt: number | null; cleanOnProof: number; createdAt: number | null;
};

const columns = `id, email, name, confirmed_at confirmedAt, first_in_at firstInAt, changed_hands_at changedHandsAt, blocked_at blockedAt,
  closed_at closedAt, delete_at deleteAt, deleted_at deletedAt, guarded_since guardedAt, clean_on_proof cleanOnProof, created_at createdAt`;
export const get = (db: Db, id: string) => db.get<Account>(`SELECT ${columns} FROM accounts WHERE id = ?`, id);
export const byEmail = (db: Db, email: string) => db.get<Account>(`SELECT ${columns} FROM accounts WHERE email_norm = ?`, normalEmail(email));

export const all = (db: Db) => db.all<Account>(`SELECT ${columns} FROM accounts ORDER BY id`);

const fits = (name: string) => [...name].length <= 64;
/** Sources come from outside: kept as they came, at most 100 characters, and only ever shown as text (R-SRC-1). */
const cut = (text: string | undefined) => (text ? [...text].slice(0, 100).join("") : null);

/** Inside the caller's transaction. null: the address already has an account. */
export function create(db: Db, a: New): string | null {
  if (a.email !== null && byEmail(db, a.email)) return null;
  const id = db.newId("usr"), s = a.source ?? {};
  db.run(`INSERT INTO accounts (id, email, email_norm, name, confirmed_at, created_at, signup_app, signup_way,
            utm_source, utm_medium, utm_campaign, utm_term, utm_content, referrer) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, a.email?.trim() ?? null, a.email === null ? null : normalEmail(a.email), a.name && fits(a.name) ? a.name : null,
    a.confirmed ? db.now() : null, db.now(), a.app, a.way,
    cut(s.utm_source), cut(s.utm_medium), cut(s.utm_campaign), cut(s.utm_term), cut(s.utm_content), cut(s.referrer));
  changes.add(db, { kind: "new", account: id });
  activity.write(db, { account: id, kind: "account-made", by: "user" });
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
  if (db.run("UPDATE accounts SET name = ? WHERE id = ? AND name IS NOT ?", name || null, id, name || null)) {
    changes.add(db, { kind: "renamed", account: id });
    activity.write(db, { account: id, kind: "name-changed", by });
  }
  return true;
}

/**
 * R-NEW-3: what the earlier person had set up opens nothing any more. Inside the caller's transaction.
 */
export function startClean(db: Db, id: string, by: activity.Line["by"]): void {
  passwords.remove(db, id);
  authenticator.remove(db, id);
  passkeys.remove(db, id);
  voidFor(db, id);
  forgetDevices(db, id);
  endAccountSessions(db, id, "changed-hands");
  db.run("UPDATE accounts SET changed_hands_at = ?, clean_on_proof = 0 WHERE id = ?", db.now(), id);
  changes.add(db, { kind: "changed-hands", account: id });
  activity.write(db, { account: id, kind: "changed-hands", by });
}

/** R-ACC-6: only the id and the time stay. Inside the caller's transaction. */
export function erase(db: Db, id: string): void {
  passwords.remove(db, id);
  authenticator.remove(db, id);
  passkeys.remove(db, id);
  voidFor(db, id);
  forgetDevices(db, id);
  endAccountSessions(db, id, "deleted");
  activity.erase(db, id);
  db.run(`INSERT INTO accounts (id, deleted_at) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET deleted_at = excluded.deleted_at,
            email = NULL, email_norm = NULL, name = NULL, confirmed_at = NULL, first_in_at = NULL, changed_hands_at = NULL,
            blocked_at = NULL, closed_at = NULL, delete_at = NULL, operator_since = NULL, guarded_since = NULL, clean_on_proof = 0,
            created_at = NULL, utm_source = NULL, utm_medium = NULL, utm_campaign = NULL, utm_term = NULL, utm_content = NULL,
            referrer = NULL, signup_app = NULL, signup_way = NULL`, id, db.now());
  changes.add(db, { kind: "deleted", account: id });
}

/** A restore: operator right and guard go from everybody, the host admin gives them again (R-RST-2). */
export const takeRights = (db: Db): void => void db.run("UPDATE accounts SET operator_since = NULL, guarded_since = NULL");

/** The address an account has from now on. The caller has checked that nobody else has it. */
export function takeAddress(db: Db, id: string, email: string | null, confirmed: boolean): void {
  db.run("UPDATE accounts SET email = ?, email_norm = ?, confirmed_at = ? WHERE id = ?",
    email?.trim() ?? null, email === null ? null : normalEmail(email), email !== null && confirmed ? db.now() : null, id);
  changes.add(db, { kind: "address", account: id });
}

export function reopen(db: Db, id: string): void {
  db.run("UPDATE accounts SET closed_at = NULL, delete_at = NULL WHERE id = ?", id);
  changes.add(db, { kind: "reopened", account: id });
  activity.write(db, { account: id, kind: "reopened", by: "system" });
}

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
  const s = user.source ?? {}, email = user.email || null;
  db.run(`INSERT INTO accounts (id, email, email_norm, name, confirmed_at, first_in_at, changed_hands_at, clean_on_proof, created_at,
            signup_app, signup_way, utm_source, utm_medium, utm_campaign, utm_term, utm_content, referrer)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    user.id, email?.trim() ?? null, email === null ? null : normalEmail(email), user.name && fits(user.name) ? user.name : null,
    email !== null && user.confirmed ? db.now() : null, user.confirmed ? db.now() : null, user.changedHands, +!user.confirmed, s.made ?? null,
    s.app ?? null, s.way ?? null, cut(s.utm_source), cut(s.utm_medium), cut(s.utm_campaign), cut(s.utm_term), cut(s.utm_content), cut(s.referrer));
  changes.add(db, { kind: "new", account: user.id });
  activity.write(db, { account: user.id, kind: "account-made-again", by: "system" });
  if (user.closed || email === null) holdClosed(db, user.id);
}

/** false: no such account, or blocked already. */
export function block(db: Db, id: string): boolean {
  if (!db.run("UPDATE accounts SET blocked_at = ? WHERE id = ? AND blocked_at IS NULL AND deleted_at IS NULL", db.now(), id)) return false;
  endAccountSessions(db, id, "blocked");
  changes.add(db, { kind: "blocked", account: id });
  activity.write(db, { account: id, kind: "blocked", by: "operator" });
  return true;
}

/** R-RST-3, a stolen database: nothing in it that somebody types opens anything. */
export function removeAllSecrets(db: Db): void {
  passwords.removeAll(db);
  authenticator.removeAll(db);
  passkeys.removeAll(db);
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
  const s = a.source ?? {}, email = a.email?.trim() || null;
  db.run(`INSERT INTO accounts (id, email, email_norm, name, confirmed_at, first_in_at, created_at, blocked_at,
            signup_app, signup_way, utm_source, utm_medium, utm_campaign, utm_term, utm_content, referrer)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (id) DO UPDATE SET email = excluded.email, email_norm = excluded.email_norm, name = excluded.name,
            confirmed_at = excluded.confirmed_at, first_in_at = excluded.first_in_at, created_at = excluded.created_at,
            blocked_at = excluded.blocked_at, signup_app = excluded.signup_app, signup_way = excluded.signup_way,
            utm_source = excluded.utm_source, utm_medium = excluded.utm_medium, utm_campaign = excluded.utm_campaign,
            utm_term = excluded.utm_term, utm_content = excluded.utm_content, referrer = excluded.referrer`,
    a.id, email, email === null ? null : normalEmail(email), a.name && fits(a.name) ? a.name : null,
    email !== null && a.confirmed ? db.now() : null, hasBeenIn ? db.now() : null, s.made ?? null, a.blocked ? db.now() : null,
    s.app ?? null, s.way ?? null, cut(s.utm_source), cut(s.utm_medium), cut(s.utm_campaign), cut(s.utm_term), cut(s.utm_content), cut(s.referrer));
}
