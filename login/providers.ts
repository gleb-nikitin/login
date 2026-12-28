// Google, Apple and Facebook: what is sent to them, and what counts in their answer (R-IN-5, R-IN-6). No account is read here.
import { createHash, createHmac, createPrivateKey, sign as signWith } from "node:crypto";
import type { App, ProviderSettings } from "./settings";

export const names = ["google", "apple", "facebook"] as const;
export type Name = (typeof names)[number];
export const title: Record<Name, string> = { google: "Google", apple: "Apple", facebook: "Facebook" };

/** How the providers are reached. A test or a trial gives its own; a project never does. */
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Where each provider is. A trial points them at its stand-in. */
export const addresses = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token",
    keys: "https://www.googleapis.com/oauth2/v3/certs", issuers: ["https://accounts.google.com", "accounts.google.com"],
  },
  apple: {
    authorize: "https://appleid.apple.com/auth/authorize", token: "https://appleid.apple.com/auth/token",
    keys: "https://appleid.apple.com/auth/keys", issuers: ["https://appleid.apple.com"], revoke: "https://appleid.apple.com/auth/revoke",
  },
  facebook: {
    // The version is named: without one Facebook answers with its oldest, and retires that on its own day.
    authorize: "https://www.facebook.com/v27.0/dialog/oauth", token: "https://graph.facebook.com/v27.0/oauth/access_token",
    me: "https://graph.facebook.com/v27.0/me",
  },
};
export type Addresses = typeof addresses;
export type Reach = { fetch: Fetch; at: Addresses; now: () => number };

/** The provider refused our own id or secret: an operator has to mend the settings. */
export class Refused extends Error {}
/** The answer doesn't count: a wrong signature, another client's token, a used code. */
export class Invalid extends Error {}

export type Profile = {
  subject: string; email?: string;
  /** The provider is the mailbox's own, so its word is as good as a mailed code (R-IN-5). */
  vouched: boolean;
  /** Apple only: what withdraws its permission later. */
  revoke?: { token: string; client: string };
};

// --- which buttons an app has -------------------------------------------------

const text = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const readable = (pem: string) => {
  try {
    return createPrivateKey(pem).asymmetricKeyType === "ec";
  } catch {
    return false;
  }
};
/** A provider with missing or malformed settings has no button (R-IN-6). */
function complete(p: ProviderSettings, name: Name): boolean {
  if (name === "google") return text(p.google?.clientId) && text(p.google?.secret);
  if (name === "apple") return text(p.apple?.teamId) && text(p.apple?.keyId) && text(p.apple?.serviceId) && text(p.apple?.key) && readable(p.apple!.key);
  return /^\d+$/.test(p.facebook?.appId ?? "") && text(p.facebook?.secret);
}

/** The id the system's own sheet in this app signs tokens for, where the platform has one. */
export function ownId(p: ProviderSettings, name: Name, app: App): string | null {
  if (!complete(p, name)) return null;
  if (name === "apple" && (app.kind === "ios" || app.kind === "macos")) return p.apple!.apps?.[app.name] || null;
  if (name === "google" && (app.kind === "android" || app.kind === "ios")) return [p.google!.apps?.[app.name]].flat()[0] || null;
  return null;
}
/** What Google's token from this app's own sheet has to say: an Android app's asks for the web client's and names the app. */
export function googleWants(p: ProviderSettings, app: App, client: string): { clients: string[]; azp?: string[] } {
  if (app.kind !== "android") return { clients: [client] };
  return { clients: [p.google!.clientId], azp: [p.google!.apps![app.name]!].flat() };
}

/** The system browser's road: it needs somewhere of the app's to come back to. */
export const hasBrowser = (p: ProviderSettings, name: Name, app: App): boolean =>
  complete(p, name) && (app.kind === "host" || app.kind === "web" || !!app.returns?.length);
export const offered = (p: ProviderSettings, app: App): Name[] => names.filter((n) => ownId(p, n, app) || hasBrowser(p, n, app));

// --- the system browser --------------------------------------------------------

