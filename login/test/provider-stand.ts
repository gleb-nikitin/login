// A pretend Google, Apple and Facebook: they sign real tokens with keys of their own and answer the three calls a login makes.
import { generateKeyPairSync, sign } from "node:crypto";
import { addresses, type Fetch, type Name } from "../providers";
import type { ProviderSettings } from "../settings";

export type Person = { subject?: string; email?: string; verified?: boolean | string; hd?: string };

export function standIn(origins: Partial<typeof addresses> = {}) {
  const at = { ...addresses, ...origins };
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
  const apple = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  const settings: ProviderSettings = {
    google: { clientId: "web.apps.google", secret: "google-secret", apps: { phone: "phone.apps.google" } },
    apple: { teamId: "TEAM", keyId: "KEY", key: apple, serviceId: "com.company.web", apps: { phone: "com.company.phone" } },
    facebook: { appId: "123456", secret: "facebook-secret" },
  };

  const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const from64 = (text: string) => JSON.parse(Buffer.from(text, "base64url").toString());

  const stand = {
    settings,
    clock: Date.now,
    /** Changed by a test: the next calls answer this way. */
    refuses: false,
    /** The withdrawals Apple got. */
    withdrawn: [] as string[],

    token(name: "google" | "apple", audience: string, nonce: string, email: string | null, more: Person & Record<string, unknown> = {}): string {
      const now = Math.floor(stand.clock() / 1000), { subject, ...claims } = more;
      const signed = `${b64({ alg: "RS256", kid: "k1" })}.${b64({
        iss: at[name].issuers[0], aud: audience, sub: subject ?? `${name}-${email}`, exp: now + 600, iat: now, nonce,
        ...(email ? { email, email_verified: true } : {}), ...claims,
      })}`;
      return `${signed}.${sign("sha256", Buffer.from(signed), privateKey).toString("base64url")}`;
    },

    /** What the provider sends the browser back with, after whoever this is agreed at `url`. */
    back(url: string, email: string | null, more: Person = {}): { state: string; code: string } {
      const asked = new URL(url);
      const name = (Object.keys(at) as Name[]).find((n) => url.startsWith(at[n].authorize))!;
      const code = b64({ name, email, ...more, nonce: asked.searchParams.get("nonce"), client: asked.searchParams.get("client_id"), redirect: asked.searchParams.get("redirect_uri") });
      return { state: asked.searchParams.get("state")!, code };
    },

    fetch: (async (url, init) => {
      const to = new URL(url), sent = init?.body instanceof URLSearchParams ? init.body : to.searchParams;
      if (url === at.google.keys || url === at.apple.keys) return Response.json({ keys: [jwk] });
      if (stand.refuses) {
        return url.startsWith(at.facebook.token) ? Response.json({ error: { code: 101 } }, { status: 400 }) : Response.json({ error: "invalid_client" }, { status: 401 });
      }
      if (url === at.apple.revoke) {
        stand.withdrawn.push(sent.get("token")!);
        return new Response(null, { status: 200 });
      }
      if (url === at.google.token || url === at.apple.token) {
        const name = url === at.google.token ? "google" : "apple";
        // An app's own sheet gives a code that is not one of ours to read.
        if (sent.get("code") === "apple-code") return Response.json({ refresh_token: "refresh-of-apple", id_token: "" });
        const asked = from64(sent.get("code")!);
        if (asked.client !== sent.get("client_id") || asked.redirect !== sent.get("redirect_uri")) return Response.json({ error: "invalid_grant" }, { status: 400 });
        const { name: _, email, nonce, client, redirect: __, ...more } = asked;
        return Response.json({ id_token: stand.token(name, client, nonce, email, more), ...(name === "apple" ? { refresh_token: "refresh-of-apple" } : {}) });
      }
      if (url.startsWith(at.facebook.token)) return Response.json({ access_token: sent.get("code") });
      if (url.startsWith(at.facebook.me)) {
        const who = from64(sent.get("access_token")!);
        return Response.json({ id: who.subject ?? `facebook-${who.email}`, ...(who.email ? { email: who.email } : {}) });
      }
      return new Response("Not found", { status: 404 });
    }) as Fetch,
  };
  return stand;
}
