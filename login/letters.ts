// The text of every mail. A waiting row says which; what it says is decided when it is sent (R-IN-3).
import * as accounts from "./accounts";
import * as activity from "./activity";
import * as authenticator from "./authenticator";
import type { Core } from "./core";
import type { Letter, Step } from "./mail";
import { sentences } from "./say";
import { day } from "./web/html";

/** In the mail the digits stand in two groups; copied, they are one number (R-MAIL-5). */
const grouped = (code: string) => `${code.slice(0, 4)}\u2009${code.slice(4)}`;
const forHowLong: Record<string, string> = { reset: "30 minutes", confirm: "24 hours" };

/** https on a real domain. A name under .localhost is served as the host is: plain HTTP on its port. */
export function loginOrigin({ settings }: Pick<Core, "settings">): string {
  const host = settings.apps.find((a) => a.kind === "host");
  if (!settings.loginHost.endsWith(".localhost") || !host) return `https://${settings.loginHost}`;
  const { protocol, port } = new URL(host.address);
  return `${protocol}//${settings.loginHost}${port ? `:${port}` : ""}`;
}

/** Where a link of this app leads. The token stands behind a `#`, so no server gets it with the address (R-MAIL-3). */
function linkFor(core: Core, appName: string, token: string): string {
  const app = core.settings.apps.find((a) => a.name === appName);
  const own = app && "address" in app ? `${app.address.replace(/\/$/, "")}/mail-link` : undefined;
  // A mail can only carry a web address: an app's own scheme is opened by the button on the login's page.
  const claimed = app?.returns?.find((r) => r.startsWith("https://"));
  return `${claimed ?? own ?? `${loginOrigin(core)}/mail-link`}#${token}`;
}

/** Without the secret file of before, Apple's token can't be opened, and only its user can end the permission (R-RST-2). */
export const endByHand = (core: Core, account: string): boolean =>
  accounts.ties(core.db, account).some((t) => t.provider === "apple" && !!t.revoke && core.keys.open("apple", t.revoke) === null);

/** "Wasn't you?" to the old address, with the link while its undo is open. */
function changed(core: Core, to: string, undo: string | undefined): Letter {
  const { company, contact } = core.settings;
  const open = undo ? accounts.undoById(core.db, core.keys, undo) : null;
  const lines = [
    `The address of your ${company} account was changed from this one.`,
    `Wasn’t you? Write to ${contact}.`,
    ...(open ? [`Or undo this change (works once, within 7 days): ${loginOrigin(core)}/undo#${accounts.undoToken(core.keys, open.id)}`] : []),
  ];
  return { to, subject: "Your email address was changed", text: `${lines.join("\n\n")}\n\n${company}\n` };
}

/** The project's words for a mail, if it has some and they keep what the mail is for. */
function ownWords(core: Core, step: Step, ours: Letter | null): Letter | null {
  if (!ours || !core.hooks.mail) return ours;
  const data = step.data as { purpose?: string; code?: string };
  // What gets somebody in or back: it may move, it may not go missing.
  const needed = ours.text.match(/https?:\/\/\S+/g) ?? [], link = needed[0];
  try {
    const theirs = core.hooks.mail({
      ...ours, kind: step.letter, ...(data.purpose ? { purpose: data.purpose } : {}), ...(data.code ? { code: data.code } : {}), ...(link ? { link } : {}),
      company: core.settings.company, contact: core.settings.contact,
    });
    if (!theirs) return ours;
    const coded = !data.code || theirs.text.includes(data.code) || theirs.text.includes(grouped(data.code));
    if (theirs.subject && theirs.text && coded && needed.every((part) => theirs.text.includes(part)))
      return { to: ours.to, subject: theirs.subject, text: theirs.text };
    console.error(`The mail hook's "${step.letter}" mail lacks the code or a link: ours was sent.`);
  } catch (error) {
    console.error(`The mail hook failed (${error instanceof Error ? error.name : "Error"}): ours was sent.`);
  }
  return ours;
}

/** Four fifths of the company's daily number of mails are taken: the operators hear of it (R-LIM-12). */
export const mailIsShort = (core: Core): boolean =>
  core.settings.mailsADay !== undefined && core.outbox.today() >= 0.8 * core.settings.mailsADay;

