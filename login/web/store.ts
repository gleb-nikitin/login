// web.db, the file of a server with the web kit: which cookie holds which session, its tokens, and what it knows of its users.
import { Database } from "bun:sqlite";
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import type { ListedUser } from "./restore-list";

export type Kept = {
  cookie_digest: string; session_id: string; user_id: string; access_enc: string; refresh_enc: string; access_until: number;
  checked_at: number; /** When "Sign out" was pressed, until the login confirms it. */ sign_out: string | null;
};

/** One change of R-APP-3 as the login tells it. */
export type Told = { kind: string; user: string; at: number; session?: string; name?: string; email?: string; confirmed?: boolean };
export type Listing = {
  user: string; name: string; email: string; confirmed: boolean; changed_hands?: number; closed: boolean; blocked: boolean;
};

export type Store = ReturnType<typeof openStore>;

/** `hook`: whether anything is to be told of the changes, and so kept until it was. */
export function openStore(path: string, key: string, now: () => number = Date.now, hook = false) {
  const db = new Database(path, { create: true, strict: true });
  for (const pragma of ["busy_timeout = 5000", "journal_mode = WAL", "synchronous = FULL"]) db.run(`PRAGMA ${pragma}`);
  db.run(`CREATE TABLE IF NOT EXISTS sessions (cookie_digest TEXT PRIMARY KEY, session_id TEXT NOT NULL, user_id TEXT NOT NULL,
            access_enc TEXT NOT NULL, refresh_enc TEXT NOT NULL, access_until INTEGER NOT NULL, checked_at INTEGER NOT NULL, sign_out TEXT) STRICT`);
  // Sign-ins the login ended, until their browser has been told why.
  db.run("CREATE TABLE IF NOT EXISTS ended (cookie_digest TEXT PRIMARY KEY, refresh_enc TEXT NOT NULL, at INTEGER NOT NULL) STRICT");
  db.run("CREATE TABLE IF NOT EXISTS cursor (id INTEGER PRIMARY KEY CHECK (id = 1), number TEXT NOT NULL, complete_at INTEGER NOT NULL) STRICT");
  db.run(`CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, confirmed INTEGER NOT NULL,
            changed_hands_at INTEGER, closed INTEGER NOT NULL, blocked INTEGER NOT NULL, deleted INTEGER NOT NULL) STRICT`);

  // The device each sign-in was made on, for its renewals (R-SES-4). Beside the sessions, so that an older release reads them.
  db.run("CREATE TABLE IF NOT EXISTS devices (cookie_digest TEXT PRIMARY KEY, device_enc TEXT NOT NULL) STRICT");
  db.run("CREATE TRIGGER IF NOT EXISTS sessions_gone AFTER DELETE ON sessions BEGIN DELETE FROM devices WHERE cookie_digest = old.cookie_digest; END");
  // What the change hook has still to hear: kind, user, time and session alone, never a name or an address.
  db.run("CREATE TABLE IF NOT EXISTS untold (n INTEGER PRIMARY KEY, change TEXT NOT NULL) STRICT");

  // Tokens at rest are sealed with a key out of this app's own, which is not in the file.
  const secret = Buffer.from(hkdfSync("sha256", key, "", "web.db tokens", 32));
  const seal = (text: string) => {
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", secret, iv);
    const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
  };
  const open = (sealed: string) => {
    const data = Buffer.from(sealed, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", secret, data.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
  };
  const digest = (cookie: string) => createHash("sha256").update(cookie).digest("base64url");
  // A token sealed under another key (the app's key was replaced) is an ended sign-in. The row stays: with the old key
  // put back, it is read again.
  const readable = (s: { refresh_enc: string }) => {
    try {
      return !!open(s.refresh_enc);
    } catch {
      return false;
    }
  };
  const one = <T extends { refresh_enc: string }>(row: T | null) => (row && readable(row) ? row : null);

  const cursor = () => db.query<{ number: string; complete_at: number }, []>("SELECT number, complete_at FROM cursor").get();
  type UserRow = { id: string; name: string; email: string; confirmed: number; changed_hands_at: number | null; closed: number; blocked: number; deleted: number };
  const userRow = (id: string) => db.query<UserRow, [string]>("SELECT * FROM users WHERE id = ?").get(id);
  const put = (u: UserRow) =>
    db.query(`INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, email = excluded.email,
        confirmed = excluded.confirmed, changed_hands_at = excluded.changed_hands_at, closed = excluded.closed, blocked = excluded.blocked, deleted = excluded.deleted`)
      .run(u.id, u.name, u.email, u.confirmed, u.changed_hands_at, u.closed, u.blocked, u.deleted);
  const blank = (id: string): UserRow => ({ id, name: "", email: "", confirmed: 0, changed_hands_at: null, closed: 0, blocked: 0, deleted: 0 });
  const queue = ({ kind, user, at, session }: Told) => {
    if (hook) db.query("INSERT INTO untold (change) VALUES (?)").run(JSON.stringify({ kind, user, at, ...(session ? { session } : {}) }));
  };
  // Every session this server ends goes through here, so that none ends without the hook being told. Inside a transaction.
  const drop = (where: string, value: string | number) => {
    for (const s of db.query<{ user_id: string; session_id: string }, [string | number]>(`DELETE FROM sessions WHERE ${where} RETURNING user_id, session_id`).all(value))
      queue({ kind: "session_ended", user: s.user_id, at: now(), session: s.session_id });
  };
  const endUser = (id: string) => drop("user_id = ? AND sign_out IS NULL", id);

  function learn(c: Told) {
    const u = userRow(c.user) ?? blank(c.user);
    if (c.name !== undefined) Object.assign(u, { name: c.name, email: c.email ?? "", confirmed: +!!c.confirmed });
    // Not through `drop`: this change is itself the news of the end.
    if (c.kind === "session_ended") db.query("DELETE FROM sessions WHERE session_id = ?").run(c.session!);
    if (c.kind === "changed_hands") u.changed_hands_at = c.at;
    if (c.kind === "blocked" || c.kind === "unblocked") u.blocked = +(c.kind === "blocked");
    if (c.kind === "closed" || c.kind === "reopened") u.closed = +(c.kind === "closed");
    if (c.kind === "deleted") Object.assign(u, blank(c.user), { deleted: 1 });
    if (c.kind === "blocked" || c.kind === "closed" || c.kind === "deleted") endUser(c.user);
    put(u);
  }

  return {
    digest, seal, open, cursor,
    find: (cookie: string) => one(db.query<Kept, [string]>("SELECT * FROM sessions WHERE cookie_digest = ?").get(digest(cookie))),
    byDigest: (d: string) => one(db.query<Kept, [string]>("SELECT * FROM sessions WHERE cookie_digest = ?").get(d)),
    user: userRow,
    add(cookie: string, s: { session: string; user: string; access: string; refresh: string; until: number; name?: string; email?: string; confirmed: boolean; device?: string }) {
      db.transaction(() => {
        db.query("INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, NULL)")
          .run(digest(cookie), s.session, s.user, seal(s.access), seal(s.refresh), s.until, now());
        if (s.device) db.query("INSERT INTO devices VALUES (?, ?)").run(digest(cookie), seal(s.device));
        put({ ...(userRow(s.user) ?? blank(s.user)), name: s.name ?? "", email: s.email ?? "", confirmed: +s.confirmed });
      }).immediate();
    },
    device(d: string): string | undefined {
      const row = db.query<{ device_enc: string }, [string]>("SELECT device_enc FROM devices WHERE cookie_digest = ?").get(d);
      return row ? open(row.device_enc) : undefined;
    },
    refreshed(d: string, t: { access: string; refresh: string; until: number }) {
      db.query("UPDATE sessions SET access_enc = ?, refresh_enc = ?, access_until = ?, checked_at = ? WHERE cookie_digest = ?")
        .run(seal(t.access), seal(t.refresh), t.until, now(), d);
    },
    remove: (d: string) => db.transaction(() => drop("cookie_digest = ?", d)).immediate(),
    /** The login ended it: the row goes, and what is needed to ask why stays for its browser. */
    end(d: string) {
      db.transaction(() => {
        db.query("INSERT OR REPLACE INTO ended SELECT cookie_digest, refresh_enc, ? FROM sessions WHERE cookie_digest = ?").run(now(), d);
        drop("cookie_digest = ?", d);
      }).immediate();
    },
    ended: (cookie: string) => one(db.query<{ cookie_digest: string; refresh_enc: string }, [string]>("SELECT cookie_digest, refresh_enc FROM ended WHERE cookie_digest = ?").get(digest(cookie))),
    forget: (d: string) => void db.query("DELETE FROM ended WHERE cookie_digest = ?").run(d),
    signedIn: () => db.query<Kept, []>("SELECT * FROM sessions WHERE sign_out IS NULL").all().filter(readable),
    ofUser: (user: string) => db.query<Kept, [string]>("SELECT * FROM sessions WHERE user_id = ? AND sign_out IS NULL").all(user).filter(readable),
    /** Only this app's own sign-in waits to be ended: a sign-out everywhere is never sent later. */
    signingOut: (d: string) => void db.query("UPDATE sessions SET sign_out = ? WHERE cookie_digest = ?").run(String(now()), d),
    waiting: () => db.query<Kept, []>("SELECT * FROM sessions WHERE sign_out IS NOT NULL").all().filter(readable),

    /** Sessions this server used that are over at the login are over here at once, whatever page of changes says why. */
    over(ids: string[]) {
      db.transaction(() => {
        for (const id of ids) {
          const s = db.query<Kept, [string]>("SELECT * FROM sessions WHERE session_id = ? AND sign_out IS NULL").get(id);
          if (!s) continue;
          db.query("INSERT OR REPLACE INTO ended VALUES (?, ?, ?)").run(s.cookie_digest, s.refresh_enc, now());
          drop("cookie_digest = ?", s.cookie_digest);
        }
      }).immediate();
    },

    /**
     * A whole answer of the changes call, applied with its number in one transaction (R-APP-3). Its changes and `more` of
     * the same kind are kept, with the number, until the hook has heard them.
     */
    apply(answer: { number: string; rebuild?: boolean; users?: Listing[]; changes: Told[] }, sentAt: number, more: Told[] = []) {
      db.transaction(() => {
        // Queued first and in the login's order; what this server ends on taking them is queued behind.
        for (const c of [...answer.changes, ...more]) queue(c);
        if (answer.rebuild) {
          // Sessions started before the question was asked are over; users are read again.
          db.query("INSERT OR REPLACE INTO ended SELECT cookie_digest, refresh_enc, ? FROM sessions WHERE checked_at < ? AND sign_out IS NULL").run(sentAt, sentAt);
          drop("sign_out IS NULL AND checked_at < ?", sentAt);
          // Whom the login does not name any more is suspended, never erased.
          db.query("UPDATE users SET blocked = 1 WHERE deleted = 0").run();
          for (const u of answer.users ?? [])
            put({ id: u.user, name: u.name, email: u.email, confirmed: +u.confirmed, changed_hands_at: u.changed_hands ?? null, closed: +u.closed, blocked: +u.blocked, deleted: 0 });
        }
        for (const c of answer.changes) learn(c);
        // A browser that never comes back must not leave a token here for good.
        db.query("DELETE FROM ended WHERE at <= ?").run(sentAt - 30 * 24 * 60 * 60_000);
        db.query("INSERT INTO cursor VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET number = excluded.number, complete_at = excluded.complete_at")
          .run(answer.number, sentAt);
      }).immediate();
    },

    untold: () => db.query<{ n: number; change: string }, []>("SELECT n, change FROM untold ORDER BY n LIMIT 1000").all()
      .map((r) => ({ n: r.n, change: JSON.parse(r.change) as Told })),
    /** A queued change as the hook gets it: a name and address are those of this moment, and a deleted user has none. */
    withUser({ kind, user, at, session }: Told): Told {
      const u = kind === "new" || kind === "renamed" || kind === "address" ? userRow(user) : null;
      return { kind, user, at, ...(session ? { session } : {}), ...(u && !u.deleted ? { name: u.name, email: u.email, confirmed: !!u.confirmed } : {}) };
    },
    heard: (n: number) => void db.query("DELETE FROM untold WHERE n = ?").run(n),

    listed(): { users: ListedUser[]; deleted: string[] } {
      const rows = db.query<UserRow, []>("SELECT * FROM users ORDER BY id").all();
      return {
        users: rows.filter((u) => !u.deleted).map((u) => ({ id: u.id, name: u.name, email: u.email, confirmed: !!u.confirmed, changedHands: u.changed_hands_at, closed: !!u.closed })),
        deleted: rows.filter((u) => u.deleted).map((u) => u.id),
      };
    },
    close: () => db.close(),
  };
}
