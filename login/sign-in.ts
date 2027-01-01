// The one door (R-IN-1): every way in goes through here, and only this file starts a session.
import * as accounts from "./accounts";
import * as activity from "./activity";
import * as authenticator from "./authenticator";
import type { Core, Caller } from "./core";
import type { Db } from "./db";
import { randomToken } from "./db/keys";
import { canReceive, hints, sayShape, warnings } from "./hints";
import * as passkeys from "./passkeys";
import { budgetNetworks } from "./limits";
import * as passwords from "./passwords";
import { limited, no, refusal, sentences, type Answer } from "./say";
import { voidOfSession, type Purpose } from "./mail-actions";
import type { Kind, Proof, Session, Tokens } from "./sessions";
import { stopRecovery } from "./operator";
import { offered, title, type Name as Provider } from "./providers";
import { changeAddress, told as wayTold } from "./ways-in";

/** A sign-in not finished in this time is over. */
const life = 30 * 60_000;

/** Rows long over go. Inside the caller's transaction. */
export const prune = (db: Db, limit: number): number => Math.max(
  db.trim("sign_ins", "expires_at <= ?", limit, db.now() - 30 * 24 * 60 * 60_000),
  // Whoever opened the passkey sheet and walked away left a row of nobody's.
  db.trim("sign_ins", "way = 'passkey' AND account_id IS NULL AND expires_at <= ?", limit, db.now()));

/** What a backup's copy leaves out: a restore ends it anyway. */
export const leftOutOfBackups = ["DELETE FROM sign_ins"];

/** Every sign-in under way is over. Inside the caller's transaction. */
export const endAll = (db: Db): void => void db.run(`UPDATE sign_ins SET ended_at = ?, "end" = 'replaced' WHERE ended_at IS NULL`, db.now());

/** What was under way for this account is over: its address or its ways in changed. Inside the caller's transaction. */
export const endFor = (db: Db, account: string): void =>
  void db.run(`UPDATE sign_ins SET ended_at = ?, "end" = 'replaced' WHERE account_id = ? AND ended_at IS NULL`, db.now(), account);

/** A deleted account keeps nothing of its sign-ins: they hold its address and where it came from (R-ACC-6). */
export const removeFor = (db: Db, account: string): void => void db.run("DELETE FROM sign_ins WHERE account_id = ?", account);

/** What a way has proved and what has been answered so far. */
type Given = {
  password?: boolean; common?: boolean; mail?: boolean;
  /** A code of the authenticator app. */
  app?: boolean;
  /** A passkey: since when the account has had it. */
  passkey?: number;
  /** "It was me": an earlier way in is asked for too (R-NEW-3). */
  earlier?: boolean;
  /** A clean start: a new password may be set. */
  clean?: boolean;
  newPassword?: boolean;
  offer?: string;
  said?: string;
  /** The provider's side of this sign-in (outside.ts). */
  out?: Outside;
  /** Whom the provider named. `known`: tied to the account before this sign-in. */
  tie?: { provider: Provider; subject: string; email?: string; vouched: boolean; revoke?: string; known: boolean };
  /** The "email" step of a new account was answered (R-NEW-4). */
  emailAsked?: boolean;
  name?: string;
  /** What asked for the mail, as its link's page names it (R-MAIL-2). */
  from?: { name: string; system: string };
  /** The app has asked /api/sign-in/check: it hears of a tap on the link's page. */
  polls?: boolean;
  /** A tap on that page proved the mail, and the app has not gone on yet. */
  tapped?: boolean;
  /** The app was told what the tap led to: asked once more, it lost that answer and starts again. */
  told?: boolean;
};
export type Outside = { provider: Provider; native: boolean; code?: string; theirs?: string };
export type Intent = "sign-in" | "sign-up" | "reset" | "prove" | "connect";
export type Row = {
  id: string; secret_digest: string; app: string; intent: Intent; session_id: string | null; device_id: string;
  account_id: string | null; email_enc: string | null; way: string; ask: string | null; given: string;
  utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; utm_term: string | null; utm_content: string | null;
  referrer: string | null; expires_at: number; ended_at: number | null;
};
/** A row and the secret its app holds. */
export type Under = { row: Row; secret: string; given: Given; /** What the project's hook said of a new account, asked before the transaction. */ may?: boolean };

export type Start = { intent: Intent; way: string; email?: string; account?: string; session?: string; source?: accounts.Source };

const kindOf = (c: Caller): Kind => (c.cookie ? "host" : c.app.kind === "host" || c.app.kind === "web" ? "web" : "installed");
const from = (core: Core, caller: Caller, account: string | undefined) =>
  ({ network: caller.network, device: caller.device, known: !!account && core.limits.isKnown(caller.device, account) });
/** Whose password work this is: the account's where there is one, else the typed address's. */
const asker = (caller: Caller, of: string): passwords.Asker => ({ account: of, networks: budgetNetworks(caller.network) });
/** Addresses are accepted up to 254 bytes (R-IN-4). */
const tooLong = (email: string) => Buffer.byteLength(email.trim()) > 254;
export const signUpOpen = async (core: Core, email: string): Promise<boolean> =>
  core.settings.signUp && (core.hooks.maySignUp ? await core.hooks.maySignUp(accounts.normalEmail(email)) : true);

/** The website before is kept as its host name, and the company's own names as none (R-SRC-1). */
function cleanSource(core: Core, source: accounts.Source = {}): accounts.Source {
  const { referrer, ...tags } = source;
  const host = referrer ? URL.parse(referrer.includes("://") ? referrer : `https://${referrer}`)?.hostname : undefined;
  const own = host && [core.settings.domain, ...core.settings.moreDomains].some((d) => host === d || host.endsWith(`.${d}`));
  return host && !own ? { ...tags, referrer: host } : tags;
}

// --- what asked --------------------------------------------------------------

/** The kinds of app installed on a device, by what a person calls the device. Only their sign-ins end by a tap (R-MAIL-2). */
const SYSTEMS: Record<string, string> = { ios: "iPhone", android: "Android", macos: "Mac", windows: "Windows", linux: "Linux" };
/** "Login Preview on iPhone", from the settings. Nothing for a web page: its link elsewhere shows the code. */
function asking(caller: Caller): { name: string; system: string } | undefined {
  const own = SYSTEMS[caller.app.kind];
  if (!own) return undefined;
  const system = caller.app.kind === "ios" && /iPad/.test(caller.label) ? "iPad" : own;
  return { name: `${caller.app.title ?? caller.app.name} on ${system}`, system };
}
/** What the login page's button opens: a phone app is "iPhone" to its user ("Open iPhone"), any other goes by its title. */
export const openName = (app: Caller["app"], label = "") =>
  app.kind === "ios" ? (/iPad/.test(label) ? "iPad" : SYSTEMS.ios!) : app.title ?? app.name;

// --- the row -----------------------------------------------------------------

