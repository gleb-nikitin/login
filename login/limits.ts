// Section K of the rules: what is counted, per address and network, and apart for a user's own devices.
import { timingSafeEqual } from "node:crypto";
import { BlockList, isIP } from "node:net";
import { normalEmail } from "./accounts";
import type { Db } from "./db";
import { randomToken, type Keys } from "./db/keys";
import type { Limits } from "./settings";

const minute = 60_000, quarter = 15 * minute, hour = 60 * minute, day = 24 * hour;

export type Secret = "password" | "code" | "app-only" | "second-step";
export type Limited = { limit: "R-LIM-2" | "R-LIM-3" | "R-LIM-4" | "R-LIM-5" | "R-LIM-7" | "R-LIM-10"; waitMs: number };
/** A try under way. It counts as wrong unless `right()` is called, or `back()` where nothing was checked. */
export type Ticket = { right: () => void; back: () => void };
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

/** The first three quarters (/48) of an IPv6 address: a home line has 256 networks of it, a rented server more. */
const block = (address: string) => (address.includes(":") && !/^::ffff:/i.test(address) ? network(address).split(":").slice(0, 3).join(":") : null);

/** Whose budget of requests an address counts in (R-LIM-11). */
export const budgetNetworks = (address: string) => ({ own: network(address), wider: block(address) });

