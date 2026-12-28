// The calls that carry a sign-in from one web app, or an installed app, into another (R-WEB-1, R-WEB-2).
import * as accounts from "./accounts";
import * as browser from "./browser";
import type { Caller, Core } from "./core";
import * as passes from "./passes";
import { no, refusal, sentences, type Answer } from "./say";
import type { App } from "./settings";
import type { Session } from "./sessions";
import * as signIn from "./sign-in";

type WebApp = Extract<App, { address: string }>;
export const webApp = (core: Core, name: string): WebApp | undefined =>
  core.settings.apps.find((a): a is WebApp => a.name === name && (a.kind === "web" || a.kind === "host"));
export const originOf = (app: WebApp) => new URL(app.address).origin;
/** A path of the app itself and nothing else. */
const path = (p: string | undefined) => (p && /^\/(?![/\\])[^\\\s#]*$/.test(p) ? p : undefined);

/** A pass is a link: what is said of it names the link, not a code. */
const passOver = () => no("link_over", sentences.pass_over);

const named = (core: Core, account: string, confirmedOnly: boolean) => {
  const a = accounts.get(core.db, account)!;
  return ((confirmedOnly ? a.confirmedAt !== null : true) && a.email) || (confirmedOnly ? "another account" : a.name ?? "another account");
};
/** The account offered is somebody's that may not be the user: only an address its owner confirmed names it. */
const question = (core: Core, from: string, to: string, more: object) => ({ ask: "switch", from: named(core, from, false), to: named(core, to, true), ...more });

/** The account signed in in a browser, with one of its sessions there; null when there is none. */
function openIn(core: Core, id: string | null): Session | null {
  const account = id && browser.accountOf(core.db, id);
  return account ? core.sessions.inBrowser(id!).find((s) => s.account === account) ?? null : null;
}
/** Whose requests a browser with this login cookie sends: the account signed in there (R-LIM-11). */
export const accountIn = (core: Core, cookie: string | undefined): string | undefined =>
  openIn(core, browser.find(core.db, core.keys, cookie))?.account;
/** "Switch" answers the question that was asked: whoever else has opened there since was not named in it. */
function unnamed(core: Core, p: passes.Pass, open: Session | null): boolean {
  if (!open || open.account === p.account) return false;
  return !p.overSession || open.account !== core.sessions.accountOf(p.overSession);
}
/** The pass is good only while the sign-in it came from is (R-WEB-2). */
const source = (core: Core, p: passes.Pass) => core.sessions.live(p.account, p.fromSession);

/** A browser holds one account: whoever else is open there goes (R-SES-8). */
function takeOver(core: Core, id: string, account: string): void {
  core.sessions.endInBrowser(id, "switched", { but: account });
  browser.setAccount(core.db, id, account);
}

/** Used a second time: it ends what it started. */
function spoil(core: Core, p: passes.Pass): Answer {
  if (p.session) core.sessions.end(p.session, "pass-again");
  passes.kill(core.db, p.id);
  return passOver();
}

// --- a pass ------------------------------------------------------------------

export function pass(core: Core, caller: Caller, body: { app: string; path?: string }): Answer {
  const target = webApp(core, body.app);
  if (!target) return refusal("refused");
  return core.db.tx(() => {
    const s = core.sessions.live(caller.session!.account, caller.session!.id);
    if (!s) return refusal("signed_out");
    // A web app's session opens its own app and no other, so that its server reaches nothing but its own users (R-APP-5).
    // The session says which app it is of: the caller's name anyone can claim for an installed one.
    if ((s.kind === "web" || s.kind === "host") && s.app !== target.name) return refusal("refused");
    const to = path(body.path);
    const made = passes.make(core.db, core.keys, { account: s.account, fromSession: s.id, app: target.name, path: to });
    const url = `${target.address.replace(/\/$/, "")}/login-pass${to ? `?next=${encodeURIComponent(to)}` : ""}#${made.token}`;
    return { done: { url, pass: made.token } };
  });
}

export function take(core: Core, caller: Caller, body: { pass: string; session?: string }): Answer {
  return core.db.tx(() => {
    const p = passes.byToken(core.db, core.keys, body.pass);
    if (!p || p.app !== caller.app.name) return passOver();
    if (p.takenAt !== null) return spoil(core, p);
    // A held pass waits for its answer and nothing else.
    if (!passes.open(core.db, p) || p.heldUntil !== null || !source(core, p)) return passOver();
    const here = body.session ? core.sessions.find(body.session) : null;
    if (here && here.app === caller.app.name && here.account !== p.account)
      return question(core, here.account, p.account, { switch: passes.hold(core.db, core.keys, p.id, { session: here.id }) });
    return { done: { code: passes.take(core.db, core.keys, p.id)! } };
  });
}

export function answer(core: Core, caller: Caller, body: { switch: string; go: boolean; session?: string }): Answer {
  return core.db.tx(() => {
    const p = passes.bySwitch(core.db, core.keys, body.switch);
    if (!p || p.app !== caller.app.name || !passes.open(core.db, p)) return passOver();
    if (!body.go) {
      passes.kill(core.db, p.id);
      return { done: {} };
    }
    if (!source(core, p)) return passOver();
    const here = body.session ? core.sessions.find(body.session) : null;
    const mine = here?.app === caller.app.name ? here : null;
    if (unnamed(core, p, mine) || unnamed(core, p, openIn(core, p.browser))) return passOver();
    const over = mine ?? (p.overSession ? core.sessions.find(p.overSession) : null);
    if (over && over.account !== p.account) {
      if (over.browser) core.sessions.endInBrowser(over.browser, "switched", { account: over.account });
      else core.sessions.end(over.id, "switched");
    }
    if (p.browser) takeOver(core, p.browser, p.account);
    return { done: { code: passes.take(core.db, core.keys, p.id)! } };
  });
}

/** A pass that was taken becomes a session of this app. Inside the caller's transaction. */
function open(core: Core, caller: Caller, p: passes.Pass): Answer {
  const from = source(core, p);
  if (!from) return passOver();
  if (p.browser) takeOver(core, p.browser, p.account);
  const made = signIn.fromPass(core, caller, from, p.browser ?? undefined);
  passes.traded(core.db, p.id, made.session);
  return made.answer;
}

export function trade(core: Core, caller: Caller, body: { code: string }): Answer {
  return core.db.tx(() => {
    const p = passes.byCode(core.db, core.keys, body.code);
    if (!p || p.app !== caller.app.name) return passOver();
    if (p.session) return spoil(core, p);
    if (p.deadAt !== null || p.expiresAt <= core.db.now()) return passOver();
    return open(core, caller, p);
  });
}

// --- the browser, asked by a page on the company's domain --------------------

/** What a page's request brings: its login cookie, and what the answer sets if the browser is new. */
export type Page = { cookie: string | undefined; setCookie?: string };

/** Inside the caller's transaction. */
function remember(core: Core, page: Page): string {
  const known = browser.find(core.db, core.keys, page.cookie);
  if (known) return known;
  const made = browser.create(core.db, core.keys);
  page.setCookie = page.cookie = made.cookie;
  return made.id;
}

/** A browser that takes an account it has not open gets a new cookie value, so that an older copy opens nothing. */
function renew(core: Core, page: Page, id: string, account: string): string {
  if (!page.setCookie && openIn(core, id)?.account !== account) page.setCookie = page.cookie = browser.renew(core.db, core.keys, id);
  return id;
}

export function ask(core: Core, page: Page, body: { app: string; pass?: string }): Answer {
  return core.db.tx(() => {
    const here = openIn(core, browser.find(core.db, core.keys, page.cookie));
    if (body.pass === undefined) {
      if (!here) return { done: { signedOut: true } };
      const made = passes.make(core.db, core.keys, { account: here.account, fromSession: here.id, app: body.app, browser: here.browser! });
      return { done: { pass: made.token } };
    }
    const p = passes.byToken(core.db, core.keys, body.pass);
    // On the company's domain this is where a second use is seen: the page asks here before its server takes the pass.
    if (p && p.app === body.app && p.takenAt !== null) return spoil(core, p);
    if (!p || p.app !== body.app || !passes.open(core.db, p) || p.heldUntil !== null || !source(core, p)) return passOver();
    if (here && here.account !== p.account)
      return question(core, here.account, p.account, { switch: passes.hold(core.db, core.keys, p.id, { browser: here.browser!, session: here.id }) });
    passes.bind(core.db, p.id, renew(core, page, remember(core, page), p.account));
    return { done: { pass: body.pass } };
  });
}

/** After a sign-in by form, the app's page says which account this browser now has. */
export function set(core: Core, page: Page, body: { app: string; pass: string }): Answer {
  return core.db.tx(() => {
    const p = passes.byToken(core.db, core.keys, body.pass);
    if (!p || p.app !== body.app || !passes.open(core.db, p) || p.heldUntil !== null || !source(core, p)) return refusal("refused");
    const id = renew(core, page, remember(core, page), p.account);
    takeOver(core, id, p.account);
    core.sessions.tie(p.fromSession, id);
    passes.kill(core.db, p.id);
    return { done: {} };
  });
}

// --- the redirect, for another listed domain ---------------------------------

export function trip(
  core: Core, caller: Caller, address: string,
  body: { state: string; purpose: "ask" | "set"; path?: string; session?: string; pass?: string },
): Answer {
  const app = webApp(core, caller.app.name);
  if (!app) return refusal("refused");
  if (body.session !== undefined && body.pass !== undefined) return refusal("refused");
  return core.db.tx(() => {
    const s = body.session !== undefined ? core.sessions.find(body.session) : null;
    if (body.session !== undefined && s?.app !== app.name) return refusal("refused");
    const p = body.pass !== undefined ? passes.byToken(core.db, core.keys, body.pass) : null;
    if (p && p.app === app.name && p.takenAt !== null) return spoil(core, p);
    if (body.pass !== undefined && (!p || p.app !== app.name || !passes.open(core.db, p))) return passOver();
    const token = browser.begin(core.db, core.keys,
      { app: app.name, state: body.state, purpose: body.purpose, session: s?.id, pass: p?.id, path: path(body.path) });
    return { done: { url: `${address}/trip#${token}` } };
  });
}

export function tripOpen(core: Core, page: Page, body: { trip: string; go?: boolean }): Answer & { app?: string } {
  return core.db.tx(() => {
    const t = browser.byAddress(core.db, core.keys, body.trip);
    const app = t && webApp(core, t.app);
    if (!t || !app) return passOver();
    const home = app.address.replace(/\/$/, "");
    const back = (pass: string | null) => {
      const code = browser.spend(core.db, core.keys, t.id, pass);
      return { done: { url: `${home}/login-trip?code=${code}${t.path ? `&next=${encodeURIComponent(t.path)}` : ""}` }, app: app.name };
    };
    const here = openIn(core, browser.find(core.db, core.keys, page.cookie));

    if (t.pass) {
      const p = passes.byId(core.db, t.pass);
      if (!p || !passes.open(core.db, p)) return passOver();
      // "Stay" throws the pass away, whoever is still signed in by now.
      if (body.go === false) {
        passes.kill(core.db, p.id);
        browser.spend(core.db, core.keys, t.id, null);
        return { done: { url: `${home}${t.path ?? "/"}` }, app: app.name };
      }
      if (!source(core, p)) return passOver();
      if (here && here.account !== p.account && body.go === undefined) {
        browser.wait(core.db, t.id);
        passes.hold(core.db, core.keys, p.id, { browser: here.browser!, session: here.id });
        return { ...question(core, here.account, p.account, {}), app: app.name };
      }
      if (unnamed(core, p, here)) return passOver();
      passes.bind(core.db, p.id, renew(core, page, remember(core, page), p.account));
      passes.take(core.db, core.keys, p.id);
      return back(p.id);
    }
    // Opening an address sets no browser's account: that waits for the trade, which only the server that began the trip can
    // make, with the value it left in its own browser. An address handed to somebody else changes nothing there (R-WEB-1).
    if (t.session) {
      // The app has just signed the user in by its form: this browser is to have that account.
      const s = core.sessions.find(t.session);
      if (!s) return passOver();
      const made = passes.make(core.db, core.keys, { account: s.account, fromSession: s.id, app: app.name, browser: renew(core, page, remember(core, page), s.account) });
      return back(made.id);
    }
    if (!here || t.purpose !== "ask") return back(null);
    const made = passes.make(core.db, core.keys, { account: here.account, fromSession: here.id, app: app.name, browser: here.browser! });
    passes.take(core.db, core.keys, made.id);
    return back(made.id);
  });
}

export function tripTrade(core: Core, caller: Caller, body: { code: string; state: string }): Answer {
  return core.db.tx(() => {
    const t = browser.trade(core.db, core.keys, body.code, caller.app.name, body.state);
    if (!t) return passOver();
    if (!t.pass) return { done: { signedOut: t.session === null } };
    const p = passes.byId(core.db, t.pass);
    if (!p || p.deadAt !== null || p.session) return passOver();
    if (t.session) {
      // The sign-in by form: now the browser holds it.
      if (!source(core, p) || !p.browser) return passOver();
      takeOver(core, p.browser, p.account);
      core.sessions.tie(p.fromSession, p.browser);
      passes.kill(core.db, p.id);
      return { done: { signedOut: false } };
    }
    return open(core, caller, p);
  });
}