export function authorizeUrl(p: ProviderSettings, reach: Reach, name: Name, want: { redirect: string; state: string; nonce: string }): string {
  const url = new URL(reach.at[name].authorize);
  const set = (values: Record<string, string>) => Object.entries(values).forEach(([k, v]) => url.searchParams.set(k, v));
  set({ redirect_uri: want.redirect, state: want.state, response_type: "code" });
  if (name === "google") set({ client_id: p.google!.clientId, scope: "openid email", nonce: want.nonce });
  // Apple answers with a form post as soon as anything about the user is asked for.
  else if (name === "apple") set({ client_id: p.apple!.serviceId, scope: "name email", response_mode: "form_post", nonce: want.nonce });
  else set({ client_id: p.facebook!.appId, scope: "email" });
  return url.href;
}

// --- talking to them -----------------------------------------------------------

async function ask(reach: Reach, url: string, init?: RequestInit): Promise<Record<string, any>> {
  const response = await reach.fetch(url, { ...init, signal: AbortSignal.timeout(10_000), redirect: "error" });
  const body = (await response.json().catch(() => null)) as Record<string, any> | null;
  if (response.ok && body) return body;
  const error = typeof body?.error === "string" ? body.error : (body?.error as { type?: string; code?: number } | undefined);
  // Google and Apple say invalid_client; Facebook says code 1 or 101 for a wrong id or secret.
  if (error === "invalid_client" || error === "unauthorized_client" || (typeof error === "object" && (error.code === 1 || error.code === 101))) throw new Refused();
  if (response.status >= 500 || !body) throw new Error(`The provider answered ${response.status}.`);
  throw new Invalid();
}

const form = (values: Record<string, string>): RequestInit => ({
  method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(values),
});

/** Apple takes no fixed secret: a short note signed with the company's key, for one client id. */
function appleSecret(p: ProviderSettings, reach: Reach, client: string): string {
  const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url"), now = Math.floor(reach.now() / 1000);
  const signed = `${b64({ alg: "ES256", kid: p.apple!.keyId })}.${b64({ iss: p.apple!.teamId, iat: now, exp: now + 300, aud: reach.at.apple.issuers[0], sub: client })}`;
  return `${signed}.${signWith("sha256", Buffer.from(signed), { key: createPrivateKey(p.apple!.key), dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

/** Each provider's public keys, kept an hour; an unknown key id fetches them once more. */
const kept = new WeakMap<Reach, Map<string, { at: number; keys: (JsonWebKey & { kid: string })[] }>>();
async function keyOf(reach: Reach, url: string, kid: string) {
  const all = kept.get(reach) ?? kept.set(reach, new Map()).get(reach)!;
  let found = all.get(url);
  if (!found || reach.now() - found.at > 60 * 60_000 || (!found.keys.some((k) => k.kid === kid) && reach.now() - found.at > 60_000)) {
    const got = (await ask(reach, url)) as { keys?: unknown };
    // Only an answer with a list of keys is kept: a broken one would switch the provider off for an hour.
    if (!Array.isArray(got.keys)) throw new Error("The provider's key address answered without keys.");
    found = { at: reach.now(), keys: got.keys as (JsonWebKey & { kid: string })[] };
    all.set(url, found);
  }
  return found.keys.find((k) => k.kid === kid);
}

/**
 * The claims of a signed token that counts: the provider's signature, one of our client ids, in date, and the nonce this
 * very request got (R-IN-6). Anything else throws.
 */
async function claims(reach: Reach, name: "google" | "apple", token: string, want: { clients: string[]; nonce: string; azp?: string[] }) {
  const [head, body, signature, more] = token.split(".");
  if (!head || !body || !signature || more !== undefined) throw new Invalid();
  let header: { alg?: string; kid?: string }, claim: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(head, "base64url").toString());
    claim = JSON.parse(Buffer.from(body, "base64url").toString());
  } catch {
    throw new Invalid();
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new Invalid();
  const jwk = await keyOf(reach, reach.at[name].keys, header.kid);
  if (!jwk) throw new Invalid();
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["verify"]);
  if (!(await crypto.subtle.verify(algorithm, key, Buffer.from(signature, "base64url"), Buffer.from(`${head}.${body}`)))) throw new Invalid();
  const now = reach.now() / 1000;
  if (!reach.at[name].issuers.includes(claim.iss as string) || !want.clients.includes(claim.aud as string)) throw new Invalid();
  if (typeof claim.exp !== "number" || claim.exp < now - 60 || claim.nonce !== want.nonce) throw new Invalid();
  if (typeof claim.sub !== "string" || !claim.sub) throw new Invalid();
  // Who asked for the token: on Android Google names the company's web client as the audience and the app here.
  if (want.azp && !want.azp.includes(claim.azp as string)) throw new Invalid();
  return claim as Record<string, unknown> & { sub: string; aud: string };
}

const appleDomains = ["icloud.com", "me.com", "mac.com", "privaterelay.appleid.com", "private.icloud.com"];

/** Whom a Google or Apple token names. */
export async function fromToken(reach: Reach, name: "google" | "apple", token: string, want: { clients: string[]; nonce: string; azp?: string[] }): Promise<Profile & { client: string }> {
  const claim = await claims(reach, name, token, want);
  const email = typeof claim.email === "string" && claim.email.includes("@") ? claim.email : undefined;
  const domain = email?.slice(email.lastIndexOf("@") + 1).toLowerCase() ?? "";
  // Apple sends the flag as a word.
  const verified = claim.email_verified === true || claim.email_verified === "true";
  const own = name === "google" ? domain === "gmail.com" || typeof claim.hd === "string" : appleDomains.includes(domain);
  return { subject: claim.sub, ...(email ? { email } : {}), vouched: !!email && verified && own, client: claim.aud };
}

/** Apple's one-time code for the token that withdraws its permission later (R-IN-6). */
export async function appleGrant(p: ProviderSettings, reach: Reach, client: string, code: string, redirect?: string) {
  const got = await ask(reach, reach.at.apple.token, form({
    client_id: client, client_secret: appleSecret(p, reach, client), code, grant_type: "authorization_code",
    ...(redirect ? { redirect_uri: redirect } : {}),
  }));
  return { idToken: got.id_token as string, revoke: typeof got.refresh_token === "string" ? { token: got.refresh_token, client } : undefined };
}

export async function appleRevoke(p: ProviderSettings, reach: Reach, revoke: { token: string; client: string }): Promise<void> {
  const response = await reach.fetch(reach.at.apple.revoke, {
    ...form({ client_id: revoke.client, client_secret: appleSecret(p, reach, revoke.client), token: revoke.token, token_type_hint: "refresh_token" }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Apple answered ${response.status} to a withdrawal.`);
}

