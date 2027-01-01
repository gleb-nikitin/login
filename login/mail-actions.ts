// A mailed code and link as one action: made, typed or opened once, replaced, over (R-MAIL-1, R-LIM-1).
import { normalEmail } from "./accounts";
import type { Db } from "./db";
import { randomToken, type Keys } from "./db/keys";
import type { Limits } from "./settings";

export type Purpose = keyof Limits["mailLife"];
export type Action = {
  id: string; purpose: Purpose; email: string; app: string;
  account: string | null; signIn: string | null; session: string | null; device: string | null; sentAt: number;
};
export type New = { purpose: Purpose; email: string; app: string; device?: string; account?: string; signIn?: string; session?: string };
export type MailActions = ReturnType<typeof mailActions>;

type Row = {
  id: string; purpose: Purpose; email_norm: string; app: string; account_id: string | null; sign_in_id: string | null;
  session_id: string | null; device_id: string | null; code_digest: string; tries: number; created_at: number;
};
const action = (r: Row): Action => ({
  id: r.id, purpose: r.purpose, email: r.email_norm, app: r.app,
  account: r.account_id, signIn: r.sign_in_id, session: r.session_id, device: r.device_id, sentAt: r.created_at,
});
const open = "spent_at IS NULL AND void_at IS NULL AND expires_at > ? AND tries < ?";

/** What a backup's copy leaves out: a restore voids it anyway. */
export const leftOutOfBackups = ["DELETE FROM mail_actions"];
/** The account's address changed, or it starts clean: nothing mailed before works. */
export const voidFor = (db: Db, account: string): void =>
  void db.run("UPDATE mail_actions SET void_at = ? WHERE account_id = ? AND spent_at IS NULL AND void_at IS NULL", db.now(), account);
/** An address changed hands between accounts: nothing mailed to it before works. */
export const voidAt = (db: Db, email: string): void =>
  void db.run("UPDATE mail_actions SET void_at = ? WHERE email_norm = ? AND spent_at IS NULL AND void_at IS NULL", db.now(), normalEmail(email));
/** A newer setup link cancels the older ones (R-SEC-6). */
export const voidSetup = (db: Db, account: string): void =>
  void db.run("UPDATE mail_actions SET void_at = ? WHERE account_id = ? AND purpose IN ('setup', 'setup-operator') AND spent_at IS NULL AND void_at IS NULL", db.now(), account);
/** A newer request of this session cancels the older one of the same purpose. */
export const voidOfSession = (db: Db, session: string, purpose: Purpose): void =>
  void db.run("UPDATE mail_actions SET void_at = ? WHERE session_id = ? AND purpose = ? AND spent_at IS NULL AND void_at IS NULL", db.now(), session, purpose);
/** A deleted account keeps no mail records (R-ACC-6). */
export const removeFor = (db: Db, account: string, email: string | null): void =>
  void db.run("DELETE FROM mail_actions WHERE account_id = ? OR email_norm = ?", account, email === null ? null : normalEmail(email));
/** A restore. Inside the caller's transaction. */
export const voidAll = (db: Db): void => void db.run("UPDATE mail_actions SET void_at = ? WHERE spent_at IS NULL AND void_at IS NULL", db.now());

export function mailActions(db: Db, keys: Keys, limits: Limits) {
  /** Always 8 digits (R-MAIL-5), worked out from the link so that whoever hands the link in can be shown it. */
  const codeOf = (token: string) => String(keys.mac("mail code", token).readUIntBE(0, 6) % 1e8).padStart(8, "0");
  const byLink = (token: string) =>
    db.get<Row>(`SELECT * FROM mail_actions WHERE link_digest = ? AND ${open}`, keys.digest("link", token), db.now(), limits.codeTries);
  /** Only an open action can be spent, once. */
  const spend = (r: Row) => db.run("UPDATE mail_actions SET spent_at = ? WHERE id = ? AND spent_at IS NULL AND void_at IS NULL", db.now(), r.id) === 1;

  return {
    /**
     * Inside the caller's transaction. A newer one from the same app and device cancels the older.
     * The token and code go into the waiting mail and nowhere else; here only their digests stay (R-SEC-4).
     */
    create(want: New) {
      const id = db.newId("mal"), token = randomToken(), code = codeOf(token), email = normalEmail(want.email);
      if (want.device)
        db.run("UPDATE mail_actions SET void_at = ? WHERE email_norm = ? AND app = ? AND device_id = ? AND spent_at IS NULL AND void_at IS NULL",
          db.now(), email, want.app, want.device);
      db.run(`INSERT INTO mail_actions (id, purpose, email_norm, account_id, sign_in_id, session_id, app, device_id,
                link_digest, code_digest, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, want.purpose, email, want.account ?? null, want.signIn ?? null, want.session ?? null, want.app, want.device ?? null,
        keys.digest("link", token), keys.digest("code", `${id} ${code}`), db.now(), db.now() + limits.mailLife[want.purpose]);
      return { id, token, code };
    },

    /**
     * A typed code counts only for the sign-in or session that asked for it. Inside the caller's transaction.
     * `none` says nothing was left to compare with: the user needs a new mail.
     */
    useCode(asked: { signIn: string } | { session: string; purpose: Purpose }, typed: string): { ok: true; action: Action } | { ok: false; none: boolean } {
      const [column, value] = "signIn" in asked ? ["sign_in_id", asked.signIn] : ["session_id", asked.session];
      // One session may have a confirmation and a new address waiting: a code answers only the one asked about.
      const purpose = "purpose" in asked ? asked.purpose : null;
      const rows = db.all<Row>(`SELECT * FROM mail_actions WHERE ${column} = ? AND (? IS NULL OR purpose = ?) AND ${open} ORDER BY id DESC`,
        value, purpose, purpose, db.now(), limits.codeTries);
      const code = typed.replace(/\s/g, "");
      const hit = rows.find((r) => r.code_digest === keys.digest("code", `${r.id} ${code}`));
      if (hit && spend(hit)) return { ok: true, action: action(hit) };
      const newest = rows[0];
      if (newest) db.run("UPDATE mail_actions SET tries = tries + 1 WHERE id = ?", newest.id);
      return { ok: false, none: !newest };
    },

    /** What an opened link is about. Looking spends nothing. */
    peek(token: string): (Action & { code: string }) | null {
      const r = byLink(token);
      return r ? { ...action(r), code: codeOf(token) } : null;
    },
    /** Spends by the link. The caller has checked that the app or session that asked hands it in (R-MAIL-2). */
    useLink(token: string): Action | null {
      const r = byLink(token);
      return r && spend(r) ? action(r) : null;
    },

    voidFor: (account: string): void => voidFor(db, account),
    /** A sign-in whose address or account changed: what was mailed for it opens nothing. */
    voidSignIn(signIn: string): void {
      db.run("UPDATE mail_actions SET void_at = ? WHERE sign_in_id = ? AND spent_at IS NULL AND void_at IS NULL", db.now(), signIn);
    },
    prune(limit: number): number {
      return db.trim("mail_actions", "expires_at <= ?", limit, db.now() - 30 * 24 * 60 * 60_000);
    },
  };
}
