// createLogin: the login inside the host. It answers its own requests and tells the host who a request is from.
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import type { Server } from "bun";
import * as accounts from "./accounts";
import * as activity from "./activity";
import * as browser from "./browser";
import * as passes from "./passes";
import { api } from "./api";
import * as changes from "./changes";
import { domainFile } from "./domain-files";
import { follow, within } from "./follow";
import { reworded } from "./words";
import * as operator from "./operator";
import { changesForHost } from "./server";
import type { Core } from "./core";
import { fitting, openDb, ownerOnly } from "./db";
import { backup, folderBackups, opens, overdue, refusal as startRefusal, state, timed } from "./db/backup";
import { openKeys } from "./db/keys";
import { clearAbandoned } from "./db/scratch";
import { compose, loginOrigin, mailIsShort } from "./letters";
import { budgetNetworks, limitBook } from "./limits";
import { readBody, requestBudget } from "./front";
import { openLog } from "./log";
import { mailActions } from "./mail-actions";
import { outbox } from "./mail";
import { sessions, type Session } from "./sessions";
import * as signIn from "./sign-in";
import { check, type Hooks, type Settings } from "./settings";
import { addresses, appleRevoke, type Addresses, type Fetch } from "./providers";
import { loginPages } from "./pages";
import { hostPort } from "./web/host";
import { fromOwnPage, asset, webPages } from "./web/kit";
import { ASSETS } from "./web/html";
import { mailLink } from "./pages/mail-link";

export type { Settings, Hooks, Mail, NewAccount } from "./settings";
export { rememberSource } from "./web/kit";
export type { HostChanges, HostUser } from "./server";

export type Login = Awaited<ReturnType<typeof createLogin>>;
export type Who =
  | { signedOut: true }
  | {
    signedOut?: false; user: string; session: string; name?: string; email?: string; emailUnconfirmed?: string;
    /** Only while the session could open the operator pages; only while it has the strong proof on a guarded account (R-SEC-6). */
    operator?: true; strong?: true;
  };

const minute = 60_000, day = 24 * 60 * minute;
/** How many rows of one kind a round of the daily tidying erases. */
const tidyRows = 2000;

export type Options = {
  now?: () => number;
  timer?: boolean;
  /** The host's own forms: where a signed-in user comes to, and one line per way beside the form. */
  home?: string;
  oneLine?: boolean;
  /** How Google, Apple and Facebook are reached. For tests and a stand-in: a project leaves it out. */
  providers?: { fetch?: Fetch; at?: Addresses };
};