export function begin(core: Core, caller: Caller, s: Start): Under {
  const { db, keys } = core;
  const id = db.newId("sin"), secret = `${id}.${randomToken()}`, source = cleanSource(core, s.source);
  const given: Given = { from: asking(caller) };
  db.run(`INSERT INTO sign_ins (id, secret_digest, app, version, intent, session_id, device_id, network_digest, account_id, email_enc,
            way, given, utm_source, utm_medium, utm_campaign, utm_term, utm_content, referrer, created_at, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, keys.digest("sign-in", secret), caller.app.name, caller.version, s.intent, s.session ?? null, caller.device,
    keys.digest("network", caller.network), s.account ?? null, s.email === undefined ? null : keys.seal("sign-in", s.email), s.way,
    JSON.stringify(given),
    source.utm_source ?? null, source.utm_medium ?? null, source.utm_campaign ?? null, source.utm_term ?? null, source.utm_content ?? null,
    source.referrer ?? null, db.now(), db.now() + life);
  return { row: db.get<Row>("SELECT * FROM sign_ins WHERE id = ?", id)!, secret, given };
}

/** The sign-in under way behind a secret, from the app that began it. */
export function find(core: Core, caller: Caller, secret: string): Under | null {
  const row = core.db.get<Row>("SELECT * FROM sign_ins WHERE id = ? AND ended_at IS NULL AND expires_at > ?", secret.split(".")[0]!, core.db.now());
  if (!row || row.app !== caller.app.name || row.secret_digest !== core.keys.digest("sign-in", secret)) return null;
  return { row, secret, given: JSON.parse(row.given) as Given };
}

export const emailOf = (core: Core, row: Row): string | undefined => {
  if (row.account_id) return accounts.get(core.db, row.account_id)?.email ?? undefined;
  return row.email_enc ? core.keys.open("sign-in", row.email_enc) ?? undefined : undefined;
};
const sourceOf = (r: Row): accounts.Source => Object.fromEntries(
  (["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "referrer"] as const).flatMap((k) => (r[k] ? [[k, r[k]]] : [])));

export const keep = (core: Core, u: Under, ask: string | null) =>
  core.db.run("UPDATE sign_ins SET given = ?, account_id = ?, ask = ? WHERE id = ?", JSON.stringify(u.given), u.row.account_id, ask, u.row.id);
export const finish = (core: Core, u: Under, end: "done" | "refused") =>
  core.db.run(`UPDATE sign_ins SET ended_at = ?, "end" = ?, given = ?, account_id = ? WHERE id = ?`,
    core.db.now(), end, JSON.stringify(u.given), u.row.account_id, u.row.id);
const refused = (core: Core, u: Under, answer: Answer): Answer => (finish(core, u, "refused"), answer);

/** The next step. An app too old to have it starts nothing (R-APP-8). */
function ask(core: Core, caller: Caller, u: Under, step: string, more: { why?: string; email?: string } = {}): Answer {
  if (caller.version < 1) return refused(core, u, refusal("update_app"));
  u.row.ask = step;
  keep(core, u, step);
  return { ask: step, signIn: u.secret, ...more };
}

// --- the table of spec §3.1 --------------------------------------------------

/** What happens next for this sign-in, in the one order (R-IN-1). Inside the caller's transaction. */
export function proceed(core: Core, caller: Caller, u: Under): Answer {
  const { db } = core, { row } = u;
  // Another answer of the same provider account may have finished while this one waited: it opens that account (R-IN-5).
  // Whose sign-in this is changes with it: what was proved for the address before does not count for that account (setEmail).
  const mine = u.given.tie && !row.account_id ? accounts.tieOf(db, u.given.tie.provider, u.given.tie.subject) : undefined;
  if (mine) {
    setEmail(core, u, null, mine.account);
    u.given.tie!.known = true;
  }
  const given = u.given, tie = given.tie, typed = emailOf(core, row) ?? "";
  // An address opens an account only where this sign-in proved the mailbox: a mailed code, or the provider's own (R-IN-5).
  const proved = !!given.mail || vouchedFor(tie, typed);
  let account = row.account_id ? accounts.get(db, row.account_id) : !tie || proved ? accounts.byEmail(db, typed) : null;

  // 1. No account yet: only the mailbox or a provider gets this far.
  if (!account) {
    if (!given.mail && !tie) return refused(core, u, refusal("refused"));
    // An address that has an account, not vouched for: one code to it, and typing it ties the provider (R-IN-5, R-NEW-4).
    if (tie && typed && !proved && accounts.byEmail(db, typed)) {
      const slow = mayMail(core, caller, typed);
      if (slow) return slow;
      sendCode(core, caller, u, typed, "tie");
      return ask(core, caller, u, "code", { why: "provider", email: typed });
    }
    if (!core.settings.signUp || u.may === false) return refused(core, u, refusal("closed_signup"));
    // A new account through a provider asks for an email first, as a second way in (R-NEW-4).
    if (tie && !given.emailAsked && !given.mail) return ask(core, caller, u, "email", typed ? { email: typed } : {});
    if (!tie && row.intent !== "sign-up") return ask(core, caller, u, "create");
    const made = makeAccount(core, caller, u, given.name);
    if (typeof made !== "string") return made;
    account = accounts.get(db, made)!;
    if (account.email && account.confirmedAt === null) given.offer = "confirm_email";
  }
  row.account_id = account.id;

  // 2. A closed account whose day has come is as good as deleted; the chore erases it (R-ACC-6).
  if (account.blockedAt || account.deletedAt) return refused(core, u, refusal("blocked"));
  // A code mailed to the current address, typed, stops an operator's move away from it (R-BACK-4).
  if (given.mail && account.email && accounts.normalEmail(typed) === accounts.normalEmail(account.email)) stopRecovery(db, account.id);
  if (account.deleteAt !== null && account.deleteAt <= db.now()) return refused(core, u, refusal("deleted"));

  // 3. An address nobody confirmed, and the mailbox is proved now, on a device not signed in to the account (R-NEW-3).
  if (account.confirmedAt === null && (given.mail || vouchedFor(tie, account.email))) {
    if (given.earlier) {
      if (!given.password && !given.passkey && !tie?.known) return ask(core, caller, u, "earlier_way");
    } else if (account.cleanOnProof) {
      accounts.startClean(db, account.id, "system");
      given.clean = true;
      if (tie) tie.known = false;
    } else if (!core.sessions.onDevice(account.id, row.device_id)) {
      if (account.firstInAt !== null) return ask(core, caller, u, "whose");
      given.offer = "new_password";
      given.said = sentences.existed;
    }
    accounts.confirm(db, account.id);
    account = accounts.get(db, account.id)!;
  }

  // 4. The second step, for whoever turned it on (R-IN-2). A mailed code always gets in without it. Proving it is you in a
  // guarded account asks for the app's code on top of any other proof (R-SEC-6).
  const app = authenticator.of(db, account.id);
  const stronger = row.intent === "prove" && account.guardedAt !== null && !!(given.password || tie || given.mail);
  if (app && ((app.secondStep && (given.password || tie) && !given.mail) || stronger) && !given.app && !given.passkey) return ask(core, caller, u, "second_step");

  // 5. A common password on an unknown device also needs a mailed code (R-IN-2).
  if (given.password && given.common && !given.mail && !given.passkey && !app?.secondStep && account.confirmedAt !== null && !core.limits.isKnown(row.device_id, account.id)) {
    const slow = mayMail(core, caller, account.email!);
    if (slow) return slow;
    sendCode(core, caller, u, account.email!, "sign-in", "common");
    return ask(core, caller, u, "code", { why: "common_password" });
  }

  // 6, 7. Closed: "Keep my account?", or, where a restore left no day for its deletion, an operator (R-RST-2).
  if (account.closedAt !== null) return account.deleteAt === null ? refused(core, u, refusal("unsettled")) : ask(core, caller, u, "keep");

  // 8.
  if ((row.intent === "reset" || given.clean) && !given.newPassword) return ask(core, caller, u, "new_password");

  // 9. Done.
  const first = account.firstInAt === null;
  const proof: Proof = {
    ...(given.password ? { password: true } : {}), ...(given.mail ? { mail: true } : {}), ...(tie ? { provider: true } : {}), ...(given.app && app ? { app: app.addedAt } : {}), ...(given.passkey ? { passkey: given.passkey } : {}),
  };
  if (tie && !tie.known) {
    if (accounts.addTie(db, { ...tie, account: account.id }) && !first) wayTold(core, caller, account, "provider-added", `${title[tie.provider]} was connected`);
  } else if (tie?.revoke) accounts.keepRevoke(db, tie.provider, tie.subject, tie.revoke);
  if (row.intent === "prove") {
    core.sessions.proved(row.session_id!, account.id, proof);
    finish(core, u, "done");
    return { done: { proved: row.session_id! } };
  }
  // The confirmation mail goes by itself (R-NEW-1), counted like any mail (R-LIM-5, R-LIM-6). Where none may go now, the
  // account stands and the answer says so. Asked before the device counts as the account's own.
  let confirm = given.offer === "confirm_email";
  if (confirm && mayMail(core, caller, account.email!)) {
    confirm = false;
    given.offer = undefined;
    // No mail is promised to an address that has no mailbox.
    if (canReceive(account.email!)) given.said = sentences.confirm_later;
  }
  const newDevice = !core.limits.isKnown(row.device_id, account.id);
  const made = core.sessions.start({
    account: account.id, app: caller.app.name, kind: kindOf(caller), device: row.device_id, label: caller.label, way: row.way,
    version: caller.version, proof,
  });
  if (app?.secondStep && given.mail && !given.app) given.offer ??= "second_step_off";
  core.limits.markKnown(row.device_id, account.id);
  accounts.signedIn(db, account.id);
  activity.write(db, { account: account.id, kind: "signed-in", by: "user", session: made.id });
  if (newDevice && !first) notice(core, caller, account, { letter: "new-device", data: { label: caller.label } });
  finish(core, u, "done");
  if (confirm) sendConfirm(core, caller, account.id, account.email!, made.id);
  return { done: { session: sessionAnswer(account, made.id, row.way, made, given) } };
}

/** The provider answers for this address. */
export const vouchedFor = (tie: Given["tie"], email: string | null | undefined): boolean =>
  !!tie?.vouched && !!tie.email && !!email && accounts.normalEmail(tie.email) === accounts.normalEmail(email);

function makeAccount(core: Core, caller: Caller, u: Under, name?: string): string | Answer {
  const slow = core.limits.newAccount(from(core, caller, undefined));
  if (slow) return limited(slow);
  const email = emailOf(core, u.row) ?? null;
  const confirmed = !!u.given.mail || vouchedFor(u.given.tie, email);
  const id = accounts.create(core.db, { email, app: caller.app.name, way: u.row.way, name, confirmed, source: sourceOf(u.row) });
  if (!id) return refusal("taken", "email");
  u.row.account_id = id;
  return id;
}

/** The answer that carries a session, the same for every way in and for a refresh. */
export function sessionAnswer(
  account: accounts.Account, id: string, way: string, held: Partial<Tokens> & { cookie?: string }, extra: { offer?: string; said?: string } = {},
) {
  const confirmed = account.confirmedAt !== null;
  return {
    user: account.id, session: id, ...(account.name ? { name: account.name } : {}),
    ...(account.email ? (confirmed ? { email: account.email } : { email_unconfirmed: account.email }) : {}),
    way, ...(held.cookie ? { cookie: held.cookie } : { access: held.access, accessUntil: held.until, refresh: held.refresh }),
    ...(extra.offer ? { offer: extra.offer } : {}), ...(extra.said ? { said: extra.said } : {}),
  };
}

/** A pass becomes a session of its own (R-WEB-2): the sign-in it came from, in one more web app. Inside the caller's transaction. */
export function fromPass(core: Core, caller: Caller, source: Session, browser: string | undefined): { session: string; answer: Answer } {
  const account = accounts.get(core.db, source.account)!;
  const made = core.sessions.start({
    account: account.id, app: caller.app.name, kind: kindOf(caller), device: caller.device, browser, label: caller.label, way: source.way,
    version: caller.version, unproved: true,
  });
  // The day of the real sign-in stays (R-SES-2).
  core.sessions.carry(made.id, source.signedInAt);
  activity.write(core.db, { account: account.id, kind: "signed-in", by: "user", session: made.id });
  return { session: made.id, answer: { done: { session: sessionAnswer(account, made.id, source.way, made) } } };
}

// --- mail --------------------------------------------------------------------

/** One mailed code and link for a sign-in under way. The same work for a known and an unknown address (R-IN-3). */
function sendCode(core: Core, caller: Caller, u: Under, email: string, purpose: Purpose, why?: "common"): void {
  const provider = u.given.tie?.provider;
  delete u.given.told;
  const made = core.mails.create({ purpose, email, app: caller.app.name, device: caller.device, signIn: u.row.id });
  core.outbox.queue({
    letter: "code", to: email, action: made.id, expiresAt: core.db.now() + core.limits.of.mailLife[purpose],
    data: { token: made.token, code: made.code, purpose, app: caller.app.name, ...(why ? { why } : {}), ...(provider ? { provider } : {}) },
  });
}

/** The answer for an address no mail can go to. */
export const noMailbox = (): Answer => no("invalid", sayShape, { field: "email" });

/** Null when a mail may go now, or what to answer. */
export function mayMail(core: Core, caller: Caller, email: string): Answer | null {
  if (!canReceive(email)) return noMailbox();
  const account = accounts.byEmail(core.db, email);
  const slow = core.limits.mail(email, from(core, caller, account?.id), account?.confirmedAt !== null);
  if (slow) return limited(slow, "email");
  const daily = core.settings.mailsADay;
  return daily !== undefined && core.outbox.today() >= daily ? no("limit", sentences.mail_full, { also: "Use another way to sign in." }) : null;
}

/**
 * A mail that tells the account's address of something done. To an address nobody confirmed it counts as a mail asked
 * for (R-LIM-4 to R-LIM-6) and is left out over those numbers, since anybody can give an account such an address. What
 * it tells of goes through either way, and it holds no code.
 */
export function notice(core: Core, caller: Caller, account: accounts.Account, mail: { letter: string; data?: Record<string, unknown> }): void {
  if (!account.email || (account.confirmedAt === null && mayMail(core, caller, account.email))) return;
  core.outbox.queue({ ...mail, to: account.email, expiresAt: core.db.now() + 24 * 60 * 60_000 });
}

export async function requestCode(
  core: Core, caller: Caller, body: { email?: string; purpose?: "sign-in" | "sign-up" | "reset"; signIn?: string; source?: accounts.Source },
): Promise<Answer> {
  let u: Under | null = null;
  let email = body.email;
  if (body.signIn) {
    u = find(core, caller, body.signIn);
    if (!u || (u.row.intent === "prove" && caller.session?.id !== u.row.session_id)) return refusal("link_over");
    email = emailOf(core, u.row);
  }
  if (!email?.trim()) return no("invalid", sentences.email_missing, { field: "email" });
  if (tooLong(email)) return no("invalid", sentences.email_long, { field: "email" });
  const slow = mayMail(core, caller, email);
  if (slow) return slow;
  const intent: Intent = u ? u.row.intent : body.purpose ?? "sign-in";
  return core.db.tx(() => {
    u ??= begin(core, caller, { intent, way: "mail", email: email!.trim(), source: body.source });
    // A mail that connects a provider says so, the second one too.
    sendCode(core, caller, u, email!.trim(), u.given.tie ? "tie" : intent === "sign-up" ? "create" : intent === "reset" ? "reset" : "sign-in");
    return ask(core, caller, u, "code");
  });
}

/** Whether typed codes are stopped for the device that asked (R-LIM-2). */
const codesStopped = (core: Core, caller: Caller, u: Under, email: string) =>
  core.limits.stopped("code", email, { ...from(core, caller, u.row.account_id ?? undefined), device: u.row.device_id,
    known: !!u.row.account_id && core.limits.isKnown(u.row.device_id, u.row.account_id) });

export async function submitCode(core: Core, caller: Caller, body: { signIn: string; code: string }): Promise<Answer> {
  const u = find(core, caller, body.signIn);
  if (!u || (u.row.intent === "prove" && caller.session?.id !== u.row.session_id)) return refusal("link_over", "code");
  const email = emailOf(core, u.row);
  if (!email) return refusal("link_over", "code");
  u.row.account_id ??= accounts.byEmail(core.db, email)?.id ?? null;
  if (!u.row.account_id) u.may = await signUpOpen(core, email);
  const taken = core.limits.take("code", email, from(core, caller, u.row.account_id ?? undefined));
  if ("limit" in taken) return taken.limit === "R-LIM-2" ? refusal("codes_stopped", "code") : limited(taken, "code");
  return core.db.tx(() => {
    // Read again: a provider's answer may have changed whose sign-in this is while this one waited.
    const now = find(core, caller, body.signIn);
    if (!now || emailOf(core, now.row) !== email) return refusal("link_over", "code");
    Object.assign(u, { row: { ...now.row, account_id: now.row.account_id ?? u.row.account_id }, given: now.given });
    // The mail was proved by a tap on its link: the code of that mail is spent, and nothing is left to compare.
    const used = u.given.tapped ? { ok: true as const } : core.mails.useCode({ signIn: u.row.id }, body.code);
    if (!used.ok) {
      if (used.none) {
        taken.right();
        return refusal("link_over", "code");
      }
      return codesStopped(core, caller, u, email) ? refusal("codes_stopped", "code") : no("wrong", sentences.wrong_code, { field: "code" });
    }
    taken.right();
    u.given.mail = true;
    delete u.given.tapped;
    return proceed(core, caller, u);
  });
}

/** The account of a sign-in under way, by its secret: its questions are counted as its own (R-LIM-11). */
export const holding = (core: Core, caller: Caller, secret: string): string | undefined => {
  const u = find(core, caller, secret);
  return u ? `sign-in ${u.row.id}` : undefined;
};

/**
 * Whether the app that asked for this mail has heard of a tap on its link elsewhere (R-MAIL-2). `back`: the user left
 * the screen, so this sign-in is given up and its mail opens nothing: a page still open on it cannot sign anybody in.
 * For installed apps alone: a web app or host is refused, so that no sign-in of a web page is ever offered to a tap.
 */
export async function check(core: Core, caller: Caller, body: { signIn: string; back?: boolean }): Promise<Answer> {
  const theirs = (u: Under | null): u is Under => !!u && (u.row.intent !== "prove" || caller.session?.id === u.row.session_id);
  if (!SYSTEMS[caller.app.kind]) return refusal("refused");
  const over = () => no("link_over", sentences.check_over);
  if (body.back) return core.db.tx(() => {
    const u = find(core, caller, body.signIn);
    if (theirs(u)) {
      finish(core, u, "refused");
      core.mails.voidSignIn(u.row.id);
    }
    return { done: {} };
  });
  const before = find(core, caller, body.signIn);
  if (!theirs(before)) return over();
  const wait: Answer = { ask: "wait", signIn: body.signIn };
  if (before.given.told) return over();
  if (!before.given.tapped) {
    // Written once: from now on the link's page may offer the tap.
    if (!before.given.polls) {
      before.given.polls = true;
      keep(core, before, before.row.ask);
    }
    return wait;
  }
  const email = emailOf(core, before.row);
  const may = email && !accounts.byEmail(core.db, email) ? await signUpOpen(core, email) : undefined;
  return core.db.tx(() => {
    const u = find(core, caller, body.signIn);
    if (!theirs(u) || !u.given.tapped) return wait;
    const address = emailOf(core, u.row);
    if (!address) return over();
    u.row.account_id ??= accounts.byEmail(core.db, address)?.id ?? null;
    u.may = may;
    // Taken once, whatever comes of it: a refusal that keeps the sign-in open is not tried again every 3 seconds.
    delete u.given.tapped;
    u.given.told = true;
    keep(core, u, u.row.ask);
    return proceed(core, caller, u);
  });
}

/** The sign-in a link's page may sign in with one tap: waiting, asking, and not a proof inside a session. */
function tappable(core: Core, action: { signIn: string | null; session: string | null }): Under | null {
  if (!action.signIn || action.session) return null;
  const row = core.db.get<Row>("SELECT * FROM sign_ins WHERE id = ? AND ended_at IS NULL AND expires_at > ?", action.signIn, core.db.now());
  const given = row && (JSON.parse(row.given) as Given);
  // A sign-in begun before this release says nothing of what asked: its link shows the code, as it did.
  return row && given!.polls && given!.from && row.intent !== "prove" ? { row, secret: "", given: given! } : null;
}

/** Whether the app's next question signs it in, with no step left to answer there. */
function endsSignedIn(core: Core, u: Under, email: string): boolean {
  const a = u.row.account_id ? accounts.get(core.db, u.row.account_id) : accounts.byEmail(core.db, email);
  return !!a && u.row.intent !== "reset" && a.confirmedAt !== null && !a.blockedAt && !a.deletedAt && a.closedAt === null && a.deleteAt === null;
}

/** A mailed link, handed in by whoever it reached (R-MAIL-2). */
export async function openLink(core: Core, caller: Caller, body: { token: string; signIn?: string; tap?: boolean }): Promise<Answer> {
  const before = core.mails.peek(body.token);
  const may = before && !accounts.byEmail(core.db, before.email) ? await signUpOpen(core, before.email) : undefined;
  return core.db.tx(() => {
    const action = core.mails.peek(body.token);
    if (!action || action.purpose === "setup" || action.purpose === "setup-operator") return refusal("link_over");
    const web = caller.app.kind === "web" || caller.app.kind === "host";
    const elsewhere = { ask: "show_code", code: action.code } as const;
    if (action.session) {
      // Confirming or changing an address was asked for inside a session, and only that session finishes it. One that a
      // server sent is finished only by that account's own proof, in whichever session, the one the server named too: a
      // mailbox owner's click alone, or in a session that a pass opened, confirms nothing.
      const s = caller.session;
      const byServer = action.purpose === "confirm" && !!action.device?.startsWith(BY_SERVER);
      const theirs = byServer ? s?.account === action.account && s.provedAt !== null : s?.id === action.session;
      if (!theirs)
        return byServer ? { ...elsewhere, email: action.email } : elsewhere;
      core.mails.useLink(body.token);
      if (action.purpose === "new-address") return changeAddress(core, caller.session!, action.email);
      accounts.confirm(core.db, action.account!);
      return { done: {} };
    }
    const own = body.signIn ? find(core, caller, body.signIn) : null;
    if (own && own.row.id === action.signIn && (own.row.intent !== "prove" || caller.session?.id === own.row.session_id)) {
      core.mails.useLink(body.token);
      own.given.mail = true;
      own.may = may;
      return proceed(core, caller, own);
    }
    const asker = tappable(core, action);
    if (body.tap) {
      if (!asker) return refusal("link_over");
      core.mails.useLink(body.token);
      const signedIn = endsSignedIn(core, asker, action.email), { system } = asker.given.from!;
      asker.given.mail = true;
      asker.given.tapped = true;
      keep(core, asker, asker.row.ask);
      // "Signed in" only where nothing is left to do in the app.
      return { done: { said: signedIn ? `You’re signed in on ${system}. You can go back to the app.` : `Done. Go back to the app on ${system} to finish signing in.` } };
    }
    if (asker) {
      const { from } = asker.given;
      return { ...elsewhere, tap: { from: from!.name, system: from!.system, minutes: Math.max(0, Math.floor((core.db.now() - action.sentAt) / 60_000)) } };
    }
    const row = action.signIn ? core.db.get<Row>("SELECT * FROM sign_ins WHERE id = ?", action.signIn) : undefined;
    if (row) {
      row.account_id ??= accounts.byEmail(core.db, action.email)?.id ?? null;
      if (codesStopped(core, caller, { row, secret: "", given: {} }, action.email))
        return no("codes_stopped", web ? sentences.codes_stopped_link_web : sentences.codes_stopped_link);
    }
    return elsewhere;
  });
}

// --- password ----------------------------------------------------------------

export async function password(
  core: Core, caller: Caller, body: { email?: string; password: string; signIn?: string; source?: accounts.Source },
): Promise<Answer> {
  let u: Under | null = null;
  let email = body.email;
  if (body.signIn) {
    u = find(core, caller, body.signIn);
    const proving = u?.row.intent === "prove" && caller.session?.id === u.row.session_id;
    if (!u || !(proving || u.row.ask === "earlier_way")) return refusal("link_over");
    email = emailOf(core, u.row);
  }
  if (!email?.trim()) return no("invalid", sentences.email_missing, { field: "email" });
  if (!body.password) return no("invalid", sentences.password_missing, { field: "password" });
  if (!passwords.fits(body.password)) return no("invalid", sentences.password_long, { field: "password" });
  const account = accounts.byEmail(core.db, email);
  const taken = core.limits.take("password", email, from(core, caller, account?.id));
  if ("limit" in taken) return limited(taken, "password");
  const kept = account && passwords.of(core.db, account.id);
  let right: boolean;
  try {
    right = await passwords.check(kept?.hash, body.password, asker(caller, account?.id ?? accounts.normalEmail(email)));
  } catch (error) {
    // Nothing was checked, so it is no wrong try.
    if (error instanceof passwords.Busy) taken.back();
    throw error;
  }
  if (!right) return no("wrong", sentences.wrong_password, { field: "password" });
  taken.right();
  return core.db.tx(() => {
    // Read again: the password may have changed while it was being checked (R-SEC-5).
    if (passwords.of(core.db, account!.id)?.hash !== kept!.hash) return no("wrong", sentences.wrong_password, { field: "password" });
    // One brought in by an import is never asked for a code until it is set anew here (R-IN-2).
    let common = passwords.isCommon(body.password);
    if (kept!.common === null) passwords.set(core.db, account!.id, kept!.hash, common ? passwords.IMPORTED : false);
    if (kept!.common === null || kept!.common === passwords.IMPORTED) common = false;
    u ??= begin(core, caller, { intent: "sign-in", way: "password", account: account!.id, source: body.source });
    u.given.password = true;
    u.given.common = common;
    return proceed(core, caller, u);
  });
}

export async function signUp(
  core: Core, caller: Caller, body: { email: string; password?: string; name?: string; accept?: string[]; source?: accounts.Source },
): Promise<Answer> {
  if (tooLong(body.email)) return no("invalid", sentences.email_long, { field: "email" });
  if (!body.email.trim()) return no("invalid", sentences.email_missing, { field: "email" });
  if (!(await signUpOpen(core, body.email))) return refusal("closed_signup");
  if (body.password === undefined || body.password === "") {
    if (!canReceive(body.email)) return noMailbox();
    const doubts = warnings(body.email, undefined, body.accept);
    if (doubts.length) return { ask: "accept", warnings: doubts };
    return requestCode(core, caller, { email: body.email, purpose: "sign-up", source: body.source });
  }
  if (!passwords.fits(body.password)) return no("invalid", sentences.password_long, { field: "password" });
  if (body.name !== undefined && [...body.name].length > 64) return no("invalid", sentences.name_long, { field: "name" });
  const found = warnings(body.email, body.password, body.accept);
  if (found.length) return { ask: "accept", warnings: found };
  // Counted before the address is looked up: asking whether an address has an account is an attempt too (R-LIM-5).
  const slow = core.limits.newAccount(from(core, caller, undefined));
  if (slow) return limited(slow);
  if (accounts.byEmail(core.db, body.email)) return refusal("taken", "email");
  const hashed = await passwords.hash(body.password, asker(caller, accounts.normalEmail(body.email)));
  return core.db.tx(() => {
    const email = body.email.trim();
    const id = accounts.create(core.db, { email, app: caller.app.name, way: "password", name: body.name, source: cleanSource(core, body.source) });
    if (!id) return refusal("taken", "email");
    passwords.set(core.db, id, hashed, passwords.isCommon(body.password!));
    const u = begin(core, caller, { intent: "sign-up", way: "password", account: id });
    u.given = { ...u.given, password: true, common: false, offer: "confirm_email" };
    return proceed(core, caller, u);
  });
}

/**
 * What a sign-up form asks when a field is left (R-IN-4), one field at a time: whether the address is taken, or what a
 * password would be warned of. It starts and keeps nothing.
 */
export async function signUpCheck(core: Core, caller: Caller, body: { email?: string; password?: string }): Promise<Answer> {
  // What is too long is said here as the press would say it.
  if (body.email !== undefined && tooLong(body.email)) return no("invalid", sentences.email_long, { field: "email" });
  if (body.password && !passwords.fits(body.password)) return no("invalid", sentences.password_long, { field: "password" });
  if (body.email !== undefined && canReceive(body.email)) {
    if (!(await signUpOpen(core, body.email))) return refusal("closed_signup");
    // It says whether the address has an account, so it is counted as a sign-up attempt is (R-LIM-5).
    const slow = core.limits.newAccount(from(core, caller, undefined));
    if (slow) return limited(slow);
    if (accounts.byEmail(core.db, body.email)) return refusal("taken", "email");
  }
  if (body.password) {
    const found = warnings(undefined, body.password);
    if (found.length) return { ask: "accept", warnings: found };
  }
  return { done: {} };
}

/**
 * Marks the device of a confirmation that a server asked for: no screen waits for its code, so its link is also finished
 * by its user's own sign-in, wherever it is opened (R-MAIL-2).
 */
const BY_SERVER = "server:";

function sendConfirm(core: Core, caller: Caller, account: string, email: string, session: string, byServer = false): void {
  const device = byServer ? BY_SERVER + caller.device : caller.device;
  // One confirmation waits per session, whoever asked: a server's mark on the device must not keep the older one open.
  voidOfSession(core.db, session, "confirm");
  const made = core.mails.create({ purpose: "confirm", email, app: caller.app.name, device, account, session });
  core.outbox.queue({
    letter: "code", to: email, action: made.id, expiresAt: core.db.now() + core.limits.of.mailLife.confirm,
    data: { token: made.token, code: made.code, purpose: "confirm", app: caller.app.name },
  });
}

// --- the steps a sign-in asks for --------------------------------------------

export async function create(core: Core, caller: Caller, body: { signIn: string; name?: string }): Promise<Answer> {
  const before = find(core, caller, body.signIn);
  const email = before?.given.mail ? emailOf(core, before.row) : undefined;
  const may = email && !accounts.byEmail(core.db, email) ? await signUpOpen(core, email) : undefined;
  return core.db.tx(() => {
    const u = find(core, caller, body.signIn);
    if (!u || u.row.ask !== "create" || !u.given.mail) return refusal("link_over");
    if (!core.settings.signUp) return refused(core, u, refusal("closed_signup"));
    if (body.name !== undefined && [...body.name].length > 64) return no("invalid", sentences.name_long, { field: "name" });
    if (accounts.byEmail(core.db, emailOf(core, u.row)!)) return proceed(core, caller, u);
    if (may === false) return refused(core, u, refusal("closed_signup"));
    u.may = may;
    const made = makeAccount(core, caller, u, body.name);
    return typeof made === "string" ? proceed(core, caller, u) : made;
  });
}

export async function whose(core: Core, caller: Caller, body: { signIn: string; mine: boolean }): Promise<Answer> {
  return core.db.tx(() => {
    const u = find(core, caller, body.signIn);
    // Asked for the earlier password, they may still say they don't have it: that is the other answer.
    if (!u || (u.row.ask !== "whose" && !(u.row.ask === "earlier_way" && !body.mine))) return refusal("link_over");
    const id = u.row.account_id!;
    if (body.mine) u.given.earlier = true;
    else {
      accounts.startClean(core.db, id, "user");
      accounts.confirm(core.db, id);
      u.given.clean = true;
      u.given.earlier = false;
      // What was connected went with the clean start; the one used now is tied again.
      if (u.given.tie) u.given.tie.known = false;
    }
    return proceed(core, caller, u);
  });
}

/** The answer to "Keep my account?" (R-ACC-6). */
export async function keepAccount(core: Core, caller: Caller, body: { signIn: string; keep: boolean }): Promise<Answer> {
  return core.db.tx(() => {
    const u = find(core, caller, body.signIn);
    if (!u || u.row.ask !== "keep") return refusal("link_over");
    const account = accounts.get(core.db, u.row.account_id!)!;
    if (!body.keep) return refused(core, u, { done: {} });
    if (account.closedAt === null || account.deleteAt === null || account.deleteAt <= core.db.now()) return refused(core, u, refusal("link_over"));
    accounts.reopen(core.db, account.id, "user");
    return proceed(core, caller, u);
  });
}

export async function newPassword(
  core: Core, caller: Caller, body: { signIn: string; password?: string; accept?: string[]; skip?: boolean },
): Promise<Answer> {
  const before = find(core, caller, body.signIn);
  if (!before || before.row.ask !== "new_password") return refusal("link_over");
  let hashed: string | undefined;
  if (body.skip) {
    if (before.row.intent === "reset") return refusal("invalid", "password");
  } else {
    if (!body.password) return no("invalid", sentences.new_password_missing, { field: "password" });
    if (!passwords.fits(body.password)) return no("invalid", sentences.password_long, { field: "password" });
    const found = warnings(undefined, body.password, body.accept);
    if (found.length) return { ask: "accept", warnings: found, signIn: body.signIn };
    hashed = await passwords.hash(body.password, asker(caller, before.row.account_id!));
  }
  return core.db.tx(() => {
    const u = find(core, caller, body.signIn);
    if (!u || u.row.ask !== "new_password") return refusal("link_over");
    const account = accounts.get(core.db, u.row.account_id!)!;
    if (hashed) {
      passwords.set(core.db, account.id, hashed, passwords.isCommon(body.password!));
      if (u.row.intent === "reset") core.sessions.endAccount(account.id, "password-changed");
      core.limits.forget(account.id, u.row.device_id);
      told(core, caller, account, "password-changed");
    }
    u.given.newPassword = true;
    u.given.offer = undefined;
    return proceed(core, caller, u);
  });
}

/** A changed way in: an activity line and a mail that says where to secure the account (R-ACC-5). */
function told(core: Core, caller: Caller, account: accounts.Account, kind: "password-changed"): void {
  activity.write(core.db, { account: account.id, kind, by: "user" });
  notice(core, caller, account, { letter: kind });
}

// --- the authenticator app (R-BACK-3) ---------------------------------------

/** Whether a wrong code is told is decided after the answer, the same for every address (R-IN-3, R-ACC-5). */
function wrongCode(core: Core, caller: Caller, email: string, account: accounts.Account | undefined, why?: "guarded"): Answer {
  core.outbox.queue({
    letter: "app-code-wrong", to: email, expiresAt: core.db.now() + 24 * 60 * 60_000,
    data: { known: !!account && core.limits.isKnown(caller.device, account.id), ...(why ? { why } : {}) },
  });
  return no("wrong", sentences.wrong_code, { field: "code" });
}

export async function secondStep(core: Core, caller: Caller, body: { signIn: string; code: string }): Promise<Answer> {
  const u = find(core, caller, body.signIn);
  // A mailed code asked for instead does not take this step away, except where proving asks for the app on top of it.
  const proving = u?.row.intent === "prove";
  if (!u || !(u.given.password || u.given.tie || (proving && u.given.mail)) || (u.given.mail && !proving)
    || (proving && caller.session?.id !== u.row.session_id)) return refusal("link_over", "code");
  const account = accounts.get(core.db, u.row.account_id!)!;
  const email = account.email ?? account.id;
  const taken = core.limits.take("second-step", email, from(core, caller, account.id));
  if ("limit" in taken) return limited(taken, "code");
  return core.db.tx(() => {
    if (!authenticator.use(core.db, core.keys, account.id, body.code)) return wrongCode(core, caller, email, account);
    taken.right();
    u.given.app = true;
    return proceed(core, caller, u);
  });
}

/** The way back with the app alone: the address and one code. */
export async function authenticatorSignIn(core: Core, caller: Caller, body: { email: string; code: string }): Promise<Answer> {
  const email = body.email.trim();
  if (!email) return no("invalid", sentences.email_missing, { field: "email" });
  if (tooLong(email)) return no("invalid", sentences.email_long, { field: "email" });
  const account = accounts.byEmail(core.db, email);
  const taken = core.limits.take("app-only", email, from(core, caller, account?.id));
  if ("limit" in taken) return limited(taken, "code");
  return core.db.tx(() => {
    const right = authenticator.use(core.db, core.keys, account?.id ?? null, body.code);
    // A guarded account never opens by this way; a right code gets the answer of a wrong one (R-BACK-3).
    if (!right || account!.guardedAt !== null) return wrongCode(core, caller, email, account, right ? "guarded" : undefined);
    taken.right();
    const u = begin(core, caller, { intent: "sign-in", way: "authenticator", account: account!.id });
    u.given = { ...u.given, app: true, offer: "new_password" };
    return proceed(core, caller, u);
  });
}

// --- passkeys ----------------------------------------------------------------

/** Begins a passkey sign-in, or a passkey step of a sign-in under way. */
export async function passkeyOptions(core: Core, caller: Caller, body: { signIn?: string }): Promise<Answer> {
  if (!passkeys.usable(caller.app)) return refusal("refused");
  const options = await passkeys.signInOptions(core);
  return core.db.tx(() => {
    let u: Under | null;
    if (body.signIn) {
      u = find(core, caller, body.signIn);
      if (!u || (u.row.intent === "prove" && caller.session?.id !== u.row.session_id)) return refusal("link_over");
    } else {
      u = begin(core, caller, { intent: "sign-in", way: "passkey" });
    }
    if (caller.version < 1) return refused(core, u, refusal("update_app"));
    passkeys.keep(core, options.challenge, { purpose: "sign-in", signIn: u.row.id });
    return { done: { signIn: u.secret, options: options as unknown as Record<string, unknown> } };
  });
}

export async function passkeyVerify(core: Core, caller: Caller, body: { signIn: string; credential: { id?: unknown } }): Promise<Answer> {
  const before = find(core, caller, body.signIn);
  if (!before || (before.row.intent === "prove" && caller.session?.id !== before.row.session_id)) return refusal("link_over");
  const key = typeof body.credential.id === "string" ? passkeys.get(core.db, body.credential.id) : undefined;
  if (!key) return no("wrong", sentences.passkey_unknown);
  const challenge = core.db.tx(() => passkeys.take(core, body.credential, { purpose: "sign-in", signIn: before.row.id }));
  const counter = challenge ? await passkeys.verifySigned(core, body.credential, challenge, key) : null;
  if (counter === null) return no("wrong", sentences.passkey_failed);
  return core.db.tx(() => {
    // Read again: the sign-in may have ended and the passkey may be gone while it was being checked (R-SEC-5).
    const u = find(core, caller, body.signIn), still = passkeys.get(core.db, key.id);
    if (!u) return refusal("link_over");
    if (!still || still.accountId !== key.accountId) return no("wrong", sentences.passkey_unknown);
    // A sign-in that already knows whose it is takes only that account's passkey.
    if (u.row.account_id && u.row.account_id !== still.accountId) return no("wrong", sentences.passkey_other);
    if (!u.row.account_id) setEmail(core, u, null, still.accountId);
    u.given.passkey = still.addedAt;
    passkeys.used(core.db, still.id, counter);
    return proceed(core, caller, u);
  });
}

// --- stay in -----------------------------------------------------------------

/** Why a token opens nothing: after a restore, one of ours that the database does not know says so (R-RST-2). */
export function signedOut(core: Core, token: string): Answer {
  const restored = Number(core.db.meta("restored_from") ?? 0);
  if (restored && core.sessions.ours(token) && !core.sessions.endedBefore(token.split(".")[0]!))
    return no("restored", sentences.restored, { at: restored });
  return refusal("signed_out");
}

export async function refresh(core: Core, caller: Caller, body: { refresh: string }): Promise<Answer> {
  const tokens = core.sessions.refresh(body.refresh, caller.device);
  const session = tokens && core.sessions.byAccess(tokens.access);
  if (!session) return signedOut(core, body.refresh);
  return { done: { session: sessionAnswer(accounts.get(core.db, session.account)!, session.id, session.way, tokens) } };
}

// --- inside an account -------------------------------------------------------

/**
 * R-ACC-1: a complete sign-in from the last 10 minutes, made in this session. A guarded account asks for one with a
 * passkey or the authenticator app it has (R-SEC-6).
 */
export const fresh = (core: Core, s: Session, account = accounts.get(core.db, s.account)!) =>
  s.provedAt !== null && core.db.now() - s.provedAt <= 10 * 60_000
  && (account.guardedAt === null || s.provedBy.app !== undefined || s.provedBy.passkey !== undefined);

export async function prove(core: Core, caller: Caller): Promise<Answer> {
  const s = caller.session!;
  return core.db.tx(() => {
    const u = begin(core, caller, { intent: "prove", way: "password", account: s.account, session: s.id });
    const email = accounts.get(core.db, s.account)!.email;
    const tied = offered(core.settings.providers, caller.app).filter((p) => accounts.ties(core.db, s.account).some((t) => t.provider === p));
    const ways = [
      ...(passwords.of(core.db, s.account) ? [{ id: "password", group: 1 }] : []), ...(email ? [{ id: "mail", group: 1 }] : []),
      ...(passkeys.usable(caller.app) && passkeys.count(core.db, s.account) ? [{ id: "passkey", group: 2 }] : []),
      ...tied.map((id) => ({ id, group: 3 })),
    ];
    return { done: { signIn: u.secret, ways } };
  });
}

export async function confirmAddress(core: Core, caller: Caller, byServer = false): Promise<Answer> {
  const account = accounts.get(core.db, caller.session!.account)!;
  if (!account.email || account.confirmedAt !== null) return { done: {} };
  const slow = mayMail(core, caller, account.email);
  if (slow) return slow;
  return core.db.tx(() => {
    sendConfirm(core, caller, account.id, account.email!, caller.session!.id, byServer);
    return { ask: "code" };
  });
}

export async function confirmCode(core: Core, caller: Caller, body: { code: string }): Promise<Answer> {
  const s = caller.session!, account = accounts.get(core.db, s.account)!;
  if (!account.email) return refusal("link_over", "code");
  const taken = core.limits.take("code", account.email, from(core, caller, account.id));
  if ("limit" in taken) return taken.limit === "R-LIM-2" ? refusal("codes_stopped", "code") : limited(taken, "code");
  return core.db.tx(() => {
    const used = core.mails.useCode({ session: s.id, purpose: "confirm" }, body.code);
    if (!used.ok) {
      if (used.none) {
        taken.right();
        return refusal("link_over", "code");
      }
      return no("wrong", sentences.wrong_code, { field: "code" });
    }
    taken.right();
    accounts.confirm(core.db, account.id);
    return { done: {} };
  });
}

export async function changePassword(core: Core, caller: Caller, body: { password: string; accept?: string[] }): Promise<Answer> {
  const s = caller.session!;
  if (!fresh(core, s)) return { ask: "fresh_proof" };
  if (!body.password) return no("invalid", sentences.new_password_missing, { field: "password" });
  if (!passwords.fits(body.password)) return no("invalid", sentences.password_long, { field: "password" });
  const found = warnings(undefined, body.password, body.accept);
  if (found.length) return { ask: "accept", warnings: found };
  const hashed = await passwords.hash(body.password, asker(caller, s.account));
  return core.db.tx(() => {
    const now = core.sessions.live(s.account, s.id);
    if (!now) return refusal("signed_out");
    if (!fresh(core, now)) return { ask: "fresh_proof" };
    const account = accounts.get(core.db, s.account)!;
    passwords.set(core.db, account.id, hashed, passwords.isCommon(body.password));
    core.sessions.endAccount(account.id, "password-changed");
    core.limits.forget(account.id, now.device);
    told(core, caller, account, "password-changed");
    // Every session ends, this one too, and this device gets a new one of the same sign-in.
    const made = core.sessions.start({
      account: account.id, app: caller.app.name, kind: kindOf(caller), device: caller.device, browser: now.browser ?? undefined,
      label: now.label, way: now.way, proof: now.provedBy,
      version: caller.version,
    });
    core.sessions.carry(made.id, now.signedInAt, now.strongAt, now.provedAt);
    return { done: { session: sessionAnswer(account, made.id, now.way, made) } };
  });
}

export async function ways(core: Core, caller: Caller, body: { side?: "sign-in" | "sign-up" | "forgot" } = {}): Promise<Answer> {
  // No passkey at sign-up: there is no account to hold one yet. It signs in, and is added in the account.
  const passkey = body.side !== "sign-up" && passkeys.usable(caller.app);
  const list = [{ id: "password", group: 1 }, { id: "mail", group: 1 }, ...(passkey ? [{ id: "passkey", group: 2 }] : []),
    ...offered(core.settings.providers, caller.app).map((id) => ({ id, group: 3 }))];
  return { done: { ways: list, signUp: core.settings.signUp, hints: hints(), brand: core.settings.company } };
}

// --- what a provider's sign-in keeps on the row (outside.ts) ------------------

export function setOutside(core: Core, id: string, o: { provider: string; nonce: string | null; challenge?: string; returnTo?: string }): void {
  core.db.run("UPDATE sign_ins SET provider = ?, nonce_digest = ?, challenge = ?, return_to = ? WHERE id = ?",
    o.provider, o.nonce, o.challenge ?? null, o.returnTo ?? null, id);
}
/** The one request this nonce was given for has been answered. false: it already was. */
export const spendNonce = (core: Core, id: string): boolean => core.db.run("UPDATE sign_ins SET nonce_digest = NULL WHERE id = ? AND nonce_digest IS NOT NULL", id) === 1;
/** An open sign-in that a provider is expected to answer. */
export const waiting = (core: Core, id: string) =>
  core.db.get<Row & { provider: string | null; nonce_digest: string | null; challenge: string | null; return_to: string | null }>(
    "SELECT * FROM sign_ins WHERE id = ? AND ended_at IS NULL AND expires_at > ?", id, core.db.now());
/**
 * The only change of whose sign-in this is, by address or by account. A proof counts for the one it was made for: a change
 * drops every proof made before and cancels the mails still open (R-MAIL-1). Inside the caller's transaction.
 */
export const setEmail = (core: Core, u: Under, email: string | null, account: string | null = u.row.account_id): void => {
  const whose = () => {
    const address = emailOf(core, u.row);
    return { account: u.row.account_id, address: address && accounts.normalEmail(address) };
  };
  const before = whose();
  u.row.account_id = account;
  u.row.email_enc = email === null ? null : core.keys.seal("sign-in", email);
  const after = whose();
  if ((before.account && before.account !== after.account) || (before.address && before.address !== after.address)) {
    u.given = { ...u.given, tapped: undefined, password: undefined, common: undefined, mail: undefined, app: undefined, passkey: undefined, earlier: undefined };
    core.mails.voidSignIn(u.row.id);
  }
  core.db.run("UPDATE sign_ins SET email_enc = ?, account_id = ?, given = ? WHERE id = ?",
    u.row.email_enc, u.row.account_id, JSON.stringify(u.given), u.row.id);
};
