// The web kit's pages: what each address shows and which call a form makes. It holds no rule; the login decides.
import type { Server } from "bun";
import { createHash, timingSafeEqual, randomBytes } from "node:crypto";
import { join } from "node:path";
import { canReceive, hints, warnings, type Warning } from "../hints";
import type { Answer } from "../say";
import { sentences } from "../say";
import { readBody } from "../front";
import { ASSETS, day, qrOf, type Look } from "./html";
import * as view from "./views";

/** Who is at the browser, as far as a call needs it. */
export type Person = { network: string; agent: string; device?: string };
/** A signed-in browser. `ref` is what the port needs for a call inside the account. */
export type Held = { user: string; session: string; name?: string; email?: string; emailUnconfirmed?: string; ref: unknown };
export type Signed = Record<string, unknown> & { user: string; session: string };

/** Where the calls go and where a browser's sign-in is kept: in the host's process, or over the network. */
export type Port = {
  look: Look;
  /** This app's own address, such as https://app.company.com. */
  origin: string;
  /** The page a signed-in user comes to. */
  home: string;
  network(req: Request, server?: Server<unknown>): string | null;
  /** R-LIM-11, the host's own pages only: 0, or for how long this network is turned away. A server's calls are counted by the login. */
  take?(network: string, name: string, account?: string): number;
  /** A page that failed: what and where, never what was sent. Only the host can write it down. */
  fault?(name: string, kind: string, place?: string): void;
  call(path: string, body: object, person: Person, held: Held | null): Promise<{ answer: Answer; device?: string }>;
  /** The sign-in behind the cookie. `gone` is a sentence to show once. `unsure`: the login can't be asked just now. */
  held(cookie: string): Promise<Held | { gone?: string; unsure?: boolean; /** A sign-out not yet confirmed. */ waiting?: boolean }>;
  /** What one sign-in for the web apps needs (R-WEB-1); left out by an app on the user's own computer. */
  web?: {
    app: string;
    /** The login's address, as the browser reaches it. */
    login(): string;
    /** Whether this app is on the company's domain, where the browser hands the login its cookie. */
    sameDomain: boolean;
    /** Ends this one session, when the same account signs in here again. */
    endOwn(held: Held): Promise<void>;
  };
  /** Keeps a new session and returns what the browser's cookie holds. */
  keep(session: Signed, person: Person): string | Promise<string>;
  /**
   * Returns a sentence for the user while the login has not confirmed it (R-SES-7). `held` is null while the login
   * can't be asked who is here: a sign-out of this app is noted and sent later, one everywhere never is.
   */
  signOut(held: Held | null, cookie: string, everywhere: boolean, person: Person): Promise<string | void>;
  /** The operator pages, in the host only (R-SEC-6). */
  operator?: {
    is(held: Held): boolean;
    /** Where they are: they answer on the login's own host name alone, so that no script of the app's pages reaches them. */
    at: string;
    page?(ask: { held: Held; path: string; get: boolean; params: URLSearchParams; data: URLSearchParams; look: Look; token: string; from: string }): { html: string; status?: number } | { go: string };
  };
  /** One row in the log for a page or a form of the login, by a fixed name (R-LOG-1). Only the host can write it. */
  seen?(name: string, status: number, ms: number): void;
  /** A link of the login's own, opened here, that belongs to another app. */
  openLink?: (token: string) => { name: string; address: string } | undefined;
};

const COOKIE = { gone: "__Host-login-gone", trip: "__Host-login-trip", asked: "__Host-login-asked", session: "__Host-login", device: "__Host-login-device", form: "__Host-login-form", step: "__Host-login-step", note: "__Host-login-note", kept: "__Host-login-kept", spent: "__Host-login-spent", confirm: "__Host-login-confirm", source: "__Host-login-source" };
const minute = 60, year = 365 * 24 * 60 * minute;

/** What a sign-in under way needs from one page to the next. Kept by the browser that began it. */
type Step = {
  signIn?: string; email?: string; next?: string;
  /** Of a provider sign-in: the secret whose digest the login got (PKCE). */
  verifier?: string;
  purpose?: "sign-in" | "sign-up" | "reset" | "confirm" | "common" | "prove" | "new-address" | "tie";
  /** Of a new address: the old one will get "Undo this change". */
  undo?: boolean;
};

const AGAIN = "Other devices are NOT signed out. Sign in and try again.";
export const signOutAgain = AGAIN;
/** The answers that say a sign-in is over for good; anything else may pass. */
export const ENDED = new Set(["signed_out", "restored", "blocked"]);

/** A path of this same app and nothing else (R-WEB-4). */
export const safeNext = (next: string | null | undefined): string | undefined =>
  next && /^\/(?![/\\])[^\\\s]*$/.test(next) ? next : undefined;

export const headersOf = (referrer: "no-referrer" | "same-origin", login = "") => ({
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "referrer-policy": referrer,
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  // A form's answer may lead on to the login's address (R-WEB-1), and a browser holds `form-action` against that too.
  "content-security-policy": `default-src 'self'; connect-src 'self'${login ? ` ${login}` : ""}; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'${login ? ` ${login}` : ""}`,
});

export function parseCookies(req: Request): Record<string, string> {
  const found: Record<string, string> = {};
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    // Only the exact name counts (R-SEC-3); the first of two is the browser's most specific.
    if (at > 0) found[part.slice(0, at).trim()] ??= part.slice(at + 1).trim();
  }
  return found;
}
/** Whether `host` is the domain or under it. */
export const onDomain = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);
export const sessionCookie = (req: Request) => parseCookies(req)[COOKIE.session];
/**
 * R-SEC-3 for your own routes: on a change the cookie counts only from the app's own page. A browser sends it from every
 * address of the company's domain.
 */
export const fromOwnPage = (req: Request, origin: string) => req.method === "GET" || req.method === "HEAD" || req.headers.get("origin") === origin;

const SOURCE = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "referrer"] as const;
/** The tags of this address and where the visitor came from, or nothing. */
function tagsOf(req: Request, params: URLSearchParams, own: string): Record<string, string> {
  const source = Object.fromEntries(SOURCE.flatMap((k) => (params.get(k) ? [[k, params.get(k)!.slice(0, 200)]] : [])));
  const from = req.headers.get("referer");
  if (req.method === "GET" && !source.referrer && from && URL.parse(from) && new URL(from).origin !== own) source.referrer = new URL(from).origin;
  return source;
}
/**
 * For a project's landing pages (R-SRC-1): the `set-cookie` that keeps the first visit's tags until the sign-up, or null if there is
 * nothing to keep. Nothing is stored for a visitor unless the project calls this.
 */
export function rememberSource(req: Request): string | null {
  const url = new URL(req.url);
  if (parseCookies(req)[COOKIE.source]) return null;
  const source = tagsOf(req, url.searchParams, url.origin);
  return Object.keys(source).length ? setCookie(COOKIE.source, pack(source), 30 * 24 * 60 * minute) : null;
}
const setCookie = (name: string, value: string, maxAge: number) =>
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
const pack = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const unpack = <T>(value: string | undefined): T | null => {
  try {
    return value ? (JSON.parse(Buffer.from(value, "base64url").toString()) as T) : null;
  } catch {
    return null;
  }
};
/** Equal texts, in the same time whatever they are: two of one length may differ in their number of bytes. */
const same = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
/** A header holds plain characters only: a path with other letters is encoded as a browser would. */
const headerSafe = (address: string) => address.replace(/[^\x21-\x7e]+/g, (part) => encodeURIComponent(part));
/** The login turned this network away (R-LIM-11): the page says it, whatever it asked for. */
class Flood extends Error {
  constructor(readonly seconds: number) {
    super("Too many requests.");
  }
}

