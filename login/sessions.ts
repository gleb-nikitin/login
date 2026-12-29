// Sessions: the only file that writes them. One account in one app on one device (R-SES-1 to R-SES-4).
import { timingSafeEqual } from "node:crypto";
import * as accounts from "./accounts";
import { revoke } from "./browser";
import * as changes from "./changes";
import type { Db } from "./db";
import { randomToken, type Keys } from "./db/keys";
import type { Limits } from "./settings";

export type Kind = "installed" | "web" | "host";
export type Start = {
  account: string; app: string; kind: Kind; device?: string; browser?: string; label: string; way: string; version: number;
  /** A session an import brings over keeps its times and always has tokens (R-IMP-1). */
  earlier?: { signedIn: number; used: number };
  /** Carried over by a pass: nobody proved anything here (R-WEB-2). */
  unproved?: boolean;
  /** What was proved, for the changes a fresh proof allows (R-ACC-1, R-ACC-2). */
  proof?: Proof;
};
/** For an authenticator app or a passkey: since when the account has had it. */
export type Proof = { password?: boolean; mail?: boolean; provider?: boolean; app?: number; passkey?: number };
/** A passkey, or an authenticator code on top of another proof (R-SEC-6). */
export const strong = (p: Proof): boolean => p.passkey !== undefined || (p.app !== undefined && !!(p.password || p.mail || p.provider));
export type Tokens = { access: string; refresh: string; until: number };
export type Started = { id: string; cookie?: string } & Partial<Tokens>;
export type Session = {
  id: string; account: string; app: string; kind: Kind; device: string | null; browser: string | null; label: string; way: string;
  signedInAt: number; usedAt: number; provedAt: number | null; provedBy: Proof; strongAt: number | null;
};
export type Sessions = ReturnType<typeof sessions>;

type Row = {
  id: string; account_id: string; app: string; kind: Kind; device_id: string | null; browser_id: string | null; label: string; way: string;
  signed_in_at: number; used_at: number; last: number; proved_at: number | null; proved_by: string | null; strong_at: number | null;
  generation: number; family_digest: string | null; access_until: number | null; refreshed_at: number | null;
};
const session = (r: Row): Session => ({
  id: r.id, account: r.account_id, app: r.app, kind: r.kind, device: r.device_id, browser: r.browser_id, label: r.label, way: r.way,
  signedInAt: r.signed_in_at, usedAt: r.last, provedAt: r.proved_at, provedBy: r.proved_by ? (JSON.parse(r.proved_by) as Proof) : {}, strongAt: r.strong_at,
});

/** Everything of this account. Other servers are told even if nothing was left to end here. */
export function endAccountSessions(db: Db, account: string, reason: string): void {
  revoke(db, account);
  db.run(`UPDATE sessions SET ended_at = ?, "end" = ? WHERE account_id = ? AND ended_at IS NULL`, db.now(), reason, account);
  changes.add(db, { kind: "user-ended", account });
}
/** A restore ends every session. Servers hear of it by the new epoch. Inside the caller's transaction. */
export const endEverySession = (db: Db): void => void db.run(`UPDATE sessions SET ended_at = ?, "end" = 'restore' WHERE ended_at IS NULL`, db.now());

/**
 * What a backup's copy leaves out: a restore ends every session. Those that had ended stay, so that a token of one is
 * told it was signed out. All out and the ended ones back: far quicker than taking the others out of every index one by one.
 */
export const leftOutOfBackups = [
  `CREATE TEMP TABLE ended AS SELECT * FROM sessions WHERE ended_at IS NOT NULL AND "end" <> 'restore'`,
  "DELETE FROM seen",
  "DELETE FROM sessions",
  "INSERT INTO sessions SELECT * FROM ended",
];
/** This app may be told of this account from now on. Inside the caller's transaction. */
export const usedApp = (db: Db, app: string, account: string): void =>
  void db.run("INSERT OR IGNORE INTO app_users (app, account_id) VALUES (?, ?)", app, account);

