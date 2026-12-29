// Passkeys (WebAuthn): the only file that writes their two tables. The signature is checked by @simplewebauthn/server; a
// challenge is kept as a digest and taken once. A passkey is refused without user verification (R-IN-2).
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { Core } from "./core";
import type { Db } from "./db";
import { loginOrigin } from "./letters";
import type { App } from "./settings";

export type Passkey = {
  id: string; accountId: string; publicKey: string; counter: number; transports: string; label: string; addedAt: number;
};
export type Purpose = "enroll" | "sign-in";
/** What a challenge was made for: a sign-in under way, or a session adding a passkey. */
export type For = { purpose: Purpose; signIn?: string; session?: string };

const life = 10 * 60_000;
const columns = "id, account_id accountId, public_key publicKey, counter, transports, label, added_at addedAt";
export const get = (db: Db, id: string) => db.get<Passkey>(`SELECT ${columns} FROM passkeys WHERE id = ?`, id);
export const of = (db: Db, account: string) => db.all<Passkey>(`SELECT ${columns} FROM passkeys WHERE account_id = ? ORDER BY added_at, id`, account);
export const count = (db: Db, account: string) => db.get<{ n: number }>("SELECT count(*) n FROM passkeys WHERE account_id = ?", account)!.n;

/** Whether an app can show a passkey sheet. An Android app can once its certificate is named; Linux and Windows not yet. */
export const usable = (app: App): boolean =>
  app.kind === "web" || app.kind === "host" || app.kind === "ios" || app.kind === "macos" || (app.kind === "android" && !!app.id && !!app.signer);

/** The company's domain is what a passkey belongs to; it is used only on the addresses the settings name (R-WEB-3). */
export function origins(core: Pick<Core, "settings">): string[] {
  const apps = core.settings.apps.flatMap((a) => (a.kind === "web" || a.kind === "host" ? [new URL(a.address).origin] : []));
  // An installed app on Apple's systems signs as the domain itself.
  // An Android app signs as its certificate.
  const signed = core.settings.apps.flatMap((a) => (a.kind === "android" && a.id && a.signer
    ? [a.signer].flat().map((s) => `android:apk-key-hash:${Buffer.from(s.replaceAll(":", ""), "hex").toString("base64url")}`) : []));
  return [...new Set([loginOrigin(core), `https://${core.settings.domain}`, ...apps, ...signed])];
}

export async function registrationOptions(core: Core, account: { id: string; name: string | null; email: string | null }) {
  const name = account.email ?? account.name ?? account.id;
  return generateRegistrationOptions({
    rpName: core.settings.company, rpID: core.settings.domain, userName: name, userDisplayName: account.name ?? name,
    userID: new Uint8Array(Buffer.from(account.id)), attestationType: "none",
    excludeCredentials: of(core.db, account.id).map((p) => ({ id: p.id, transports: JSON.parse(p.transports) as never })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
}

export const signInOptions = (core: Core) => generateAuthenticationOptions({ rpID: core.settings.domain, userVerification: "required" });

/** Inside the caller's transaction. */
export function keep(core: Core, challenge: string, what: For): void {
  core.db.run("DELETE FROM challenges WHERE expires_at <= ?", core.db.now());
  core.db.run("INSERT INTO challenges (digest, purpose, sign_in_id, session_id, expires_at) VALUES (?, ?, ?, ?, ?)",
    core.keys.digest("challenge", challenge), what.purpose, what.signIn ?? null, what.session ?? null, core.db.now() + life);
}

/** The challenge the answer signed, if it is one of ours made for this, spent from now on. Inside the caller's transaction. */
export function take(core: Core, credential: unknown, what: For): string | null {
  let challenge: unknown;
  try {
    const data = (credential as { response: { clientDataJSON: string } }).response.clientDataJSON;
    challenge = (JSON.parse(Buffer.from(data, "base64url").toString()) as { challenge: unknown }).challenge;
  } catch {
    return null;
  }
  if (typeof challenge !== "string") return null;
  const taken = core.db.run(
    "UPDATE challenges SET spent_at = ? WHERE digest = ? AND purpose = ? AND sign_in_id IS ? AND session_id IS ? AND spent_at IS NULL AND expires_at > ?",
    core.db.now(), core.keys.digest("challenge", challenge), what.purpose, what.signIn ?? null, what.session ?? null, core.db.now());
  return taken ? challenge : null;
}

/** The passkey an answer to "add one" made, or null. */
export async function verifyNew(core: Core, credential: unknown, challenge: string) {
  try {
    const found = await verifyRegistrationResponse({
      response: credential as RegistrationResponseJSON, expectedChallenge: challenge, expectedOrigin: origins(core),
      expectedRPID: core.settings.domain, requireUserVerification: true,
    });
    if (!found.verified) return null;
    const { id, publicKey, counter, transports } = found.registrationInfo.credential;
    return { id, publicKey: Buffer.from(publicKey).toString("base64url"), counter, transports: JSON.stringify(transports ?? []) };
  } catch {
    return null;
  }
}

/** The new counter if this passkey signed the challenge, or null. */
export async function verifySigned(core: Core, credential: unknown, challenge: string, key: Passkey): Promise<number | null> {
  try {
    const response = credential as AuthenticationResponseJSON;
    // Where the answer names the user, it must be the passkey's own.
    const handle = response.response.userHandle;
    if (handle && Buffer.from(handle, "base64url").toString() !== key.accountId) return null;
    const found = await verifyAuthenticationResponse({
      response, expectedChallenge: challenge, expectedOrigin: origins(core), expectedRPID: core.settings.domain, requireUserVerification: true,
      credential: { id: key.id, publicKey: new Uint8Array(Buffer.from(key.publicKey, "base64url")), counter: key.counter },
    });
    return found.verified ? found.authenticationInfo.newCounter : null;
  } catch {
    return null;
  }
}

/** Inside the caller's transaction. false: this passkey is stored already. */
export const add = (db: Db, account: string, made: NonNullable<Awaited<ReturnType<typeof verifyNew>>>, label: string): boolean =>
  db.run("INSERT OR IGNORE INTO passkeys (id, account_id, public_key, counter, transports, label, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    made.id, account, made.publicKey, made.counter, made.transports, [...label].slice(0, 64).join(""), db.now()) === 1;
export const used = (db: Db, id: string, counter: number): void =>
  void db.run("UPDATE passkeys SET counter = ?, used_at = ? WHERE id = ?", counter, db.now(), id);
export const removeOne = (db: Db, account: string, id: string): boolean =>
  db.run("DELETE FROM passkeys WHERE id = ? AND account_id = ?", id, account) === 1;
/** What a backup's copy leaves out: no passkey sheet outlives a restore. */
export const leftOutOfBackups = ["DELETE FROM challenges"];
export const remove = (db: Db, account: string): void => void db.run("DELETE FROM passkeys WHERE account_id = ?", account);
/** A stolen database (R-RST-3). An account nobody confirmed keeps them: a mail may reach nobody there. */
export function removeAll(db: Db): void {
  db.run("DELETE FROM passkeys WHERE account_id IN (SELECT id FROM accounts WHERE confirmed_at IS NOT NULL)");
  db.run("DELETE FROM challenges");
}
