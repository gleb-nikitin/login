// The calls of a provider sign-in (R-IN-6): begin, hand in a token or the browser's answer, the email of a new account,
// connect and remove. Whether anybody gets in is still decided by sign-in.ts.
import * as accounts from "./accounts";
import type { Caller, Core } from "./core";
import { randomToken } from "./db/keys";
import { warnings } from "./hints";
import { endByHand, loginOrigin } from "./letters";
import * as passkeys from "./passkeys";
import * as passwords from "./passwords";
import * as authenticator from "./authenticator";
import {
  appleGrant, authorizeUrl, challengeOf, fromCode, fromToken, hasBrowser, Invalid, ownId, googleWants, Refused, title, type Name, type Profile,
} from "./providers";
import { no, refusal, sentences, type Answer } from "./say";
import * as signIn from "./sign-in";
import type { App } from "./settings";
import { change, told } from "./ways-in";

const redirectOf = (core: Core, name: Name) => `${loginOrigin(core)}/provider/return/${name}`;
const nonceOf = (core: Core, id: string) => core.keys.mac("nonce", id).toString("base64url");
const stateOf = (core: Core, id: string) => `${id}.${core.keys.mac("state", id).toString("base64url")}`;

/** An app on the user's computer built with the web kit comes back to this page of its own, beside the listed `/mail-link`. */
const webKitReturn = (listed: string): string | null => {
  const url = URL.canParse(listed) ? new URL(listed) : null;
  return url && url.protocol === "http:" && url.hostname === "127.0.0.1" ? `${url.origin}/provider-return` : null;
};

/** Where this app's browser road may end: a registered address, or a page of its own site. */
function mayReturn(app: App, to: string): boolean {
  if (app.kind !== "host" && app.kind !== "web") return !!app.returns?.includes(to) || !!app.returns?.some((r) => webKitReturn(r) === to);
  if (app.returns?.includes(to)) return true;
  try {
    return new URL(to).origin === new URL(app.address).origin;
  } catch {
    return false;
  }
}

type Start = { provider: Name; challenge?: string; return?: string; source?: accounts.Source };

/** Writes what the answer must fit, and says where to get it. Inside the caller's transaction. */
function open(core: Core, caller: Caller, u: signIn.Under, body: Start): Answer {
  const name = body.provider, settings = core.settings.providers, native = !body.return;
  if (native ? !ownId(settings, name, caller.app) : !hasBrowser(settings, name, caller.app)) return refusal("refused");
  if (!native && (!body.challenge || !mayReturn(caller.app, body.return!))) return refusal("invalid");
  if (caller.version < 1) return refusal("update_app");
  const nonce = nonceOf(core, u.row.id);
  signIn.setOutside(core, u.row.id, { provider: name, nonce: core.keys.digest("nonce", nonce), challenge: body.challenge, returnTo: body.return });
  u.given.out = { provider: name, native };
  signIn.keep(core, u, "provider");
  return {
    done: {
      signIn: u.secret,
      ...(native ? { nonce } : { url: authorizeUrl(settings, core.reach, name, { redirect: redirectOf(core, name), state: stateOf(core, u.row.id), nonce }) }),
    },
  };
}

export async function start(core: Core, caller: Caller, body: Start & { signIn?: string }): Promise<Answer> {
  return core.db.tx(() => {
    let u: signIn.Under;
    if (body.signIn) {
      // A further proof for a sign-in under way: "it was me", or proving it again in a session.
      const found = signIn.find(core, caller, body.signIn);
      const proving = found?.row.intent === "prove" && caller.session?.id === found.row.session_id;
      if (!found || !(proving || found.row.ask === "earlier_way" || found.given.out)) return refusal("link_over");
      u = found;
    } else u = signIn.begin(core, caller, { intent: "sign-in", way: body.provider, source: body.source });
    return open(core, caller, u, body);
  });
}

export function connect(core: Core, caller: Caller, body: Start): Answer {
  return change(core, caller, (account, s) => {
    const u = signIn.begin(core, caller, { intent: "connect", way: body.provider, account: account.id, session: s.id });
    return open(core, caller, u, body);
  });
}

/** The provider's own word about a sign-in that failed: the operator hears of refused secrets (R-IN-6). */
function failed(core: Core, name: Name, error: unknown): Answer {
  if (error instanceof Refused) {
    core.warn("provider-refused", { provider: title[name] });
    return no("refused", `${title[name]} sign-in isn't working right now. Use another way to sign in.`);
  }
  if (error instanceof Invalid) return no("wrong", `${title[name]} didn't confirm it. Try again.`);
  console.error(`A provider could not be reached: ${error instanceof Error ? error.name : "Error"}`);
  return no("refused", `We couldn't reach ${title[name]}. Try again.`);
}