const PAGES = new Set([
  "/sign-in", "/sign-up", "/sign-up/check", "/create-account", "/forgot", "/check-mail", "/code", "/resend", "/waiting", "/continue", "/create", "/whose",
  "/earlier", "/provider-return", "/add-email", "/account/provider", "/new-password", "/mail-link", "/account", "/account/profile", "/account/ways", "/account/devices", "/account/security", "/account/name", "/account/confirm", "/account/confirm/code", "/account/password",
  "/account/devices/end", "/account/email", "/account/email/code", "/account/secure", "/account/close", "/account/move/stop", "/keep", "/account/authenticator", "/account/passkey", "/passkey", "/second-step", "/authenticator", "/prove", "/sign-out", "/operator", "/operator/user", "/operator/new", "/operator/statistics", "/operator/status", "/login-pass", "/login-join", "/login-trip", "/login-config",
]);

/** The script and the style the pages use, all from this server. */
export async function asset(path: string, stylesheet?: string): Promise<Response | null> {
  if (!path.startsWith(ASSETS)) return null;
  const name = path.slice(ASSETS.length);
  if (name === "hints.json") return Response.json(hints(), { headers: { "cache-control": "max-age=3600" } });
  const file = Bun.file(join(import.meta.dir, "assets", name));
  if (!/^[\w-]+\.(css|js|svg)$/.test(name) || !(await file.exists())) return new Response("Not found", { status: 404 });
  // The project's own styles follow ours, so it changes what it wants without touching this folder.
  const body = name === "login.css" && stylesheet ? `${await file.text()}\n${await Bun.file(stylesheet).text()}` : file;
  return new Response(body, { headers: { "content-type": file.type, "cache-control": "max-age=3600", "x-content-type-options": "nosniff" } });
}

