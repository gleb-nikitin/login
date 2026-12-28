// What a server that keeps users writes down for a restore: it knows more than the last backup (R-RST-4).
import type { Source } from "../accounts";

export type ListedUser = {
  id: string;
  /** Empty when the user has none. */
  name: string;
  email: string;
  confirmed: boolean;
  /** When the account last changed hands, or null if it never did. */
  changedHands: number | null;
  closed: boolean;
  /** Where the sign-up came from, as the changes call told it. `made` is the time the account was made. */
  source?: Source & { made?: number; app?: string; way?: string };
};
export type RestoreList = { version: 1; app: string; number: string; users: ListedUser[]; deleted: string[] };

/**
 * `app` is this server's name in the login's settings, `number` that of the last change taken in, as the login gave it.
 * Refuses a user with something left out.
 */
export function restoreList(app: string, number: string, users: ListedUser[], deleted: string[] = []): RestoreList {
  if (!app) throw new Error("The list needs the name of the app, as the login's settings have it.");
  if (!/^\d+\.\d+$/.test(number)) throw new Error("The list needs the number of the last change taken in, as the login gave it.");
  const kinds = { id: "string", name: "string", email: "string", confirmed: "boolean", closed: "boolean" } as const;
  for (const user of users) {
    for (const [field, kind] of Object.entries(kinds))
      if (typeof user[field as keyof typeof kinds] !== kind) throw new Error(`User ${user.id} has no ${field}. An empty name or address is given as "".`);
    if (user.changedHands !== null && typeof user.changedHands !== "number")
      throw new Error(`User ${user.id} has no changedHands: the time, or null if the account never changed hands.`);
  }
  if (deleted.some((id) => typeof id !== "string" || !id)) throw new Error("Every deleted account is listed by its id.");
  return { version: 1, app, number, users, deleted };
}
