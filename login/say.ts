// The answers every call gives, and every sentence a user can read in them.
import type { Limited } from "./limits";

export type Answer =
  | { done: Record<string, unknown> }
  | { ask: string; /** With "code": what to know about the mail. */ also?: string; signIn?: string; warnings?: unknown[]; why?: string; code?: string; /** With "show_code": a press of the page signs in the app that asked (R-MAIL-2). */ tap?: { from: string; system: string; minutes: number }; /** Of a new address (R-ACC-2). */ undo?: boolean; email?: string; /** Of "Switch from A to B?" (R-WEB-2). */ from?: string; to?: string; switch?: string }
  | { no: string; say: string; /** What else can be done, apart from `say`. */ also?: string; field?: "email" | "password" | "code" | "name"; wait?: number; at?: number; /** With "limit": too many requests in a minute; the same one is taken again after `wait`. */ flood?: true };

export const sentences = {
  wrong_password: "Wrong email or password.",
  apple_by_hand: "To end Apple's permission too, open your Apple Account and choose Sign in with Apple.",
  wrong_code: "That code isn’t right.",
  link_over: "This code no longer works. Send a new one.",
  code_over: "This code expired.",
  check_over: "That sign-in is over. Start again.",
  pass_over: "That link is over. Open the app again.",
  codes_stopped: "Open the mailed link here.",
  codes_stopped_link: "Open this mail on the device where you are signing in.",
  codes_stopped_link_web: "Open this mail on the device where you are signing in. Open it in the same browser.",
  taken: "This email has an account.",
  undo_over: "This link no longer works. Contact us.",
  deleted: "This account was deleted.",
  closed_signup: "New accounts are closed.",
  blocked: "This account is blocked. Contact us.",
  unsettled: "We restored a backup and can't tell whether this account is still closed. Contact us.",
  update_app: "Update the app to sign in.",
  signed_out: "Please sign in again.",
  restored: "We restored a backup from {time}. If you changed your email or a way to sign in after that, change it again.",
  refused: "This request was refused.",
  account_changed: "Your account has changed, so nothing was done. Press again to go on.",
  invalid: "Something went wrong. Try again.",
  email_missing: "Enter your email address.",
  password_missing: "Enter your password.",
  new_password_missing: "Enter a password.",
  name_long: "Use 64 characters or fewer.",
  password_long: "Use 256 characters or fewer.",
  email_long: "That address is too long.",
  busy: "Busy. Try again in a moment.",
  confirm_later: "We couldn’t send the confirmation mail now. Send it later from your account.",
  confirmed_already: "This email is confirmed already.",
  no_address: "This account has no email address.",
  mail_full: "No more mail today.",
  too_many: "Too many requests from here. Try again in a minute.",
  stopped_here: "Too many wrong tries from here. Get a code by email.",
  existed: "This account already existed. You can set a password.",
  needs_email: "Add an email address first.",
  passkey_unknown: "That passkey no longer works.",
  passkey_failed: "Passkey failed. Try again.",
  passkey_other: "Another account’s passkey.",
  last_way: "That’s your only way in. Confirm your email or set a password first.",
  strong_needed: "Admins need a passkey or an authenticator app. Add another first.",
  last_operator: "Make another operator first.",
  mailbox_still_opens: "Your mailbox still opens this account. Protect it well.",
} as const;

/** What goes with a sentence, on a line of its own: under a field there is room for one short line. */
const also: Partial<Record<string, string>> = { codes_stopped: "Or use another way.", mail_full: "Use another way to sign in." };

export const no = (code: string, say: string, more: { field?: "email" | "password" | "code" | "name"; wait?: number; at?: number; also?: string } = {}): Answer =>
  ({ no: code, say, ...more });
export const refusal = (code: keyof typeof sentences & string, field?: "email" | "password" | "code" | "name"): Answer =>
  // Under the code field there is room for one short line, and "Send again" is on the page.
  no(code, sentences[code === "link_over" && field === "code" ? "code_over" : code], { ...(field ? { field } : {}), ...(also[code] ? { also: also[code] } : {}) });

/** Section K: what a user reads when a limit is reached, and in how many seconds it opens again. */
export function limited({ limit, waitMs }: Limited, field?: "email" | "password" | "code"): Answer {
  const minutes = Math.max(1, Math.ceil(waitMs / 60_000)), hours = Math.max(1, Math.ceil(waitMs / 3_600_000));
  const again = (n: number, unit: string) => `Try again in ${n} ${unit}${n === 1 ? "" : "s"}.`;
  const [say, other] = {
    "R-LIM-2": [sentences.codes_stopped, also.codes_stopped],
    "R-LIM-3": [again(minutes, "minute"), "Or get a code by email."],
    "R-LIM-4": [again(minutes, "minute"), "We just sent you several mails."],
    "R-LIM-5": [minutes > 90 ? again(hours, "hour") : again(minutes, "minute"), "Too many requests from here."],
    "R-LIM-7": [again(hours, "hour"), "Or use another way to sign in."],
    "R-LIM-10": [again(hours, "hour"), sentences.stopped_here],
  }[limit] as [string, string];
  return no("limit", say, { wait: Math.ceil(waitMs / 1000), ...(field ? { field } : {}), also: other });
}