/** What the provider said, applied to the waiting sign-in. */
async function arrived(core: Core, caller: Caller, secret: string, name: Name, profile: Profile, shown?: string): Promise<Answer> {
  // A hook of the project's is asked before the transaction, as for every new account.
  // Without an address the user is asked for one, and the hook is asked about that.
  const may = profile.email ? await signIn.signUpOpen(core, profile.email) : core.settings.signUp;
  return core.db.tx(() => {
    const u = signIn.find(core, caller, secret);
    if (!u) return refusal("link_over");
    u.may = may;
    const tie = accounts.tieOf(core.db, name, profile.subject);
    const revoke = profile.revoke ? core.keys.seal("apple", JSON.stringify(profile.revoke)) : undefined;

    if (u.row.intent === "connect") {
      const session = core.sessions.live(u.row.account_id!, u.row.session_id!);
      if (!session || caller.session?.id !== session.id) return refusal("signed_out");
      const account = accounts.get(core.db, session.account)!;
      if (!signIn.fresh(core, session, account)) return { ask: "fresh_proof" };
      signIn.finish(core, u, "done");
      if (tie && tie.account !== account.id) return no("taken", `That ${title[name]} account is connected to another account here.`);
      if (accounts.addTie(core.db, { provider: name, subject: profile.subject, account: account.id, email: profile.email, vouched: profile.vouched, revoke }))
        told(core, caller, account, "provider-added", `${title[name]} was connected`);
      return { done: { connected: name } };
    }

    if (u.row.intent === "prove" || u.row.ask === "earlier_way" || u.given.earlier) {
      if (!tie || tie.account !== u.row.account_id) return no("wrong", `That ${title[name]} account isn't connected to this account.`);
    } else {
      // By the provider's permanent id first; only a new one is placed by its address (R-IN-5).
      signIn.setEmail(core, u, tie ? null : profile.email ?? null, tie?.account ?? null);
    }
    u.row.way = name;
    u.given.tie = {
      provider: name, subject: profile.subject, vouched: profile.vouched, known: !!tie,
      ...(profile.email ? { email: profile.email } : {}), ...(revoke ? { revoke } : {}),
    };
    if (shown && [...shown].length <= 64) u.given.name = shown;
    return signIn.proceed(core, caller, u);
  });
}

/** The system's own Google or Apple sheet: its signed token. */
export async function token(core: Core, caller: Caller, body: { signIn: string; token: string; code?: string; name?: string }): Promise<Answer> {
  const u = signIn.find(core, caller, body.signIn), row = u && signIn.waiting(core, u.row.id);
  const out = u?.given.out;
  if (!u || !out?.native || !row?.nonce_digest) return refusal("link_over");
  const name = out.provider, client = ownId(core.settings.providers, name, caller.app);
  if (!client || name === "facebook") return refusal("refused");
  let profile: Profile;
  try {
    const wants = name === "google" ? googleWants(core.settings.providers, caller.app, client) : { clients: [client] };
    const got = await fromToken(core.reach, name, body.token, { ...wants, nonce: nonceOf(core, row.id) });
    profile = { subject: got.subject, vouched: got.vouched, ...(got.email ? { email: got.email } : {}) };
    if (name === "apple" && body.code) profile.revoke = (await appleGrant(core.settings.providers, core.reach, client, body.code)).revoke;
  } catch (error) {
    return failed(core, name, error);
  }
  // Each nonce is good once, however many answers arrive together.
  if (!core.db.tx(() => signIn.spendNonce(core, row.id))) return refusal("link_over");
  return arrived(core, caller, body.signIn, name, profile, body.name?.trim());
}

/**
 * The login's own page hands in what the provider sent the browser back with. It only checks that the answer fits a
 * waiting request; the app that began it gets a code of ours, and only it can use it.
 */
