// The screens of the web kit, as HTML. They show what an answer asks for and know no rules.
import { sentences } from "../say";
import type { Warning } from "../hints";
import { alert, ASSETS, back, day, emailField, entered, esc, field, hidden, page, status, title, type Look } from "./html";

/** What a form carries along: the hidden fields every post needs. */
export type Form = { token: string };
const form = (f: Form, action: string, inner: string, attrs = "") =>
  `<form method="post" action="${action}"${attrs}>${hidden("form", f.token)}${entered(inner)}</form>`;

const svg = (d: string) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const icons: Record<string, string> = {
  password: svg('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  link: svg('<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M4 8l8 6 8-6"/>'),
  passkey: svg('<circle cx="9" cy="8" r="4"/><path d="M3 20a6 6 0 0 1 9-5.2"/><circle cx="17" cy="14" r="2.5"/><path d="M17 16.5V21l1.5-1.5"/>'),
};

/** A button its script shows where the browser has passkeys, with room for what went wrong. `kind`: a new sign-in or a step of one. */
const passkeyButton = (f: Form, kind: "new" | "step" | "add", inner: string, cls = "", as = "", pane = "", more = "") =>
  `<button type="button" class="button${cls}" data-passkey="${kind}" data-form="${esc(f.token)}" data-said="passkey-said"${as ? ` data-as="${esc(as)}"` : ""}${pane ? ` data-pane="${pane}"` : ""}${more} hidden>${inner}</button>`;
/** An error, under the field or button that caused it. */
const wrong = (text?: string) => (text ? `<p class="message" role="alert">${esc(text)}</p>` : "");
/** What the last press is answered with on this page (`done`: on its button). */
export type Note = { say?: string; at?: string; bad?: boolean; done?: string };
const passkeySaid = '<p class="message" id="passkey-said" role="alert"></p>';
const names: Record<string, string> = { password: "Password", link: "Email link" };
const titles: Record<string, string> = { google: "Google", apple: "Apple", facebook: "Facebook" };

/** One press goes straight to the provider's page. Its mark is its owner's, served from here. */
const providerButton = (id: string, verb: string, cls = "") =>
  `<button class="button${cls}" name="provider" value="${esc(id)}" formnovalidate><img class="mark" src="${ASSETS}${esc(id)}.svg" alt=""><span><small>${verb}</small> ${titles[id]}</span></button>`;

export type Entry = Form & {
  /** This showing of the form, so that a second send of it is known. */
  once?: string;
  /** The query both sides keep, so a link's tags and `next` survive the switch. */
  query: string;
  /** Where the sign-up came from, sent back with the form. */
  source: Record<string, string>;
  email?: string; password?: string; way?: string;
  emailError?: string; passwordError?: string;
  warnings?: Warning[];
  notice?: string;
  /** What the notice is about: "provider:<id>" or "submit". It stands by that; else above the form. */
  noticeAt?: string;
  signUp: boolean;
  /** This app can show a passkey sheet. */
  passkey?: boolean;
  /** Google, Apple, Facebook: those the company set up. */
  providers?: string[];
  /** The address already has an account. */
  taken?: boolean;
  /** The page may sign itself in, if the browser already is at the login. */
  ask?: boolean;
  /** What was typed on the sign-up form, handed to this one. */
  carried?: boolean;
  /** It was typed on the other side, so this one has not judged it. */
  from?: boolean;
};

const tabs = (up: boolean, query: string) => {
  const item = (on: boolean, href: string, label: string) =>
    `<a class="button${on ? " selected" : ""}" href="${href}${esc(query)}"${on ? ' aria-current="page"' : ""}>${label}</a>`;
  return `<nav class="switch" aria-label="Sign in or sign up">${item(!up, "/sign-in", "Sign in")}${item(up, "/sign-up", "Sign up")}</nav>`;
};

/** "Continue anyway" for a password. Its script puts the usual words back once the password is changed. */
const anyway = (ids: string, usual: string, cls = "") =>
  `<button class="button${cls} repick" name="accept" value="${esc(ids)}"><span class="anyway">Continue anyway</span><span class="usual">${usual}</span></button>`;

/** A warning about an address: a likely typo comes with a one-press fix. */
const emailNote = (w: Warning) =>
  w.use ? `<button class="as-link" name="use" value="${esc(w.use)}" data-use="${esc(w.use)}" formnovalidate>${esc(w.say)}</button>` : esc(w.say);

function entry(look: Look, up: boolean, o: Entry) {
  const way = o.way === "link" ? "link" : "password", verb = up ? "Sign up with" : "Sign in with";
  const found = o.warnings ?? [];
  const onEmail = found.find((w) => w.field === "email"), onPassword = found.find((w) => w.field === "password");
  const ids = found.map((w) => w.id).join(" ");
  const ways = ["password", "link"].map((id) =>
    `<label class="button${id === way ? " selected" : ""}"><input type="radio" name="way" value="${id}"${id === way ? " checked" : ""}>${icons[id]}<span><small>${verb}</small> ${names[id]}</span></label>`).join("");
  const usual = up
    ? `<span data-for="password">Create account</span><span data-for="link">Send sign-up link</span>`
    : `<span data-for="password">Sign in</span><span data-for="link">Send sign-in link</span>`;
  // "Choose another" comes first, so Enter picks it.
  // The address is taken: one press goes to sign in, with what was typed.
  const signInNote = up && o.taken ? ` <button class="as-link" name="carry" value="1" formaction="/sign-in${esc(o.query)}" formnovalidate>Sign in</button>` : "";
  const buttons = onPassword
    ? `<button class="button main" name="choose" value="1">Choose another</button>${anyway(ids, usual)}`
    : onEmail
      ? `<button class="button main kept" name="accept" value="${esc(ids)}" data-kept="${esc(o.email ?? "")}"><span class="anyway">Continue anyway</span><span class="usual">${usual}</span></button>`
      : `<button class="button main">${usual}</button>`;
  const source = Object.entries(o.source).map(([k, v]) => hidden(k, v)).join("");
  const body = `<h1 class="unseen">${up ? "Sign up" : "Sign in"}</h1>${o.ask ? "<span data-ask hidden></span>" : ""}
${o.noticeAt === "submit" || (o.providers ?? []).some((p) => o.noticeAt === `provider:${p}`) ? "" : status(o.notice)}
${form(o, up ? "/sign-up" : "/sign-in", `${source}${o.once ? hidden("once", o.once) : ""}${up ? hidden("taken", o.taken ? o.email ?? "" : "") : ""}${onEmail ? hidden("warned", o.email ?? "") : ""}
<fieldset aria-label="Ways"><div class="ways">${ways}${o.passkey ? passkeyButton(o, "new", `${icons.passkey}<span><small>${verb}</small> Passkey</span>`, " way apart", "", "passkey-pane") : ""}${(o.providers ?? []).map((p, i) => providerButton(p, verb, i ? " way" : " way apart") + (o.noticeAt === `provider:${p}` ? wrong(o.notice) : "")).join("")}</div></fieldset>
<div class="chosen">
<div data-for="password link">${emailField(o.email ?? "", {
    focus: !o.email || !!onEmail || !!o.emailError, invalid: !!o.emailError,
    note: onEmail ? emailNote(onEmail) : esc(o.emailError ?? "") + signInNote,
  })}</div>
<div data-for="password">${field({
    name: "password", label: "Password", type: "password", value: o.password, maxlength: 512,
    autocomplete: up ? "new-password" : "current-password", newPassword: up, focus: !!o.email && !onEmail && !o.emailError,
    invalid: !!o.passwordError, note: esc(onPassword?.say ?? o.passwordError ?? ""),
  })}</div>
<p class="quiet" data-for="link">We email you a link and a code.<br>No password needed.</p>
${buttons}${o.noticeAt === "submit" ? wrong(o.notice) : ""}
${o.passkey ? `<div class="stack" id="passkey-pane" data-for="passkey"><p class="quiet">Your device asks for your passkey.</p>${passkeySaid}<button type="button" class="button main" data-retry hidden>Try again</button></div>` : ""}
</div>`, ` class="picker" data-way="${way}"${o.ask && o.email ? " data-came" : ""}${o.carried ? " data-carried" : ""}${o.from ? " data-from" : ""}`)}`;
  const help = up || look.solo ? "" : `<div class="help"><a class="button" href="/forgot">Forgot password?</a></div>`;
  return page(look, up ? "Sign up" : "Sign in", body, { wide: true, before: look.solo ? "" : tabs(up, o.query), after: help, inside: true, entry: true });
}

/** Pages that only carry a sign-in along. Each says what it is doing and is filled in by its script. */
const passing = (look: Look, name: string, data: Record<string, string>) =>
  page(look, "One moment", `<div ${name}${Object.entries(data).map(([k, v]) => ` data-${k}="${esc(v)}"`).join("")}>${title("One moment")}<p class="quiet" role="status">Signing you in…</p>
<noscript><p class="notice" role="alert">This page needs scripts.</p></noscript></div>`);
export const jump = (look: Look, home: string) => passing(look, "data-jump", { home });
export const join = (look: Look, o: { login: string; app: string; pass: string; next: string }) =>
  page(look, "One moment", `<div data-join ${Object.entries(o).map(([k, v]) => ` data-${k}="${esc(v)}"`).join("")}>${title("One moment")}
<p class="quiet" role="status">Signing you in…</p><a class="button main" href="${esc(o.next)}">Continue</a></div>`);
export const arrival = (look: Look, o: { login: string; app: string; form: string; next: string; same: string }) => passing(look, "data-arrive", o);
export const returning = (look: Look, form: string) => passing(look, `data-return="${esc(form)}"`, {});

export const signIn = (look: Look, o: Entry) => entry(look, false, o);
/** Sign-up offers no passkey: there is no account to hold one yet. It signs in, and is added in the account. */
export const signUp = (look: Look, o: Entry) =>
  o.signUp ? entry(look, true, { ...o, passkey: false })
    : page(look, "Sign up", `${title("New accounts are closed")}<a class="button main" href="/sign-in${esc(o.query)}">Sign in</a>`, { before: tabs(true, o.query) });

export const forgot = (look: Look, o: Form & { email?: string; error?: string; warnings?: Warning[] }) => {
  const warned = o.warnings?.[0];
  return page(look, "Forgot password", `${back("/sign-in", "sign in")}${title("Forgot your password?")}
<p>We’ll email you a link to choose a new one.</p><p class="quiet">You don’t need it to get in: <a href="/sign-in?way=link">an email link</a> works too.</p>
${form(o, "/forgot", `${warned ? hidden("warned", o.email ?? "") : ""}${emailField(o.email ?? "", { focus: true, invalid: !!o.error, note: warned ? emailNote(warned) : esc(o.error ?? "") })}
${warned
    ? `<button class="button main kept" name="accept" value="${esc(warned.id)}" data-kept="${esc(o.email ?? "")}"><span class="anyway">Continue anyway</span><span class="usual">Send the link</span></button>`
    : `<button class="button main">Send the link</button>`}`)}
<a class="button" href="/authenticator">Use my authenticator app</a>
<p class="foot"><a href="/sign-up">Sign up</a></p>`, { inside: true });
};

export type CheckMail = Form & {
  email: string;
  purpose: "sign-in" | "sign-up" | "reset" | "confirm" | "common" | "prove" | "new-address" | "tie";
  error?: string; told?: Note;
  /** Of a new address: the old one will get "Undo this change". */
  undo?: boolean; old?: string;
  /** Where "Back to account" leads from a fresh proof. */
  from?: string;
};

export function checkMail(look: Look, o: CheckMail) {
  const { purpose } = o, to = `<strong>${esc(o.email)}</strong>`;
  const from = purpose === "new-address" ? back("/account/profile", "account") : purpose === "confirm" || purpose === "prove" ? back((purpose === "prove" && o.from) || "/account", "account")
    : purpose === "sign-up" ? back("/sign-up", "sign up") : purpose === "reset" ? back("/forgot", "forgot password") : back("/sign-in", "sign in");
  const told = {
    common: `Many people use this password, so on a new device we also ask for a code. We sent it to ${to}, with a link. They work for 10 minutes.`,
    reset: `If there is an account for ${to}, we sent it a link and a code to choose a new password. They work for 30 minutes.`,
    "sign-in": `If there is an account for ${to}, we sent it a link and a code. They work for 10 minutes.`,
    tie: `${to} already has an account here. We sent it a link and a code: use either one to connect. They work for 10 minutes.`,
    "sign-up": `We sent a link and a code to ${to}.`,
    confirm: `We sent a link and a code to ${to}.`,
    prove: `We sent a link and a code to ${to}.`,
    "new-address": `We sent a link and a code to ${to}.${o.old ? ` Your address stays ${esc(o.old)} until you use one.` : ""}`,
  }[purpose];
  const signedOut = !["confirm", "prove", "new-address"].includes(purpose);
  return page(look, "Check your mail", `${from}${title("Check your mail")}
<p>${told}</p>
${purpose === "new-address" && o.old ? `<p class="quiet">${o.undo ? "The old address will get an “Undo this change” link, good for 7 days." : "The old address will only get a notice. There is no undo."}</p>` : ""}
<p class="quiet" data-waiting="${purpose === "confirm" ? "confirm" : purpose === "new-address" ? "address" : "step"}" data-minutes="${purpose === "confirm" ? 1440 : purpose === "reset" ? 30 : 10}" role="status">Waiting for your click, or type the code.</p>
${form(o, purpose === "confirm" ? "/account/confirm/code" : purpose === "new-address" ? "/account/email/code" : "/code", `${field({ name: "code", label: "Code", autocomplete: "one-time-code", focus: true, code: true, invalid: !!o.error, note: esc(o.error ?? "") })}
<button class="button main">${purpose === "new-address" ? "Change email" : purpose === "confirm" ? "Confirm email" : purpose === "sign-up" ? "Create account" : purpose === "reset" || purpose === "prove" ? "Continue" : "Sign in"}</button>`)}
${sendAgain(o, o.told)}
${purpose === "common" ? `<a class="button" href="/sign-in?way=link">Use another way</a>` : ""}`, { inside: signedOut });
}

const sendAgain = (f: Form, n?: Note) => {
  const here = n?.at === "resend" ? n : undefined;
  // It says "Sent" for a moment and is ready to send once more.
  return form(f, "/resend", `<button class="button"${here?.done ? ` data-done="${esc(here.done)}" data-usual="Send again"` : ""}>${esc(here?.done ?? "Send again")}</button>`)
    + (here?.bad ? wrong(here.say) : here?.say ? `<p class="quiet" role="status">${esc(here.say)}</p>` : "");
};

/** The second step of a sign-in: the app's six digits, or a mailed code instead (R-IN-2). */
export const secondStep = (look: Look, o: Form & { account: boolean; error?: string; from?: string }) =>
  page(look, "Second step", `${o.account ? back(o.from ?? "/account", "account") : back("/sign-in", "sign in")}${title("Code from your authenticator app")}
${form(o, "/second-step", `${field({ name: "code", label: "Six digits", autocomplete: "one-time-code", focus: true, code: true, invalid: !!o.error, note: esc(o.error ?? "") })}
<button class="button main">${o.account ? "Confirm" : "Sign in"}</button>`)}
${form(o, "/second-step", `<button class="button" name="mail" value="1">Email me a code instead</button>`)}`, { inside: !o.account });

/** The way back with the app alone (R-BACK-3): the address and one code. */
export const byApp = (look: Look, o: Form & { email?: string; error?: string; emailError?: string }) =>
  page(look, "Use your authenticator app", `${back("/forgot", "forgot password")}${title("Use your authenticator app")}
${form(o, "/authenticator", `${emailField(o.email ?? "", { focus: !o.email || !!o.emailError, invalid: !!o.emailError, note: esc(o.emailError ?? "") })}
${field({ name: "code", label: "Code from the app", autocomplete: "one-time-code", code: true, focus: !!o.email && !o.emailError, invalid: !!o.error, note: esc(o.error ?? "") })}
<button class="button main">Sign in</button>`)}`, { inside: true });

const apps = [
  ["Google Authenticator", "https://support.google.com/accounts/answer/1066447"],
  ["Ente Auth", "https://ente.io/auth"],
  ["Proton Authenticator", "https://proton.me/authenticator"],
  ["2FAS", "https://2fas.com"],
];

const appLinks = `<p class="quiet">No app yet? ${apps.map(([name, at]) => `<a href="${at}" rel="noreferrer" target="_blank">${name}</a>`).join(", ")}.</p>`;
/** The key's copy button and where to get an app: the same wherever an app is set up. */
export const keyHelp = (secret: string) => `<button type="button" class="button" data-copy="${esc(secret)}" hidden>Copy key</button>
${appLinks}`;

/** Setting the app up: a picture to scan, the same key as text, and one code that shows it works. */
export const setupApp = (look: Look, o: Form & { as: string; secret: string; uri: string; qr: string; error?: string }) =>
  page(look, "Set up an authenticator app", `${back("/account/ways", "account")}${title("Set up an authenticator app")}
<p>Scan this with your app.</p>
<img class="qr" alt="QR code for your authenticator app" width="220" height="220" src="data:image/svg+xml,${encodeURIComponent(o.qr)}">
<p>Can’t scan? Type or copy this key:</p>
<p class="key"><code>${esc(o.secret.match(/.{1,4}/g)!.join(" "))}</code></p>
${keyHelp(o.secret)}
<p class="quiet">Whoever can open this app can open this account.</p>
${form(o, "/account/authenticator", `${hidden("as", o.as)}${hidden("do", "confirm")}${hidden("secret", o.secret)}${hidden("uri", o.uri)}
${field({ name: "code", label: "Code from the app", autocomplete: "one-time-code", code: true, focus: true, invalid: !!o.error, note: esc(o.error ?? "") })}
<button class="button main">Turn on</button>`)}`);

export const noAccount = (look: Look, o: Form & { email: string; error?: string }) =>
  page(look, "No account yet", `${back("/sign-in", "sign in")}${title("No account yet")}
<p>There is no account with this address yet: <strong>${esc(o.email)}</strong></p>${alert(o.error)}
${form(o, "/create", `<button class="button main">Create account</button>`)}
<a class="button" href="/sign-in?way=link">Use another address</a>`);

export const whose = (look: Look, o: Form & { email: string }) =>
  page(look, "Is it yours?", `${back("/sign-in", "sign in")}${title("Is this account yours?")}
<p>An account with this address already exists, and nobody has confirmed it. If you made it, everything stays.</p>
<p><strong>${esc(o.email)}</strong></p>
${form(o, "/whose", `<button class="button main" name="mine" value="yes">It was me</button>`)}
<p class="quiet">If you didn’t make it, its password and other ways in are removed and the account is yours.</p>
${form(o, "/whose", `<button class="button" name="mine" value="no">It was someone else</button>`)}`);

export const earlierWay = (look: Look, o: Form & { email: string; error?: string; passkey?: boolean; providers?: string[] }) =>
  page(look, "It was me", `${back("/sign-in", "sign in")}${title("Type the password you set")}
${form(o, "/earlier", `<input type="email" autocomplete="username" value="${esc(o.email)}" hidden readonly>
${field({ name: "password", label: "Current password", bare: true, type: "password", autocomplete: "current-password", focus: true, maxlength: 512, invalid: !!o.error, note: esc(o.error ?? "") })}
<button class="button main">It was me</button>`)}
${o.passkey ? passkeyButton(o, "step", "Use a passkey") + passkeySaid : ""}${providerForm(o, "/earlier", o.providers)}
<p class="quiet">No longer have it? It goes, with any other way in. Your account stays.</p>
${form(o, "/whose", `<button class="button" name="mine" value="no">I don’t remember it</button>`)}`, { inside: true });

export const newPassword = (look: Look, o: Form & { email: string; reset: boolean; error?: string; warning?: Warning; password?: string }) =>
  page(look, "Choose a new password", `${back("/sign-in", "sign in")}${title("Choose a new password")}
<p>For <strong>${esc(o.email)}</strong>.${o.reset ? " You’ll be signed out everywhere else." : " The old ways to sign in are removed."}</p>
${form(o, "/new-password", `<input type="email" autocomplete="username" value="${esc(o.email)}" hidden readonly>
${field({ name: "password", label: "New password", type: "password", bare: true, autocomplete: "new-password", newPassword: true, focus: true, maxlength: 512, value: o.password, invalid: !!o.error, note: esc(o.warning?.say ?? o.error ?? "") })}
${o.warning
    ? `<button class="button main" name="choose" value="1">Choose another</button>${anyway(o.warning.id, o.reset ? "Save and sign in" : "Save password")}`
    : `<button class="button main">${o.reset ? "Save and sign in" : "Save password"}</button>`}
${o.reset ? "" : `<button class="button" name="skip" value="1" formnovalidate>Skip</button>`}`)}`, { inside: true });

/** The mailed link, before its script has handed the token in. Nothing changes by opening it. */
export const linkOpened = (look: Look, o: Form) =>
  page(look, "Your link", `<div data-link="${esc(o.token)}">${title("One moment")}<p class="quiet" role="status">Checking your link…</p>
<noscript><p class="notice" role="alert">This page needs scripts. Type the code from the mail where you started.</p></noscript></div>`);

/** What a link shows where it can't finish: the code to type in, or the sentence. Only the panel's inside. */
/** `home`: where the users sign in, when this page is not on their address. */
export const linkCode = (code: string, open?: { name: string; address: string }, home = "") =>
  `${back(`${home}/sign-in`, "sign in")}${title("Type this code where you started")}<p class="bigcode">${esc(code.slice(0, code.length >> 1))} ${esc(code.slice(code.length >> 1))}</p>
${open ? `<a class="button main" href="${esc(open.address)}">Open ${esc(open.name)}</a>` : ""}
<p>This link was not asked for in this browser, so it does not sign in here. If you did not ask for it, close this page.</p>`;

/** The app that asked is waiting: one press signs it in from here (R-MAIL-2). The page's script answers the press. */
export const linkTap = (tap: { from: string; system: string; minutes: number }, home = "") =>
  `${back(`${home}/sign-in`, "sign in")}${title("Did you just ask to sign in?")}<p><strong>${esc(tap.from)}</strong>, ${tap.minutes < 1 ? "just now" : tap.minutes === 1 ? "1 minute ago" : `${tap.minutes} minutes ago`}</p>
<button type="button" class="button main" data-tap>Sign in${tap.system ? ` on ${esc(tap.system)}` : ""}</button><p class="quiet">Not you? Close this page.</p>`;

/** A confirmation that a server sent, opened where its user is not signed in: `to` leads there; none where another account is. */
export const linkSignIn = (email: string, to: string | null) =>
  `${back("/sign-in", "sign in")}${title("Sign in to confirm your email")}<p><strong>${esc(email)}</strong></p>${to
    ? `<a class="button main" href="${esc(to)}">Sign in to confirm</a>`
    : `<p>Another account is signed in here. Sign out, then open the link in the mail again.</p><a class="button main" href="/account">Open your account</a>`}`;

export const linkTapped = (said: string, home = "") => `${back(`${home}/sign-in`, "sign in")}${title(said)}`;

export const linkSaid = (say: string, home = "") => `${title(say)}<a class="button main" href="${esc(home)}/sign-in">Sign in</a><a class="button" href="${esc(home)}/sign-up">Sign up</a>`;

export const linkDone = (look: Look, text: string) => page(look, text, `${title(text)}<a class="button main" href="/account">Open your account</a>`);

/** The same accounts as further ways to show it's you. */
const providerForm = (f: Form, action: string, providers: string[] | undefined) =>
  providers?.length ? form(f, action, `<div class="ways">${providers.map((p) => providerButton(p, "Continue with")).join("")}</div>`) : "";

/** A new account through a provider: an email as a second way in, which can be skipped (R-NEW-4). */
export const addEmail = (look: Look, o: Form & { email: string; error?: string; warning?: Warning }) =>
  page(look, "Add an email", `${back("/sign-in", "sign in")}${title("Add your email")}
<p>A second way in, if you lose the other one.</p>
${form(o, "/add-email", `${o.warning ? hidden("warned", o.email) : ""}${emailField(o.email, { focus: true, invalid: !!o.error, note: o.warning ? emailNote(o.warning) : esc(o.error ?? "") })}
${o.warning
    ? `<button class="button main kept" name="accept" value="${esc(o.warning.id)}" data-kept="${esc(o.email)}"><span class="anyway">Continue anyway</span><span class="usual">Add email</span></button>`
    : `<button class="button main">Add email</button>`}
<button class="button" name="skip" value="1" formnovalidate>Skip</button>`)}`, { inside: true });

/** On the way to the provider: a redirect after a form would need its address in the page's policy, this needs none. */
export const leaving = (look: Look, url: string, name: string) =>
  page(look, "One moment", `${title("One moment")}<a class="button main" href="${esc(url)}">Continue to ${titles[name] ?? name}</a>`, { head: `<meta http-equiv="refresh" content="0;url=${esc(url)}">` });

/** Back from a provider at the web app: its own script sends the code on, as a form of this page. */
export const providerBack = (look: Look, o: Form & { code: string }) =>
  page(look, "One moment", `${title("One moment")}${form(o, "/provider-return", `${hidden("code", o.code)}<button class="button main">Continue</button>`, " data-send")}`);

export const providerAnswer = (look: Look, o: { home: string; params: string }) =>
  page(look, "One moment", `<div data-provider data-home="${esc(o.home)}" data-params="${esc(o.params)}">${title("One moment")}<p class="quiet" role="status">Signing you in…</p>
<noscript><p class="notice" role="alert">This page needs scripts.</p></noscript></div>`);

// --- the account -------------------------------------------------------------

export type AccountView = {
  moves_at?: number;
  user: string; name?: string; email?: string; email_unconfirmed?: string; password: boolean; only_way?: string;
  authenticator: { on: boolean; second_step: boolean };
  passkeys: { id: string; label: string; added: number }[];
  providers: { provider: string; email?: string }[];
  devices: { session: string; label: string; app: string; used: number; current: boolean }[];
  activity: { at: number; text: string }[];
};

const when = (at: number) => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** The account's sections, each at /account/<id>. */
export const sections = { profile: "Profile", ways: "Ways to sign in", devices: "Devices", security: "Security" };
export type Section = keyof typeof sections;

export type AccountPage = Form & {
  /** The one that is open. None: the list of sections; a wide screen shows the first beside it. */
  section?: Section;
  a: AccountView; home: string; passkeys?: boolean; providers?: string[]; note?: Note; nameError?: string; passwordError?: string; warning?: Warning; password?: string;
  /** What stands in the email field when it is not the saved address, and what is wrong with it. */
  typed?: string; emailError?: string; emailWarning?: Warning;
  /** A new address that waits for its link or code. */
  wait?: { email: string; undo?: boolean; error?: string };
  /** An operator's account: the address of the operator pages. */
  operator?: string;
};

export function account(look: Look, o: AccountPage) {
  const { a } = o, as = hidden("as", a.user), email = a.email ?? a.email_unconfirmed ?? "", n = o.note;
  // The answer to the last press stands by what caused it. One whose place is gone heads the card.
  let placed = false;
  const said = (at: string) => {
    if (!n?.say || n.at !== at) return "";
    placed = true;
    return n.bad ? wrong(n.say) : status(n.say);
  };
  /** A button that saves: it rests as `word` while its field holds what is saved, and says it right after the save. */
  const save = (at: string, usual: string, word: string) =>
    `<button class="button save" data-word="${word}" data-usual="${usual}"${n?.at === at && n.done ? ` data-done="${word}"` : ""}>${n?.at === at && n.done ? word : usual}</button>`;
  /** A button that stays after its press: it says what happened, then its own words again. */
  const answered = (at: string, usual: string) =>
    n?.at === at && n.done ? { attrs: ` data-done="${esc(n.done)}" data-usual="${esc(usual)}"`, words: esc(n.done) } : { attrs: "", words: esc(usual) };
  const button = (at: string, usual: string, name = usual) => {
    const b = answered(at, usual);
    return `<button class="button"${b.attrs}${name === usual ? "" : ` aria-label="${esc(name)}"`}>${b.words}</button>${said(at)}`;
  };
  // Under the address it is about.
  const pending = () => (!a.email && a.email_unconfirmed
    ? `<div class="stack"><p class="notice">Confirm your email. Until you do, whoever owns that mailbox can take this account.</p>${form(o, "/account/confirm", `${as}<button class="button">Send the confirmation mail</button>`)}</div>`
    : "") + said("confirm");
  const waiting = () => !o.wait ? "" : `<div class="stack" role="group" aria-label="New address">
<p>We sent a link and a code to <strong>${esc(o.wait.email)}</strong>.${email ? ` Your address stays ${esc(email)} until you use one.` : ""}</p>
${email ? `<p class="quiet">${o.wait.undo ? "The old address will get an “Undo this change” link, good for 7 days." : "The old address will only get a notice. There is no undo."}</p>` : ""}
<p class="quiet" data-waiting="address" data-minutes="10" role="status">Waiting for your click, or type the code.</p>
${form(o, "/account/email/code", `${field({ name: "code", label: "Code", autocomplete: "one-time-code", focus: !!o.wait.error, code: true, invalid: !!o.wait.error, note: esc(o.wait.error ?? "") })}
<button class="button">Confirm new email</button>`)}
${sendAgain(o, n?.at === "resend" ? (placed = true, n) : undefined)}</div>`;
  const devices = a.devices.map((d) => `<li class="item"><span><strong>${esc(d.label)}</strong><br><span class="quiet">${d.current ? "This browser" : `Last used ${when(d.used)}`}</span></span>${d.current ? ""
    : form(o, "/account/devices/end", `${as}${hidden("session", d.session)}<button class="button" aria-label="Sign out ${esc(d.label)}">Sign out</button>`)}</li>`).join("");
  const keys = () => a.passkeys.map((k) => `<li class="item"><span><strong>${esc(k.label)}</strong><br><span class="quiet">Added ${when(k.added)}</span></span>${
    form(o, "/account/passkey", `${as}${hidden("id", k.id)}<button class="button" aria-label="Remove the passkey of ${esc(k.label)}">Remove</button>`)}${said(`passkey:${k.id}`)}</li>`).join("");
  const tied = () => a.providers.map((p) => `<li class="item"><span><strong>${titles[p.provider]}</strong>${p.email ? `<br><span class="quiet">${esc(p.email)}</span>` : ""}</span>${
    form(o, "/account/provider", `${as}${hidden("remove", p.provider)}<button class="button" aria-label="Remove ${titles[p.provider]}">Remove</button>`)}${said(`provider:${p.provider}`)}</li>`).join("");
  const connect = () => (o.providers ?? []).filter((p) => !a.providers.some((t) => t.provider === p))
    .map((p) => form(o, "/account/provider", `${as}${hidden("connect", p)}<button class="button">Connect ${titles[p]}</button>`) + said(`provider:${p}`)).join("");
  const bodies: Record<Section, () => string> = {
    profile: () => `<section class="stack" aria-label="Name">${form(o, "/account/name", `${as}${field({ name: "name", label: "Name", value: a.name ?? "", autocomplete: "name", focus: !!o.nameError, maxlength: 64, note: esc(o.nameError ?? ""), invalid: !!o.nameError, saved: a.name ?? "" })}${save("name", "Save name", "Name saved")}`)}</section>
<section class="stack" aria-label="Email">${form(o, "/account/email", `${as}${o.emailWarning ? hidden("warned", o.typed ?? "") : ""}${emailField(o.typed ?? email, { autocomplete: "email", saved: email, focus: !!o.emailError || !!o.emailWarning, invalid: !!o.emailError, note: o.emailWarning ? emailNote(o.emailWarning) : esc(o.emailError ?? "") })}${!a.email && a.email_unconfirmed ? '<p class="quiet">Not confirmed yet.</p>' : ""}
${o.emailWarning
    ? `<button class="button kept" name="accept" value="${esc(o.emailWarning.id)}" data-kept="${esc(o.typed ?? "")}"><span class="anyway">Continue anyway</span><span class="usual">Save email</span></button>`
    : save("email", "Save email", "Email saved")}`)}
${waiting()}${pending()}</section>`,
    ways: () => `<section class="stack" aria-label="Password">
${form(o, "/account/password", `${as}<input type="email" autocomplete="username" value="${esc(email)}" hidden readonly>
${field({ name: "password", label: a.password ? "New password" : "Password", bare: true, type: "password", autocomplete: "new-password", focus: !!o.passwordError || !!o.warning, newPassword: true, maxlength: 512, value: o.password, invalid: !!o.passwordError, note: esc(o.warning?.say ?? o.passwordError ?? ""), saved: n?.at === "password" && n.done ? "" : undefined })}
${o.warning
    ? `<button class="button main" name="choose" value="1">Choose another</button>${anyway(o.warning.id, a.password ? "Change password" : "Set password")}${look.also ? `<p class="quiet also" role="status">${esc(look.also)}</p>` : ""}`
    : save("password", a.password ? "Change password" : "Set password", "Password saved")}`)}</section>
${o.passkeys || a.passkeys.length ? `<section class="stack" aria-label="Passkeys"><h3 class="heading">Passkeys</h3>
${a.passkeys.length ? `<ul class="plain">${keys()}</ul>` : '<p class="quiet">Sign in with your fingerprint, face or screen lock.</p>'}${said("passkeys")}
${o.passkeys ? passkeyButton(o, "add", answered("passkey", "Add a passkey").words, "", a.user, "", answered("passkey", "Add a passkey").attrs) + passkeySaid : ""}</section>` : ""}
<section class="stack" aria-label="Authenticator app"><h3 class="heading">Authenticator app</h3>${said("app")}${a.authenticator.on
    ? `<p>${a.authenticator.second_step ? "On. A sign-in with your password also asks for its code." : "On. It gets you back in if you lose the other ways."}</p>
${form(o, "/account/authenticator", `${as}${hidden("do", "second-step")}${a.authenticator.second_step ? "" : hidden("on", "1")}${button("app:second-step", a.authenticator.second_step ? "Turn the second step off" : "Turn the second step on")}`)}
${form(o, "/account/authenticator", `${as}${hidden("do", "start")}<button class="button">Set the app up again</button>`)}${said("app:start")}
${form(o, "/account/authenticator", `${as}${hidden("do", "remove")}<button class="button">Remove the app</button>`)}${said("app:remove")}`
    : `<p class="quiet">A way back if you lose your mailbox or password.</p>
${form(o, "/account/authenticator", `${as}${hidden("do", "start")}<button class="button">Set up authenticator app</button>`)}${said("app:start")}`}</section>
${a.providers.length || o.providers?.some((p) => !a.providers.some((t) => t.provider === p)) ? `<section class="stack" aria-label="Connected accounts"><h3 class="heading">Connected accounts</h3>
${a.providers.length ? `<ul class="plain">${tied()}</ul>` : ""}${said("providers")}${connect()}</section>` : ""}`,
    devices: () => `<section class="stack" aria-label="Devices"><h3 class="heading">Where you’re signed in</h3><ul class="plain">${devices}</ul>${said("devices")}</section>
<div class="stack">
${form(o, "/sign-out", `${as}<button class="button">Sign out</button>`)}
<div class="stack apart">
${form(o, "/sign-out", `${as}<input type="hidden" name="everywhere" value="1"><button class="button">Sign out on all devices</button>`)}
${form(o, "/sign-out", `${as}<input type="hidden" name="then" value="sign-in"><button class="button">Use another account</button>`)}
</div></div>`,
    security: () => `<section class="stack" aria-label="Recent activity"><h3 class="heading">Recent activity</h3>
<ul class="plain">${a.activity.slice(0, 20).map((e) => `<li>${esc(e.text)}<br><span class="quiet">${when(e.at)}</span></li>`).join("")}</ul></section>
<section class="stack" aria-label="Safety">
<a class="button" href="/account/close">Close account</a>${said("close")}</section>`,
  };
  // An answer is never on a card that is out of sight: on a phone it opens the section.
  const section = o.section ?? (n?.say || n?.done ? "profile" : undefined), open = section ?? "profile";
  const menu = Object.entries(sections).map(([id, name]) => `<a class="button${id === open ? " selected" : ""}" href="/account/${id}"${id === open ? ' aria-current="page"' : ""}>${name}</a>`).join("");
  const inside = bodies[open]();
  // A waiting move heads the card, its button and what came of the press with it.
  const moving = (a.moves_at ? `<div class="stack">${alert(`This account moves to another address on ${day(a.moves_at)}. Not you?`)}${form(o, "/account/move/stop", `${as}<button class="button main">Stop the move</button>`)}</div>` : "") + said("move");
  const loose = !placed && n?.say ? (n.bad ? wrong(n.say) : status(n.say)) : "";
  // What goes with a warning stands beside its choice, not at the end of the card.
  return page(look, section ? sections[section] : "Your account", `<div hidden data-account="${esc(a.user)}"></div>
<div class="account${section ? " opened" : ""}">
<header class="stack">${section ? back("/account", "account") : ""}${o.home === "/account" ? "" : `<div class="away">${back(o.home, look.company)}</div>`}${title("Your account")}${status(a.only_way)}</header>
<nav class="sections" aria-label="Account">${menu}${o.operator ? `<a class="button" href="${esc(o.operator)}">Operator pages</a>` : ""}</nav>
<div class="card"><h2 class="heading">${sections[open]}</h2>
${loose}${moving}
${inside}
${look.also && !o.warning ? `<p class="quiet also" role="status">${esc(look.also)}</p>` : ""}</div>
</div>`, { wide: true, bare: true });
}

/** A fresh proof, before a change to the account (R-ACC-1). */
export const prove = (look: Look, o: Form & { email: string; password: boolean; passkey?: boolean; providers?: string[]; error?: string; from?: string }) =>
  page(look, "Confirm it’s you", `${back(o.from ?? "/account", "account")}${title("Confirm it’s you")}
<p><strong>${esc(o.email)}</strong></p>
${o.password ? form(o, "/prove", `<input type="email" autocomplete="username" value="${esc(o.email)}" hidden readonly>
${field({ name: "password", label: "Current password", bare: true, type: "password", autocomplete: "current-password", focus: true, maxlength: 512, invalid: !!o.error, note: esc(o.error ?? "") })}
<button class="button main">Confirm</button>`) : ""}
${o.email ? form(o, "/prove", `<button class="button" name="mail" value="1">Email me a code</button>`) : ""}
${o.passkey ? passkeyButton(o, "step", "Use a passkey") + passkeySaid : ""}${providerForm(o, "/prove", o.providers)}`);

export const stillIn = (look: Look, why: string) =>
  page(look, "Still signed in", `${back("/account/devices", "account")}${title("That device is still signed in.")}<p>${esc(why)}</p>`);

/** One network asked too often (R-LIM-11). */
/** A form this browser may no longer send: nothing was done with it. */
export const refused = (look: Look, from: { href: string; where: string }) =>
  page(look, "Open the page again", `${back(from.href, from.where)}${title("This page was open too long")}<p>Nothing was changed. Open it again and repeat what you did.</p>`);
export const busy = (look: Look) =>
  page(look, "Please wait", `${title(sentences.too_many)}<a class="button main" href="" data-again>Try again</a>`);

/** A page of ours failed. What went wrong is the operators' to read, not the visitor's (R-LOG-2). */
export const broke = (look: Look) =>
  page(look, "Something went wrong", `${title(sentences.invalid)}<a class="button main" href="">Try again</a>`);

/** `from`: where its way back leads; none on the sign-in and sign-up forms' own address. */
export const unavailable = (look: Look, from?: { href: string; where: string }) =>
  page(look, "Please wait", `${from ? back(from.href, from.where) : ""}${title("We can't check your sign-in right now. Nothing is lost.")}<a class="button main" href="">Try again</a>`);

export const closeAccount = (look: Look, o: Form & { as: string }) =>
  page(look, "Close account", `${back("/account/security", "account")}${title("Close your account?")}
<p>You’re signed out everywhere at once and apps stop working with this account.</p>
<p class="lines">It is deleted after 7 days.\nSign in before then to keep it.</p>
${form(o, "/account/close", `${hidden("as", o.as)}<button class="button">Close my account</button>`)}
<a class="button main" href="/account/security">Keep my account</a>`);

export const closed = (look: Look, day: string, also?: string) =>
  page(look, "Account closed", `${title("Your account is closed")}<p>It will be deleted on <strong>${esc(day)}</strong>.<br>Sign in before then to keep it.</p>${status(also)}
<a class="button main" href="/sign-in">Sign in</a><a class="button" href="/sign-up">Sign up</a>`);

export const keepAccount = (look: Look, o: Form & { email: string }) =>
  page(look, "Keep your account?", `${back("/sign-in", "sign in")}${title("Keep your account?")}
<p>${o.email ? `<strong>${esc(o.email)}</strong>` : "This account"} is closed and will be deleted.</p>
${form(o, "/keep", `<button class="button main" name="keep" value="yes">Keep my account</button>`)}
${form(o, "/keep", `<button class="button">Leave it closed</button>`)}`);

/** The page "Undo this change" opens. Its script puts the link's token into the form; nothing happens until the press. */
export const undoChange = (look: Look, o: { home: string }) =>
  page(look, "Undo this change", `<a class="button back" href="${esc(o.home)}/sign-in"><span aria-hidden="true">‹</span> Back to sign in</a>${title("Undo this change?")}
<p>Your old email address comes back.</p>
<p>Everything signed in is signed out, and a password or way to sign in added around the change is removed.</p>
<form method="post" action="/undo"><input type="hidden" name="token" data-hash><button class="button main">Undo this change</button></form>
<noscript><p class="notice" role="alert">This page needs scripts.</p></noscript>`);

export const undone = (look: Look, o: { home: string; error?: string }) =>
  page(look, o.error ? "Link not valid" : "Change undone", `${title(o.error ?? "Change undone")}${o.error ? "" : "<p>Your old address is back. Sign in with a code sent to it.</p>"}
<a class="button main" href="${esc(o.home)}/sign-in?way=link">Sign in</a><a class="button" href="${esc(o.home)}/sign-up">Sign up</a>`);
