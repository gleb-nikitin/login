// Section K of the rules: what is counted, per address and network, and apart for a user's own devices.
import { normalEmail } from "./accounts";
import type { Db } from "./db";
import { randomToken, type Keys } from "./db/keys";
import type { Limits } from "./settings";

const minute = 60_000, quarter = 15 * minute, hour = 60 * minute, day = 24 * hour;

export type Secret = "password" | "code" | "app-only" | "second-step";
export type Limited = { limit: "R-LIM-2" | "R-LIM-3" | "R-LIM-4" | "R-LIM-5" | "R-LIM-7"; waitMs: number };
/** A try under way. It counts as wrong unless `right()` is called. */
export type Ticket = { right: () => void };
export type From = { network: string; device: string; known: boolean };
export type LimitBook = ReturnType<typeof limitBook>;

/** What counts as one network: an IPv4 address, or the first half (/64) of an IPv6 one. */
export function network(address: string): string {
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return mapped[1]!;
  if (!address.includes(":")) return address;
  const [head = "", tail] = address.split("%")[0]!.toLowerCase().split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const all = tail === undefined ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return all.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":");
}

/** A clean start or a deletion: no device of the account counts as the user's own any more. */
export const forgetDevices = (db: Db, account: string, inUse: string | null = null): void =>
  void db.run("DELETE FROM known WHERE account_id = ? AND device_id IS NOT ?", account, inUse);

