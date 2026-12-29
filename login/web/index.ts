// createWebKit: the login's pages and "who is this" on a server other than the host, which it asks over the network.
import { reworded, say, type Words } from "../words";
import type { Server } from "bun";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Answer } from "../say";
import { within } from "../follow";
import { addressOf } from "../front";
import { ENDED, onDomain, signOutAgain, webPages, sessionCookie, fromOwnPage, type Held, type Port, type Signed } from "./kit";
import { restoreList, type RestoreList } from "./restore-list";
import { openStore, type Listing, type Told } from "./store";

export { rememberSource } from "./kit";
export { restoreList, type ListedUser, type RestoreList } from "./restore-list";

export type WebKitOptions = {
  /** The login's address, such as https://login.company.com. */
  address: string;
  /** This app's name and, for a server, its key, as the login's settings have them. Without a key it is an app on the user's own computer. */
  app: string;
  key?: string;
  /** This app's own address, as the settings have it. */
  origin: string;
  /** The name people see. */
  company: string;
  /** The file this kit keeps its sessions in. */
  file: string;
  /** The one header your proxy puts the user's address in; "none" without a proxy (R-APP-7). */
  proxy: string;
  /** The page a signed-in user comes to. */
  home?: string;
  oneLine?: boolean;
  /** A CSS file of your own, served after ours. */
  stylesheet?: string;
  /** Your own words for a sentence of ours on these pages, as the hook `words` of the host. */
  words?: Words;
  /**
   * Hears the changes of this app's users (R-APP-3): stop their jobs when an account changes hands. Make it safe to repeat:
   * it may hear a change more than once. The login's changes come in the login's order; a `session_ended` may also come from
   * this server as it ends a sign-in, before or after them. What it throws on, or takes over 30 seconds for, is told again.
   * Name and email are what this server has of the user at the call, none for a deleted one.
   */
  onChange?: (change: Told) => void | Promise<void>;
};

export type Who =
  | { signedOut: true; noAnswer?: false }
  | { noAnswer: true; signedOut?: false; say: string }
  | { signedOut?: false; noAnswer?: false; user: string; session: string; name?: string; email?: string; emailUnconfirmed?: string };

const minute = 60_000;
const unsure = "We can't check your sign-in right now. Nothing is lost.";
type Tokens = { access: string; refresh: string; accessUntil: number };