/** An account an import replaces, or a deleted one (R-ACC-6): its sessions go without a trace. Inside the caller's transaction. */
export const removeSessions = (db: Db, account: string): void => void db.run("DELETE FROM sessions WHERE account_id = ?", account);

/**
 * The last use: what the session's row says, or the later time another server named it. The row may be up to a day
 * behind that, so every question about use asks for both.
 */
const lastUse = "max(s.used_at, coalesce((SELECT at FROM seen WHERE session_id = s.id), 0))";
const day = 24 * 60 * 60_000;

export function sessions(db: Db, keys: Keys, limits: Limits) {
  // Every token carries a mark of our own, so one the database has never seen (after a restore) is still known as ours.
  const signed = (kind: string, body: string) => `${body}.${keys.mac(`${kind} token`, body).toString("base64url")}`;
  const marked = (kind: string, token: string) => {
    const expect = Buffer.from(signed(kind, token.slice(0, token.lastIndexOf("."))));
    const given = Buffer.from(token);
    return given.length === expect.length && timingSafeEqual(given, expect);
  };
  /** The next tokens follow from the family and the turn, so the same ones can be given again. */
  const tokens = (id: string, turn: number, family: string): Tokens => ({
    refresh: signed("refresh", `${id}.${turn}.${family}`),
    access: signed("access", `${id}.${turn}.${keys.digest("access of", `${id} ${turn} ${family}`)}`),
    until: 0,
  });

  /** Rows that are live: not ended, used in 30 days, signed in within 180, the account neither blocked nor closed. */
  const live = (where: string, ...values: (string | number)[]) =>
    db.all<Row>(`SELECT s.*, ${lastUse} AS last FROM sessions s JOIN accounts a ON a.id = s.account_id
                 WHERE ${where} AND s.ended_at IS NULL AND ${lastUse} > ? AND s.signed_in_at > ?
                   AND a.blocked_at IS NULL AND a.closed_at IS NULL AND a.deleted_at IS NULL ORDER BY last DESC`,
      ...values, db.now() - limits.sessionIdle, db.now() - limits.sessionLife);
  /** A request made with it counts as use; written at most once a minute. */
  function used(r: Row | undefined): Session | null {
    if (!r) return null;
    if (db.now() - r.last >= 60_000) {
      db.ifFree("UPDATE sessions SET used_at = ? WHERE id = ?", db.now(), r.id);
      r.last = db.now();
    }
    return session(r);
  }

  /** Ends the live-or-not rows that match and have not ended; returns them. */
  const finish = (where: string, value: string, reason: string) =>
    db.all<{ id: string; account_id: string }>(
      `UPDATE sessions SET ended_at = ?, "end" = ? WHERE ${where} AND ended_at IS NULL RETURNING id, account_id`, db.now(), reason, value);
  const told = (ended: { id: string; account_id: string }[]) => {
    for (const s of ended) changes.add(db, { kind: "session-ended", account: s.account_id, session: s.id });
  };
  const end = (id: string, reason: string): void => told(finish("id = ?", id, reason));
  /** A row that ended before the last restore or by anything but it. */
  const endedBefore = (id: string) => !!db.get("SELECT 1 FROM sessions WHERE id = ? AND ended_at IS NOT NULL AND \"end\" <> 'restore'", id);

  return {
    /** Only sign-in.ts calls this (R-IN-1), inside its transaction. */
    start(s: Start): Started {
      const id = db.newId("ses"), now = db.now();
      // The host's own pages hold a cookie; an installed app, and a web app's server on another machine, hold tokens.
      const family = s.kind === "host" && !s.earlier ? null : randomToken();
      const made = family ? { ...tokens(id, 0, family), until: now + limits.accessLife } : null;
      const cookie = family ? null : signed("cookie", `${id}.${randomToken()}`);
      db.run(`INSERT INTO sessions (id, account_id, app, kind, device_id, browser_id, label, way, version, signed_in_at, used_at,
                family_digest, refresh_digest, access_digest, access_until, cookie_digest) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, s.account, s.app, s.kind, s.device ?? null, s.browser ?? null, s.label, s.way, s.version, now, now,
        family && keys.digest("family", family), made && keys.digest("refresh", made.refresh), made && keys.digest("access", made.access),
        made?.until ?? null, cookie && keys.digest("cookie", cookie));
      if (s.earlier) db.run("UPDATE sessions SET signed_in_at = ?, used_at = ? WHERE id = ?", s.earlier.signedIn, s.earlier.used, id);
      if (!s.earlier && !s.unproved) db.run("UPDATE sessions SET proved_at = ?, proved_by = ?, strong_at = ? WHERE id = ?",
        now, JSON.stringify(s.proof ?? {}), strong(s.proof ?? {}) ? now : null, id);
      usedApp(db, s.app, s.account);
      return made ? { id, ...made } : { id, cookie: cookie! };
    },

    /** R-SEC-5: whether the pair still holds. Starts nothing. */
    live: (account: string, id: string): Session | null => {
      const r = live("s.id = ? AND s.account_id = ?", id, account)[0];
      return r ? session(r) : null;
    },
    endedBefore,
    /** Whether this account is signed in on this device, in any app. */
    onDevice: (account: string, device: string) => live("s.account_id = ? AND s.device_id = ?", account, device).length > 0,
    /** A new fresh proof in this session (R-ACC-1). Inside the caller's transaction. */
    proved: (id: string, account: string, proof: Proof): void =>
      void db.run("UPDATE sessions SET proved_at = ?, proved_by = ?, strong_at = coalesce(?, strong_at) WHERE id = ? AND account_id = ?",
        db.now(), JSON.stringify(proof), strong(proof) ? db.now() : null, id, account),
    /**
     * A session that replaces another keeps the day of the real sign-in (R-SES-2), when the strong proof was (R-SEC-6) and,
     * where it says, when the last fresh one was: changing the password makes no new proof (R-ACC-1).
     */
    carry: (id: string, signedInAt: number, strongAt: number | null = null, provedAt: number | null = null): void =>
      void db.run("UPDATE sessions SET signed_in_at = ?, strong_at = ?, proved_at = coalesce(?, proved_at) WHERE id = ?", signedInAt, strongAt, provedAt, id),
    /** A live session by its id alone, for a sign-out and a server's own end. */
    find: (id: string): Session | null => {
      const r = live("s.id = ?", id)[0];
      return r ? session(r) : null;
    },
    /** Whose a session was, ended or not. */
    accountOf: (id: string) => db.get<{ account_id: string }>("SELECT account_id FROM sessions WHERE id = ?", id)?.account_id ?? null,
    /**
     * A request that names sessions counts as their use, each time: expiry is counted from the last one. One that is over
     * by time stays over (R-SES-2). A server names thousands every 15 seconds, so each use goes to `seen`, and the
     * session's own row, which is far dearer to write, is brought up once a day. The `+` keeps SQLite on the ids: by the
     * index of ended_at it would read every running session.
     */
    touch: (ids: string[], app: string): void => {
      if (!ids.length) return;
      const now = db.now(), named = JSON.stringify(ids);
      const running = `s.app = ? AND +s.ended_at IS NULL AND ${lastUse} > ? AND s.signed_in_at > ?`;
      const values = [app, now - limits.sessionIdle, now - limits.sessionLife] as const;
      db.ifFree(`UPDATE sessions AS s SET used_at = ? WHERE s.id IN (SELECT value FROM json_each(?)) AND s.used_at <= ? AND ${running}`,
        now, named, now - day, ...values);
      db.ifFree(`INSERT INTO seen (session_id, at) SELECT s.id, ? FROM sessions s WHERE s.id IN (SELECT value FROM json_each(?)) AND ${running}
                 ON CONFLICT (session_id) DO UPDATE SET at = excluded.at`, now, named, ...values);
    },
    /** Over by time alone: no change in the numbered list will ever say so. */
    expired: (id: string, app: string): boolean =>
      !!db.get(`SELECT 1 FROM sessions s WHERE s.id = ? AND s.app = ? AND s.ended_at IS NULL AND (${lastUse} <= ? OR s.signed_in_at <= ?)`,
        id, app, db.now() - limits.sessionIdle, db.now() - limits.sessionLife),
    byAccess: (token: string) => used(live("s.access_digest = ? AND s.access_until > ?", keys.digest("access", token), db.now())[0]),
    byCookie: (cookie: string) => used(live("s.cookie_digest = ?", keys.digest("cookie", cookie))[0]),
    /** The account of a live session's refresh token: its renewals count for that account (R-LIM-11). Changes nothing. */
    holds(token: string): string | undefined {
      if (!marked("refresh", token)) return;
      const [id = "", , family = ""] = token.split(".");
      const r = live("s.id = ?", id)[0];
      return r && r.family_digest === keys.digest("family", family) ? r.account_id : undefined;
    },
    ours: (token: string) => ["refresh", "access", "cookie"].some((kind) => marked(kind, token)),
    list: (account: string) => live("s.account_id = ?", account).map(session),

    /** R-SES-4. null: sign in again. A token used twice ends the session. */
    refresh(token: string, device: string): Tokens | null {
      if (!marked("refresh", token)) return null;
      const [id = "", number, family = ""] = token.split(".");
      const turn = Number(number);
      return db.tx(() => {
        const r = live("s.id = ?", id)[0];
        if (!r?.family_digest || r.family_digest !== keys.digest("family", family)) return null;
        if (turn === r.generation) {
          accounts.used(db, r.account_id);
          const next = { ...tokens(id, turn + 1, family), until: db.now() + limits.accessLife };
          db.run(`UPDATE sessions SET generation = ?, refresh_digest = ?, access_digest = ?, access_until = ?, refreshed_at = ?, used_at = ?
                  WHERE id = ? AND generation = ?`,
            turn + 1, keys.digest("refresh", next.refresh), keys.digest("access", next.access), next.until, db.now(), db.now(), id, turn);
          return next;
        }
        // The answer got lost on the way: the same device asks again and gets the same one.
        if (turn === r.generation - 1 && device === r.device_id && db.now() - r.refreshed_at! <= limits.refreshAgain)
          return { ...tokens(id, r.generation, family), until: r.access_until! };
        if (turn < r.generation) end(id, "reused");
        return null;
      });
    },

    /** Each of these inside the caller's transaction; repeating one changes nothing. */
    end,
    /** Every web app of one browser, of one account or of all but one (R-SES-3, R-SES-8). */
    endInBrowser: (browser: string, reason: string, of: { account: string } | { but: string }, signedInBy = Number.MAX_SAFE_INTEGER): void =>
      told(db.all<{ id: string; account_id: string }>(
        `UPDATE sessions SET ended_at = ?, "end" = ? WHERE browser_id = ? AND account_id ${"account" in of ? "=" : "<>"} ? AND ended_at IS NULL
         AND signed_in_at <= ? RETURNING id, account_id`, db.now(), reason, browser, "account" in of ? of.account : of.but, signedInBy)),
    /** The sessions open in one browser, the latest used first. */
    inBrowser: (browser: string): Session[] => live("s.browser_id = ?", browser).map(session),
    /** This session is in that browser. Inside the caller's transaction. */
    tie: (id: string, browser: string): void => void db.run("UPDATE sessions SET browser_id = ? WHERE id = ?", browser, id),
    endAccount: (account: string, reason: string): void => endAccountSessions(db, account, reason),
    /** "Secure my account": every session but this one, the other web apps of this browser included (R-SES-1, R-ACC-4). */
    endOthers: (account: string, keep: string, reason: string): void => {
      revoke(db, account);
      told(db.all<{ id: string; account_id: string }>(
        `UPDATE sessions SET ended_at = ?, "end" = ? WHERE account_id = ? AND id <> ? AND ended_at IS NULL RETURNING id, account_id`,
        db.now(), reason, account, keep));
    },
    prune(limit: number): number {
      const before = db.now() - 30 * 24 * 60 * 60_000;
      return db.trim("sessions", "ended_at <= ? OR used_at <= ?", limit, before, before - limits.sessionIdle);
    },
  };
}