export function limitBook(db: Db, keys: Keys, limits: Limits) {
  const digest = (text: string) => keys.digest("tries", text);
  type Count = { what: string; subject: string; known: boolean; max: number; window: number; limit: Limited["limit"] };

  /** How long until this count takes another, or 0. */
  function wait(c: Count): number {
    const full = db.get<{ at: number }>(
      "SELECT at FROM tries WHERE what = ? AND subject_digest = ? AND known = ? AND at > ? ORDER BY at DESC LIMIT 1 OFFSET ?",
      c.what, c.subject, +c.known, db.now() - c.window, c.max - 1);
    return full ? full.at + c.window - db.now() : 0;
  }
  const add = (c: Count, net: string) =>
    db.get<{ rowid: number }>("INSERT INTO tries (what, subject_digest, network_digest, known, at) VALUES (?, ?, ?, ?, ?) RETURNING rowid",
      c.what, c.subject, net, +c.known, db.now())!.rowid;

  /** Records in all the counts, or in none and says which is full. */
  function count(counts: Count[], net: string): Limited | number[] {
    for (const c of counts) {
      const waitMs = wait(c);
      if (waitMs > 0) return { limit: c.limit, waitMs };
    }
    return counts.map((c) => add(c, net));
  }

  return {
    of: limits,
    /** Whether no further try of this kind is taken now. Counts nothing. */
    stopped: (what: "code", address: string, from: From): boolean =>
      wait({ what, subject: digest(normalEmail(address)), known: from.known, max: limits.codesPerDay, window: day, limit: "R-LIM-2" }) > 0,
    /** Counted before the check, so that guesses made at the same time cannot all get through. */
    take(what: Secret, address: string, from: From): Limited | Ticket {
      const net = digest(network(from.network));
      const email = digest(normalEmail(address));
      // R-LIM-3: the run in a row is per network, or per device for the user's own.
      const row = digest(`${normalEmail(address)} ${from.known ? from.device : network(from.network)}`);
      return db.tx(() => {
        const counts: Count[] = [];
        if (what === "password") {
          // A run has no window: it lasts until a right password, or until its pause is over.
          const run = db.get<{ n: number; last: number }>(
            "SELECT count(*) n, max(at) last FROM tries WHERE what = 'password-row' AND subject_digest = ?", row)!;
          if (run.n >= limits.passwordRow) {
            const waitMs = run.last + limits.passwordPause - db.now();
            if (waitMs > 0) return { limit: "R-LIM-3" as const, waitMs };
            db.run("DELETE FROM tries WHERE what = 'password-row' AND subject_digest = ?", row);
          }
          if (!from.known) counts.push({ what: "password-hour", subject: email, known: false, max: limits.passwordPerHour, window: hour, limit: "R-LIM-3" });
        } else {
          const max = what === "code" ? limits.codesPerDay : what === "app-only" ? limits.appOnlyPerDay : limits.secondStepPerDay;
          counts.push({ what, subject: email, known: from.known, max, window: day, limit: what === "code" ? "R-LIM-2" : "R-LIM-7" });
        }
        if (!from.known) counts.push({ what: "wrong", subject: net, known: false, max: limits.networkWrong, window: quarter, limit: "R-LIM-5" });
        const rows = count(counts, net);
        if (!Array.isArray(rows)) return rows;
        if (what === "password") add({ what: "password-row", subject: row, known: from.known, max: 0, window: 0, limit: "R-LIM-3" }, net);
        return {
          right: () => db.tx(() => {
            for (const id of rows) db.run("DELETE FROM tries WHERE rowid = ?", id);
            if (what === "password") db.run("DELETE FROM tries WHERE what = 'password-row' AND subject_digest = ?", row);
          }),
        };
      });
    },

    /** One request for a mail to an address (R-LIM-4, R-LIM-5): counted and allowed, or refused. */
    mail(address: string, from: From): Limited | null {
      const net = digest(network(from.network));
      const email = digest(normalEmail(address));
      const to: Count = { what: "mail", subject: email, known: from.known, max: limits.mailsPerDay, window: day, limit: "R-LIM-4" };
      return db.tx(() => {
        const soon = wait({ ...to, max: limits.mailsPerQuarter, window: quarter });
        if (soon > 0) return { limit: "R-LIM-4" as const, waitMs: soon };
        const counts = [to];
        if (!from.known) counts.push({ what: "mail-network", subject: net, known: false, max: limits.networkMails, window: quarter, limit: "R-LIM-5" });
        const rows = count(counts, net);
        return Array.isArray(rows) ? null : rows;
      });
    },

    /** One new account from a network (R-LIM-5). */
    newAccount(from: From): Limited | null {
      if (from.known) return null;
      const net = digest(network(from.network));
      return db.tx(() => {
        const rows = count([{ what: "account", subject: net, known: false, max: limits.networkAccounts, window: quarter, limit: "R-LIM-5" }], net);
        return Array.isArray(rows) ? null : rows;
      });
    },

    /** The device behind a token, or a new one with the token to keep. */
    device(token: string | undefined): { id: string; token?: string } {
      return db.tx(() => {
        const found = token ? db.get<{ id: string }>("SELECT id FROM devices WHERE token_digest = ?", keys.digest("device", token)) : undefined;
        if (found) {
          db.run("UPDATE devices SET used_at = ? WHERE id = ?", db.now(), found.id);
          return { id: found.id };
        }
        const id = db.newId("dev"), fresh = randomToken();
        db.run("INSERT INTO devices (id, token_digest, created_at, used_at) VALUES (?, ?, ?, ?)", id, keys.digest("device", fresh), db.now(), db.now());
        return { id, token: fresh };
      });
    },
    isKnown: (device: string, account: string) => !!db.get("SELECT 1 FROM known WHERE device_id = ? AND account_id = ?", device, account),
    /** After a sign-in. Inside the caller's transaction. */
    markKnown(device: string, account: string): void {
      db.run("INSERT OR IGNORE INTO known (device_id, account_id, since) VALUES (?, ?, ?)", device, account, db.now());
    },
    /** Every known device of the account but the one in use (R-ACC-4, R-SES-3). Inside the caller's transaction. */
    forget: (account: string, inUse: string | null): void => forgetDevices(db, account, inUse),

    /** Counts older than the longest window, and devices unused for a year. */
    prune(): void {
      db.run("DELETE FROM tries WHERE at <= ? AND what <> 'password-row'", db.now() - day);
      db.run("DELETE FROM tries WHERE at <= ?", db.now() - 30 * day);
      db.run("DELETE FROM devices WHERE used_at <= ?", db.now() - 365 * day);
    },
  };
}
