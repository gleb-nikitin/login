// What a project tells the login: its settings and hooks, every limit with its default, and the check that refuses to start.
import { existsSync } from "node:fs";
import { isIP } from "node:net";
import type { Letter } from "./mail";
import type { Words } from "./words";

const minute = 60_000, hour = 60 * minute, day = 24 * hour;

/** Every number the rules name. A project changes the ones it wants. */
export const defaults = {
  /** R-LIM-1, R-LIM-8: how long a mailed code and link work, by what they are for. */
  mailLife: {
    "sign-in": 10 * minute, create: 10 * minute, tie: 10 * minute, "new-address": 10 * minute,
    reset: 30 * minute, setup: 30 * minute, "setup-operator": 30 * minute, confirm: day,
  },
  codeTries: 5,
  /** R-LIM-3 */
  passwordRow: 5, passwordPause: 15 * minute, passwordPerHour: 20,
  /** R-LIM-2 */
  codesPerDay: 10,
  /** R-LIM-7 */
  appOnlyPerDay: 5, secondStepPerDay: 5,
  /** R-LIM-4 */
  mailsPerQuarter: 5, mailsPerDay: 20,
  /** R-LIM-5, each per network in 15 minutes */
  networkAccounts: 30, networkMails: 30, networkWrong: 30,
  /** R-LIM-11: calls, form posts and page views of one network in a minute. Files are not counted. */
  networkRequestsPerMinute: 600,
  /** R-LIM-10: wrong tries of one network in 24 hours, after which new devices there type no password. */
  networkWrongPerDay: 100,
  /** R-LIM-5: mail requests of one network in 24 hours. */
  networkMailsPerDay: 100,
  /** R-SES-2, R-SES-4 */
  sessionIdle: 30 * day, sessionLife: 180 * day, accessLife: 10 * minute, refreshAgain: minute,
};
export type Limits = typeof defaults;

export type Platform = "ios" | "macos" | "android" | "windows" | "linux";

/**
 * One of the company's apps (R-APP-5). `name` is what the app sends as X-App. `title` is what people call it, on the page
 * of a mailed link that asks whether to sign it in; without one, `name` stands there.
 */
export type App = { title?: string } & (
  /** The pages the host itself serves. */
  | { name: string; kind: "host"; address: string; key?: string; returns?: string[]; allUsers?: boolean }
  /** A web app on another server: it asks the login with its own key. */
  | { name: string; kind: "web"; address: string; key: string; returns?: string[]; allUsers?: boolean }
  /**
   * An installed app. It gets no key. `id` is its bundle or package id, `signer` what the system checks it by: the
   * ten-character team id of an iPhone or Mac app, the SHA-256 fingerprints of an Android app's certificates
   * ("AB:CD:…"). With both, the company's domain names the app, for passkeys and mailed links.
   */
  | { name: string; kind: Platform; returns?: string[]; id?: string; signer?: string | string[] });

/** What the company was given at each provider. A provider with something missing has no button (R-IN-6). */
export type ProviderSettings = {
  /**
   * `clientId` and `secret` are of the web client; `apps` names the client id of each installed app with Google's own
   * sheet. An Android app may have more than one (debug and release), and asks its sheet for a token for the web client.
   */
  google?: { clientId: string; secret: string; apps?: Record<string, string | string[]> };
  /** `serviceId` for the browser, `key` the .p8 file's text, `apps` the bundle id of each app with Apple's own sheet. */
  apple?: { teamId: string; keyId: string; key: string; serviceId: string; apps?: Record<string, string> };
  facebook?: { appId: string; secret: string };
};