/** The mails `tellOperators` queues. */
const operatorNotices = new Set(["blocked", "backup-overdue", "backup-broken", "networks-stopped", "mail-slow", "provider-refused", "right-changed", "move-asked"]);
/** What tells of a move to a new address. */
const moveNotices = new Set(["recover-old", "recover-new", "move-asked"]);
/** An operator who can still sign in. */
export const mayHearAsOperator = (a: accounts.Account): boolean =>
  a.operatorAt !== null && a.email !== null && a.confirmedAt !== null && !a.blockedAt && !a.closedAt;

/**
 * Whether the very move a mail tells of goes on. A mail queued by 1.3.x has no id of its move: it holds its day and goes
 * to the old or the new address, which together name it.
 */
const stillMoves = (core: Core, to: string, account: accounts.Account | undefined, data: { move?: string; dueAt?: number }): boolean =>
  !!(data.move
    ? core.db.get("SELECT 1 FROM recoveries WHERE id = ? AND stopped_at IS NULL", data.move)
    : core.db.get("SELECT 1 FROM recoveries WHERE due_at = ? AND (account_id = ? OR email_norm = ?) AND stopped_at IS NULL",
      data.dueAt!, account?.id ?? null, accounts.normalEmail(to)));

export const compose = (core: Core, step: Step): Letter | null => ownWords(core, step, written(core, step));

