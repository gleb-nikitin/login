// The calls of api.json over HTTP: who is asking, is the request one the call takes, which function answers. No rule lives here.
import { timingSafeEqual } from "node:crypto";
import type { Server } from "bun";
import contract from "./api.json" with { type: "json" };
import type { Caller, Core } from "./core";
import { loginOrigin } from "./letters";
import type { Log } from "./log";
import { Busy } from "./passwords";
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

/** `key`: only for a server with its key. `session`: only with a live access token. */
type Call = { needs?: "key" | "session"; run: (a: Asks) => Answer | Promise<Answer>; mails?: boolean };

const calls: Record<string, Call> = {
  "/api/ways": { run: ({ core, caller }) => signIn.ways(core, caller) },
  "/api/sign-up": { mails: true, run: ({ core, caller, body }) => signIn.signUp(core, caller, body) },
  "/api/sign-in/password": { mails: true, run: ({ core, caller, body }) => signIn.password(core, caller, body) },
  "/api/sign-in/code": { mails: true, run: ({ core, caller, body }) => signIn.requestCode(core, caller, body) },
  "/api/code": { run: ({ core, caller, body }) => signIn.submitCode(core, caller, body) },
  "/api/link": { run: ({ core, caller, body }) => signIn.openLink(core, caller, body) },
  "/api/sign-in/create": { run: ({ core, caller, body }) => signIn.create(core, caller, body) },
  "/api/sign-in/whose": { run: ({ core, caller, body }) => signIn.whose(core, caller, body) },
  "/api/sign-in/second-step": { run: ({ core, caller, body }) => signIn.secondStep(core, caller, body) },
  "/api/authenticator/sign-in": { run: ({ core, caller, body }) => signIn.authenticatorSignIn(core, caller, body) },
  "/api/sign-in/new-password": { run: ({ core, caller, body }) => signIn.newPassword(core, caller, body) },
  "/api/passkey/options": { run: ({ core, caller, body }) => signIn.passkeyOptions(core, caller, body) },
  "/api/passkey/verify": { run: ({ core, caller, body }) => signIn.passkeyVerify(core, caller, body) },
  "/api/refresh": { run: ({ core, caller, body }) => signIn.refresh(core, caller, body) },
  "/api/sign-out": { run: ({ core, caller, body, withKey }) => server.signOut(core, caller, body, withKey) },
  "/api/who": { needs: "key", run: ({ core, body }) => server.who(core, body) },
  "/api/server/changes": { needs: "key", run: ({ core, caller, body }) => server.changesFor(core, caller, body) },
  "/api/server/end": { needs: "key", run: ({ core, caller, body }) => server.end(core, caller, body) },
  "/api/account": { needs: "session", run: ({ core, caller }) => screen.view(core, caller) },
  "/api/account/name": { needs: "session", run: ({ core, caller, body }) => screen.name(core, caller, body) },
  "/api/account/devices/end": { needs: "session", run: ({ core, caller, body }) => screen.endDevice(core, caller, body) },
  "/api/account/prove": { needs: "session", run: ({ core, caller }) => signIn.prove(core, caller) },
  "/api/account/confirm": { needs: "session", run: ({ core, caller }) => signIn.confirmAddress(core, caller) },
  "/api/account/confirm/code": { needs: "session", run: ({ core, caller, body }) => signIn.confirmCode(core, caller, body) },
  "/api/account/password": { needs: "session", run: ({ core, caller, body }) => signIn.changePassword(core, caller, body) },
  "/api/account/authenticator/start": { needs: "session", run: ({ core, caller }) => waysIn.startApp(core, caller) },
  "/api/account/authenticator/confirm": { needs: "session", run: ({ core, caller, body }) => waysIn.confirmApp(core, caller, body) },
  "/api/account/authenticator/second-step": { needs: "session", run: ({ core, caller, body }) => waysIn.secondStep(core, caller, body) },
  "/api/account/authenticator/remove": { needs: "session", run: ({ core, caller }) => waysIn.removeApp(core, caller) },
  "/api/account/passkey/options": { needs: "session", run: ({ core, caller }) => waysIn.passkeyOptions(core, caller) },
  "/api/account/passkey/add": { needs: "session", run: ({ core, caller, body }) => waysIn.addPasskey(core, caller, body) },
  "/api/account/passkey/remove": { needs: "session", run: ({ core, caller, body }) => waysIn.removePasskey(core, caller, body) },
  "/api/sign-in/keep": { run: ({ core, caller, body }) => signIn.keepAccount(core, caller, body) },
  "/api/account/email": { needs: "session", run: ({ core, caller, body }) => waysIn.newAddress(core, caller, body) },
  "/api/account/email/code": { needs: "session", run: ({ core, caller, body }) => waysIn.newAddressCode(core, caller, body) },
  "/api/undo": { run: ({ core, body }) => waysIn.undo(core, body) },
  "/api/provider/start": { run: ({ core, caller, body }) => outside.start(core, caller, body) },
  "/api/provider/token": { mails: true, run: ({ core, caller, body }) => outside.token(core, caller, body) },
  "/api/provider/return": { mails: true, run: ({ core, caller, body }) => outside.returned(core, caller, body) },
  "/api/sign-in/email": { mails: true, run: ({ core, caller, body }) => outside.email(core, caller, body) },
  "/api/account/provider/connect": { needs: "session", run: ({ core, caller, body }) => outside.connect(core, caller, body) },
  "/api/account/provider/remove": { needs: "session", run: ({ core, caller, body }) => outside.remove(core, caller, body) },
  "/api/account/secure": { needs: "session", run: ({ core, caller }) => waysIn.secure(core, caller) },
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

/** The user's address on the network: from the connection, or from the one proxy the settings name (R-APP-7). */
export function networkOf(core: { settings: { proxy: string } }, req: Request, from: Server<unknown> | undefined): string | null {
  if (core.settings.proxy !== "none") return req.headers.get(core.settings.proxy)?.split(",").at(-1)?.trim() || null;
  return from?.requestIP(req)?.address ?? null;
}

export function api(core: Core, log: Log) {
  /** One row for each call, with its result and no more (R-LOG-1). */
  function record(app: string, name: string, given: Answer, started: number, fault?: { id: string; kind: string; place?: string }) {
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

  const appOrigin = (origin: string) => core.settings.apps.some((a) => (a.kind === "web" || a.kind === "host") && web.originOf(a) === origin);

  async function fromPage(req: Request, path: string): Promise<Response | null> {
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
    const page: web.Page = { cookie: parseCookies(req)[browser.COOKIE] };
    try {
      if (req.method !== "POST" || !req.headers.get("content-type")?.startsWith("application/json")) given = refusal("invalid");
      else {
        const body: Body = Number(req.headers.get("content-length") ?? 0) > 64 * 1024 ? undefined : await req.json().catch(() => undefined);
        if (!fits(body, document.paths[path]!.post.requestBody.content["application/json"].schema)) given = refusal("invalid");
        else {
          const app = call.from === "app" ? web.webApp(core, body.app) : undefined;
          const allowed = call.from === "app" ? !!app && web.originOf(app) === origin : origin === loginOrigin(core);
          if (!allowed) given = refusal("refused");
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
    if (pageCalls[path]) return fromPage(req, path);
    const call = calls[path];
    if (!call) return null;
    const started = performance.now(), requestId = core.db.newId("req");
    const headers = new Headers({ "cache-control": "no-store", "referrer-policy": "no-referrer", "content-type": "application/json" });
    let appName = "", name = path, fault: ReturnType<typeof failed>["fault"];
    const send = (given: Answer): Response => {
      record(appName, name, given, started, fault);
      const body = "no" in given ? { ...given, request: requestId } : given;
      return new Response(JSON.stringify(body), { status: "no" in given ? status[given.no] ?? 400 : 200, headers });
    };
    try {
      if (req.method !== "POST" || !req.headers.get("content-type")?.startsWith("application/json")) return send(refusal("invalid"));
      const app = core.settings.apps.find((a) => a.name === req.headers.get("x-app"));
      if (!app) return send(refusal("refused"));
      appName = app.name;
      const key = req.headers.get("x-app-key");
      const serves = app.kind === "web" || app.kind === "host";
      const withKey = key !== null && serves && !!app.key && sameKey(key, app.key);
      if ((key !== null && !withKey) || (call.needs === "key" && !withKey)) return send(refusal("refused"));
      // A web app on another server speaks for its users: it gives their address, believed only with its key.
      const network = withKey ? req.headers.get("x-client-address") ?? (call.needs === "key" ? "server" : null) : networkOf(core, req, from);
      if (withKey && call.mails && !req.headers.get("x-client-address")) return send(refusal("refused"));
      if (serves && call.mails && !withKey) return send(refusal("refused"));

      const length = Number(req.headers.get("content-length") ?? 0);
      if (length > 64 * 1024) return send(refusal("invalid"));
      const body: unknown = await req.json().catch(() => undefined);
      if (!fits(body, document.paths[path]!.post.requestBody.content["application/json"].schema)) return send(refusal("invalid"));
      name = named(path, body);

      const device = core.limits.device(req.headers.get("x-device") ?? undefined);
      if (device.token) headers.set("x-device", device.token);
      const version = Number(req.headers.get("x-version") ?? 0);
      const token = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
      const session = token ? core.sessions.byAccess(token) : null;
      if (call.needs === "session" && !session) return send(token ? signIn.signedOut(core, token) : refusal("signed_out"));
      const caller: Caller = {
        app, version: Number.isSafeInteger(version) ? version : 0, device: device.id, network: network ?? "unknown",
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
