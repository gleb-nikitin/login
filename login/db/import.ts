// `import`: the users of an older login, one line each, all of them or none; whoever is signed in stays signed in (R-IMP-1).
import * as accounts from "../accounts";
import * as activity from "../activity";
import * as changes from "../changes";
import * as passwords from "../passwords";
import { removeSessions, type Kind, type Sessions } from "../sessions";
import type { App, Limits } from "../settings";
import type { Db } from "./index";

/** One line of the file: an account, or of a deleted one the id alone. Times are milliseconds since 1970. */
export type Line =
  | { id: string; deleted: true }
  | {
    id: string;
    /** Left out, or "", where the account has none. */
    email?: string;
    confirmed?: boolean;
    name?: string;
    /** `$argon2id$v=19$m=65536,t=3,p=1$…`, or left out. */
    password?: string;
    blocked?: boolean;
    /** Where the sign-up came from; `made` is its day. */
    source?: accounts.Source & { made?: number; app?: string; way?: string };
    /** The sessions that still run. `app` is a name in the settings. */
    sessions?: { id: string; app: string; signed_in: number; used?: number; way?: string; label?: string }[];
  };
type Kept = Exclude<Line, { deleted: true }>;

/** One per session taken over: the older id, the new one and its first refresh token. */
export type Answer = { old: string; session: string; refresh: string };
export type Imported = { accounts: number; deleted: number; kept: string[]; sessions: Answer[] };

/** Another cost would take another time at sign-in, and so show that the account exists (R-IN-3). */
const hashForm = /^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/;
const isObject = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);
const isTime = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;

/** What is wrong with a line by itself, or null. */
function fault(line: unknown, apps: Set<string>): string | null {
  const a = line as Kept & { deleted?: unknown };
  if (typeof a !== "object" || a === null) return "not a JSON object";
  if (typeof a.id !== "string" || !/^[^\s,]+$/.test(a.id)) return "no id, or one with spaces or commas";
  if ("deleted" in a) return a.deleted === true && Object.keys(a).length === 2 ? null : "of a deleted account only the id and \"deleted\": true";
  for (const field of ["email", "name", "password"] as const)
    if (a[field] !== undefined && typeof a[field] !== "string") return `${field} is not text`;
  if (a.name !== undefined && [...a.name].length > 64) return "a name over 64 characters";
  for (const field of ["confirmed", "blocked"] as const)
    if (a[field] !== undefined && typeof a[field] !== "boolean") return `${field} is not true or false`;
  if (a.source !== undefined) {
    if (!isObject(a.source)) return "source is not an object";
    for (const [field, value] of Object.entries(a.source))
      if (field !== "made" && typeof value !== "string") return `source.${field} is not text`;
  }
  if (a.sessions !== undefined && !Array.isArray(a.sessions)) return "sessions is not a list";
  if (a.password !== undefined && !hashForm.test(a.password)) return "a password of another kind; leave it out, its user comes in by mailed code";
  if (a.source?.made !== undefined && !isTime(a.source.made)) return "source.made is not a time in milliseconds";
  for (const s of a.sessions ?? []) {
    if (!isObject(s)) return "a session is not an object";
    for (const field of ["way", "label"] as const)
      if (s[field] !== undefined && typeof s[field] !== "string") return `a session's ${field} is not text`;
    if (typeof s.id !== "string" || !s.id || !isTime(s.signed_in) || (s.used !== undefined && !isTime(s.used))) return "a session needs id and signed_in";
    if (!apps.has(s.app)) return `a session of the app ${s.app}, which the settings do not name`;
  }
  return null;
}

class Refused extends Error {
  constructor(bad: string[]) {
    super(`Nothing was imported.\n${bad.join("\n")}`);
  }
}

/** All lines or none. An account nobody has signed in to or changed here is replaced; any other stays and is named. */
export function importUsers(db: Db, sessions: Sessions, limits: Limits, apps: App[], text: string): Imported {
  const appKind = new Map<string, Kind>(apps.map((a) => [a.name, a.kind === "host" || a.kind === "web" ? a.kind : "installed"]));
  const names = new Set(appKind.keys()), bad: string[] = [], ids = new Set<string>();
  const lines: { number: number; line: Line }[] = [];
  text.split("\n").forEach((raw, i) => {
    if (!raw.trim()) return;
    let line: unknown;
    try {
      line = JSON.parse(raw);
    } catch {
      line = null;
    }
    const wrong = fault(line, names) ?? (ids.has((line as Line).id) ? "its id is in the file twice" : null);
    if (wrong) return void bad.push(`Line ${i + 1}: ${wrong}.`);
    ids.add((line as Line).id);
    lines.push({ number: i + 1, line: line as Line });
  });

  return db.tx(() => {
    const done: Imported = { accounts: 0, deleted: 0, kept: [], sessions: [] };
    const take = lines.filter(({ line }) => {
      const has = accounts.get(db, line.id);
      // Deleted already, and the line says so too: nothing to do.
      if (has?.deletedAt && "deleted" in line) return false;
      if (!has || accounts.untouched(db, line.id)) return true;
      done.kept.push(line.id);
      return false;
    });
    // Every address that may move is let go first: two accounts may have swapped theirs since the last run.
    for (const { line } of take) accounts.letAddressGo(db, line.id);
    for (const { number, line } of take) {
      removeSessions(db, line.id);
      if ("deleted" in line) {
        accounts.erase(db, line.id);
        activity.write(db, { account: line.id, kind: "imported", by: "system" });
        done.deleted++;
        continue;
      }
      const owner = line.email ? accounts.byEmail(db, line.email) : undefined;
      if (owner) {
        bad.push(`Line ${number}: its address would be that of two accounts, ${owner.id} too.`);
        continue;
      }
      if (line.email && accounts.taken(db, line.email, line.id)) {
        bad.push(`Line ${number}: its address is held for an account that may still take it back.`);
        continue;
      }
      const running = line.sessions ?? [];
      accounts.take(db, line, !!line.password || running.length > 0);
      if (line.password) passwords.set(db, line.id, line.password, null);
      else passwords.remove(db, line.id);
      for (const s of line.blocked ? [] : running) {
        const used = s.used ?? s.signed_in;
        if (used <= db.now() - limits.sessionIdle || s.signed_in <= db.now() - limits.sessionLife) continue;
        const started = sessions.start({
          account: line.id, app: s.app, kind: appKind.get(s.app)!, label: s.label ?? "", way: s.way ?? "imported", version: 1,
          earlier: { signedIn: s.signed_in, used },
        });
        done.sessions.push({ old: s.id, session: started.id, refresh: started.refresh! });
      }
      activity.write(db, { account: line.id, kind: "imported", by: "system" });
      accounts.imported(db, line.id);
      changes.add(db, { kind: "new", account: line.id, detail: changes.OLD });
      done.accounts++;
    }
    if (bad.length) throw new Refused(bad);
    return done;
  });
}
