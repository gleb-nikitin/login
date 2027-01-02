// The calls of another server of the company: sign-out, who a token is, what happened to its users (R-APP-3, R-APP-4).
import * as accounts from "./accounts";
import * as activity from "./activity";
import * as changes from "./changes";
import { opensOperator, strongNow } from "./operator";
import type { Caller, Core } from "./core";
import { refusal, sentences, type Answer } from "./say";
import * as signIn from "./sign-in";

/** "Sign out" here or everywhere. Sending it again changes nothing, and a repeat ends nothing newer (R-SES-7). */
export function signOut(core: Core, caller: Caller, body: { refresh?: string; session?: string; everywhere?: boolean; ago?: number }, withKey: boolean): Answer {
  const id = body.refresh !== undefined && core.sessions.ours(body.refresh) ? body.refresh.split(".")[0]! : withKey ? body.session : undefined;
  if (!id) return refusal("signed_out");
  return core.db.tx(() => {
    const found = core.sessions.find(id);
    // A sign-in that has ended can't end the others: only "done" says that all devices are signed out.
    if (!found && body.everywhere) return refusal("signed_out");
    if (!found || (body.refresh === undefined && found.app !== caller.app.name)) return { done: {} };
    if (body.everywhere) {
      core.sessions.endAccount(found.account, "signed-out");
      core.limits.forget(found.account, found.device);
    }
    // In a browser, "Sign out" is for every web app there (R-SES-3).
    // One that arrives late spares what was signed in after it was pressed (R-SES-7).
    else if (found.browser) core.sessions.endInBrowser(found.browser, "signed-out", { account: found.account }, core.db.now() - Math.max(0, body.ago ?? 0));
    else core.sessions.end(found.id, "signed-out");
    return { done: {} };
  });
}

export function who(core: Core, body: { token: string }): Answer {
  const s = core.sessions.byAccess(body.token);
  if (!s) return { done: { signedOut: true } };
  const a = accounts.get(core.db, s.account)!;
  return {
    done: {
      user: a.id, session: s.id, ...(a.name ? { name: a.name } : {}),
      ...(opensOperator(core, s, a) ? { operator: true } : {}), ...(strongNow(core, s, a) ? { strong: true } : {}),
      ...(a.email ? (a.confirmedAt !== null ? { email: a.email } : { email_unconfirmed: a.email }) : {}),
    },
  };
}

const userOf = (a: accounts.Account) => ({
  user: a.id, name: a.name ?? "", email: a.email ?? "", confirmed: a.confirmedAt !== null,
  ...(a.changedHandsAt !== null ? { changed_hands: a.changedHandsAt } : {}), closed: a.closedAt !== null, blocked: a.blockedAt !== null,
});

/** Whether the settings let this server reach every user of the login, not only those who signed in to its app (R-APP-5). */
const allUsers = ({ app }: Caller) => (app.kind === "web" || app.kind === "host") && app.allUsers === true;

/** Everything after a number, for the users this app may be told of (R-APP-5). */
export function changesFor(core: Core, caller: Caller, body: { after?: string; used?: string[] }): Answer {
  return core.db.tx(() => {
    const used = body.used ?? [];
    core.sessions.touch(used, caller.app.name);
    // Said by id, so that the server ends them at once, also one over by time or gone, of which no change will tell (R-APP-3).
    const ended = used.filter((id) => core.sessions.find(id)?.app !== caller.app.name);
    return { done: { ...told(core, caller.app.name, allUsers(caller), body.after ?? null), ...(ended.length ? { ended } : {}) } };
  });
}

/** What the host hears as a function (R-APP-3): every user of the login, and where each came from (R-SRC-1). */
export type HostUser = ReturnType<typeof userOf> & { source?: ReturnType<typeof accounts.sourceOf> };
export type HostChanges = {
  number: string; rebuild?: boolean; more?: boolean;
  /** On a rebuild only. */
  users?: HostUser[];
  changes: {
    kind: string; user: string; at: number; session?: string; name?: string; email?: string; confirmed?: boolean;
    source?: ReturnType<typeof accounts.sourceOf>;
  }[];
};
export function changesForHost(core: Core, app: string, after: string | null): HostChanges {
  return core.db.tx(() => {
    const list = told(core, app, true, after) as HostChanges;
    const source = <T extends { user: string }>(line: T) => ({ ...line, source: accounts.sourceOf(core.db, line.user) });
    if (list.users) list.users = list.users.map(source);
    list.changes = list.changes.map((c) => (c.kind === "new" ? source(c) : c));
    return list;
  });
}