function written(core: Core, step: Step): Letter | null {
  const { company, contact } = core.settings, data = step.data as { token?: string; code?: string; purpose?: string; app?: string; why?: string; label?: string; what?: string; known?: boolean; by?: string; given?: boolean; undo?: string; stopped?: number; refused?: number; deleteAt?: number; provider?: string; id?: string; at?: number; dueAt?: number; move?: string };
  const account = accounts.byEmail(core.db, step.to);
  // A mail waits and is retried, and a right can end meanwhile: asked again at every try. The company's contact gets one
  // only while no operator can, also where the contact is an operator's own address.
  // Who has just lost the right hears of it, unless blocked or closed.
  const lostIt = step.letter === "right-changed" && !data.given && !!account && data.id === account.id && !account.blockedAt && !account.closedAt;
  if (operatorNotices.has(step.letter) && !lostIt && !(account && mayHearAsOperator(account))
    && !(step.to === contact && !accounts.operators(core.db).some(mayHearAsOperator))) return null;
  // A move that was stopped is not announced.
  if (moveNotices.has(step.letter) && !stillMoves(core, step.to, account, data)) return null;
  const letter = (subject: string, ...lines: string[]): Letter => ({ to: step.to, subject, text: `${lines.filter(Boolean).join("\n\n")}\n\n${company}\n` });
  if (step.letter === "new-device")
    return letter(`A new sign-in to your ${company} account`, `Signed in on ${data.label}.`,
      `Not you? Open your account, set a new password and check your ways to sign in, or write to ${contact}.`);
  if (step.letter === "password-changed")
    return letter("Password changed", `The password of your ${company} account was changed.`,
      `Not you? Open your account, set a new password and check your ways to sign in, or write to ${contact}.`);
  if (step.letter === "way-changed")
    return letter("Your ways to sign in changed", `${data.what} on your ${company} account.`,
      `Not you? Open your account, set a new password and check your ways to sign in, or write to ${contact}.`);
  // R-LIM-7: a wrong authenticator code from a device that is not the user's, told once in 24 hours.
  if (step.letter === "app-code-wrong") {
    if (!account || data.known || !authenticator.of(core.db, account.id)) return null;
    if (step.first) {
      if (activity.since(core.db, account.id, "wrong-app-code", core.db.now() - 24 * 60 * 60_000)) return null;
      activity.write(core.db, { account: account.id, kind: "wrong-app-code", by: "system" });
    }
    return letter("A wrong authenticator code", `Someone tried a wrong code of your authenticator app on a new device.`,
      data.why === "guarded" ? "An admin account does not open with the app alone, also when the code is right." : "",
      `Not you? Open your account, set a new password and check your ways to sign in, or write to ${contact}.`);
  }
  if (step.letter === "backup-overdue" || step.letter === "backup-broken")
    return letter("Backups need you", step.letter === "backup-broken" ? "The newest backup cannot be opened." : "No backup has arrived. Check the backup place and the server's output.");
  if (step.letter === "networks-stopped")
    return letter("Sign-in is being held back for some networks",
      `${data.stopped} networks are stopped now after many wrong tries, and ${data.refused} requests were turned away for asking too often.`,
      "To let a network's new devices type passwords again, run on the server: bun login/command.ts lift <address>.");
  if (step.letter === "mail-slow")
    return letter("The day's mail is nearly used up", "Four fifths of today's number of mails are gone.");
  if (step.letter === "provider-refused")
    return letter(`${data.provider} sign-in needs you`, `${data.provider} refused this server’s secrets, so nobody gets in that way.`, `Check the ${data.provider} settings.`);
  // To the operators: a block may be younger than the last backup, and a restore is told of it from here (R-RST-1).
  if (step.letter === "blocked")
    return letter("An account was blocked", `Account ${data.id}`, `Blocked at ${new Date(data.at!).toISOString().slice(0, 16).replace("T", " ")} UTC${data.by ? ` by ${data.by}` : ""}.`,
      "Keep this mail: a restore of an older backup has to be told the id.");
  if (step.letter === "right-changed")
    return letter("An operator right changed", `${data.by} ${data.given ? "made" : "removed"} account ${data.id} ${data.given ? "an operator" : "as an operator"}.`,
      "Not expected? Look at the account on the operator pages.");
  if (step.letter === "move-asked")
    return letter("A move to another address was asked", `${data.by} asked to move account ${data.id} to another email address on ${day(data.dueAt!)}.`,
      "Not expected? Open the account on the operator pages and choose “Stop the move”.");
  if (step.letter === "account-ready")
    return letter("Your account is ready", `Your account is ready. Sign in with a code by email, in any ${company} app.`);
  if (step.letter === "recover-old")
    return letter("Your account is being moved", `On ${day(data.dueAt!)} your ${company} account moves to another email address.`,
      `Wasn’t you? Before then, sign in with a code sent to this address: that stops the move. Or write to ${contact}.`);
  if (step.letter === "recover-new")
    return letter("Your account moves to this address", `On ${day(data.dueAt!)} this becomes the address of your ${company} account.`,
      "Then sign in here with a code by email. Your earlier ways to sign in are removed.");
  if (step.letter === "address-changed") return changed(core, step.to, data.undo);
  if (step.letter === "address-undone")
    return letter("Your email address was changed back", `The address of your ${company} account is the old one again.`,
      `Not you? Write to ${contact}.`);
  if (step.letter === "account-closed")
    return letter("Your account is closed", `It will be deleted on ${day(data.deleteAt!)}.`,
      "Sign in before then to keep it.", account && endByHand(core, account.id) ? sentences.apple_by_hand : "",
      `Not you? Sign in, keep it, set a new password and check your ways to sign in, or write to ${contact}.`);
  if (step.letter !== "code") return null;

  // A code asked for at an address that was just given up brings the notice again (R-ACC-2).
  const held = !account && data.purpose !== "new-address" && accounts.holder(core.db, core.keys, step.to);
  if (held) return changed(core, step.to, held.id);

  // With sign-up closed, an address without an account gets nothing.
  if (!account && !core.settings.signUp && data.purpose !== "new-address") return null;
  const use = [
    `Code: ${grouped(data.code!)}`,
    `Or open the link: ${linkFor(core, data.app!, data.token!)}`,
    `Both work once, for ${forHowLong[data.purpose!] ?? "10 minutes"}. If you did not ask, ignore this mail.`,
  ];
  if (data.purpose === "new-address")
    return letter("Confirm your new email", ...use);
  if (data.why === "common")
    return letter("Your sign-in code", "Someone used your password on a new device. Not you? Change it.", ...use);
  if (data.purpose === "tie") {
    const who = data.provider![0]!.toUpperCase() + data.provider!.slice(1);
    return letter(`Connect ${who} to your account`, `Someone signed in with ${who} using this address. The code connects it to your account.`, ...use);
  }
  if (data.purpose === "confirm")
    return letter("Confirm your email", ...use, "You did not sign up? Sign in with this address and the account is yours.");
  if (!account && data.purpose !== "create")
    return letter("Your sign-in code", "There is no account with this address yet.", ...use);
  if (data.purpose === "reset") return letter("Choose a new password", ...use);
  return letter(data.purpose === "create" ? "Finish creating your account" : "Your sign-in code", ...use);
}
