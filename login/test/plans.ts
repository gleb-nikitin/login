// Run before the tests (check.ts): each statement the login's own code runs is looked at with EXPLAIN QUERY PLAN, and one
// that reads a whole table that grows with the users fails the run. Those allowed to are named below, with why.
import { Database } from "bun:sqlite";
import { afterAll } from "bun:test";
import { join, sep } from "node:path";

const large = new Set(["accounts", "passwords", "sign_ins", "sessions", "mail_actions", "outbox", "tries", "devices", "known", "app_users",
  "activity", "changes", "browsers", "trips", "passes", "challenges", "ties", "passkeys", "authenticators", "rows", "seen"]);

/** A statement that begins so may read a whole table: nobody's request waits for it, or it is rare by nature. */
const allowed = [
  // `restore`, with nobody served.
  "UPDATE passes SET dead_at = ? WHERE dead_at IS NULL",
  "UPDATE trips SET spent_at = coalesce(",
  `UPDATE sign_ins SET ended_at = ?, "end" = 'replaced' WHERE ended_at IS NULL`,
  "UPDATE mail_actions SET void_at = ? WHERE spent_at IS NULL AND void_at IS NULL",
  `UPDATE sessions SET ended_at = ?, "end" = 'restore' WHERE ended_at IS NULL`,
  "UPDATE accounts SET operator_since = NULL, guarded_since = NULL",
  "DELETE FROM passwords",
  "DELETE FROM authenticators",
  "UPDATE accounts SET delete_at = NULL WHERE closed_at IS NOT NULL",
  "SELECT id FROM accounts WHERE closed_at IS NOT NULL",
  "DELETE FROM passkeys WHERE account_id IN (SELECT id FROM accounts WHERE confirmed_at IS NOT NULL)",
  "SELECT provider, subject, account_id account, email, vouched, added_at addedAt, revoke_enc revoke FROM ties WHERE account_id IN",
  // The operator's search for a part of a name or address.
  "SELECT id, email, name, confirmed_at confirmedAt, first_in_at firstInAt, changed_hands_at changedHandsAt, blocked_at blockedAt, closed_at closedAt, delete_at deleteAt, deleted_at deletedAt, guarded_since guardedAt, operator_since operatorAt, clean_on_proof cleanOnProof, created_at createdAt FROM accounts WHERE deleted_at IS NULL AND (",
  // All accounts, once, for a server that must read its users again.
  "SELECT id, email, name, confirmed_at confirmedAt, first_in_at firstInAt, changed_hands_at changedHandsAt, blocked_at blockedAt, closed_at closedAt, delete_at deleteAt, deleted_at deletedAt, guarded_since guardedAt, operator_since operatorAt, clean_on_proof cleanOnProof, created_at createdAt FROM accounts ORDER BY id",
  // Once: at the start of the server, or at the upgrade.
  "SELECT count(*) n FROM rows",
  "SELECT id, name FROM accounts WHERE name IS NOT NULL",
  // The log's rows past its limit are found by walking the index on their time; and what only tests read.
  "SELECT at FROM rows ORDER BY at DESC",
  "SELECT * FROM rows ORDER BY at",
];

/** Indexes of only the rows that matter: reading one whole reads few. */
const partial = /USING (COVERING )?INDEX (accounts_waiting|accounts_operators|accounts_delete|outbox_due|sign_ins_left|rows_faults)\b/;

/** A search that says it uses an index and still reads nearly the whole table: nearly every session is one that has not ended. */
const nearlyAll = /USING (COVERING )?INDEX sessions_ended \(ended_at=\?\)/;

const found: string[] = [], seen = new Set<string>();
const root = join(import.meta.dir, "..") + sep, tests = root + "test" + sep;
const query = Database.prototype.query;
Database.prototype.query = function (this: Database, sql: string) {
  if (!seen.has(sql) && /^\s*(SELECT|INSERT|UPDATE|DELETE)/i.test(sql)) {
    // The login's own statements, not a test's.
    const by = new Error().stack!.split("\n").slice(2).find((line) => line.includes(root) && !line.includes(join(root, "db", "index.ts")));
    // The second server's own file (web/store.ts) is not the login's database.
    if (by && !by.includes(tests) && !by.includes(join(root, "web", "store.ts"))) {
      seen.add(sql);
      const flat = sql.replace(/\s+/g, " ").trim();
      const names = new Map([...flat.matchAll(/(?:FROM|JOIN) (\w+)(?: (?!WHERE|ON|JOIN|GROUP|ORDER|SET|LIMIT)(\w+))?/g)].map((m) => [m[2] ?? m[1]!, m[1]!]));
      const explain = this.prepare(`EXPLAIN QUERY PLAN ${sql}`);
      const plan = explain.all(...(Array((sql.match(/\?/g) ?? []).length).fill(null) as never[])) as { detail: string }[];
      explain.finalize();
      for (const { detail } of plan) {
        const read = detail.match(/^SCAN (\w+)/)?.[1];
        const table = read && (names.get(read) ?? read);
        const whole = nearlyAll.test(detail) || (!!table && large.has(table) && !partial.test(detail));
        if (whole && !allowed.some((start) => flat.startsWith(start))) found.push(`${detail} | ${flat}`);
      }
    }
  }
  return query.call(this, sql);
} as never;

afterAll(() => {
  if (found.length) throw new Error(`Statements that read a whole table:\n${found.join("\n")}`);
});