/** Inside the caller's transaction. */
function told(core: Core, app: string, all: boolean, after: string | null) {
  const { db } = core;
  const list = changes.since(db, app, after);
  // Asked one by one: the usual call has few changes or none, and an app may have every user there is.
  const may = (id: string) => all || !!db.get("SELECT 1 FROM app_users WHERE app = ? AND account_id = ?", app, id);
  if (list.rebuild) {
    const mine = new Set(all ? [] : db.all<{ account_id: string }>("SELECT account_id FROM app_users WHERE app = ?", app).map((r) => r.account_id));
    const scope = all ? accounts.all(db) : accounts.all(db).filter((a) => mine.has(a.id));
    return {
      number: list.number, rebuild: true, users: scope.filter((a) => a.deletedAt === null).map(userOf),
      changes: scope.filter((a) => a.deletedAt !== null).map((a) => ({ kind: "deleted", user: a.id, at: a.deletedAt! })),
    };
  }
  const lines = list.changes.filter((c) => may(c.account)).map((c) => {
    const a = c.kind === "renamed" || c.kind === "address" || c.kind === "new" ? accounts.get(db, c.account) : undefined;
    return {
      kind: c.kind.replace("-", "_"), user: c.account, at: c.at, ...(c.session ? { session: c.session } : {}),
      ...(a && a.deletedAt === null ? { name: a.name ?? "", email: a.email ?? "", confirmed: a.confirmedAt !== null } : {}),
    };
  });
  return { number: list.number, changes: lines, ...(list.changes.length === 1000 ? { more: true } : {}) };
}

/** A web app's server ends sessions of its own app (R-APP-4). */
export function end(core: Core, caller: Caller, body: { sessions: string[] }): Answer {
  return core.db.tx(() => {
    for (const id of body.sessions) if (core.sessions.find(id)?.app === caller.app.name) core.sessions.end(id, "ended-by-app");
    return { done: {} };
  });
}

/**
 * A server's "send the confirmation again" for a user it holds a live session of, its own app's: for apps that sign in
 * through their server and keep no token of the login (R-NEW-1). The mail counts as any the user asks for.
 */
export async function confirm(core: Core, caller: Caller, body: { user: string; session: string }): Promise<Answer> {
  const s = core.sessions.live(body.user, body.session);
  if (!s || s.app !== caller.app.name) return refusal("signed_out");
  const a = accounts.get(core.db, s.account)!;
  if (!a.email) return { done: { sent: false, say: sentences.no_address } };
  if (a.confirmedAt !== null) return { done: { sent: false, say: sentences.confirmed_already } };
  const answer = await signIn.confirmAddress(core, { ...caller, session: s, device: s.device ?? caller.device }, true);
  return "ask" in answer ? { done: { sent: true } } : answer;
}

/**
 * Everything of one user, named by id: for an account that may be taken over, where whoever got in holds a sign-in this
 * server has never seen (R-APP-4). The user is one of this server's app, or any user where the settings give it all of
 * them. Like "Sign out on all devices", of which no device stays known.
 */
export function signOutUser(core: Core, caller: Caller, body: { user: string }): Answer {
  return core.db.tx(() => {
    const account = accounts.get(core.db, body.user);
    const mine = allUsers(caller) || !!core.db.get("SELECT 1 FROM app_users WHERE app = ? AND account_id = ?", caller.app.name, body.user);
    if (!account || account.deletedAt !== null || !mine) return refusal("refused");
    core.sessions.endAccount(body.user, "ended-by-app");
    core.limits.forget(body.user, null);
    activity.write(core.db, { account: body.user, kind: "signed-out-by-app", by: "system", detail: caller.app.name });
    return { done: {} };
  });
}