export type Settings = {
  /** The name people see in pages and mails, and where they write for help. */
  company: string;
  contact: string;
  /** The company's domain, any further ones, and the login's own host name (R-WEB-3). */
  domain: string;
  moreDomains?: string[];
  loginHost: string;
  /** The one header your proxy puts the user's address in, such as "x-forwarded-for"; "none" without a proxy (R-APP-7). */
  proxy: string;
  /** A folder on this server's disk, for the databases. */
  folder: string;
  /** Made by `bun login/command.ts secret`. Keep it out of the folder above, out of backups and out of git. */
  secretFile: string;
  /** A folder that is on another machine (a mount). Or leave it out and give the hook `backups`. */
  backupFolder?: string;
  backupMinutes?: number;
  apps: App[];
  /** Google, Apple and Facebook as further ways in. */
  providers?: ProviderSettings;
  /** A CSS file of your own, beside the folder: served after ours on every page, so it changes what you want of the look. */
  stylesheet?: string;
  /** false closes sign-up at every door (R-IN-7). */
  signUp?: boolean;
  /** The most mails the company's provider takes in a day (R-LIM-6). */
  mailsADay?: number;
  /** Addresses or ranges of your own, such as "203.0.113.0/24", that the day's counts of R-LIM-5 and R-LIM-10 leave out. */
  trustedNetworks?: string[];
  limits?: Partial<Omit<Limits, "mailLife">> & { mailLife?: Partial<Limits["mailLife"]> };
  /** R-LOG-1: how long rows stay, 0 to keep no log, and how many at most. */
  logDays?: number;
  logRows?: number;
  /** The sources and campaigns the statistics may name; anything else that came counts as "other" (R-LOG-2). */
  sourceLabels?: string[];
};

/** A place for backups on another machine. Names are plain file names. */
export type Backups = {
  put(name: string, path: string): Promise<void>;
  list(): Promise<string[]>;
  /** Writes the file called `name` to `path`. */
  fetch(name: string, path: string): Promise<void>;
  delete(name: string): Promise<void>;
};

/** A mail as we wrote it. `kind` says which it is; a "code" mail has a `purpose`, its `code` and its `link`. */
export type Mail = Letter & { kind: string; purpose?: string; company: string; contact: string; code?: string; link?: string };
export type NewAccount = {
  user: string; email?: string; confirmed: boolean; name?: string;
  /** The app it was made in, the way used, and where the visitor came from (R-SRC-1). */
  app?: string; way?: string; source?: Record<string, string | number>;
};

/** The project's own functions. None of them can let anybody in or skip a check. */
export type Hooks = {
  sendMail(letter: Letter): Promise<void>;
  backups?: Backups;
  /** false: this address may not make an account. */
  maySignUp?(email: string): boolean | Promise<boolean>;
  /**
   * Your own words for a sentence of ours, on the pages and in the answers apps show; nothing keeps ours. A sentence
   * with a name or a number in it arrives filled in, so match it with a pattern.
   */
  words?: Words;
  /** Your own subject and text for a mail; nothing keeps ours. A text without the code or a link of ours is not sent. */
  mail?(mail: Mail): { subject: string; text: string } | undefined;
  /**
   * After an account is made, not for one that was imported. It runs apart from the request and again until it
   * succeeds, so it may hear of a user twice.
   */
  newAccount?(account: NewAccount): void | Promise<void>;
};

export type Checked = Required<Omit<Settings, "limits" | "backupFolder" | "mailsADay" | "stylesheet">> & { limits: Limits; backupFolder?: string; mailsADay?: number; stylesheet?: string };

/** Every name a setting, an app, a provider and a hook may have: one we do not know is a slip, and is said. */
const known = {
  settings: ["company", "contact", "domain", "moreDomains", "loginHost", "proxy", "folder", "secretFile", "backupFolder",
    "backupMinutes", "apps", "providers", "stylesheet", "signUp", "mailsADay", "trustedNetworks", "limits", "logDays", "logRows", "sourceLabels"],
  app: ["name", "title", "kind", "address", "key", "returns", "allUsers", "id", "signer"],
  kinds: ["host", "web", "ios", "macos", "android", "windows", "linux"],
  providers: { google: ["clientId", "secret", "apps"], apple: ["teamId", "keyId", "key", "serviceId", "apps"], facebook: ["appId", "secret"] },
  hooks: ["sendMail", "backups", "maySignUp", "words", "mail", "newAccount"],
};
const only = (what: string, given: object, names: readonly string[]) => {
  for (const name of Object.keys(given)) if (!names.includes(name)) throw new Wrong(`${what}${name}`, "is not one this code knows");
};