/** A clean start or a deletion: no device of the account counts as the user's own any more. */
export const forgetDevices = (db: Db, account: string, inUse: string | null = null): void =>
  void db.run("DELETE FROM known WHERE account_id = ? AND device_id IS NOT ?", account, inUse);

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function limitBook(db: Db, keys: Keys, limits: Limits, trustedNetworks: string[] = []) {
  const digest = (text: string) => keys.digest("tries", text);
  const markOf = (id: string, random: string) => keys.mac("device token", `${id}.${random}`).toString("base64url").slice(0, 27);
  const trusted = new BlockList();
  for (const entry of trustedNetworks) {
    const [ip = "", bits] = entry.split("/"), type = isIP(ip) === 6 ? "ipv6" : "ipv4";
    if (bits === undefined) trusted.addAddress(ip, type);
    else trusted.addSubnet(ip, Number(bits), type);
  }
  const isTrusted = (address: string) => !!isIP(address) && trusted.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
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

  /** The counts of one network: its own, and for IPv6 that of its /48 as well, at four times the number. */
  const networks = (kind: string, address: string, max: number, window: number, limit: Limited["limit"]): Count[] => {
    // A trusted network's wrong tries are kept under a name of their own: the short counts hold, and the day's stop,
    // status and warning never see them (R-LIM-10).
    const what = kind === "wrong" && isTrusted(address) ? "wrong-trusted" : kind;
    const of = (name: string, part: string, most: number): Count => ({ what: name, subject: digest(part), known: false, max: most, window, limit });
    const wider = block(address);
    return [of(what, network(address), max), ...(wider ? [of(`${what}-48`, wider, 4 * max)] : [])];
  };
  /** R-LIM-10: how long this network's new devices type no password, or 0. */
  const dayStop = (address: string): number =>
    isTrusted(address) ? 0 : Math.max(0, ...networks("wrong", address, limits.networkWrongPerDay, day, "R-LIM-10").map(wait));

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
        // Typed secrets of a device the account does not know; a mailed code and the second step go on.
        if (!from.known && (what === "password" || what === "app-only")) {
          const waitMs = dayStop(from.network);
          if (waitMs > 0) return { limit: "R-LIM-10" as const, waitMs };
        }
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
        if (!from.known) counts.push(...networks("wrong", from.network, limits.networkWrong, quarter, "R-LIM-5"));
        const rows = count(counts, net);
        if (!Array.isArray(rows)) return rows;
        const inRow = what === "password" ? add({ what: "password-row", subject: row, known: from.known, max: 0, window: 0, limit: "R-LIM-3" }, net) : null;
        const remove = (ids: number[]) => {
          for (const id of ids) db.run("DELETE FROM tries WHERE rowid = ?", id);
        };
        return {
          // This try alone: the run in a row stays as it was before it.
          back: () => db.tx(() => remove(inRow === null ? rows : [...rows, inRow])),
          right: () => db.tx(() => {
            remove(rows);
            if (what === "password") db.run("DELETE FROM tries WHERE what = 'password-row' AND subject_digest = ?", row);
          }),
        };
      });
    },

    /** One request for a mail to an address (R-LIM-4, R-LIM-5): counted and allowed, or refused. */
    mail(address: string, from: From, confirmed = true): Limited | null {
      const net = digest(network(from.network));
      const email = digest(normalEmail(address));
      const to: Count = { what: "mail", subject: email, known: from.known, max: limits.mailsPerDay, window: day, limit: "R-LIM-4" };
      return db.tx(() => {
        const soon = wait({ ...to, max: limits.mailsPerQuarter, window: quarter });
        if (soon > 0) return { limit: "R-LIM-4" as const, waitMs: soon };
        const counts = [to];
        // A device known only to an account whose address nobody confirmed is counted by its network like any other:
        // anybody makes such an account.
        if (!from.known || !confirmed) {
          if (!isTrusted(from.network)) {
            const waitMs = Math.max(0, ...networks("mail-network", from.network, limits.networkMailsPerDay, day, "R-LIM-5").map(wait));
            if (waitMs > 0) return { limit: "R-LIM-5" as const, waitMs };
          }
          counts.push(...networks("mail-network", from.network, limits.networkMails, quarter, "R-LIM-5"));
        }
        const rows = count(counts, net);
        return Array.isArray(rows) ? null : rows;
      });
    },

    /** One new account from a network (R-LIM-5). */
    newAccount(from: From): Limited | null {
      if (from.known) return null;
      const net = digest(network(from.network));
      return db.tx(() => {
        const rows = count(networks("account", from.network, limits.networkAccounts, quarter, "R-LIM-5"), net);
        return Array.isArray(rows) ? null : rows;
      });
    },

    /**
     * The device behind a token, or a new one with the token to keep. Nothing is written for a new one: the token
     * carries the device's id and a mark of ours, and its row is made at the first sign-in (R-SEC-2).
     */
    device(token: string | undefined): { id: string; token?: string } {
      const [version, id = "", random = "", mark = "", more] = token?.split(".") ?? [];
      const ours = version === "d1" && more === undefined && !!mark && same(mark, markOf(id, random));
      const found = ours || !token || version === "d1" ? undefined
        : db.get<{ id: string; used_at: number }>("SELECT id, used_at FROM devices WHERE token_digest = ?", keys.digest("device", token));
      const known = ours ? db.get<{ id: string; used_at: number }>("SELECT id, used_at FROM devices WHERE id = ?", id) : found;
      // Written once a day at most: the year after which an unused device is dropped needs no more.
      if (known && db.now() - known.used_at >= day) db.run("UPDATE devices SET used_at = ? WHERE id = ?", db.now(), known.id);
      if (ours) return { id };
      if (found) return { id: found.id };
      const fresh = db.newId("dev"), part = randomToken();
      return { id: fresh, token: `d1.${fresh}.${part}.${markOf(fresh, part)}` };
    },
    isKnown: (device: string, account: string) => !!db.get("SELECT 1 FROM known WHERE device_id = ? AND account_id = ?", device, account),
    /** After a sign-in. Inside the caller's transaction. */
    markKnown(device: string, account: string): void {
      // `known` refers to the device's row, which a device gets here. A token of ours is checked without its digest.
      db.run("INSERT OR IGNORE INTO devices (id, token_digest, created_at, used_at) VALUES (?, ?, ?, ?)",
        device, keys.digest("device-row", device), db.now(), db.now());
      db.run("INSERT OR IGNORE INTO known (device_id, account_id, since) VALUES (?, ?, ?)", device, account, db.now());
    },
    /** Every known device of the account but the one in use (R-ACC-4, R-SES-3). Inside the caller's transaction. */
    forget: (account: string, inUse: string | null): void => forgetDevices(db, account, inUse),

    /** How many networks R-LIM-10 stops now. */
    stopped24: (): number =>
      db.get<{ n: number }>(
        `SELECT count(*) n FROM (SELECT 1 FROM tries WHERE what IN ('wrong', 'wrong-48') AND at > ? GROUP BY what, subject_digest
          HAVING count(*) >= CASE what WHEN 'wrong' THEN ? ELSE ? END)`,
        db.now() - day, limits.networkWrongPerDay, 4 * limits.networkWrongPerDay)!.n,
    /** `command.ts lift`: the day's counts of one network start from nothing. Returns how many tries went. */
    lift(address: string): number {
      const wider = block(address);
      const rows = [["wrong", network(address)], ["wrong-trusted", network(address)], ["mail-network", network(address)],
        ...(wider ? [["wrong-48", wider], ["wrong-trusted-48", wider], ["mail-network-48", wider]] : [])];
      return db.tx(() => rows.reduce((n, [what, part]) => n + db.run("DELETE FROM tries WHERE what = ? AND subject_digest = ?", what!, digest(part!)), 0));
    },

    /** Counts older than the longest window, and devices unused for a year. */
    prune(limit: number): number {
      return Math.max(
        db.trim("tries", "at <= ? AND what <> 'password-row'", limit, db.now() - day),
        db.trim("tries", "at <= ?", limit, db.now() - 30 * day),
        db.trim("devices", "used_at <= ?", limit, db.now() - 365 * day));
    },
  };
}
