// The answers every call gives, and every sentence a user can read in them.
import type { Limited } from "./limits";

export type Answer =
  | { done: Record<string, unknown> }
  | { ask: string; signIn?: string; warnings?: unknown[]; why?: string; code?: string }
  | { no: string; say: string; /** What else can be done, apart from `say`. */ also?: string; field?: "email" | "password" | "code" | "name"; wait?: number; at?: number };

export const sentences = {
  wrong_password: "Wrong email or password.",
  wrong_code: "That code isn’t right.",
  link_over: "This code no longer works. Send a new one.",
  codes_stopped: "Open the mailed link here.",
  codes_stopped_link: "Open this mail on the device where you are signing in.",
  codes_stopped_link_web: "Open this mail on the device where you are signing in. Open it in the same browser.",
  taken: "This email has an account.",
  closed_signup: "New accounts are closed.",
  blocked: "This account is blocked. Contact us.",
  unsettled: "We restored a backup and can't tell whether this account is still closed. Contact us.",
  update_app: "Update the app to sign in.",
  signed_out: "Please sign in again.",
  restored: "We restored a backup from {time}. If you changed your email or a way to sign in after that, change it again.",
  refused: "This request was refused.",
  invalid: "Something went wrong. Try again.",
  name_long: "Use 64 characters or fewer.",
  password_long: "Use 256 characters or fewer.",
  email_long: "That address is too long.",
  busy: "Busy. Try again in a moment.",
  mail_full: "No more mail today.",
  existed: "This account already existed. You can set a password.",
} as const;

/** What goes with a sentence, on a line of its own: under a field there is room for one short line. */
const also: Partial<Record<string, string>> = { codes_stopped: "Or use another way.", mail_full: "Use another way to sign in." };

export const no = (code: string, say: string, more: { field?: "email" | "password" | "code" | "name"; wait?: number; at?: number; also?: string } = {}): Answer =>
  ({ no: code, say, ...more });
export const refusal = (code: keyof typeof sentences & string, field?: "email" | "password" | "code" | "name"): Answer =>
  no(code, sentences[code], { ...(field ? { field } : {}), ...(also[code] ? { also: also[code] } : {}) });

/** Section K: what a user reads when a limit is reached, and in how many seconds it opens again. */
export function limited({ limit, waitMs }: Limited, field?: "email" | "password" | "code"): Answer {
  const minutes = Math.max(1, Math.ceil(waitMs / 60_000)), hours = Math.max(1, Math.ceil(waitMs / 3_600_000));
  const [say, other] = {
    "R-LIM-2": [sentences.codes_stopped, also.codes_stopped],
    "R-LIM-3": [`Try again in ${minutes} minutes.`, "Or get a code by email."],
    "R-LIM-4": [`Try again in ${minutes} minutes.`, "We just sent you several mails."],
    "R-LIM-5": [`Try again in ${minutes} minutes.`, "Too many requests from here."],
    "R-LIM-7": [`Try again in ${hours} hours.`, "Or use another way to sign in."],
  }[limit] as [string, string];
  return no("limit", say, { wait: Math.ceil(waitMs / 1000), ...(field ? { field } : {}), also: other });
}