class Wrong extends Error {
  constructor(name: string, must: string) {
    super(`Setting ${name} ${must}.`);
  }
}
const whole = (name: string, value: unknown, least = 1) => {
  if (!Number.isSafeInteger(value) || (value as number) < least) throw new Wrong(name, `must be a whole number, ${least} or more`);
};
const text = (name: string, value: unknown) => {
  if (typeof value !== "string" || !value.trim()) throw new Wrong(name, "is missing");
};
const hostName = (name: string, value: unknown) => {
  text(name, value);
  if (!/^([a-z0-9-]+\.)+[a-z0-9-]+$/.test(value as string)) throw new Wrong(name, "must be a host name such as company.com, in small letters");
};

/** Throws with the name of the first setting that is missing or wrong. Fills in every default. */
export function check(settings: Settings, hooks: Hooks): Checked {
  only("", settings, known.settings);
  only("", hooks, known.hooks);
  only("providers.", settings.providers ?? {}, Object.keys(known.providers));
  for (const [name, fields] of Object.entries(known.providers))
    only(`providers.${name}.`, settings.providers?.[name as keyof ProviderSettings] ?? {}, fields);
  text("company", settings.company);
  text("contact", settings.contact);
  hostName("domain", settings.domain);
  const domains = [settings.domain, ...(settings.moreDomains ?? [])];
  domains.forEach((d) => hostName("moreDomains", d));
  const listed = (host: string) => domains.some((d) => host === d || host.endsWith(`.${d}`));
  hostName("loginHost", settings.loginHost);
  if (!listed(settings.loginHost)) throw new Wrong("loginHost", "must be on a listed domain");
  text("proxy", settings.proxy);
  text("folder", settings.folder);
  text("secretFile", settings.secretFile);
  if (typeof hooks.sendMail !== "function") throw new Wrong("sendMail (a hook)", "is missing");
  if (!settings.backupFolder === !hooks.backups) throw new Wrong("backupFolder", "or the hook backups must be given, one of the two");

  for (const name of ["words", "mail", "newAccount"] as const)
    if (hooks[name] !== undefined && typeof hooks[name] !== "function") throw new Wrong(`${name} (a hook)`, "must be a function");

  const webAddress = (name: string, value: string) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Wrong(name, "must be a web address");
    }
    // A developer's machine has no certificate.
    const local = url.hostname.endsWith(".localhost");
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) throw new Wrong(name, "must start with https://");
    if (!listed(url.hostname)) throw new Wrong(name, "must be on a listed domain");
  };
  if (!settings.apps?.length) throw new Wrong("apps", "is missing");
  const names = new Set<string>(), keys = new Set<string>();
  for (const app of settings.apps) {
    const at = `apps.${app.name}`;
    only(`${at}.`, app, known.app);
    if (!known.kinds.includes(app.kind)) throw new Wrong(`${at}.kind`, `must be one of ${known.kinds.join(", ")}`);
    if (!/^[a-z0-9-]{1,32}$/.test(app.name ?? "")) throw new Wrong("apps.name", "must be 1 to 32 small letters, digits or dashes");
    if (names.has(app.name)) throw new Wrong(at, "is named twice");
    names.add(app.name);
    if (app.title !== undefined && (typeof app.title !== "string" || !app.title.trim() || app.title.length > 40 || /\p{C}/u.test(app.title)))
      throw new Wrong(`${at}.title`, "must be 1 to 40 characters on one line");
    // Text such as "false" must not open every user to a server (R-APP-5).
    const all = (app as { allUsers?: unknown }).allUsers;
    if (all !== undefined && typeof all !== "boolean") throw new Wrong(`${at}.allUsers`, "must be true or false, without quotes");
    if (app.kind === "host" || app.kind === "web") {
      webAddress(`${at}.address`, app.address);
      // Return addresses of a web app are pages of a web app; an installed app may also use a scheme of its own.
      app.returns?.forEach((r) => webAddress(`${at}.returns`, r));
    }
    else {
      app.returns?.forEach((r) => r.startsWith("https://") && webAddress(`${at}.returns`, r));
      // A name alone is enough for the sheets and the passes; a signer is for the files on the company's domain.
      if (app.signer !== undefined) {
        const signers = [app.signer].flat(), apple = app.kind === "ios" || app.kind === "macos";
        if (!apple && app.kind !== "android") throw new Wrong(`${at}.signer`, "is only for iPhone, Mac and Android apps");
        if (!app.id || !/^[A-Za-z0-9._-]+$/.test(app.id)) throw new Wrong(`${at}.id`, "is missing beside the signer");
        if (apple ? signers.length !== 1 || !/^[A-Z0-9]{10}$/.test(signers[0]!) : !signers.length || !signers.every((s) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/i.test(s)))
          throw new Wrong(`${at}.signer`, apple ? "must be the ten-character team id" : "must be SHA-256 fingerprints such as AB:CD:…, 32 pairs each");
      }
    }
    // A host that keeps pages of its own calls with a key, like any other server (R-APP-5).
    if (app.kind === "web" || (app.kind === "host" && app.key !== undefined)) {
      if (typeof app.key !== "string" || app.key.length < 32) throw new Wrong(`${at}.key`, "must be at least 32 random characters");
      if (keys.has(app.key)) throw new Wrong(`${at}.key`, "is another app's key too");
      keys.add(app.key);
    }
  }

  if (settings.apps.filter((a) => a.kind === "host").length > 1) throw new Wrong("apps", "may name one host");
  for (const entry of settings.trustedNetworks ?? []) {
    const [ip = "", bits] = entry.split("/");
    const family = isIP(ip), most = family === 6 ? 128 : 32;
    if (!family || (bits !== undefined && !(/^\d+$/.test(bits) && Number(bits) <= most)))
      throw new Wrong("trustedNetworks", `has "${entry}": give an address, or a range such as 203.0.113.0/24`);
  }

  const limits: Limits = { ...structuredClone(defaults), ...settings.limits, mailLife: { ...defaults.mailLife, ...settings.limits?.mailLife } };
  for (const [name, value] of Object.entries(limits)) {
    if (!(name in defaults)) throw new Wrong(`limits.${name}`, "is not a limit of this code");
    if (typeof value === "number") whole(`limits.${name}`, value);
    else for (const [inner, n] of Object.entries(value)) whole(`limits.mailLife.${inner}`, n);
  }

  const filled = {
    ...settings, moreDomains: settings.moreDomains ?? [], backupMinutes: settings.backupMinutes ?? 5,
    logDays: settings.logDays ?? 30, logRows: settings.logRows ?? 1_000_000, signUp: settings.signUp ?? true, providers: settings.providers ?? {}, sourceLabels: settings.sourceLabels ?? [], trustedNetworks: settings.trustedNetworks ?? [], limits,
  };
  if (filled.stylesheet !== undefined && !existsSync(filled.stylesheet)) throw new Wrong("stylesheet", `names a file that isn't there: ${filled.stylesheet}`);
  whole("backupMinutes", filled.backupMinutes);
  whole("logDays", filled.logDays, 0);
  whole("logRows", filled.logRows);
  if (filled.mailsADay !== undefined) whole("mailsADay", filled.mailsADay);
  return filled;
}
