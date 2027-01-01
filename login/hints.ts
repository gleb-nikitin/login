// What a form hints at while somebody types, and the warnings a submit gets (R-IN-4). Nothing here refuses anybody.
import { isCommon, mostUsed } from "./passwords";

const shortBelow = 10;
// Each fits one line under its field on a 320 px screen.
const moreCommon = "If you continue, a new device will also need a code by email.";
const sayShort = "Short, so easy to guess.";
const sayCommon = "Easy to guess.";
export const sayShape = "Is this an email address?";
const saySlip = "Did you mean {domain}?";
const slips: Record<string, string> = {
  "gmial.com": "gmail.com", "gmai.com": "gmail.com", "gamil.com": "gmail.com", "gmail.co": "gmail.com", "gmail.con": "gmail.com",
  "gnail.com": "gmail.com", "hotmial.com": "hotmail.com", "hotmail.co": "hotmail.com", "hotmail.con": "hotmail.com",
  "outlok.com": "outlook.com", "outlook.con": "outlook.com", "yaho.com": "yahoo.com", "yahoo.con": "yahoo.com",
  "icloud.co": "icloud.com", "icloud.con": "icloud.com", "iclod.com": "icloud.com",
};

/**
 * Whether mail can be addressed to it at all: a name, "@" and a domain. What fails this is never mailed and never said to
 * be, so there is nothing to continue with. A doubtful address that passes it only gets the warning.
 */
export const canReceive = (email: string) => /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*$/.test(email.trim());

export const hints = () => ({
  email: { slips, say_slip: saySlip, say_shape: sayShape },
  password: { short_below: shortBelow, say_short: sayShort, common: mostUsed(), say_common: sayCommon },
});

export type Warning = { id: "short_password" | "common_password" | "doubtful_email"; say: string; field: "email" | "password"; use?: string; /** What "Continue anyway" leads to. */ more?: string };

/** Those not yet accepted with "Continue anyway". */
export function warnings(email: string | undefined, password: string | undefined, accepted: string[] = []): Warning[] {
  const found: Warning[] = [];
  if (email !== undefined) {
    const address = email.trim(), at = address.lastIndexOf("@"), meant = slips[address.slice(at + 1).toLowerCase()];
    if (at > 0 && meant) found.push({ id: "doubtful_email", field: "email", say: saySlip.replace("{domain}", meant), use: address.slice(0, at + 1) + meant });
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(address)) found.push({ id: "doubtful_email", field: "email", say: sayShape });
  }
  if (password !== undefined) {
    const length = [...password.normalize("NFC")].length;
    if (length <= 4) found.push({ id: "short_password", field: "password", say: sayCommon, more: moreCommon }); // counts as common (R-BACK-2)
    else if (isCommon(password)) found.push({ id: "common_password", field: "password", say: sayCommon, more: moreCommon });
    else if (length < shortBelow) found.push({ id: "short_password", field: "password", say: sayShort });
  }
  return found.filter((w) => !accepted.includes(w.id));
}
