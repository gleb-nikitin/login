// The tables, as numbered steps. A released step never changes, and a step only adds (R-RST, going back a version).
import { createHash } from "node:crypto";

const source = `utm_source TEXT, utm_medium TEXT, utm_campaign TEXT, utm_term TEXT, utm_content TEXT,
  referrer TEXT, signup_app TEXT, signup_way TEXT`;

export const steps: string[] = [
  `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

  CREATE TABLE accounts (
    id TEXT PRIMARY KEY, email TEXT, email_norm TEXT UNIQUE, name TEXT,
    confirmed_at INTEGER, first_in_at INTEGER, changed_hands_at INTEGER, blocked_at INTEGER,
    closed_at INTEGER, delete_at INTEGER, deleted_at INTEGER, operator_since INTEGER, guarded_since INTEGER,
    clean_on_proof INTEGER NOT NULL DEFAULT 0, created_at INTEGER, ${source}
  ) STRICT;

  CREATE TABLE passwords (
    account_id TEXT PRIMARY KEY REFERENCES accounts (id), hash TEXT NOT NULL, common INTEGER, set_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE sign_ins (
    id TEXT PRIMARY KEY, secret_digest TEXT NOT NULL, app TEXT NOT NULL, version INTEGER NOT NULL, intent TEXT NOT NULL,
    session_id TEXT, device_id TEXT NOT NULL, browser_id TEXT, network_digest TEXT NOT NULL, account_id TEXT, email_enc TEXT,
    way TEXT NOT NULL, ask TEXT, given TEXT NOT NULL, provider TEXT, subject TEXT, vouched INTEGER, nonce_digest TEXT,
    challenge TEXT, return_to TEXT, ${source},
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, ended_at INTEGER, "end" TEXT
  ) STRICT;

  CREATE TABLE mail_actions (
    id TEXT PRIMARY KEY, purpose TEXT NOT NULL, email_norm TEXT NOT NULL, account_id TEXT, sign_in_id TEXT, session_id TEXT,
    app TEXT NOT NULL, device_id TEXT, link_digest TEXT NOT NULL UNIQUE, code_digest TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, spent_at INTEGER, void_at INTEGER
  ) STRICT;
  CREATE INDEX mail_actions_sign_in ON mail_actions (sign_in_id);
  CREATE INDEX mail_actions_session ON mail_actions (session_id);
  CREATE INDEX mail_actions_email ON mail_actions (email_norm);
  CREATE INDEX mail_actions_account ON mail_actions (account_id);

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts (id), app TEXT NOT NULL, kind TEXT NOT NULL,
    device_id TEXT, browser_id TEXT, label TEXT NOT NULL, way TEXT NOT NULL, version INTEGER NOT NULL,
    signed_in_at INTEGER NOT NULL, used_at INTEGER NOT NULL, proved_at INTEGER, proved_by TEXT, strong_at INTEGER,
    generation INTEGER NOT NULL DEFAULT 0, family_digest TEXT, refresh_digest TEXT, access_digest TEXT, access_until INTEGER,
    refreshed_at INTEGER, cookie_digest TEXT, pass_id TEXT, ended_at INTEGER, "end" TEXT
  ) STRICT;
  CREATE INDEX sessions_account ON sessions (account_id);
  CREATE UNIQUE INDEX sessions_access ON sessions (access_digest);
  CREATE UNIQUE INDEX sessions_cookie ON sessions (cookie_digest);

  -- Who ever signed in to which app: all an app may be told of, also after sessions and changes are gone (R-APP-5).
  CREATE TABLE app_users (app TEXT NOT NULL, account_id TEXT NOT NULL, PRIMARY KEY (app, account_id)) STRICT, WITHOUT ROWID;

  CREATE TABLE devices (id TEXT PRIMARY KEY, token_digest TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, used_at INTEGER NOT NULL) STRICT;
  CREATE TABLE known (
    device_id TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE, account_id TEXT NOT NULL REFERENCES accounts (id),
    since INTEGER NOT NULL, PRIMARY KEY (device_id, account_id)
  ) STRICT;
  CREATE TABLE tries (what TEXT NOT NULL, subject_digest TEXT NOT NULL, network_digest TEXT, known INTEGER NOT NULL, at INTEGER NOT NULL) STRICT;
  CREATE INDEX tries_count ON tries (what, subject_digest, known, at);

  CREATE TABLE outbox (
    id TEXT PRIMARY KEY, action_id TEXT, letter TEXT NOT NULL, to_enc TEXT NOT NULL, data_enc TEXT NOT NULL,
    next_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL, sent_at INTEGER, dropped_at INTEGER
  ) STRICT;
  CREATE INDEX outbox_due ON outbox (next_at) WHERE sent_at IS NULL AND dropped_at IS NULL;

  CREATE TABLE activity (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, session_id TEXT, by TEXT NOT NULL, detail TEXT
  ) STRICT;
  CREATE INDEX activity_account ON activity (account_id, at);

  CREATE TABLE changes (
    n INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, account_id TEXT NOT NULL, session_id TEXT, detail TEXT
  ) STRICT;
  CREATE TABLE followers (app TEXT PRIMARY KEY, after_n INTEGER NOT NULL, asked_at INTEGER NOT NULL) STRICT;
  `,
  `
  -- R-IMP-1: what an import brought and nobody has used or changed here since. Only these may be imported again.
  CREATE TABLE replaceable (account_id TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;
  `,
  `
  -- One sign-in for the web apps (R-WEB-1, R-WEB-2).
  CREATE TABLE browsers (id TEXT PRIMARY KEY, cookie_digest TEXT NOT NULL UNIQUE, account_id TEXT, created_at INTEGER NOT NULL, used_at INTEGER NOT NULL) STRICT;
  CREATE TABLE trips (
    id TEXT PRIMARY KEY, address_digest TEXT NOT NULL, app TEXT NOT NULL, state TEXT NOT NULL, purpose TEXT NOT NULL,
    session_id TEXT, pass_id TEXT, path TEXT, code_digest TEXT, expires_at INTEGER NOT NULL, spent_at INTEGER, traded_at INTEGER
  ) STRICT;
  CREATE TABLE passes (
    id TEXT PRIMARY KEY, digest TEXT NOT NULL, account_id TEXT NOT NULL, from_session TEXT NOT NULL, app TEXT NOT NULL, path TEXT,
    browser_id TEXT, over_session TEXT, expires_at INTEGER NOT NULL, held_until INTEGER, taken_at INTEGER, code_digest TEXT,
    session_id TEXT, dead_at INTEGER
  ) STRICT;
  CREATE INDEX sessions_browser ON sessions (browser_id);
  `,
  `
  -- The authenticator app (R-BACK-3).
  CREATE TABLE authenticators (
    account_id TEXT PRIMARY KEY REFERENCES accounts (id), secret_enc TEXT NOT NULL, next_enc TEXT, confirmed_at INTEGER,
    second_step INTEGER NOT NULL DEFAULT 0, used_step INTEGER, added_at INTEGER NOT NULL
  ) STRICT;
  `,
  `
  -- Passkeys (R-IN-2). A challenge is kept as a digest and taken once.
  CREATE TABLE passkeys (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts (id), public_key TEXT NOT NULL, counter INTEGER NOT NULL,
    transports TEXT NOT NULL, label TEXT NOT NULL, added_at INTEGER NOT NULL, used_at INTEGER
  ) STRICT;
  CREATE INDEX passkeys_account ON passkeys (account_id);
  CREATE TABLE challenges (
    digest TEXT PRIMARY KEY, purpose TEXT NOT NULL, sign_in_id TEXT, session_id TEXT, expires_at INTEGER NOT NULL, spent_at INTEGER
  ) STRICT, WITHOUT ROWID;
  `,
  `
  -- "Undo this change" (R-ACC-2): the old address, held while its row is open.
  CREATE TABLE undos (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts (id), email_enc TEXT NOT NULL, email_norm TEXT NOT NULL,
    link_digest TEXT NOT NULL UNIQUE, changed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER, void_at INTEGER
  ) STRICT;
  CREATE INDEX undos_email ON undos (email_norm);
  CREATE INDEX undos_account ON undos (account_id);
  `,
  `
  -- Accounts at Google, Apple and Facebook tied to ours (R-IN-5), and Apple's permissions waiting to be withdrawn (R-IN-6).
  CREATE TABLE ties (
    provider TEXT NOT NULL, subject TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts (id), email TEXT,
    vouched INTEGER NOT NULL, added_at INTEGER NOT NULL, revoke_enc TEXT, PRIMARY KEY (provider, subject)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX ties_account ON ties (account_id);
  CREATE TABLE revocations (
    id TEXT PRIMARY KEY, revoke_enc TEXT NOT NULL, next_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  `,
  `
  -- "The mailbox and everything else lost" (R-BACK-4): a move to a new address, 72 hours ahead.
  CREATE TABLE recoveries (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts (id), email_enc TEXT NOT NULL, email_norm TEXT NOT NULL,
    note TEXT NOT NULL, asked_at INTEGER NOT NULL, due_at INTEGER NOT NULL, stopped_at INTEGER, done_at INTEGER
  ) STRICT;
  CREATE INDEX recoveries_email ON recoveries (email_norm);
  CREATE INDEX recoveries_account ON recoveries (account_id);
  `,
  `
  -- The daily tidying of passkey sheets nobody finished.
  CREATE INDEX sign_ins_left ON sign_ins (expires_at) WHERE way = 'passkey' AND account_id IS NULL;
  `,
  `
  -- At a few hundred thousand accounts no request and no round of the daily tidying reads a whole table.
  CREATE INDEX sign_ins_account ON sign_ins (account_id);
  CREATE INDEX sign_ins_expires ON sign_ins (expires_at);
  CREATE INDEX sessions_ended ON sessions (ended_at);
  CREATE INDEX sessions_used ON sessions (used_at);
  CREATE INDEX known_account ON known (account_id);
  CREATE INDEX devices_used ON devices (used_at);
  CREATE INDEX tries_at ON tries (at);
  CREATE INDEX mail_actions_expires ON mail_actions (expires_at);
  CREATE INDEX outbox_sent ON outbox (sent_at);
  CREATE INDEX outbox_over ON outbox (coalesce(sent_at, dropped_at));
  CREATE INDEX activity_at ON activity (at);
  CREATE INDEX changes_at ON changes (at);
  CREATE INDEX browsers_account ON browsers (account_id);
  CREATE INDEX browsers_used ON browsers (used_at);
  CREATE INDEX passes_expires ON passes (expires_at);
  CREATE INDEX trips_expires ON trips (expires_at);
  CREATE INDEX challenges_expires ON challenges (expires_at);
  CREATE INDEX accounts_delete ON accounts (delete_at) WHERE delete_at IS NOT NULL;
  CREATE INDEX accounts_created ON accounts (created_at);
  CREATE INDEX accounts_operators ON accounts (operator_since) WHERE operator_since IS NOT NULL;
  CREATE INDEX accounts_waiting ON accounts (id) WHERE closed_at IS NOT NULL AND delete_at IS NULL AND deleted_at IS NULL;
  -- The operator's search: SQLite lowers ASCII letters only, so the name is kept lowered too.
  ALTER TABLE accounts ADD COLUMN name_lower TEXT;
  `,
  `
  -- When another server last named a session as used. Small rows of their own: thousands are written every 15 seconds.
  CREATE TABLE seen (session_id TEXT PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE, at INTEGER NOT NULL) STRICT, WITHOUT ROWID;
  `,
];