export async function createLogin(given: Settings, hooks: Hooks, options: Options = {}) {
  const settings = check(given, hooks), now = options.now ?? Date.now;
  try {
    mkdirSync(settings.folder, { recursive: true, mode: 0o700 });
    ownerOnly(settings.folder);
  } catch (error) {
    throw new Error(`The setting folder names ${settings.folder}, which can't be used: ${(error as Error).message}. Name a folder that this user may make and write.`);
  }
  const keys = openKeys(settings.secretFile);
  const file = join(settings.folder, "login.db");
  const store = timed(hooks.backups ?? folderBackups(settings.backupFolder!));
  const why = await startRefusal(store, state(file));
  if (why) throw new Error(why);
  // What a backup or a restore left behind when the server was stopped in its middle: whole copies of the database.
  clearAbandoned(settings.folder);

  const db = openDb(file, now);
  try {
    fitting(db, keys);
  } catch (error) {
    db.close();
    throw error;
  }
  if (!db.meta("first_start_at")) db.tx(() => db.setMeta("first_start_at", db.now()));
  const log = openLog(join(settings.folder, "log.db"), { days: settings.logDays, rows: settings.logRows }, now);
  const core = {
    db, keys, settings, hooks,
    sessions: sessions(db, keys, settings.limits), limits: limitBook(db, keys, settings.limits, settings.trustedNetworks),
    budget: requestBudget(settings.limits.networkRequestsPerMinute, now, undefined, budgetNetworks), mails: mailActions(db, keys, settings.limits),
  } as Core;
  core.reach = { fetch: options.providers?.fetch ?? ((url, init) => fetch(url, init)), at: options.providers?.at ?? addresses, now };
  core.outbox = outbox(db, keys, {
    decide: (step) => compose(core, step),
    // A mail service that never answers fails the try, and the mails behind it go on.
    send: (letter) => within(30_000, hooks.sendMail(letter)),
    failed: (error) => console.error(`A mail was not sent and will be tried again: ${error instanceof Error ? error.name : "Error"}`),
  });
  const calls = api(core, log);
  const host = settings.apps.find((a) => a.kind === "host");
  const forms = host ? webPages(hostPort(core, calls, log, host, options)) : undefined;
  const loginPage = loginPages(core, calls, log);
  const claimedPage = mailLink(core, calls, log, true);
  // Where the login has a host name of its own, the operators sign in and work there.
  const atHost = !!host && new URL(host.address).hostname === settings.loginHost;
  // An app under a name no setting can have (a colon is refused there), so its mails lead back to the login's own address
  // (R-MAIL-2) and no server of the company hears of who uses it (R-APP-5).
  const operatorApp = host && { ...host, name: "login:operators", address: loginOrigin(core) };
  const operatorSite = operatorApp && !atHost ? webPages(hostPort(core, calls, log, operatorApp, { ...options, alone: loginOrigin(core) })) : undefined;
  /** A mailed link opened on the login's own host: of a sign-in begun there, it signs in there. */
  async function forOperators(req: Request, path: string): Promise<boolean> {
    if (!operatorSite || path !== "/mail-link") return false;
    if (req.method !== "POST") return true;
    const sent = await readBody(req.clone());
    const token = new URLSearchParams(sent ?? "").get("token") ?? "";
    return core.mails.peek(token)?.app === operatorApp!.name;
  }
  const operatorPaths = /^\/(operator(\/[a-z]+)?|sign-in|code|check-mail|resend|waiting|continue|second-step|prove|passkey|sign-out|keep|new-password|whose|earlier|account(\/.*)?|authenticator|add-email|provider-return|mail-link|login-assets\/.*)$/;

  /** Mail to every operator, or to the contact while there is none. false: one of this kind went a moment ago. */
  const warn = (letter: string, data?: Record<string, string>, every = 60 * minute) => db.tx(() => {
    // One of each kind an hour.
    const kind = data?.provider ? `warned_provider_at ${data.provider}`
      : letter === "networks-stopped" ? "warned_networks_at" : letter === "mail-slow" ? "warned_mail_at" : "warned_at";
    if (db.now() - Number(db.meta(kind) ?? 0) < every) return false;
    db.setMeta(kind, db.now());
    operator.tellOperators(core, letter, data);
    return true;
  });
  core.warn = (letter, data) => void warn(letter, data);

  /** Apple's permission is withdrawn after the tie went; given up after some days (R-IN-6, R-ACC-6). */
  async function withdraw() {
    for (const r of accounts.revocationsDue(db)) {
      const kept = keys.open("apple", r.revoke);
      let done = !kept || !settings.providers.apple || r.tries >= 12;
      if (!done) done = await appleRevoke(settings.providers, core.reach, JSON.parse(kept!)).then(() => true, () => false);
      db.tx(() => accounts.revoked(db, r.id, done));
    }
  }

  const newAccounts = follow(core);

  /** Turned away for asking too often, since the operators were last told. */
  let refusals = 0, lookedAt = 0;
  /** R-LIM-10, R-LIM-11: the operators hear while something is being stopped, once an hour at most. */
  function tellOfStops(): void {
    if (db.now() - lookedAt < minute) return;
    lookedAt = db.now();
    refusals += core.budget.turnedAway();
    const stopped = core.limits.stopped24();
    if ((stopped || refusals) && warn("networks-stopped", { stopped: String(stopped), refused: String(refusals) })) refusals = 0;
    // R-LIM-12, once a day.
    if (mailIsShort(core)) warn("mail-slow", undefined, day);
  }

  // Everything that happens without a request, safe with two copies running: every step is a conditional update. Each
  // kind goes its own way, so that a slow mail service or backup place holds up only itself.
  async function chores(): Promise<void> {
    // Closed accounts whose day has come (R-ACC-6). Each is asked again inside its own transaction.
    for (const id of accounts.due(db)) db.tx(() => accounts.isDue(db, id) && accounts.erase(db, id));
    operator.applyRecoveries(core);
    tellOfStops();
    log.flush();
    if (db.now() - Number(db.meta("tidied_at") ?? 0) >= day) await tidy();
  }
  /** Once a day, a few thousand rows of each kind a round, so that requests are answered in between. */
  async function tidy(): Promise<void> {
    let more = false;
    for (const part of [
      core.sessions.prune, core.limits.prune, core.mails.prune, core.outbox.prune, (n: number) => activity.prune(db, n),
      (n: number) => changes.prune(db, n), (n: number) => signIn.prune(db, n), (n: number) => passes.prune(db, n),
      (n: number) => browser.prune(db, n),
    ]) {
      const from = performance.now();
      more = db.tx(() => part(tidyRows)) >= tidyRows || more;
      // On a slow disk a step takes a good part of a second: four times as long is left to the requests before the next.
      const took = performance.now() - from;
      await Bun.sleep(took > 20 ? 4 * took : 0);
    }
    if (more) return;
    db.tx(() => {
      accounts.pruneUndos(db);
      db.setMeta("tidied_at", db.now());
    });
    log.prune();
  }
  async function backups(): Promise<void> {
    const everyMs = settings.backupMinutes * minute;
    const made = await backup(db, settings.folder, store, everyMs);
    if ("failed" in made) console.error(`A backup failed: ${made.failed instanceof Error ? made.failed.message : made.failed}`);
    if ("old" in made || overdue(db, everyMs)) warn("backup-overdue");
    // Beside the backups, which go on while it looks.
    if (db.now() - Number(db.meta("checked_backup_at") ?? 0) >= day) void look.run().catch((error) => console.error(error));
  }
  /** Once a day the newest backup is fetched back and opened, in a process of its own. */
  const stopping = new AbortController();
  async function lookAtBackup(): Promise<void> {
    db.tx(() => db.setMeta("checked_backup_at", db.now()));
    if (db.meta("backup_ok_at") && !(await opens(settings.folder, store, stopping.signal))) warn("backup-broken");
  }
  /** One run of a kind at a time; a second call waits for the one under way. */
  const apart = (run: () => Promise<void>) => {
    let running: Promise<void> | null = null;
    return { run: () => (running ??= run().finally(() => (running = null))), done: () => running };
  };
  const look = apart(lookAtBackup);
  const kinds = [apart(chores), apart(withdraw), apart(() => core.outbox.sendDue()), apart(backups)];
  const tick = async () => {
    await Promise.all([...kinds.map((kind) => kind.run()), newAccounts.run()]);
    await look.done();
  };
  const timer = options.timer === false ? undefined : setInterval(() => {
    for (const { run } of [...kinds, newAccounts]) run().catch((error) => console.error(error));
  }, 1000);

  const who = (s: Session): Who => {
    const a = accounts.get(db, s.account)!;
    return {
      user: a.id, session: s.id, ...(a.name ? { name: a.name } : {}),
      ...(operator.opensOperator(core, s, a) ? { operator: true as const } : {}),
      ...(operator.strongNow(core, s, a) ? { strong: true as const } : {}),
      ...(a.email ? (a.confirmedAt !== null ? { email: a.email } : { emailUnconfirmed: a.email }) : {}),
    };
  };
  const hostApp = host?.name;
  const hostAt = host ? new URL(host.address).hostname : undefined;
  // Addresses an installed app claims for its mailed links: opened in a browser, without the app, they show the code.
  const claimed = settings.apps.flatMap((a) => (a.kind === "host" || a.kind === "web" ? [] : (a.returns ?? []).filter((r) => r.startsWith("https://")).map((r) => new URL(r))));

  async function route(req: Request, server?: Server<unknown>): Promise<Response | null> {
    const url = new URL(req.url);
    // What the company's domain says about its apps, for passkeys and mailed links (R-WEB-3, R-MAIL-2).
    const file = domainFile(core, url.hostname, url.pathname);
    if (file) return Response.json(file);
    const answered = await calls.answer(req, server, url.pathname);
    if (answered) return answered;
    // `/mail-link` itself is a page of the forms or of the login's host already.
    if (claimed.some((c) => c.hostname === url.hostname && c.pathname === url.pathname && url.pathname !== "/mail-link")) return claimedPage(req, server);
    if (url.pathname.startsWith(ASSETS) && url.hostname !== hostAt && url.hostname !== settings.loginHost && claimed.some((c) => c.hostname === url.hostname))
      return asset(url.pathname, settings.stylesheet);
    // The login's own host name shows only what a mail or a provider needs; the forms are on the host's address.
    // There is no sign-up on the login's own host name: a page that offers one is the host's.
    if (url.hostname === settings.loginHost && operatorSite && req.method === "GET" && (url.pathname === "/sign-up" || url.pathname === "/create"))
      return Response.redirect(`${new URL(host!.address).origin}/sign-up`, 303);
    if (url.hostname === settings.loginHost && (await forOperators(req, url.pathname))) return operatorSite!(req, server);
    if (url.hostname === settings.loginHost && (!atHost || url.pathname === "/undo" || url.pathname === "/setup" || url.pathname.startsWith("/provider/return/")))
      return (await loginPage(req, server)) ?? (operatorSite && operatorPaths.test(url.pathname) ? operatorSite(req, server) : null);
    return forms && url.hostname === hostAt ? forms(req, server) : null;
    }

  return {
    /** First, before anything that reads or logs a request. null: this request is not for the login. */
    handle: async (req: Request, server?: Server<unknown>): Promise<Response | null> => {
      let answered: Response | null;
      try {
        answered = await route(req, server);
      } catch (error) {
        // The pages and calls have their own net; this is for what is left, so a raw error never names the software.
        const kind = error instanceof Error ? error.name : "Error";
        console.error(`A request failed: ${kind}`);
        log.record({ app: "login", name: "request", result: "500", ms: 0, requestId: db.newId("req"), fault: kind });
        answered = new Response("Something went wrong. Try again.", { status: 500 });
      }
      return reworded(answered, hooks.words);
    },
    /** Who this request is from, by its access token or the host's own cookie. No waiting. */
    who(req: Request): Who {
      const token = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
      const cookie = req.headers.get("cookie")?.match(/(?:^|;\s*)__Host-login=([^;]+)/)?.[1];
      const found = token ? core.sessions.byAccess(token) : cookie && host && fromOwnPage(req, new URL(host.address).origin) ? core.sessions.byCookie(cookie) : null;
      return found ? who(found) : { signedOut: true };
    },
    /** Whether a pair `who` gave still holds (R-SEC-5). Starts nothing. */
    live(pair: { user: string; session: string; used?: boolean }): Who {
      const found = core.sessions.live(pair.user, pair.session);
      if (found && pair.used) core.sessions.touch([found.id], found.app);
      return found ? who(found) : { signedOut: true };
    },
    /** Names an admin of one of your apps, or takes it back (R-SEC-6): `who` then says `strong` after a passkey or an app code. */
    guard: (user: string, on: boolean) => operator.guard(core, user, on),
    /** What happened to the host's users since a number (R-APP-3). */
    changes: (after: string | null) => changesForHost(core, hostApp ?? "host", after),
    /** For a host with a place of its own for the name (R-ACC-7). */
    rename: (user: string, name: string) => db.tx(() => accounts.rename(db, user, name, "user")),
    /** Sends what waits and does the chores, once. The timer calls it by itself. */
    tick,
    async stop(): Promise<void> {
      if (timer) clearInterval(timer);
      await newAccounts.stop();
      await Promise.all(kinds.map((kind) => kind.done()));
      stopping.abort();
      await look.done();
      log.close();
      db.close();
    },
  };
}