/** The browser came back with the provider's code: who it was. */
export async function fromCode(p: ProviderSettings, reach: Reach, name: Name, want: { code: string; redirect: string; nonce: string }): Promise<Profile> {
  if (name === "google") {
    const got = await ask(reach, reach.at.google.token, form({
      client_id: p.google!.clientId, client_secret: p.google!.secret, code: want.code, redirect_uri: want.redirect, grant_type: "authorization_code",
    }));
    const { client: _, ...profile } = await fromToken(reach, "google", String(got.id_token ?? ""), { clients: [p.google!.clientId], nonce: want.nonce });
    return profile;
  }
  if (name === "apple") {
    const got = await appleGrant(p, reach, p.apple!.serviceId, want.code, want.redirect);
    const { client: _, ...profile } = await fromToken(reach, "apple", String(got.idToken ?? ""), { clients: [p.apple!.serviceId], nonce: want.nonce });
    return { ...profile, ...(got.revoke ? { revoke: got.revoke } : {}) };
  }
  // Facebook: the code for a token, the id and the address with it, and the token is dropped.
  // Posted, so that the app's secret is in no address and no log of one.
  const token = String((await ask(reach, reach.at.facebook.token,
    form({ client_id: p.facebook!.appId, client_secret: p.facebook!.secret, redirect_uri: want.redirect, code: want.code }))).access_token ?? "");
  if (!token) throw new Invalid();
  const me = new URL(reach.at.facebook.me);
  me.searchParams.set("fields", "id,email");
  me.searchParams.set("access_token", token);
  me.searchParams.set("appsecret_proof", createHmac("sha256", p.facebook!.secret).update(token).digest("hex"));
  const who = await ask(reach, me.href);
  if (typeof who.id !== "string" || !who.id) throw new Invalid();
  // Facebook doesn't say whether an address was ever checked: it vouches for none.
  return { subject: who.id, ...(typeof who.email === "string" && who.email.includes("@") ? { email: who.email } : {}), vouched: false };
}

/** What PKCE compares: the S256 of the app's secret. */
export const challengeOf = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");