/** A name or a search for one, so that capital letters don't matter in any alphabet. */
export const lowered = (text: string) => text.normalize("NFC").toLowerCase();

/** What a step needs done in code, once, after its statements. */
const after: Record<number, (db: Handle) => void> = {
  10: (db) => {
    for (const a of db.all<{ id: string; name: string }>("SELECT id, name FROM accounts WHERE name IS NOT NULL"))
      db.run("UPDATE accounts SET name_lower = ? WHERE id = ?", lowered(a.name), a.id);
  },
};

type Handle = {
  run: (sql: string, ...values: (string | number)[]) => number;
  all: <T>(sql: string) => T[];
  exec: (sql: string) => void;
  now: () => number;
};

/** Brings the file up to this code, inside the caller's transaction. Steps of a newer version are left alone. */
export function migrate(db: Handle): void {
  db.exec("CREATE TABLE IF NOT EXISTS migrations (number INTEGER PRIMARY KEY, sha256 TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT");
  const applied = new Map(db.all<{ number: number; sha256: string }>("SELECT number, sha256 FROM migrations").map((m) => [m.number, m.sha256]));
  steps.forEach((sql, i) => {
    const number = i + 1, sha256 = createHash("sha256").update(sql).digest("hex");
    const before = applied.get(number);
    if (before === sha256) return;
    if (before !== undefined) throw new Error(`Database migration ${number} differs from this code's: a released step was changed.`);
    db.exec(sql);
    after[number]?.(db);
    db.run("INSERT INTO migrations (number, sha256, applied_at) VALUES (?, ?, ?)", number, sha256, db.now());
  });
}