export function answer(core: Core, body: { params: Record<string, string> }): Answer {
  const { state, code, error } = body.params;
  return core.db.tx(() => {
    const id = (state ?? "").split(".")[0]!, row = signIn.waiting(core, id);
    if (!row?.return_to || !row.nonce_digest || state !== stateOf(core, id)) return refusal("link_over");
    const given = JSON.parse(row.given) as signIn.Under["given"];
    if (!given.out || given.out.native || given.out.code) return refusal("link_over");
    const back = new URL(row.return_to);
    if (error || !code) back.searchParams.set("error", "cancelled");
    else {
      const ours = randomToken();
      given.out.code = core.keys.digest("back", ours);
      given.out.theirs = core.keys.seal("back", code);
      signIn.keep(core, { row, secret: "", given }, "provider");
      back.searchParams.set("code", ours);
    }
    return { done: { url: back.href } };
  });
}

/** The app trades the code it got back: only now is the provider asked who it was. */
export async function returned(core: Core, caller: Caller, body: { signIn: string; code: string; verifier: string }): Promise<Answer> {
  const u = signIn.find(core, caller, body.signIn), row = u && signIn.waiting(core, u.row.id);
  const out = u?.given.out;
  if (!u || !out?.code || !out.theirs || !row?.nonce_digest) return refusal("link_over");
  if (row.challenge !== challengeOf(body.verifier) || out.code !== core.keys.digest("back", body.code)) return refusal("link_over");
  const theirs = core.keys.open("back", out.theirs);
  if (!theirs || !core.db.tx(() => signIn.spendNonce(core, row.id))) return refusal("link_over");
  let profile: Profile;
  try {
    profile = await fromCode(core.settings.providers, core.reach, out.provider, {
      code: theirs, redirect: redirectOf(core, out.provider), nonce: nonceOf(core, row.id),
    });
  } catch (error) {
    return failed(core, out.provider, error);
  }
  return arrived(core, caller, body.signIn, out.provider, profile);
}

/** The email a new account is offered as a second way in; it can be skipped (R-NEW-4). */
export async function email(core: Core, caller: Caller, body: { signIn: string; email?: string; accept?: string[]; skip?: boolean }): Promise<Answer> {
  const before = signIn.find(core, caller, body.signIn);
  if (!before || before.row.ask !== "email" || !before.given.tie) return refusal("link_over");
  const sent = before.given.tie;
  let address: string | null;
  if (body.skip) {
    // The provider's own address is the account's anyway; one it doesn't vouch for is not taken without its code.
    address = sent.vouched ? sent.email ?? null : null;
  } else {
    address = body.email?.trim() || null;
    if (!address) return no("invalid", sentences.email_missing, { field: "email" });
    if (Buffer.byteLength(address) > 254) return no("invalid", sentences.email_long, { field: "email" });
    const doubts = warnings(address, undefined, body.accept);
    if (doubts.length) return { ask: "accept", warnings: doubts, signIn: body.signIn };
  }
  if (address === null && core.hooks.maySignUp) return no("invalid", "Add an email to finish.", { field: "email" });
  const may = address ? await signIn.signUpOpen(core, address) : core.settings.signUp;
  return core.db.tx(() => {
    const u = signIn.find(core, caller, body.signIn);
    if (!u || u.row.ask !== "email" || !u.given.tie) return refusal("link_over");
    u.may = may;
    u.given.emailAsked = true;
    signIn.setEmail(core, u, address);
    return signIn.proceed(core, caller, u);
  });
}

/** R-ACC-3: an account without a confirmed address keeps a way in. */
export function remove(core: Core, caller: Caller, body: { provider: string }): Answer {
  return change(core, caller, (account) => {
    const mine = accounts.ties(core.db, account.id), gone = mine.filter((t) => t.provider === body.provider);
    if (!gone.length) return { done: {} };
    if (account.confirmedAt === null && gone.length === mine.length && !passwords.of(core.db, account.id)
      && !passkeys.count(core.db, account.id) && !authenticator.of(core.db, account.id)) return refusal("last_way");
    const name = gone[0]!.provider as Name;
    // Without the secret file of before, Apple's token can't be opened, and only its user can end the permission.
    const unread = name === "apple" && endByHand(core, account.id);
    gone.forEach((t) => accounts.untie(core.db, t));
    told(core, caller, account, "provider-removed", `${title[name]} was removed`);
    const vouches = gone.some((t) => signIn.vouchedFor({ provider: name, subject: t.subject, known: true, vouched: !!t.vouched, email: t.email ?? undefined }, account.email));
    const say = [
      vouches ? `${title[name]} connects again the next time you use it. A new email stops that.` : "",
      unread ? sentences.apple_by_hand : "",
    ].filter(Boolean).join(" ");
    return { done: say ? { say } : {} };
  });
}