export async function createWebKit(options: WebKitOptions, deps: { fetch?: typeof fetch; now?: () => number; timer?: boolean } = {}) {
  const send = deps.fetch ?? fetch, now = deps.now ?? Date.now;
  const login = options.address.replace(/\/$/, "");
  mkdirSync(dirname(options.file), { recursive: true, mode: 0o700 });
  const server = options.key !== undefined;
  // An app on the user's computer has no lasting key: what it keeps is gone when it closes.
  const store = openStore(options.file, options.key ?? randomBytes(32).toString("base64url"), now, !!options.onChange);
  const used = new Set<string>();
  // An app on the user's computer has one browser: the login knows it by this token.
  let device: string | undefined;

  async function ask(path: string, body: object, more: Record<string, string> = {}, limit = 10_000): Promise<{ answer: Answer; device?: string }> {
    try {
      const response = await send(`${login}${path}`, {
        method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(limit),
        headers: { "content-type": "application/json", "x-app": options.app, ...(options.key ? { "x-app-key": options.key } : {}), "x-version": "1", ...more },
      });
      return { answer: (await response.json()) as Answer, device: response.headers.get("x-device") ?? undefined };
    } catch {
      return { answer: { no: "unreachable", say: unsure } };
    }
  }

  // --- what the login tells: sessions that ended and users that changed ---

  /** One full round: every change since the last number, and the sign-outs not yet confirmed. */
  async function follow(): Promise<boolean> {
    // An app on the user's computer hears of no changes: it asks about each sign-in every 5 minutes, by refreshing it.
    if (!server)
      for (const s of store.signedIn()) if (now() - s.checked_at >= 5 * minute) await access(s.cookie_digest, { device }, true);
    for (const s of store.waiting()) {
      const ago = Math.max(0, now() - Number(s.sign_out));
      const { answer } = await ask("/api/sign-out", { refresh: store.open(s.refresh_enc), everywhere: false, ago });
      if ("done" in answer || ("no" in answer && (answer.no === "signed_out" || answer.no === "restored"))) store.remove(s.cookie_digest);
    }
    // Only a server hears of its users' changes. It names the sessions used, 1,000 in a call at most.
    // Taken out before the call: one used while it runs is named again in the next.
    const unsent = [...used];
    used.clear();
    while (server) {
      const sentAt = now(), sessions = unsent.slice(0, 1000);
      // The first answer and one after a restore hold every user: they get longer than other calls.
      const { answer } = await ask("/api/server/changes", { ...(store.cursor() ? { after: store.cursor()!.number } : {}), used: sessions }, {}, minute);
      if (!("done" in answer)) {
        for (const id of unsent) used.add(id);
        return behind("no" in answer ? answer.no : "no answer");
      }
      unsent.splice(0, sessions.length);
      const list = answer.done as { number: string; rebuild?: boolean; users?: Listing[]; changes: Told[]; more?: boolean; ended?: string[] };
      // Said once, and with no number to ask for it again: applied before any call that can fail.
      store.over(list.ended ?? []);
      // "Everything of a user ended" is older than a sign-in made after it, such as the one a new password gives. So
      // each of this server's sessions of that user is asked about; without an answer the batch waits.
      const ended = new Set(list.changes.filter((c) => c.kind === "user_ended" || c.kind === "changed_hands").map((c) => c.user));
      for (const user of ended)
        for (const s of store.ofUser(user)) {
          const token = await access(s.cookie_digest, {}, true);
          if (typeof token !== "string" && "no" in token && !ENDED.has(token.no)) {
            for (const id of unsent) used.add(id);
            return behind(token.no);
          }
        }
      // A rebuild names who changed hands on the user, not as a change: what is newer than we knew is told the same way.
      const changedHands = (list.users ?? []).flatMap((u) => u.changed_hands !== undefined && u.changed_hands > (store.user(u.user)?.changed_hands_at ?? 0)
        ? [{ kind: "changed_hands", user: u.user, at: u.changed_hands }] : []);
      store.apply(list, sentAt, changedHands);
      if (!list.more && !unsent.length) break;
    }
    return true;
  }
  function behind(why: string): false {
    console.error(`The login's changes were not taken (${why}); they are asked for again.`);
    return false;
  }
  /** In the order they happened; from one the hook fails on, they wait for the next round. */
  async function deliver(): Promise<void> {
    if (!options.onChange) return;
    while (!stopped) {
      const batch = store.untold();
      for (const { n, change } of batch) {
        try {
          await within(30_000, Promise.resolve(options.onChange(store.withUser(change))));
        } catch (error) {
          console.error("onChange did not take a change and is told it again:", error);
          return;
        }
        store.heard(n);
        if (stopped) return;
      }
      if (!batch.length) return;
    }
  }
  // The hook has a worker of its own: however long it takes, changes are asked for and sign-outs sent every 15 seconds.
  let following: Promise<boolean> | null = null, telling: Promise<void> | null = null, stopped = false;
  const take = () => (following ??= follow().finally(() => (following = null)));
  const tell = () => (telling ??= deliver().finally(() => (telling = null)));
  const tick = () => take().then(async (whole) => (await tell(), whole));

  /** R-SES-6: trusted for 60 minutes from when the last answered question was sent. */
  const isFresh = (checkedAt: number) => now() - Math.max(checkedAt, (server && store.cursor()?.complete_at) || 0) < 60 * minute;

  function who(req: Request): Who {
    const cookie = fromOwnPage(req, new URL(options.origin).origin) ? sessionCookie(req) : undefined;
    const s = cookie ? store.find(cookie) : null;
    if (!s || s.sign_out) return { signedOut: true };
    if (!isFresh(s.checked_at)) return { noAnswer: true, say: options.words ? say(options.words, unsure) : unsure };
    used.add(s.session_id);
    const u = store.user(s.user_id);
    return {
      user: s.user_id, session: s.session_id, ...(u?.name ? { name: u.name } : {}),
      ...(u?.email ? (u.confirmed ? { email: u.email } : { emailUnconfirmed: u.email }) : {}),
    };
  }

  // --- tokens: one refresh at a time for one session (R-SES-4) ---

  const refreshing = new Map<string, Promise<string | Answer>>();
  async function access(digest: string, person: { device?: string }, again = false): Promise<string | Answer> {
    const s = store.byDigest(digest);
    if (!s) return { no: "signed_out", say: "Please sign in again." };
    if (!again && s.access_until - now() > 30_000) return store.open(s.access_enc);
    let running = refreshing.get(digest);
    if (!running) {
      running = (async () => {
        // The device the sign-in was made on: by it the login answers again when the last answer was lost (R-SES-4).
        const made = store.device(digest) ?? person.device;
        const { answer } = await ask("/api/refresh", { refresh: store.open(s.refresh_enc) }, made ? { "x-device": made } : {});
        if (!("done" in answer)) {
          if ("no" in answer && ENDED.has(answer.no)) store.end(digest);
          return answer;
        }
        const t = answer.done.session as Tokens;
        store.refreshed(digest, { access: t.access, refresh: t.refresh, until: t.accessUntil });
        return t.access;
      })().finally(() => refreshing.delete(digest));
      refreshing.set(digest, running);
    }
    return running;
  }

  const port: Port = {
    look: { company: options.company, stylesheet: options.stylesheet, oneLine: options.oneLine },
    origin: options.origin.replace(/\/$/, ""),
    home: options.home ?? "/",
    network: (req: Request, server?: Server<unknown>) => addressOf(options.proxy, req, server),
    ...(server ? {
      web: {
        app: options.app,
        login: () => login,
        // The login is on a host name of its own directly under the company's domain.
        sameDomain: onDomain(new URL(options.origin).hostname, new URL(login).hostname.replace(/^[^.]+\./, "")),
        async endOwn(held: Held) {
          await ask("/api/server/end", { sessions: [held.session] });
          store.remove(held.ref as string);
        },
      },
    } : {}),
    async call(path, body, person, held) {
      // Without an address the login takes no call that counts a try; it is never made up here (R-APP-7).
      const headers: Record<string, string> = { "x-client-address": person.network, "user-agent": person.agent };
      if (person.device) headers["x-device"] = person.device;
      if (held) {
        const token = await access(held.ref as string, person);
        if (typeof token !== "string") return { answer: token };
        headers.authorization = `Bearer ${token}`;
      }
      if (person.device) device = person.device;
      const result = await ask(path, body, headers);
      if (result.device) device = result.device;
      // The login says this sign-in is over, whatever the stored one still says.
      if (held && "no" in result.answer && ENDED.has(result.answer.no)) store.end(held.ref as string);
      return result;
    },
    async held(cookie) {
      let s = store.find(cookie);
      // An app that was asleep asks now, before it says anything about an old sign-in.
      if (s && !server && !s.sign_out && now() - s.checked_at >= 5 * minute) {
        await access(s.cookie_digest, { device }, true);
        s = store.find(cookie);
      }
      if (!s) {
        // A sign-in the login ended: ask once why, so that a restore is said (R-RST-2).
        const over = store.ended(cookie);
        if (!over) return {};
        const { answer } = await ask("/api/refresh", { refresh: store.open(over.refresh_enc) });
        if ("no" in answer && answer.no === "unreachable") return { unsure: true };
        store.forget(over.cookie_digest);
        return "no" in answer && answer.no === "restored" ? { gone: answer.say.replace("{time}", new Date(answer.at!).toISOString().slice(11, 16)) } : {};
      }
      if (s.sign_out) return { waiting: true };
      if (!isFresh(s.checked_at)) return { unsure: true };
      used.add(s.session_id);
      const u = store.user(s.user_id);
      return {
        user: s.user_id, session: s.session_id, ...(u?.name ? { name: u.name } : {}),
        ...(u?.email ? (u.confirmed ? { email: u.email } : { emailUnconfirmed: u.email }) : {}), ref: s.cookie_digest,
      } satisfies Held;
    },
    keep(session: Signed, person) {
      const cookie = randomBytes(32).toString("base64url");
      const t = session as Signed & Tokens & { name?: string; email?: string; email_unconfirmed?: string };
      store.add(cookie, {
        session: t.session, user: t.user, access: t.access, refresh: t.refresh, until: t.accessUntil,
        name: t.name, email: t.email ?? t.email_unconfirmed, confirmed: !!t.email, device: person.device,
      });
      return cookie;
    },
    async signOut(_held, cookie, everywhere, person) {
      const s = store.find(cookie);
      if (!s) return everywhere ? signOutAgain : undefined;
      // Noted first: from here the cookie opens nothing, whatever the network does (R-SES-7).
      store.signingOut(s.cookie_digest);
      const { answer } = await ask("/api/sign-out", { refresh: store.open(s.refresh_enc), everywhere }, person.device ? { "x-device": person.device } : {});
      const over = "done" in answer || ("no" in answer && ENDED.has(answer.no));
      if (over) store.remove(s.cookie_digest);
      // Everywhere is claimed only when the login did it, now. Only this app's own sign-in is sent again later.
      if (everywhere) return "done" in answer ? undefined : signOutAgain;
      if (!over) return "Signed out of this app only. The other apps follow when we are connected again.";
    },
  };
  const pages = webPages(port);

  // The server's start does not wait for the hook.
  await take().catch(() => false);
  void tell().catch((error) => console.error(error));
  const timer = deps.timer === false ? undefined : setInterval(() => void tick().catch((error) => console.error(error)), 15_000);

  return {
    /** The login's pages on this app's address. null: the request is the app's own. */
    handle: async (req: Request, server?: Server<unknown>) => reworded(await pages(req, server), options.words),
    who,
    /** Asks for changes now. The timer calls it every 15 seconds. */
    tick,
    /** What this server knows of its users, for a restore (R-RST-4). */
    restoreList(): RestoreList {
      const number = store.cursor()?.number;
      if (!number) throw new Error("No changes have been taken from the login yet.");
      const { users, deleted } = store.listed();
      return restoreList(options.app, number, users, deleted);
    },
    async stop() {
      if (timer) clearInterval(timer);
      stopped = true;
      await following;
      // A hook under way finishes first; what it has not heard stays for the next start.
      await telling;
      store.close();
    },
  };
}
