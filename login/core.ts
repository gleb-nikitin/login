// What the parts of one running login share, and what is known of one request.
import type { Db } from "./db";
import type { Budget } from "./front";
import type { Keys } from "./db/keys";
import type { LimitBook } from "./limits";
import type { MailActions } from "./mail-actions";
import type { Outbox } from "./mail";
import type { Session, Sessions } from "./sessions";
import type { Reach } from "./providers";
import type { App, Checked, Hooks } from "./settings";

export type Core = {
  db: Db; keys: Keys; settings: Checked; hooks: Hooks;
  sessions: Sessions; limits: LimitBook; mails: MailActions; outbox: Outbox;
  /** R-LIM-11: the requests of each network in the last minute. */
  budget: Budget;
  /** How the providers are reached. */
  reach: Reach;
  /** A mail that the operators have to read, one of each kind an hour. */
  warn: (letter: string, data?: Record<string, string>) => void;
};

export type Caller = {
  app: App;
  /** The contract version the app was made for; 0 if it sends none. */
  version: number;
  device: string;
  network: string;
  /** What the device list calls this app and computer. */
  label: string;
  /** The session of the access token, if the request has a live one. */
  session: Session | null;
  /** The host's own pages: a session they start is held by a cookie instead of tokens. */
  cookie?: boolean;
  /** Set while the call runs: its network has had its day of mails, so only accounts are mailed (R-LIM-5). */
  accountsOnly?: boolean;
};
