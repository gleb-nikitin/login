// The calls of api.json over HTTP: who is asking, is the request one the call takes, which function answers. No rule lives here.
import { timingSafeEqual } from "node:crypto";
import type { Server } from "bun";
import contract from "./api.json" with { type: "json" };
import type { Caller, Core } from "./core";
import { loginOrigin } from "./letters";
import type { Log } from "./log";
import { Busy } from "./passwords";
import { address, addressOf, readBody } from "./front";
import { no, refusal, sentences, type Answer } from "./say";
import * as screen from "./screen";
import * as web from "./web-calls";
import * as browser from "./browser";
import * as server from "./server";
import * as signIn from "./sign-in";
import * as outside from "./outside";
import * as waysIn from "./ways-in";
import type { App } from "./settings";
import { parseCookies } from "./web/kit";

type Body = any; // Checked against the contract before a function sees it.
type Asks = { core: Core; caller: Caller; body: Body; withKey: boolean };

/**
 * `key`: only for a server with its key. `session`: only with a live access token. `mails`: may send one; `counts`: may
 * count a try or a mail against the user's network, so a server must say whose it is.
 */
type Call = { needs?: "key" | "session"; run: (a: Asks) => Answer | Promise<Answer>; mails?: boolean; counts?: boolean };

const calls: Record<string, Call> = {
  "/api/ways": { run: ({ core, caller, body }) => signIn.ways(core, caller, body) },
  "/api/sign-up": { mails: true, run: ({ core, caller, body }) => signIn.signUp(core, caller, body) },
  "/api/sign-up/check": { counts: true, run: ({ core, caller, body }) => signIn.signUpCheck(core, caller, body) },
  "/api/sign-in/password": { mails: true, run: ({ core, caller, body }) => signIn.password(core, caller, body) },
  "/api/sign-in/code": { mails: true, run: ({ core, caller, body }) => signIn.requestCode(core, caller, body) },
  "/api/code": { counts: true, run: ({ core, caller, body }) => signIn.submitCode(core, caller, body) },
  "/api/link": { counts: true, run: ({ core, caller, body }) => signIn.openLink(core, caller, body) },
  "/api/sign-in/check": { counts: true, run: ({ core, caller, body }) => signIn.check(core, caller, body) },
  "/api/sign-in/create": { counts: true, run: ({ core, caller, body }) => signIn.create(core, caller, body) },
  "/api/sign-in/whose": { counts: true, run: ({ core, caller, body }) => signIn.whose(core, caller, body) },
  "/api/sign-in/second-step": { counts: true, run: ({ core, caller, body }) => signIn.secondStep(core, caller, body) },
  "/api/authenticator/sign-in": { counts: true, run: ({ core, caller, body }) => signIn.authenticatorSignIn(core, caller, body) },
  "/api/sign-in/new-password": { counts: true, run: ({ core, caller, body }) => signIn.newPassword(core, caller, body) },
  "/api/passkey/options": { run: ({ core, caller, body }) => signIn.passkeyOptions(core, caller, body) },
  "/api/passkey/verify": { counts: true, run: ({ core, caller, body }) => signIn.passkeyVerify(core, caller, body) },
  "/api/refresh": { run: ({ core, caller, body }) => signIn.refresh(core, caller, body) },
  "/api/sign-out": { run: ({ core, caller, body, withKey }) => server.signOut(core, caller, body, withKey) },
  "/api/who": { needs: "key", run: ({ core, body }) => server.who(core, body) },
  "/api/server/changes": { needs: "key", run: ({ core, caller, body }) => server.changesFor(core, caller, body) },
  "/api/server/end": { needs: "key", run: ({ core, caller, body }) => server.end(core, caller, body) },
  "/api/server/sign-out": { needs: "key", run: ({ core, caller, body }) => server.signOutUser(core, caller, body) },
  "/api/server/confirm": { mails: true, needs: "key", run: ({ core, caller, body }) => server.confirm(core, caller, body) },
  "/api/account": { needs: "session", run: ({ core, caller }) => screen.view(core, caller) },
  "/api/account/name": { needs: "session", run: ({ core, caller, body }) => screen.name(core, caller, body) },
  "/api/account/devices/end": { needs: "session", run: ({ core, caller, body }) => screen.endDevice(core, caller, body) },
  "/api/account/prove": { needs: "session", run: ({ core, caller }) => signIn.prove(core, caller) },
  "/api/account/confirm": { counts: true, needs: "session", run: ({ core, caller }) => signIn.confirmAddress(core, caller) },
  "/api/account/confirm/code": { counts: true, needs: "session", run: ({ core, caller, body }) => signIn.confirmCode(core, caller, body) },
  "/api/account/password": { needs: "session", run: ({ core, caller, body }) => signIn.changePassword(core, caller, body) },
  "/api/account/authenticator/start": { needs: "session", run: ({ core, caller }) => waysIn.startApp(core, caller) },
  "/api/account/authenticator/confirm": { needs: "session", run: ({ core, caller, body }) => waysIn.confirmApp(core, caller, body) },
  "/api/account/authenticator/second-step": { needs: "session", run: ({ core, caller, body }) => waysIn.secondStep(core, caller, body) },
  "/api/account/authenticator/remove": { needs: "session", run: ({ core, caller }) => waysIn.removeApp(core, caller) },
  "/api/account/passkey/options": { needs: "session", run: ({ core, caller }) => waysIn.passkeyOptions(core, caller) },
  "/api/account/passkey/add": { needs: "session", run: ({ core, caller, body }) => waysIn.addPasskey(core, caller, body) },
  "/api/account/passkey/remove": { needs: "session", run: ({ core, caller, body }) => waysIn.removePasskey(core, caller, body) },
  "/api/sign-in/keep": { counts: true, run: ({ core, caller, body }) => signIn.keepAccount(core, caller, body) },
  "/api/account/email": { counts: true, needs: "session", run: ({ core, caller, body }) => waysIn.newAddress(core, caller, body) },
  "/api/account/email/code": { counts: true, needs: "session", run: ({ core, caller, body }) => waysIn.newAddressCode(core, caller, body) },
  "/api/undo": { run: ({ core, body }) => waysIn.undo(core, body) },
  "/api/provider/start": { run: ({ core, caller, body }) => outside.start(core, caller, body) },
  "/api/provider/token": { mails: true, run: ({ core, caller, body }) => outside.token(core, caller, body) },
  "/api/provider/return": { mails: true, run: ({ core, caller, body }) => outside.returned(core, caller, body) },
  "/api/sign-in/email": { mails: true, run: ({ core, caller, body }) => outside.email(core, caller, body) },
  "/api/account/provider/connect": { needs: "session", run: ({ core, caller, body }) => outside.connect(core, caller, body) },
  "/api/account/provider/remove": { needs: "session", run: ({ core, caller, body }) => outside.remove(core, caller, body) },
  "/api/account/move/stop": { needs: "session", run: ({ core, caller }) => waysIn.stopMove(core, caller) },
  "/api/account/secure": { needs: "session", run: ({ core, caller, body }) => waysIn.secure(core, caller, body) },
  "/api/account/close": { needs: "session", run: ({ core, caller }) => waysIn.close(core, caller) },
  "/api/web/pass": { needs: "session", run: ({ core, caller, body }) => web.pass(core, caller, body) },
  "/api/web/pass/take": { needs: "key", run: ({ core, caller, body }) => web.take(core, caller, body) },
  "/api/web/pass/answer": { needs: "key", run: ({ core, caller, body }) => web.answer(core, caller, body) },
  "/api/web/pass/trade": { needs: "key", run: ({ core, caller, body }) => web.trade(core, caller, body) },
  "/api/web/trip": { needs: "key", run: ({ core, caller, body }) => web.trip(core, caller, loginOrigin(core), body) },
  "/api/web/trip/trade": { needs: "key", run: ({ core, caller, body }) => web.tripTrade(core, caller, body) },
};