export function webPages(port: Port) {
  const own = new URL(port.origin).origin;

  async function logged(req: Request, server?: Server<unknown>): Promise<Response | null> {
    const started = performance.now(), path = new URL(req.url).pathname;
    let response: Response | null;
    try {
      response = await serve(req, server);
    } catch (error) {
      response = failed(error, req.method, path);
    }
    // The names are those of PAGES, never the address as it came; the waiting screen's polls are not pages, and a
    // request turned away is counted for its day without a row.
    if (response && PAGES.has(path) && path !== "/waiting" && response.status !== 429)
      port.seen?.(`${req.method === "POST" ? "form" : "page"} ${path}`, response.status, performance.now() - started);
    return response;
  }

  function failed(error: unknown, method: string, path: string): Response {
    // A script's post waits for JSON.
    const script = method === "POST" && (path === "/login-pass" || path === "/login-trip" || path === "/mail-link" || path === "/sign-up/check");
    const json = (say: string, status: number, more: Record<string, string> = {}) =>
      new Response(JSON.stringify({ say }), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...more } });
    if (error instanceof Flood) {
      const after = { "retry-after": String(error.seconds) };
      return script ? json(sentences.too_many, 429, after)
        : new Response(view.busy(port.look), { status: 429, headers: { ...headersOf("same-origin"), ...after } });
    }
    const kind = error instanceof Error ? error.name : "Error";
    const place = error instanceof Error ? error.stack?.split("\n").find((line) => line.includes("/login/"))?.trim().replace(/^.*\/login\//, "").slice(0, 100) : undefined;
    console.error(`A page failed: ${kind} at ${place ?? "?"}`);
    port.fault?.(`${method === "POST" ? "form" : "page"} ${PAGES.has(path) ? path : "?"}`, kind, place);
    return script ? json(sentences.invalid, 500) : new Response(view.broke(port.look), { status: 500, headers: headersOf("same-origin") });
  }

  async function serve(req: Request, server?: Server<unknown>): Promise<Response | null> {
    const url = new URL(req.url), path = url.pathname;
    if (path.startsWith(ASSETS)) return asset(path, port.look.stylesheet);
    if (!PAGES.has(path)) return null;
    const get = req.method === "GET" || req.method === "HEAD";
    if (!get && req.method !== "POST") return new Response("Not allowed", { status: 405 });
    const network = port.network(req, server);
    if (network === null) return new Response("This request was refused.", { status: 403 });
    const jar = parseCookies(req);
    // This page's own copy: a second sentence belongs to one answer.
    const look = { ...port.look };
    const out: string[] = [];
    const put = (name: string, value: string, maxAge: number) => out.push(setCookie(name, value, maxAge));
    const drop = (name: string) => put(name, "", 0);
    const formToken = jar[COOKIE.form] || randomBytes(18).toString("base64url");
    // Every page shown keeps it a day longer, so that a browser in use never has its form refused for its age.
    if (get || !jar[COOKIE.form]) put(COOKIE.form, formToken, 24 * 60 * minute);

    const respond = (body: string | null, status: number, headers: Record<string, string>) => {
      const all = new Headers(headers);
      for (const cookie of out) all.append("set-cookie", cookie);
      return new Response(body, { status, headers: all });
    };
    const web = port.web, login = web ? new URL(web.login()).origin : "";
    const html = (text: string, status = 200) => respond(text, status, headersOf(path === "/mail-link" || path === "/login-pass" ? "no-referrer" : "same-origin", login));
    const go = (location: string) => respond(null, 303, { location: headerSafe(location), "cache-control": "no-store" });
    const plain = (text: string, status = 200) => respond(text, status, { "content-type": "text/plain", "cache-control": "no-store" });

    // A form is taken only from this app's own page, with the token that page was given (R-SEC-3).
    const sent = get ? "" : await readBody(req);
    if (sent === null) return plain("That is too much to send.", 413);
    const data = new URLSearchParams(sent);
    const val = (name: string) => data.get(name) ?? "";
    if (!get && (req.headers.get("origin") !== own || !jar[COOKIE.form] || !same(val("form"), jar[COOKIE.form]!))) {
      const say = "This request was refused. Reload the page and try again.";
      // A script's post waits for JSON.
      if (["/login-pass", "/login-trip", "/mail-link", "/passkey", "/sign-up/check"].includes(path)) return respond(JSON.stringify({ say }), 403, { "content-type": "application/json", "cache-control": "no-store" });
      const [href, where] = path === "/sign-up" || path === "/create-account" ? ["/sign-up", "sign up"]
        : path === "/forgot" || path === "/authenticator" ? ["/forgot", "forgot password"]
          : path.startsWith("/account") || path === "/sign-out" || path === "/prove" ? ["/account", "account"]
            : path.startsWith("/operator") ? ["/operator", "users"] : ["/sign-in", "sign in"];
      return html(view.refused(look, { href, where }), 403);
    }

    const person: Person = { network, agent: req.headers.get("user-agent") ?? "", device: jar[COOKIE.device] };
    const cookie = jar[COOKIE.session];
    let held: Held | null = null, gone: string | undefined, unsure = false, waiting = false;
    if (cookie) {
      const found = await port.held(cookie);
      if ("user" in found) held = found;
      else {
        unsure = !!found.unsure;
        gone = found.gone;
        waiting = !!found.waiting;
        // Until a sign-out is confirmed the cookie stays: it opens nothing, and nothing signs in again by itself (R-SES-7).
        if (!unsure && !waiting) drop(COOKIE.session);
        // Why it ended waits for the sign-in form, however many pages and checks come before it (R-RST-2).
        if (gone) put(COOKIE.gone, pack({ say: gone }), 30 * 24 * 60 * minute);
      }
    }
    // Whoever is signed in is counted by their account, whatever the page (R-LIM-11).
    if (port.take) {
      const ms = port.take(network, `${req.method === "POST" ? "form" : "page"} ${path}`, held?.user);
      if (ms) throw new Flood(Math.ceil(ms / 1000));
    }
    const step = unpack<Step>(jar[COOKIE.step]) ?? {};
    const keepStep = (s: Step) => put(COOKIE.step, pack(s), 30 * minute);
    const note = unpack<{ say: string }>(jar[COOKIE.note])?.say;
    const say = (text: string) => put(COOKIE.note, pack({ say: text }), 5 * minute);
    // The pages that only pass on to another leave what is to be said for that one.
    if (note && get && !["/waiting", "/login-join", "/login-trip", "/login-config"].includes(path)) drop(COOKIE.note);

    const call = async (at: string, body: object, as: Held | null = held) => {
      const { answer, device } = await port.call(at, body, person, as);
      if ("no" in answer && answer.flood) throw new Flood(answer.wait ?? 60);
      if (device) {
        put(COOKIE.device, device, year);
        person.device = device;
      }
      return answer;
    };

    // --- what an answer leads to ---
    const home = () => step.next ?? port.home;
    /** The session an answer carries goes into the cookie; whoever was signed in here before is replaced (R-SES-8). */
    /**
     * The link of a confirmation that waited for this sign-in (R-MAIL-2). Asked with the new session; whether it did is
     * the login's to say, and another account's sign-in leaves it waiting.
     */
    const confirmNow = async (as: Held): Promise<boolean> => {
      const token = unpack<{ token: string }>(jar[COOKIE.confirm])?.token;
      if (!token) return false;
      const answer = await call("/api/link", { token }, as);
      if ("ask" in answer) return false;
      drop(COOKIE.confirm);
      if ("done" in answer) say("Your email is confirmed.");
      return "done" in answer;
    };
    const signedIn = async (session: Signed): Promise<boolean> => {
      if (jar[COOKIE.gone]) drop(COOKIE.gone);
      // Another account that was open goes, in this whole browser; the same one only swaps its session here (R-SES-8).
      if (cookie && held && held.session !== session.session) {
        if (web && held.user === session.user) await web.endOwn(held);
        else await port.signOut(held, cookie, false, person);
      }
      const kept = await port.keep(session, person);
      put(COOKIE.session, kept, 180 * 24 * 60 * minute);
      drop(COOKIE.step);
      if (!jar[COOKIE.confirm]) return false;
      const now = await port.held(kept);
      return "user" in now && confirmNow(now);
    };
    /** After a sign-in by form the login is told which account this browser has, then on to the page. */
    const arrive = (next: string) => (web ? `/login-join?next=${encodeURIComponent(next)}` : next);
    /** Where an answer that is not a refusal goes. null: the page that made the call shows it itself. */
    async function lead(answer: Answer, at: Step): Promise<string | null> {
      if ("done" in answer) {
        const done = answer.done as { session?: Signed & { offer?: string; said?: string; email_unconfirmed?: string }; proved?: string; connected?: string };
        if (done.connected) {
          drop(COOKIE.step);
          say("Connected.");
          return "/account/ways";
        }
        if (done.session) {
          const confirmed = await signedIn(done.session);
          // In by mail with the second step on, or back with the app alone: the account screen, and what to do there.
          const hint = done.session.offer === "second_step_off" ? "You came in by email. Turn the second step off, or set the app up again."
            : done.session.offer === "new_password" && done.session.way === "authenticator" ? "You came in with your authenticator app. Choose a new password." : "";
          if (hint) {
            say(hint);
            return arrive("/account/ways");
          }
          if (confirmed) return arrive("/account/profile");
          if (done.session.offer === "confirm_email") {
            keepStep({ purpose: "confirm", email: done.session.email_unconfirmed ?? at.email, next: at.next });
            return arrive("/check-mail");
          }
          if (done.session.said) {
            say(done.session.said);
            return arrive("/account");
          }
          return arrive(at.next ?? port.home);
        }
        drop(COOKIE.step);
        if (done.proved && held && await confirmNow(held)) return "/account/profile";
        if (done.proved && (!at.next || sectionOf(at.next))) say("Confirmed. Make your change now.");
        return done.proved ? at.next ?? "/account" : null;
      }
      if (!("ask" in answer)) return null;
      const next: Step = { ...at, signIn: answer.signIn ?? at.signIn };
      if (answer.ask === "code") {
        if (answer.why === "common_password") next.purpose = "common";
        if (answer.why === "provider") Object.assign(next, { purpose: "tie", email: answer.email });
        keepStep(next);
        return "/check-mail";
      }
      const pages: Record<string, string> = { create: "/create", whose: "/whose", earlier_way: "/earlier", new_password: "/new-password", second_step: "/second-step", fresh_proof: "/prove", keep: "/keep" };
      if (answer.ask === "email") next.email = answer.email ?? "";
      const to = answer.ask === "email" ? "/add-email" : pages[answer.ask];
      if (!to) return null;
      if (answer.ask !== "fresh_proof") keepStep(next);
      return to;
    }
    const refusalOf = (answer: Answer) => {
      if ("no" in answer) look.also = answer.also;
      return "no" in answer ? answer : null;
    };
    const warningsOf = (answer: Answer) => {
      const found = "ask" in answer && answer.ask === "accept" ? (answer.warnings as Warning[]) : undefined;
      look.also = found?.find((w) => w.more)?.more;
      return found;
    };

    // --- one sign-in for the web apps (R-WEB-1, R-WEB-2) ---
    // None by itself while a confirmation waits: a pass proves nothing, so the form is what has to show (R-MAIL-2).
    /** Returns the login's address to send the browser to, or null if it gave none. */
    async function startTrip(of: { purpose: "ask" | "set"; session?: string; pass?: string }, next: string): Promise<string | null> {
      const state = randomBytes(18).toString("base64url");
      const answer = await call("/api/web/trip", { state, ...of }, null);
      if (!("done" in answer)) return null;
      put(COOKIE.trip, pack({ state, next }), 10 * minute);
      return answer.done.url as string;
    }
    const json = (body: object) => respond(JSON.stringify(body), 200, { "content-type": "application/json", "cache-control": "no-store" });
    const sorry = (answer: Answer) => json({ say: "no" in answer ? answer.say : "Something went wrong. Open the link again." });

    if (path === "/login-config") {
      return json({
        ask: !!web && web.sameDomain && !held && !waiting && !unsure && !jar[COOKIE.confirm], login, app: web?.app, form: formToken, home: port.home,
      });
    }
    if (web && path === "/login-join") {
      const next = safeNext(url.searchParams.get("next")) ?? port.home;
      if (!held) return go(next);
      // `top`: the browser did not keep the cookie that a page's request set, so it goes to the login itself (R-WEB-1).
      if (!web.sameDomain || url.searchParams.has("top")) return go((await startTrip({ purpose: "set", session: held.session }, next)) ?? next);
      const answer = await call("/api/web/pass", { app: web.app });
      return "done" in answer ? html(view.join(port.look, { login, app: web.app, pass: answer.done.pass as string, next })) : go(next);
    }
    if (web && path === "/login-pass") {
      const next = safeNext(get ? url.searchParams.get("next") : val("next")) ?? port.home;
      if (get) return html(view.arrival(port.look, { login, app: web.app, form: formToken, next, same: web.sameDomain ? "1" : "" }));
      let code: string | undefined;
      if (val("switch")) {
        const answer = await call("/api/web/pass/answer", { switch: val("switch"), go: !!val("go"), ...(held ? { session: held.session } : {}) }, null);
        if (!("done" in answer)) return sorry(answer);
        code = answer.done.code as string | undefined;
        // "Stay": the app opens as before.
        if (!code) return json({ next });
      } else if (val("trip")) {
        const to = await startTrip({ purpose: "set", pass: val("pass") }, next);
        return to ? json({ next: to }) : sorry({ no: "refused", say: "That link is over. Open the app again." });
      } else {
        const answer = await call("/api/web/pass/take", { pass: val("pass"), ...(held ? { session: held.session } : {}) }, null);
        if ("ask" in answer) return json({ ask: { from: answer.from, to: answer.to, switch: answer.switch } });
        if (!("done" in answer)) return sorry(answer);
        code = answer.done.code as string;
      }
      const answer = await call("/api/web/pass/trade", { code }, null);
      if (!("done" in answer)) return sorry(answer);
      await signedIn(answer.done.session as Signed);
      return json({ next });
    }
    if (web && path === "/login-trip") {
      if (get) return html(view.returning(port.look, formToken));
      const trip = unpack<{ state: string; next: string }>(jar[COOKIE.trip]);
      const next = safeNext(trip?.next) ?? port.home;
      drop(COOKIE.trip);
      const answer = trip ? await call("/api/web/trip/trade", { code: val("code"), state: trip.state }, null) : null;
      if (answer && "done" in answer && answer.done.session) {
        await signedIn(answer.done.session as Signed);
        return json({ next });
      }
      // Nobody is signed in at the login: show the form, and don't ask again right away.
      if (held) return json({ next });
      put(COOKIE.asked, "1", minute);
      return json({ next: next === port.home ? "/sign-in" : `/sign-in?next=${encodeURIComponent(next)}` });
    }

    const offersPasskey = (ways: Answer) => "done" in ways && (ways.done.ways as { id: string }[]).some((w) => w.id === "passkey");
    const offersProviders = (ways: Answer) =>
      "done" in ways && !look.solo ? (ways.done.ways as { id: string; group: number }[]).filter((w) => w.group === 3).map((w) => w.id) : [];

    /** The fresh proof, which leads back to where the change was asked. */
    const proveAt = (next?: string) => (next ? `/prove?next=${encodeURIComponent(next)}` : "/prove");

    /** To the provider's page. What this browser needs to finish stays in its step cookie. */
    async function leave(name: string, at: Step, path: "/api/provider/start" | "/api/account/provider/connect", more: object): Promise<Response | null> {
      const verifier = randomBytes(32).toString("base64url");
      const answer = await call(path, { provider: name, challenge: createHash("sha256").update(verifier).digest("base64url"), return: `${port.origin}/provider-return`, ...more });
      if ("ask" in answer && answer.ask === "fresh_proof") return go(proveAt(at.next));
      if (!("done" in answer)) return null;
      keepStep({ ...at, signIn: answer.done.signIn as string, verifier });
      return html(view.leaving(look, answer.done.url as string, name));
    }

    // --- the two forms ---
    // What the first visit brought wins, if the project kept it; else what this address carries.
    const sourceFrom = (params: URLSearchParams) => unpack<Record<string, string>>(jar[COOKIE.source]) ?? tagsOf(req, params, own);
    const query = () => {
      const keep = new URLSearchParams(url.search);
      keep.delete("way");
      const text = keep.toString();
      return text ? `?${text}` : "";
    };
    const entryBase = async (params: URLSearchParams, side?: "sign-in" | "sign-up") => {
      // Named only when the form is shown, so that views are counted apart from a submit's lookups.
      const ways = await call("/api/ways", side ? { side } : {});
      return {
        token: formToken, once: randomBytes(9).toString("base64url"), query: query(), source: sourceFrom(params), passkey: offersPasskey(ways), providers: offersProviders(ways),
        signUp: "done" in ways ? ways.done.signUp !== false : true,
      };
    };

    // A field of the sign-up form was left: what the login already knows is said under it (R-IN-4). Where the login does
    // not answer, or at a limit, nothing is said and the press of "Create account" decides.
    if (path === "/sign-up/check") {
      if (get) return go("/sign-up");
      const email = val("email").trim(), password = val("password");
      const answer = await call("/api/sign-up/check", email ? { email } : { password });
      if ("ask" in answer) return json({ say: (answer.warnings as Warning[])[0]!.say });
      const said = "no" in answer && (answer.no === "taken" || answer.no === "closed_signup" || answer.no === "invalid") ? answer : undefined;
      return json(said ? { say: said.say, signIn: said.no === "taken" } : {});
    }

    if (path === "/sign-in" || path === "/sign-up" || path === "/create-account") {
      const up = path !== "/sign-in", show = up ? view.signUp : view.signIn;
      const next = safeNext(url.searchParams.get("next"));
      if (get) {
        if (held) return go(next ?? port.home);
        if (unsure) return html(view.unavailable(look), 503);
        const kept = gone ?? unpack<{ say: string }>(jar[COOKIE.gone])?.say;
        // On another listed domain, opening this page counts as pressing "Sign in": to the login and straight back (R-WEB-1).
        if (!up && web && !web.sameDomain && !waiting && !jar[COOKIE.asked] && !jar[COOKIE.confirm] && !note && !kept) {
          const to = await startTrip({ purpose: "ask" }, next ?? port.home);
          if (to) return go(to);
        }
        if (jar[COOKIE.asked]) drop(COOKIE.asked);
        // Where to go after, kept for the mailed link and the code. A sign-in under way stays, with its page: its mail may
        // still be opened here, however often the form was opened since. A new request replaces it.
        if (next) keepStep({ ...step, next });
        else if (step.next && !step.signIn) keepStep({ ...step, next: undefined });
        if (kept) drop(COOKIE.gone);
        return html(show(look, { ...(await entryBase(url.searchParams, up ? "sign-up" : "sign-in")), email: url.searchParams.get("email") ?? "", way: url.searchParams.get("way") ?? "", notice: kept ?? note, ask: true }));
      }
      const way = val("way") === "link" ? "link" : "password";
      const email = (val("use") || val("email")).trim(), password = val("password");
      const source = sourceFrom(data), base = await entryBase(data);
      // A page that shows a password again spends the form that asked for it. A browser may send that form once more, on
      // "Back" after a sign-out: nothing typed comes back then, and nothing is tried.
      const spent = (jar[COOKIE.spent] ?? "").split(".").filter(Boolean), once = val("once");
      if (once && spent.includes(once)) return html(show(look, { ...base, way }), 200);
      const again = async (more: Partial<view.Entry>, status = 422) => {
        const entry = { ...base, way, email, password, ...more };
        if (once && entry.password) put(COOKIE.spent, [once, ...spent].slice(0, 12).join("."), 24 * 60 * minute);
        return html(show(look, entry), status);
      };
      if (val("provider")) {
        const next = safeNext(url.searchParams.get("next")) ?? (step.signIn ? undefined : step.next);
        return (await leave(val("provider"), { next }, "/api/provider/start", { source })) ?? again({ emailError: "That isn’t available right now." });
      }
      if (val("use")) return again({}, 200);
      if (val("choose")) return again({ password: "" }, 200);
      // "Sign in" under a taken address on the sign-up form: the sign-in form with what was typed, and nothing tried yet.
      if (val("carry")) return again({ carried: true }, 200);
      if (!email) return again({ emailError: "Enter your email address." });
      // A page asked for with a mail that is out belongs to that address: another one does not inherit it.
      const after = safeNext(url.searchParams.get("next")) ?? (!step.signIn || step.email === email ? step.next : undefined);
      const at: Step = { email, next: after, purpose: up ? "sign-up" : "sign-in" };
      let answer: Answer;
      if (up) {
        // "Continue anyway" was about the address it was said of.
        const accept = val("accept").split(" ").filter((id) => id && (id !== "doubtful_email" || val("warned") === email));
        answer = await call("/api/sign-up", { email, ...(way === "password" && password ? { password } : {}), accept, source });
      } else if (way === "link" || !password) {
        answer = await call("/api/sign-in/code", { email, purpose: "sign-in", source });
      } else {
        answer = await call("/api/sign-in/password", { email, password, source });
      }
      const to = await lead(answer, at);
      if (to) return go(to);
      const warnings = warningsOf(answer);
      // The page that warns of the password still says what leaving the address said: it had the account then.
      if (warnings) return again({ warnings, ...(up && val("taken") === email ? { emailError: sentences.taken, taken: true } : {}) }, 200);
      const no = refusalOf(answer);
      return again({
        ...(no?.field === "password" ? { passwordError: no.say, password: no.no === "wrong" ? "" : password } : { emailError: no?.say, taken: no?.no === "taken" }),
      }, no?.no === "limit" ? 429 : 422);
    }

    if (path === "/forgot") {
      if (get) await call("/api/ways", { side: "forgot" });
      if (get) return html(view.forgot(look, { token: formToken, email: url.searchParams.get("email") ?? "" }));
      const email = (val("use") || val("email")).trim();
      if (val("use") || !email) return html(view.forgot(look, { token: formToken, email, error: email ? undefined : "Enter your email address." }), email ? 200 : 422);
      // This call has no warnings of its own.
      const doubts = !canReceive(email) ? [] : warnings(email, undefined).filter((w) => !(val("accept").includes(w.id) && val("warned") === email));
      if (doubts.length) return html(view.forgot(look, { token: formToken, email, warnings: doubts }));
      const answer = await call("/api/sign-in/code", { email, purpose: "reset" });
      const to = await lead(answer, { email, purpose: "reset" });
      return to ? go(to) : html(view.forgot(look, { token: formToken, email, error: refusalOf(answer)?.say }), 422);
    }

    // --- the steps of a sign-in ---
    const checkMail = (more: { error?: string; said?: string } = {}, status = 200) =>
      html(view.checkMail(look, {
        token: formToken, email: step.email ?? "", purpose: step.purpose ?? "sign-in", undo: step.undo, from: step.next,
        old: step.purpose === "new-address" && held ? held.email ?? held.emailUnconfirmed : undefined, ...more,
      }), status);
    const signInAgain = () => {
      drop(COOKIE.step);
      return go("/sign-in");
    };

    if (path === "/check-mail") {
      if (step.purpose === "new-address") {
        const changed = held?.email && same(held.email, step.email ?? "");
        return held ? (changed ? go("/continue") : checkMail({ said: note })) : signInAgain();
      }
      if (step.purpose === "confirm") return held ? (held.email ? go("/continue") : checkMail({ said: note })) : signInAgain();
      return step.signIn ? checkMail({ said: note }) : go(held ? port.home : "/sign-in");
    }
    if (path === "/waiting" && url.searchParams.get("for") === "account") return plain(held?.user ?? (unsure ? "unsure" : "ended"));
    if (path === "/waiting") {
      const kind = url.searchParams.get("for");
      // Another tab that confirmed the new address has dropped the step: then the account screen says how things stand.
      const done = kind === "confirm" ? !!held?.email : kind === "address" ? !!held?.email && (!step.email || same(held.email, step.email)) : !!held && !jar[COOKIE.step];
      return plain(done ? "done" : "wait");
    }
    if (path === "/continue") {
      drop(COOKIE.step);
      return go(held ? arrive(home()) : "/sign-in");
    }
    if (path === "/code" || path === "/resend") {
      if (get) return go("/check-mail");
      if (path === "/resend" && step.purpose === "new-address") {
        if (!held) return signInAgain();
        const answer = await call("/api/account/email", { email: step.email ?? "", accept: ["doubtful_email"] });
        if ("ask" in answer && answer.ask === "fresh_proof") return go("/prove");
        if (refusalOf(answer)) return checkMail({ error: refusalOf(answer)!.say }, 429);
        say("Sent again. Only the newest mail works.");
        return go("/check-mail");
      }
      if (path === "/resend" && step.purpose === "confirm") {
        const answer = await call("/api/account/confirm", {});
        if (refusalOf(answer)) return checkMail({ error: refusalOf(answer)!.say }, 429);
        say("Sent again. Only the newest mail works.");
        return go("/check-mail");
      }
      if (!step.signIn) return signInAgain();
      const answer = path === "/code"
        ? await call("/api/code", { signIn: step.signIn, code: val("code") })
        : await call("/api/sign-in/code", { signIn: step.signIn });
      const to = await lead(answer, step);
      if (to && path === "/resend") say("Sent again. Only the newest mail works.");
      if (to) return go(to);
      const no = refusalOf(answer);
      return checkMail({ error: no?.say }, no?.no === "limit" ? 429 : 422);
    }

    if (path === "/keep") {
      if (!step.signIn) return signInAgain();
      if (get) return html(view.keepAccount(look, { token: formToken, email: step.email ?? "" }));
      const keep = val("keep") === "yes";
      const answer = await call("/api/sign-in/keep", { signIn: step.signIn, keep });
      if (!keep && "done" in answer) {
        say("Your account stays closed.");
        return signInAgain();
      }
      const to = await lead(answer, step);
      if (to) return go(to);
      say(refusalOf(answer)?.say ?? "Try again.");
      return signInAgain();
    }
    if (path === "/create") {
      if (!step.signIn) return signInAgain();
      const o = { token: formToken, email: step.email ?? "" };
      if (get) return html(view.noAccount(look, o));
      const answer = await call("/api/sign-in/create", { signIn: step.signIn });
      const to = await lead(answer, step);
      return to ? go(to) : html(view.noAccount(look, { ...o, error: refusalOf(answer)?.say }), 422);
    }
    if (path === "/whose") {
      if (!step.signIn) return signInAgain();
      if (get) return html(view.whose(look, { token: formToken, email: step.email ?? "" }));
      const answer = await call("/api/sign-in/whose", { signIn: step.signIn, mine: val("mine") === "yes" });
      const to = await lead(answer, step);
      if (to) return go(to);
      if (refusalOf(answer)) say(refusalOf(answer)!.say);
      return signInAgain();
    }
    if (path === "/provider-return") {
      // Opening it changes nothing: the page sends the code on as a form of its own (R-SEC-3).
      if (get) {
        const code = url.searchParams.get("code");
        if (code && step.signIn) return html(view.providerBack(look, { token: formToken, code }));
        if (url.searchParams.get("error")) say("That sign-in was cancelled.");
        return go(held ? safeNext(step.next) ?? "/account" : "/sign-in");
      }
      if (!step.signIn || !step.verifier) return signInAgain();
      const answer = await call("/api/provider/return", { signIn: step.signIn, code: val("code"), verifier: step.verifier });
      const to = await lead(answer, step);
      if (to) return go(to);
      drop(COOKIE.step);
      say(refusalOf(answer)?.say ?? "Try again.");
      return go(held ? safeNext(step.next) ?? "/account" : "/sign-in");
    }
    if (path === "/add-email") {
      if (!step.signIn) return signInAgain();
      const o = { token: formToken, email: (val("use") || val("email")).trim() };
      if (get) return html(view.addEmail(look, { ...o, email: step.email ?? "" }));
      if (val("use")) return html(view.addEmail(look, o));
      if (!val("skip") && !o.email) return html(view.addEmail(look, { ...o, error: "Enter your email address." }), 422);
      // "Continue anyway" was about the address it was said of.
      const accept = val("warned") === o.email ? val("accept").split(" ").filter(Boolean) : [];
      const answer = await call("/api/sign-in/email", val("skip") ? { signIn: step.signIn, skip: true } : { signIn: step.signIn, email: o.email, accept });
      const to = await lead(answer, { ...step, email: o.email });
      if (to) return go(to);
      const warning = warningsOf(answer)?.[0];
      return html(view.addEmail(look, warning ? { ...o, warning } : { ...o, error: refusalOf(answer)?.say }), warning ? 200 : 422);
    }
    if (path === "/earlier") {
      if (!step.signIn) return signInAgain();
      const ways = await call("/api/ways", {});
      const o = { token: formToken, email: step.email ?? "", passkey: offersPasskey(ways), providers: offersProviders(ways) };
      if (get) return html(view.earlierWay(look, o));
      if (val("provider")) return (await leave(val("provider"), step, "/api/provider/start", { signIn: step.signIn })) ?? signInAgain();
      const answer = await call("/api/sign-in/password", { signIn: step.signIn, password: val("password") });
      const to = await lead(answer, step);
      return to ? go(to) : html(view.earlierWay(look, { ...o, error: refusalOf(answer)?.say }), 422);
    }
    if (path === "/new-password") {
      if (!step.signIn) return signInAgain();
      const o = { token: formToken, email: step.email ?? "", reset: step.purpose === "reset" };
      if (get || val("choose")) return html(view.newPassword(look, o));
      const password = val("password"), accept = val("accept").split(" ").filter(Boolean);
      if (!val("skip") && !password) return html(view.newPassword(look, { ...o, error: "Enter a password." }), 422);
      const answer = await call("/api/sign-in/new-password", val("skip") ? { signIn: step.signIn, skip: true } : { signIn: step.signIn, password, accept });
      const warning = warningsOf(answer)?.[0];
      if (warning) return html(view.newPassword(look, { ...o, password, warning }));
      const to = await lead(answer, step);
      return to ? go(to) : html(view.newPassword(look, { ...o, error: refusalOf(answer)?.say }), 422);
    }

    if (path === "/mail-link") {
      if (get) return html(view.linkOpened(look, { token: formToken }));
      const token = val("token");
      const answer = await call("/api/link", { token, ...(step.signIn ? { signIn: step.signIn } : {}), ...(val("tap") ? { tap: true } : {}) });
      const reply = (body: { next: string } | { panel: string }) => respond(JSON.stringify(body), 200, { ...headersOf("no-referrer"), "content-type": "application/json" });
      if ("ask" in answer && answer.ask === "show_code" && answer.email) {
        // Kept for the sign-in that follows, which finishes it.
        put(COOKIE.confirm, pack({ token }), 30 * minute);
        const address = answer.email.toLowerCase();
        const here = held && [held.email, held.emailUnconfirmed].some((e) => e?.trim().toLowerCase() === address);
        const to = held ? (here ? "/prove?next=%2Faccount%2Fprofile" : null) : `/sign-in?email=${encodeURIComponent(answer.email)}`;
        return reply({ panel: view.linkSignIn(answer.email, to) });
      }
      if ("ask" in answer && answer.ask === "show_code") return reply({ panel: answer.tap ? view.linkTap(answer.tap) : view.linkCode(answer.code!, port.openLink?.(token)) });
      const said = "done" in answer ? (answer.done as { said?: string }).said : undefined;
      if (said) return reply({ panel: view.linkTapped(said) });
      if ("no" in answer) return reply(held ? { next: port.home } : { panel: view.linkSaid(answer.say) });
      const to = await lead(answer, step);
      if (to) return reply({ next: to });
      say(step.purpose === "new-address" ? "Your email is changed." : "Email confirmed.");
      drop(COOKIE.step);
      return reply({ next: "/account/profile" });
    }

    if (path === "/second-step") {
      if (!step.signIn) return signInAgain();
      const o = { token: formToken, account: step.purpose === "prove", from: step.next };
      if (get) return html(view.secondStep(look, o));
      const answer = val("mail") ? await call("/api/sign-in/code", { signIn: step.signIn }) : await call("/api/sign-in/second-step", { signIn: step.signIn, code: val("code") });
      const to = await lead(answer, step);
      return to ? go(to) : html(view.secondStep(look, { ...o, error: refusalOf(answer)?.say }), 422);
    }
    if (path === "/authenticator") {
      if (held) return go("/account");
      if (get) return html(view.byApp(look, { token: formToken }));
      const email = val("email").trim(), o = { token: formToken, email };
      if (!email) return html(view.byApp(look, { ...o, emailError: "Enter your email address." }), 422);
      const answer = await call("/api/authenticator/sign-in", { email, code: val("code") });
      const to = await lead(answer, { email, purpose: "sign-in" });
      if (to) return go(to);
      const no = refusalOf(answer);
      return html(view.byApp(look, { ...o, ...(no?.field === "email" ? { emailError: no.say } : { error: no?.say }) }), no?.no === "limit" ? 429 : 422);
    }

    // --- passkeys: the script's requests, one to begin and one with what the system answered ---
    if (path === "/passkey") {
      if (get) return go(held ? "/account" : "/sign-in");
      const what = val("do"), options = (answer: Answer) => ("done" in answer ? json({ options: answer.done.options as object }) : null);
      const said = (answer: Answer) => json({ say: !("no" in answer) ? "Something went wrong. Try again." : answer.no === "link_over" ? "That took too long. Try again." : answer.say });
      let credential: object | undefined;
      try {
        credential = val("credential") ? (JSON.parse(val("credential")) as object) : undefined;
      } catch {
        return said({ no: "invalid", say: "Something went wrong. Try again." });
      }
      if (what === "add-begin" || what === "add") {
        // For the account the page showed, and only while it is the one signed in (R-SES-9).
        if (!held || val("as") !== held.user) return json({ next: "/account" });
        const answer = what === "add-begin" ? await call("/api/account/passkey/options", {}) : await call("/api/account/passkey/add", { credential: credential ?? {} });
        if ("ask" in answer && answer.ask === "fresh_proof") return json({ next: "/prove?next=%2Faccount%2Fways" });
        if (what === "add-begin") return options(answer) ?? said(answer);
        if (!("done" in answer)) return said(answer);
        say("Passkey added.");
        return json({ next: "/account/ways" });
      }
      if (what === "begin") {
        const under = val("kind") === "step" ? step.signIn : undefined;
        if (val("kind") === "step" && !under) return json({ next: "/sign-in" });
        const answer = await call("/api/passkey/options", under ? { signIn: under } : {});
        if (!("done" in answer)) return said(answer);
        const next = safeNext(url.searchParams.get("next")) ?? step.next;
        keepStep(under ? step : { signIn: answer.done.signIn as string, purpose: "sign-in", next });
        return options(answer)!;
      }
      if (!step.signIn) return json({ next: "/sign-in" });
      const answer = await call("/api/passkey/verify", { signIn: step.signIn, credential: credential ?? {} });
      const to = await lead(answer, step);
      return to ? json({ next: to }) : said(answer);
    }

    // --- the account ---
    if (path === "/sign-out") {
      if (get) return go("/account");
      if (held && val("as") !== held.user) return switched();
      // While nobody can tell who is here, the cookie's sign-in is still the one to end.
      const everywhere = !!val("everywhere");
      // A sign-in that has ended already can't end the others: nothing is claimed that did not happen.
      const pending = cookie && (held || unsure) ? await port.signOut(held, cookie, everywhere, person) : everywhere ? AGAIN : undefined;
      // Until the sign-out of this app is confirmed the cookie stays, so that nothing signs in again by itself (R-SES-7).
      const left = cookie ? await port.held(cookie) : {};
      if (!("waiting" in left)) drop(COOKIE.session);
      drop(COOKIE.step);
      const then = val("then");
      if (pending) say(pending);
      else if (then !== "sign-in") say(everywhere ? "Signed out on all devices." : "You’re signed out.");
      return go("/sign-in");
    }
    function switched() {
      say("You switched accounts. Reload this page.");
      return go("/account");
    }
    // The way back from here is to the app's own page; with none, to the sign-in form.
    const wayBack = port.home === "/account" ? { href: "/sign-in", where: "sign in" } : { href: port.home, where: look.company };
    if (unsure) return html(view.unavailable(look, wayBack), 503);
    const forOperators = path === "/operator" || path.startsWith("/operator/");
    if (forOperators && !port.operator?.page) return plain("Not found", 404);
    if (!held) {
      if (forOperators) return go(`/sign-in?next=${encodeURIComponent(get ? `${path}${url.search}` : "/operator")}`);
      // The account screen and closing have addresses to link to: they ask for a sign-in and come back (R-ACC-6).
      return go(path === "/account" || (get && (path === "/account/close" || sectionOf(path))) ? `/sign-in?next=${encodeURIComponent(path)}` : "/sign-in");
    }
    if (!get && path !== "/prove" && path !== "/account/confirm/code" && path !== "/account/email/code" && val("as") !== held.user) return switched();

    const account = async (more: Partial<view.AccountPage> = {}, status = 200) => {
      const answer = await call("/api/account", {});
      // Only an ended sign-in leads back to the form. A login that can't be reached is said, with a way to try again.
      if (!("done" in answer)) return "no" in answer && ENDED.has(answer.no) ? signInAgain() : html(view.unavailable(look, wayBack), 503);
      const ways = await call("/api/ways", {}), passkeys = offersPasskey(ways), providers = offersProviders(ways);
      return html(view.account(look, { token: formToken, a: answer.done.account as view.AccountView, home: port.home, passkeys, providers, notice: note, operator: port.operator?.is(held!) ? port.operator.at : undefined, ...more }), status);
    };

    if (forOperators) {
      const shown = port.operator!.page!({ held, path, get, params: url.searchParams, data, look, token: formToken, from: network });
      return "go" in shown ? go(shown.go) : html(shown.html, shown.status);
    }
    if (path === "/account") return account();
    const section = sectionOf(path);
    if (section) return account({ section });
    /** A change that wants a fresh proof comes back to the section it was made in. */
    const proveFor = (from: view.Section) => go(proveAt(`/account/${from}`));
    if (path === "/prove") {
      const email = held.email ?? held.emailUnconfirmed ?? "";
      const o = { token: formToken, email };
      const begin = async () => {
        const answer = await call("/api/account/prove", {});
        if (!("done" in answer)) return null;
        const ways = answer.done.ways as { id: string }[];
        return { signIn: answer.done.signIn as string, password: ways.some((w) => w.id === "password"), passkey: offersPasskey(answer), providers: offersProviders(answer) };
      };
      if (get) {
        const begun = await begin();
        if (!begun) return signInAgain();
        keepStep({ signIn: begun.signIn, purpose: "prove", email, next: safeNext(url.searchParams.get("next")) });
        return html(view.prove(look, { ...o, from: safeNext(url.searchParams.get("next")), password: begun.password, passkey: begun.passkey, providers: begun.providers }));
      }
      if (!step.signIn || step.purpose !== "prove") return go("/prove");
      if (val("provider")) return (await leave(val("provider"), step, "/api/provider/start", { signIn: step.signIn })) ?? go(proveAt(step.next));
      const answer = val("mail")
        ? await call("/api/sign-in/code", { signIn: step.signIn })
        : await call("/api/sign-in/password", { signIn: step.signIn, password: val("password") });
      const to = await lead(answer, step);
      return to ? go(to) : html(view.prove(look, { ...o, from: step.next, password: true, error: refusalOf(answer)?.say }), 422);
    }
    if (path === "/account/email") {
      const o = { token: formToken, as: held.user, old: held.email ?? held.emailUnconfirmed ?? "" };
      if (get) return html(view.changeEmail(look, o));
      const email = (val("use") || val("email")).trim();
      if (val("use") || !email) return html(view.changeEmail(look, { ...o, email, error: email ? undefined : "Enter your email address." }), email ? 200 : 422);
      const accept = val("accept").split(" ").filter((id) => id && val("warned") === email);
      const answer = await call("/api/account/email", { email, accept });
      const warnings = warningsOf(answer);
      if (warnings) return html(view.changeEmail(look, { ...o, email, warnings }));
      if ("ask" in answer && answer.ask === "fresh_proof") return proveFor("profile");
      if ("ask" in answer && answer.ask === "code") {
        keepStep({ purpose: "new-address", email, undo: answer.undo === true });
        return go("/check-mail");
      }
      if ("done" in answer) return go("/account/profile");
      return html(view.changeEmail(look, { ...o, email, error: refusalOf(answer)?.say }), refusalOf(answer)?.no === "limit" ? 429 : 422);
    }
    if (path === "/account/email/code") {
      if (get) return go("/check-mail");
      const answer = await call("/api/account/email/code", { code: val("code") });
      if (refusalOf(answer)) return checkMail({ error: refusalOf(answer)!.say }, 422);
      drop(COOKIE.step);
      say("Your email is changed.");
      return go("/account/profile");
    }
    if (path === "/account/secure") {
      /** What the button will do, as the login has the account now. */
      const securePage = async (error?: string) => {
        const mine = await call("/api/account", {});
        const account = "done" in mine ? (mine.done.account as view.AccountView) : undefined;
        const keepsPassword = !!account && !account.email && account.password;
        return html(view.secure(look, { token: formToken, as: held.user, keepsPassword, error }), error ? 403 : 200);
      };
      if (get) {
        // Where "Secure my account" lands an unconfirmed user, after the browser's sign-in was renewed. Said once: Back and
        // reload show the account as it is by then.
        if (url.searchParams.has("kept")) {
          if (jar[COOKIE.kept] !== held.user) return go("/account");
          drop(COOKIE.kept);
          return html(view.oldPasswordWorks(look, { token: formToken, as: held.user, email: held.emailUnconfirmed ?? "" }));
        }
        return securePage();
      }
      const promised = val("promised");
      const answer = await call("/api/account/secure", promised === "stays" || promised === "goes" ? { password: promised } : {});
      if ("ask" in answer && answer.ask === "fresh_proof") return proveFor("security");
      // The page was out of date: shown again, with what happens now.
      if ("no" in answer && answer.field === "password") return securePage(answer.say);
      const after = "done" in answer ? (answer.done.account as view.AccountView) : undefined;
      // No older copy of the login's cookie opens anything now: the browser in use gets a new one.
      if (after?.password && !after.email) {
        put(COOKIE.kept, held.user, 10 * minute);
        return go(arrive("/account/secure?kept=1"));
      }
      say(after ? "Everything else is signed out. Set a new password, then check your ways in." : refusalOf(answer)?.say ?? "Try again.");
      return go(after ? arrive("/account/ways") : "/account/security");
    }
    if (path === "/account/move/stop") {
      if (get) return go("/account");
      const answer = await call("/api/account/move/stop", {});
      if ("ask" in answer && answer.ask === "fresh_proof") return go("/prove");
      say("done" in answer ? "The move is stopped." : refusalOf(answer)?.say ?? "Try again.");
      return go("/account");
    }
    if (path === "/account/close") {
      if (get) return html(view.closeAccount(look, { token: formToken, as: held.user }));
      const answer = await call("/api/account/close", {});
      if ("ask" in answer && answer.ask === "fresh_proof") return proveFor("security");
      if (!("done" in answer)) {
        say(refusalOf(answer)?.say ?? "Try again.");
        return go("/account/security");
      }
      drop(COOKIE.session);
      drop(COOKIE.step);
      return html(view.closed(look, day(answer.done.deleteAt as number), answer.done.say as string | undefined));
    }
    if (get) return go("/account");
    if (path === "/account/name") {
      const answer = await call("/api/account/name", { name: val("name") });
      if (refusalOf(answer)) return account({ section: "profile", nameError: refusalOf(answer)!.say }, 422);
      say("Name saved.");
      return go("/account/profile");
    }
    if (path === "/account/confirm") {
      const answer = await call("/api/account/confirm", {});
      if (refusalOf(answer)) {
        say(refusalOf(answer)!.say);
        return go("/account");
      }
      keepStep({ purpose: "confirm", email: held.emailUnconfirmed });
      return go("/check-mail");
    }
    if (path === "/account/confirm/code") {
      const answer = await call("/api/account/confirm/code", { code: val("code") });
      if (refusalOf(answer)) return checkMail({ error: refusalOf(answer)!.say }, 422);
      drop(COOKIE.step);
      say("Email confirmed.");
      return go("/account/profile");
    }
    if (path === "/account/devices/end") {
      const answer = await call("/api/account/devices/end", { session: val("session") });
      // The account screen may not open just now, so a failure is said on a page of its own.
      if (!("done" in answer)) return html(view.stillIn(look, refusalOf(answer)?.say ?? "Try again."), 503);
      say("Signed out on that device.");
      return go("/account/devices");
    }
    if (path === "/account/provider") {
      if (val("connect")) {
        const to = await leave(val("connect"), { purpose: "prove", next: "/account/ways" }, "/api/account/provider/connect", {});
        if (to) return to;
      } else {
        const answer = await call("/api/account/provider/remove", { provider: val("remove") });
        if ("ask" in answer && answer.ask === "fresh_proof") return proveFor("ways");
        say("done" in answer ? (answer.done.say as string | undefined) ?? "Removed." : refusalOf(answer)?.say ?? "Try again.");
      }
      return go("/account/ways");
    }
    if (path === "/account/passkey") {
      const answer = await call("/api/account/passkey/remove", { id: val("id") });
      if ("ask" in answer && answer.ask === "fresh_proof") return proveFor("ways");
      say("done" in answer ? "The passkey is removed." : refusalOf(answer)?.say ?? "Try again.");
      return go("/account/ways");
    }
    if (path === "/account/authenticator") {
      const what = val("do");
      if (what === "start") {
        const answer = await call("/api/account/authenticator/start", {});
        if ("ask" in answer && answer.ask === "fresh_proof") return proveFor("ways");
        if (!("done" in answer)) {
          say(refusalOf(answer)?.say ?? "Try again.");
          return go("/account/ways");
        }
        return html(view.setupApp(look, { token: formToken, as: held.user, ...(answer.done as { secret: string; uri: string; qr: string }) }));
      }
      const answer = what === "confirm" ? await call("/api/account/authenticator/confirm", { code: val("code") })
        : what === "second-step" ? await call("/api/account/authenticator/second-step", { on: !!val("on") })
          : await call("/api/account/authenticator/remove", {});
      if ("ask" in answer && answer.ask === "fresh_proof") return proveFor("ways");
      // A wrong code shows the same key again, which the app has already read.
      if (what === "confirm" && refusalOf(answer))
        return html(view.setupApp(look, { token: formToken, as: held.user, secret: val("secret"), uri: val("uri"), qr: qrOf(val("uri")), error: refusalOf(answer)!.say }), 422);
      if (!("done" in answer)) say(refusalOf(answer)?.say ?? "Try again.");
      else say(what === "confirm" ? "The authenticator app is on." : what === "remove" ? "The app is removed." : (answer.done.say as string | undefined) ?? "The second step is off.");
      return go("/account/ways");
    }
    // /account/password
    if (val("choose")) return account({ section: "ways" });
    const password = val("password");
    if (!password) return account({ section: "ways", passwordError: "Enter a password." }, 422);
    const answer = await call("/api/account/password", { password, accept: val("accept").split(" ").filter(Boolean) });
    const warning = warningsOf(answer)?.[0];
    if (warning) return account({ section: "ways", warning, password });
    if ("ask" in answer && answer.ask === "fresh_proof") return proveFor("ways");
    if ("done" in answer && answer.done.session) {
      // Every session of the account ended, this one too; the answer carries this browser's new one.
      put(COOKIE.session, await port.keep(answer.done.session as Signed, person), 180 * 24 * 60 * minute);
      if (jar[COOKIE.kept]) drop(COOKIE.kept);
      say("Password saved.");
      return go(arrive("/account/ways"));
    }
    return account({ section: "ways", passwordError: refusalOf(answer)?.say }, 422);
  }

  return logged;
}

const sectionOf = (path: string) => (Object.keys(view.sections) as view.Section[]).find((id) => path === `/account/${id}`);