/**
 * The three calls a browser makes itself, with the login's cookie. Each is taken from one exact origin only (R-SEC-3):
 * a web app's page for its own app, or the login's own page.
 */
const pageCalls: Record<string, { from: "app" | "login"; run: (core: Core, page: web.Page, body: Body) => Answer & { app?: string } }> = {
  "/api/web/browser/ask": { from: "app", run: web.ask },
  "/api/web/browser/set": { from: "app", run: web.set },
  "/api/web/trip/open": { from: "login", run: web.tripOpen },
  "/api/provider/answer": { from: "login", run: (core, _, body) => outside.answer(core, body) },
};

// --- the contract's own shapes ----------------------------------------------

type Shape = {
  $ref?: string; type?: string; enum?: unknown[]; items?: Shape; properties?: Record<string, Shape>; required?: string[];
  additionalProperties?: boolean;
};
const document = contract as unknown as {
  paths: Record<string, { post: { requestBody: { content: { "application/json": { schema: Shape } } } } }>;
  components: { schemas: Record<string, Shape> };
};
export function fits(value: unknown, shape: Shape): boolean {
  if (shape.$ref) return fits(value, document.components.schemas[shape.$ref.split("/").at(-1)!]!);
  if (shape.enum && !shape.enum.includes(value)) return false;
  if (shape.type === "string") return typeof value === "string" && value.length <= 4096;
  if (shape.type === "boolean") return typeof value === "boolean";
  if (shape.type === "integer") return Number.isSafeInteger(value);
  if (shape.type === "array") return Array.isArray(value) && value.length <= 1000 && value.every((v) => fits(v, shape.items!));
  if (shape.type === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const o = value as Record<string, unknown>;
    return (shape.required ?? []).every((k) => k in o)
      && Object.entries(o).every(([k, v]) => (shape.properties?.[k] ? fits(v, shape.properties[k]!) : shape.additionalProperties !== false));
  }
  return true;
}

// --- one request -------------------------------------------------------------

const status: Record<string, number> = { limit: 429, signed_out: 401, restored: 401, blocked: 403, refused: 403, taken: 409 };
const sameKey = (given: string, kept: string) => {
  const a = Buffer.from(given), b = Buffer.from(kept);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** "Safari on iPhone", from what a browser or a kit says of itself. */
export function labelOf(app: App, agent: string): string {
  const system = /iPhone/.test(agent) ? "iPhone" : /iPad/.test(agent) ? "iPad" : /Android/.test(agent) ? "Android"
    : /Mac OS X|Macintosh/.test(agent) ? "Mac" : /Windows/.test(agent) ? "Windows" : /Linux/.test(agent) ? "Linux" : "";
  const browser = /Edg\//.test(agent) ? "Edge" : /Firefox\//.test(agent) ? "Firefox" : /Chrome\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "";
  const name = browser || app.name;
  return system ? `${name} on ${system}` : name;
}

/** The JSON a call sent, or nothing: not JSON, or more than 64 KB. */
async function readJson(req: Request): Promise<any> {
  const text = await readBody(req);
  try {
    return text === null ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function api(core: Core, log: Log) {
  /** One row for each call, with its result and no more (R-LOG-1). */
  function record(app: string, name: string, given: Answer, started: number, fault?: { id: string; kind: string; place?: string }) {
    // A waiting screen asks every 3 seconds: only the answer that moves on is kept.
    if (name === "/api/sign-in/check" && "ask" in given && given.ask === "wait") return;
    const result = "no" in given ? `no:${given.no}` : "ask" in given ? `ask:${given.ask}` : "done";
    log.record({ app, name, result, ms: performance.now() - started, requestId: fault?.id, fault: fault?.kind, place: fault?.place });
  }
  /** A form that says its name when it is shown is counted as a view of it, apart from the lookups at a submit (R-LOG-1). */
  const named = (path: string, body: unknown) => (path === "/api/ways" && (body as { side?: string }).side ? `${path} ${(body as { side: string }).side}` : path);
  /** A call that failed: what and where goes to the server's output, never what was sent. */
  function failed(error: unknown, id: string) {
    if (error instanceof Busy) return { answer: no("limit", sentences.busy, { wait: 5 }) };
    const kind = error instanceof Error ? error.name : "Error";
    const place = error instanceof Error ? error.stack?.split("\n").find((line) => line.includes("/login/"))?.trim().replace(/^.*\/login\//, "").slice(0, 100) : undefined;
    console.error(`Request ${id} failed: ${kind} at ${place ?? "?"}`);
    return { answer: refusal("invalid"), fault: { id, kind, place } };
  }

  /** R-LIM-11: the calls of a minute. Returns the answer to one too many, or null. Writes no row. */
  function flood(who: string | null, app: string, name: string, headers: Headers, account?: string): Answer | null {
    if (!who) return null;
    const ms = core.budget.take(who, account);
    if (!ms) return null;
    const wait = Math.ceil(ms / 1000);
    headers.set("retry-after", String(wait));
    log.refused(app, name);
    return { ...no("limit", sentences.too_many, { wait }), flood: true };
  }

  const appOrigin = (origin: string) => core.settings.apps.some((a) => (a.kind === "web" || a.kind === "host") && web.originOf(a) === origin);

  async function fromPage(req: Request, server: Server<unknown> | undefined, path: string): Promise<Response | null> {
    const call = pageCalls[path]!;
    const origin = req.headers.get("origin") ?? "";
    const headers = new Headers({ "cache-control": "no-store", "referrer-policy": "no-referrer", vary: "origin" });
    // The pages of a web app are on another host name than the login, so the browser asks first whether it may.
    if (call.from === "app" && appOrigin(origin)) {
      headers.set("access-control-allow-origin", origin);
      headers.set("access-control-allow-credentials", "true");
    }
    if (req.method === "OPTIONS") {
      if (headers.has("access-control-allow-origin")) {
        headers.set("access-control-allow-methods", "POST");
        headers.set("access-control-allow-headers", "content-type, x-app, x-version");
        headers.set("access-control-max-age", "600");
      }
      return new Response(null, { status: 204, headers });
    }
    headers.set("content-type", "application/json");
    const started = performance.now(), requestId = core.db.newId("req");
    let appName = "", fault: ReturnType<typeof failed>["fault"], given: Answer;
    const from = addressOf(core.settings.proxy, req, server);
    if (from === null) {
      sayRefused(requestId, `no usable address: the setting proxy is "${core.settings.proxy}"`);
      return new Response(JSON.stringify(refusal("refused")), { status: 403, headers });
    }
    const cookie = parseCookies(req)[browser.COOKIE];
    const full = flood(from, "login", path, headers, web.accountIn(core, cookie));
    if (full) return new Response(JSON.stringify(full), { status: 429, headers });
    const page: web.Page = { cookie };
    try {
      if (req.method !== "POST" || !req.headers.get("content-type")?.startsWith("application/json")) given = refusal("invalid");
      else {
        const body: Body = await readJson(req);
        if (!fits(body, document.paths[path]!.post.requestBody.content["application/json"].schema)) given = refusal("invalid");
        else {
          const app = call.from === "app" ? web.webApp(core, body.app) : undefined;
          const allowed = call.from === "app" ? !!app && web.originOf(app) === origin : origin === loginOrigin(core);
          if (!allowed) {
            sayRefused(requestId, `${path} from an origin that is not ${call.from === "app" ? "that web app's address" : "the login's"}`);
            given = refusal("refused");
          }
          else {
            const { app: about, ...answered } = call.run(core, page, body);
            appName = app?.name ?? about ?? "login";
            given = answered as Answer;
          }
        }
      }
    } catch (error) {
      ({ answer: given, fault } = failed(error, requestId));
    }
    record(appName, path, given, started, fault);
    if (page.setCookie) headers.set("set-cookie", `${browser.COOKIE}=${page.setCookie}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${browser.cookieLife}`);
    return new Response(JSON.stringify("no" in given ? { ...given, request: requestId } : given), { status: "no" in given ? status[given.no] ?? 400 : 200, headers });
  }

  const said = new Map<string, number>();
  /**
   * A refusal reads the same to a caller whatever is wrong, so the server's output says which it was: each reason once a
   * minute, however often somebody runs into it. The reasons name settings and apps, never what a caller sent.
   */
  function sayRefused(requestId: string, why: string): void {
    if (core.db.now() - (said.get(why) ?? -60_000) < 60_000) return;
    said.set(why, core.db.now());
    console.warn(`Request ${requestId} refused: ${why}.`);
  }

  /** The login's own pages and the host's forms: the same call without the network, and a session they start holds a cookie. */
  async function inside(path: string, body: object, caller: Caller): Promise<Answer> {
    const started = performance.now();
    let given: Answer, fault: ReturnType<typeof failed>["fault"];
    try {
      given = fits(body, document.paths[path]!.post.requestBody.content["application/json"].schema)
        ? await calls[path]!.run({ core, caller: { ...caller, cookie: true }, body, withKey: true })
        : refusal("invalid");
    } catch (error) {
      ({ answer: given, fault } = failed(error, core.db.newId("req")));
    }
    record(caller.app.name, named(path, body), given, started, fault);
    return given;
  }

  async function answer(req: Request, from: Server<unknown> | undefined, path: string): Promise<Response | null> {
    if (pageCalls[path]) return fromPage(req, from, path);
    const call = calls[path];
    if (!call) return null;
    const started = performance.now(), requestId = core.db.newId("req");
    const headers = new Headers({ "cache-control": "no-store", "referrer-policy": "no-referrer", "content-type": "application/json" });
    let appName = "", name = path, fault: ReturnType<typeof failed>["fault"];
    const refused = (why: string) => (sayRefused(requestId, why), send(refusal("refused")));
    const send = (given: Answer): Response => {
      record(appName, name, given, started, fault);
      const body = "no" in given ? { ...given, request: requestId } : given;
      return new Response(JSON.stringify(body), { status: "no" in given ? status[given.no] ?? 400 : 200, headers });
    };
    try {
      if (req.method !== "POST" || !req.headers.get("content-type")?.startsWith("application/json")) return send(refusal("invalid"));
      const app = core.settings.apps.find((a) => a.name === req.headers.get("x-app"));
      if (!app) return refused("x-app names no app of the settings");
      appName = app.name;
      const key = req.headers.get("x-app-key");
      const serves = app.kind === "web" || app.kind === "host";
      const withKey = key !== null && serves && !!app.key && sameKey(key, app.key);
      if ((key !== null && !withKey) || (call.needs === "key" && !withKey))
        return refused(key === null ? `${path} needs x-app-key` : `x-app-key is not the key of ${app.name}`);
      // A web app on another server speaks for its users: it gives their address, believed only with its key. Its own
      // is never counted. Everyone else comes through your proxy, or straight (R-APP-7).
      const network = withKey ? address(req.headers.get("x-client-address")) : addressOf(core.settings.proxy, req, from);
      if (withKey ? (call.mails || call.counts) && !network : network === null)
        return refused(withKey ? "no usable address in x-client-address" : `no usable address: the setting proxy is "${core.settings.proxy}"`);
      if (serves && call.mails && !withKey) return refused(`a call of a web app or host that sends mail needs x-app-key (${app.name})`);

      const body: unknown = await readJson(req);
      if (!fits(body, document.paths[path]!.post.requestBody.content["application/json"].schema)) return send(refusal("invalid"));
      name = named(path, body);

      const token = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
      const session = token ? core.sessions.byAccess(token) : null;
      // A live sign-in, by access token or refresh token, makes the request its account's, whatever it asks: a mobile
      // carrier's many phones share one address. A dead or made-up token buys nothing (R-LIM-11).
      const refresh = (body as { refresh?: unknown }).refresh;
      // The secret of a sign-in under way does the same for its own questions, so that waiting screens use up no network.
      const asked = (body as { signIn?: unknown }).signIn;
      const account = session?.account ?? (typeof refresh === "string" ? core.sessions.holds(refresh) : undefined)
        ?? (path === "/api/sign-in/check" && typeof asked === "string" ? signIn.holding(core, { app } as Caller, asked) : undefined);
      const full = flood(network, appName, name, headers, account);
      if (full) return new Response(JSON.stringify(full), { status: 429, headers });

      const device = core.limits.device(req.headers.get("x-device") ?? undefined);
      if (device.token) headers.set("x-device", device.token);
      const version = Number(req.headers.get("x-version") ?? 0);
      if (call.needs === "session" && !session) return send(token ? signIn.signedOut(core, token) : refusal("signed_out"));
      const caller: Caller = {
        app, version: Number.isSafeInteger(version) ? version : 0, device: device.id, network: network ?? "server",
        label: labelOf(app, req.headers.get("user-agent") ?? ""), session,
      };
      return send(await call.run({ core, caller, body, withKey }));
    } catch (error) {
      const result = failed(error, requestId);
      fault = result.fault;
      return send(result.answer);
    }
  }

  return { answer, inside, needsSession: (path: string) => calls[path]?.needs === "session" };
}
