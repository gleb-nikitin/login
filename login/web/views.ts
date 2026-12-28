// The screens of the web kit, as HTML. They show what an answer asks for and know no rules.
import type { Warning } from "../hints";
import { alert, back, emailField, esc, field, hidden, page, status, title, type Look } from "./html";

/** What a form carries along: the hidden fields every post needs. */
export type Form = { token: string };
const form = (f: Form, action: string, inner: string, attrs = "") =>
  `<form method="post" action="${action}"${attrs}>${hidden("form", f.token)}${inner}</form>`;

const svg = (d: string) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const icons: Record<string, string> = {
  password: svg('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  link: svg('<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M4 8l8 6 8-6"/>'),
  passkey: svg('<circle cx="9" cy="8" r="4"/><path d="M3 20a6 6 0 0 1 9-5.2"/><circle cx="17" cy="14" r="2.5"/><path d="M17 16.5V21l1.5-1.5"/>'),
};

/** A button its script shows where the browser has passkeys, with room for what went wrong. `kind`: a new sign-in or a step of one. */
const passkeyButton = (f: Form, kind: "new" | "step" | "add", inner: string, cls = "", as = "") =>
  `<button type="button" class="button${cls}" data-passkey="${kind}" data-form="${esc(f.token)}" data-said="passkey-said"${as ? ` data-as="${esc(as)}"` : ""} hidden>${inner}</button>`;
const passkeySaid = '<p class="message" id="passkey-said" role="alert"></p>';
const names: Record<string, string> = { password: "Password", link: "Email link" };

export type Entry = Form & {
  /** The query both sides keep, so a link's tags and `next` survive the switch. */
  query: string;
  /** Where the sign-up came from, sent back with the form. */
  source: Record<string, string>;
  email?: string; password?: string; way?: string;
  emailError?: string; passwordError?: string;
  warnings?: Warning[];
  notice?: string;
  signUp: boolean;
  /** This app can show a passkey sheet. */
  passkey?: boolean;
  /** The page may sign itself in, if the browser already is at the login. */
  ask?: boolean;
};

const tabs = (up: boolean, query: string) => {
  const item = (on: boolean, href: string, label: string) =>
    `<a class="button${on ? " selected" : ""}" href="${href}${esc(query)}"${on ? ' aria-current="page"' : ""}>${label}</a>`;
  return `<nav class="switch" aria-label="Sign in or sign up">${item(!up, "/sign-in", "Sign in")}${item(up, "/sign-up", "Sign up")}</nav>`;
};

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
  const buttons = onPassword
    ? `<button class="button main" name="choose" value="1">Choose another</button><button class="button" name="accept" value="${esc(ids)}">Continue anyway</button>`
    : onEmail
      ? `<button class="button main kept" name="accept" value="${esc(ids)}" data-kept="${esc(o.email ?? "")}"><span class="anyway">Continue anyway</span><span class="usual">${usual}</span></button>`
      : `<button class="button main">${usual}</button>`;
  const source = Object.entries(o.source).map(([k, v]) => hidden(k, v)).join("");
  const body = `<h1 class="unseen">${up ? "Sign up" : "Sign in"}</h1>${o.ask ? "<span data-ask hidden></span>" : ""}
${status(o.notice)}
${form(o, up ? "/sign-up" : "/sign-in", `${source}${onEmail ? hidden("warned", o.email ?? "") : ""}
<fieldset aria-label="Ways"><div class="ways">${ways}${o.passkey ? passkeyButton(o, "new", `${icons.passkey}<span><small>${verb}</small> Passkey</span>`, " way apart") + passkeySaid : ""}</div></fieldset>
<div class="chosen">
<div data-for="password link">${emailField(o.email ?? "", {
    focus: !o.email || !!onEmail, invalid: !!o.emailError,
    note: onEmail ? emailNote(onEmail) : esc(o.emailError ?? ""),
  })}</div>
<div data-for="password">${field({
    name: "password", label: "Password", type: "password", value: o.password, maxlength: 512,
    autocomplete: up ? "new-password" : "current-password", newPassword: up, focus: !!o.email && !onEmail,
    invalid: !!o.passwordError, note: esc(onPassword?.say ?? o.passwordError ?? ""),
  })}</div>
<p class="quiet" data-for="link">We email you a link and a code.<br>No password needed.</p>
${buttons}
</div>`, ' class="picker"')}`;
  const help = up ? "" : `<div class="help"><a class="button" href="/forgot">Forgot password?</a></div>`;
  return page(look, up ? "Sign up" : "Sign in", body, { wide: true, before: tabs(up, o.query), after: help });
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
export const signUp = (look: Look, o: Entry) =>
  o.signUp ? entry(look, true, o)
    : page(look, "Sign up", `${title("New accounts are closed")}<a class="button main" href="/sign-in${esc(o.query)}">Sign in</a>`, { before: tabs(true, o.query) });

export const forgot = (look: Look, o: Form & { email?: string; error?: string; warnings?: Warning[] }) => {
  const warned = o.warnings?.[0];
  return page(look, "Forgot password", `${back("/sign-in", "sign in")}${title("Forgot your password?")}
<p>We’ll email you a link to choose a new one.</p><p class="quiet">You don’t need it to get in: <a href="/sign-in?way=link">an email link</a> works too.</p>
${form(o, "/forgot", `${warned ? hidden("warned", o.email ?? "") : ""}${emailField(o.email ?? "", { focus: true, invalid: !!o.error, note: warned ? emailNote(warned) : esc(o.error ?? "") })}
<button class="button main"${warned ? ` name="accept" value="${esc(warned.id)}"` : ""}>${warned ? "Continue anyway" : "Send the link"}</button>`)}
<a class="button" href="/authenticator">Use my authenticator app</a>
<p class="foot"><a href="/sign-up">Sign up</a></p>`);
};

export type CheckMail = Form & {
  email: string;
  purpose: "sign-in" | "sign-up" | "reset" | "confirm" | "common" | "prove";
  error?: string; said?: string;
};

export function checkMail(look: Look, o: CheckMail) {
  const { purpose } = o, to = `<strong>${esc(o.email)}</strong>`;
  const from = purpose === "confirm" || purpose === "prove" ? back("/account", "account")
    : purpose === "sign-up" ? back("/sign-up", "sign up") : purpose === "reset" ? back("/forgot", "forgot password") : back("/sign-in", "sign in");
  const told = {
    common: `Many people use this password, so on a new device we also ask for a code. We sent it to ${to}, with a link. They work for 10 minutes.`,
    reset: `If there is an account for ${to}, we sent it a link and a code to choose a new password. They work for 30 minutes.`,
    "sign-in": `If there is an account for ${to}, we sent it a link and a code. They work for 10 minutes.`,
    "sign-up": `We sent a link and a code to ${to}.`,
    confirm: `We sent a link and a code to ${to}.`,
    prove: `We sent a link and a code to ${to}.`,
  }[purpose];
  return page(look, "Check your mail", `${from}${title("Check your mail")}
<p>${told}</p>
${status(o.said)}
<p class="quiet" data-waiting="${purpose === "confirm" ? "confirm" : "step"}" role="status">Waiting for your click, or type the code.</p>
${form(o, purpose === "confirm" ? "/account/confirm/code" : "/code", `${field({ name: "code", label: "Code", autocomplete: "one-time-code", focus: true, code: true, invalid: !!o.error, note: esc(o.error ?? "") })}
<button class="button main">${purpose === "confirm" ? "Confirm email" : purpose === "sign-up" ? "Create account" : purpose === "reset" || purpose === "prove" ? "Continue" : "Sign in"}</button>`)}
${form(o, "/resend", `<button class="button">Send again</button>`)}
${purpose === "common" ? `<a class="button" href="/sign-in?way=link">Use another way</a>` : ""}`);
}

/** The second step of a sign-in: the app's six digits, or a mailed code instead (R-IN-2). */
export const secondStep = (look: Look, o: Form & { account: boolean; error?: string }) =>
  page(look, "Second step", `${o.account ? back("/account", "account") : back("/sign-in", "sign in")}${title("Code from your authenticator app")}
${form(o, "/second-step", `${field({ name: "code", label: "Six digits", autocomplete: "one-time-code", focus: true, code: true, invalid: !!o.error, note: esc(o.error ?? "") })}
<button class="button main">${o.account ? "Confirm" : "Sign in"}</button>`)}
${form(o, "/second-step", `<button class="button" name="mail" value="1">Email me a code instead</button>`)}`);

/** The way back with the app alone (R-BACK-3): the address and one code. */
export const byApp = (look: Look, o: Form & { email?: string; error?: string; emailError?: string }) =>
  page(look, "Use your authenticator app", `${back("/forgot", "forgot password")}${title("Use your authenticator app")}
${form(o, "/authenticator", `${emailField(o.email ?? "", { focus: !o.email, invalid: !!o.emailError, note: esc(o.emailError ?? "") })}
${field({ name: "code", label: "Code from the app", autocomplete: "one-time-code", code: true, focus: !!o.email, invalid: !!o.error, note: esc(o.error ?? "") })}
<button class="button main">Sign in</button>`)}`);

const apps = [
  ["Google Authenticator", "https://support.google.com/accounts/answer/1066447"],
  ["Ente Auth", "https://ente.io/auth"],
  ["Proton Authenticator", "https://proton.me/authenticator"],
  ["2FAS", "https://2fas.com"],
];

/** Setting the app up: a picture to scan, the same key as text, and one code that shows it works. */
export const setupApp = (look: Look, o: Form & { as: string; secret: string; uri: string; qr: string; error?: string }) =>
  page(look, "Set up an authenticator app", `${back("/account", "account")}${title("Set up an authenticator app")}
<p>Scan this with your app.</p>
<img class="qr" alt="QR code for your authenticator app" width="220" height="220" src="data:image/svg+xml,${encodeURIComponent(o.qr)}">
<p>Can’t scan? Type or copy this key:</p>
<p class="key"><code>${esc(o.secret.match(/.{1,4}/g)!.join(" "))}</code></p>
<button type="button" class="button" data-copy="${esc(o.secret)}" hidden>Copy key</button>
<p class="quiet">No app yet? ${apps.map(([name, at]) => `<a href="${at}" rel="noreferrer" target="_blank">${name}</a>`).join(", ")}.</p>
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
  page(look, "This address has an account", `${back("/sign-in", "sign in")}${title("This address already has an account")}
<p>An account with this address already exists, and nobody has confirmed it. If you made it, everything stays.</p>
<p><strong>${esc(o.email)}</strong></p>
${form(o, "/whose", `<button class="button main" name="mine" value="yes">It was me</button>`)}
<p class="quiet">If you didn’t make it, its password and other ways in are removed and the account is yours.</p>
${form(o, "/whose", `<button class="button" name="mine" value="no">It was someone else</button>`)}`);

export const earlierWay = (look: Look, o: Form & { email: string; error?: string; passkey?: boolean }) =>
  page(look, "It was me", `${back("/sign-in", "sign in")}${title("Type the password you set")}
${form(o, "/earlier", `<input type="email" autocomplete="username" value="${esc(o.email)}" hidden readonly>
${field({ name: "password", label: "Password", type: "password", autocomplete: "current-password", focus: true, maxlength: 512, invalid: !!o.error, note: esc(o.error ?? "") })}
<button class="button main">It was me</button>`)}
${o.passkey ? passkeyButton(o, "step", "Use a passkey") + passkeySaid : ""}`);

export const newPassword = (look: Look, o: Form & { email: string; reset: boolean; error?: string; warning?: Warning; password?: string }) =>
  page(look, "Choose a new password", `${back("/sign-in", "sign in")}${title("Choose a new password")}
<p>For <strong>${esc(o.email)}</strong>.${o.reset ? " You’ll be signed out everywhere else." : " The old ways to sign in are removed."}</p>
${form(o, "/new-password", `<input type="email" autocomplete="username" value="${esc(o.email)}" hidden readonly>
${field({ name: "password", label: "New password", type: "password", autocomplete: "new-password", newPassword: true, focus: true, maxlength: 512, value: o.password, invalid: !!o.error, note: esc(o.warning?.say ?? o.error ?? "") })}
${o.warning
    ? `<button class="button main" name="choose" value="1">Choose another</button><button class="button" name="accept" value="${esc(o.warning.id)}">Continue anyway</button>`
    : `<button class="button main">${o.reset ? "Save and sign in" : "Save password"}</button>`}
${o.reset ? "" : `<button class="button" name="skip" value="1" formnovalidate>Skip</button>`}`)}`);

/** The mailed link, before its script has handed the token in. Nothing changes by opening it. */
export const linkOpened = (look: Look, o: Form) =>
  page(look, "Your link", `<div data-link="${esc(o.token)}">${title("One moment")}<p class="quiet" role="status">Checking your link…</p>
<noscript><p class="notice" role="alert">This page needs scripts. Type the code from the mail where you started.</p></noscript></div>`);

/** What a link shows where it can't finish: the code to type in, or the sentence. Only the panel's inside. */
export const linkCode = (code: string, open?: { name: string; address: string }) =>
  `${title("Type this code where you started")}<p class="bigcode">${esc(code.slice(0, code.length >> 1))} ${esc(code.slice(code.length >> 1))}</p>
${open ? `<a class="button main" href="${esc(open.address)}">Open ${esc(open.name)}</a>` : ""}
<p>This link was not asked for in this browser, so it does not sign in here. If you did not ask for it, close this page.</p>`;

export const linkSaid = (say: string) => `${title(say)}<a class="button main" href="/sign-in">Sign in</a><a class="button" href="/sign-up">Sign up</a>`;

export const linkDone = (look: Look, text: string) => page(look, text, `${title(text)}<a class="button main" href="/account">Open your account</a>`);

// --- the account -------------------------------------------------------------

export type AccountView = {
  user: string; name?: string; email?: string; email_unconfirmed?: string; password: boolean; only_way?: string;
  authenticator: { on: boolean; second_step: boolean };
  passkeys: { id: string; label: string; added: number }[];
  devices: { session: string; label: string; app: string; used: number; current: boolean }[];
  activity: { at: number; text: string }[];
};

const when = (at: number) => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;

export type AccountPage = Form & {
  a: AccountView; home: string; passkeys?: boolean; notice?: string; nameError?: string; passwordError?: string; warning?: Warning; password?: string;
};

export function account(look: Look, o: AccountPage) {
  const { a } = o, as = hidden("as", a.user), email = a.email ?? a.email_unconfirmed ?? "";
  const address = a.email
    ? `<p><strong>${esc(a.email)}</strong></p>`
    : a.email_unconfirmed
      ? `<p><strong>${esc(a.email_unconfirmed)}</strong> <span class="quiet">not confirmed yet</span></p>
<p>Confirm your email. Until you do, whoever owns that mailbox can take this account.</p>${form(o, "/account/confirm", `${as}<button class="button">Send the confirmation mail</button>`)}`
      : `<p class="quiet">No email address.</p>`;
  const devices = a.devices.map((d) => `<li class="item"><span><strong>${esc(d.label)}</strong><br><span class="quiet">${d.current ? "This browser" : `Last used ${when(d.used)}`}</span></span>${d.current ? ""
    : form(o, "/account/devices/end", `${as}${hidden("session", d.session)}<button class="button" aria-label="Sign out ${esc(d.label)}">Sign out</button>`)}</li>`).join("");
  const keys = a.passkeys.map((k) => `<li class="item"><span><strong>${esc(k.label)}</strong><br><span class="quiet">Added ${when(k.added)}</span></span>${
    form(o, "/account/passkey", `${as}${hidden("id", k.id)}<button class="button" aria-label="Remove the passkey of ${esc(k.label)}">Remove</button>`)}</li>`).join("");
  // What goes with a warning stands beside its choice, not at the end of the card.
  return page({ ...look, also: o.warning ? undefined : look.also }, "Your account", `<div hidden data-account="${esc(a.user)}"></div>${o.home === "/account" ? "" : back(o.home, look.company)}${title("Your account")}${status(o.notice)}${status(a.only_way)}
<section class="stack" aria-label="Name">${form(o, "/account/name", `${as}${field({ name: "name", label: "Name", value: a.name ?? "", autocomplete: "name", maxlength: 64, note: esc(o.nameError ?? ""), invalid: !!o.nameError })}<button class="button">Save name</button>`)}</section>
<section class="stack" aria-label="Email"><h2 class="heading">Email</h2>${address}</section>
<section class="stack" aria-label="Password"><h2 class="heading">Password</h2>
${form(o, "/account/password", `${as}<input type="email" autocomplete="username" value="${esc(email)}" hidden readonly>
${field({ name: "password", label: a.password ? "New password" : "Password", type: "password", autocomplete: "new-password", newPassword: true, maxlength: 512, value: o.password, invalid: !!o.passwordError, note: esc(o.warning?.say ?? o.passwordError ?? "") })}
${o.warning
    ? `<button class="button main" name="choose" value="1">Choose another</button><button class="button" name="accept" value="${esc(o.warning.id)}">Continue anyway</button>${look.also ? `<p class="quiet also" role="status">${esc(look.also)}</p>` : ""}`
    : `<button class="button">${a.password ? "Change password" : "Set password"}</button>`}`)}</section>
${o.passkeys || keys ? `<section class="stack" aria-label="Passkeys"><h2 class="heading">Passkeys</h2>
${keys ? `<ul class="plain">${keys}</ul>` : '<p class="quiet">Sign in with your fingerprint, face or screen lock.</p>'}
${o.passkeys ? passkeyButton(o, "add", "Add a passkey", "", a.user) + passkeySaid : ""}</section>` : ""}
<section class="stack" aria-label="Authenticator app"><h2 class="heading">Authenticator app</h2>${a.authenticator.on
    ? `<p>${a.authenticator.second_step ? "On. A sign-in with your password also asks for its code." : "On. It gets you back in if you lose the other ways."}</p>
${form(o, "/account/authenticator", `${as}${hidden("do", "second-step")}${a.authenticator.second_step ? "" : hidden("on", "1")}<button class="button">${a.authenticator.second_step ? "Turn the second step off" : "Turn the second step on"}</button>`)}
${form(o, "/account/authenticator", `${as}${hidden("do", "start")}<button class="button">Set the app up again</button>`)}
${form(o, "/account/authenticator", `${as}${hidden("do", "remove")}<button class="button">Remove the app</button>`)}`
    : `<p class="quiet">A way back if you lose your mailbox or password.</p>
${form(o, "/account/authenticator", `${as}${hidden("do", "start")}<button class="button">Set up authenticator app</button>`)}`}</section>
<section class="stack" aria-label="Devices"><h2 class="heading">Where you’re signed in</h2><ul class="plain">${devices}</ul></section>
<section class="stack" aria-label="Recent activity"><h2 class="heading">Recent activity</h2>
<ul class="plain">${a.activity.slice(0, 20).map((e) => `<li>${esc(e.text)}<br><span class="quiet">${when(e.at)}</span></li>`).join("")}</ul></section>
<div class="stack">
${form(o, "/sign-out", `${as}<input type="hidden" name="then" value="sign-in"><button class="button">Use another account</button>`)}
${form(o, "/sign-out", `${as}<button class="button">Sign out</button>`)}
${form(o, "/sign-out", `${as}<input type="hidden" name="everywhere" value="1"><button class="button">Sign out on all devices</button>`)}
</div>`);
}

/** A fresh proof, before a change to the account (R-ACC-1). */
export const prove = (look: Look, o: Form & { email: string; password: boolean; passkey?: boolean; error?: string }) =>
  page(look, "Confirm it’s you", `${back("/account", "account")}${title("Confirm it’s you")}
<p><strong>${esc(o.email)}</strong></p>
${o.password ? form(o, "/prove", `<input type="email" autocomplete="username" value="${esc(o.email)}" hidden readonly>
${field({ name: "password", label: "Password", type: "password", autocomplete: "current-password", focus: true, maxlength: 512, invalid: !!o.error, note: esc(o.error ?? "") })}
<button class="button main">Confirm</button>`) : ""}
${form(o, "/prove", `<button class="button" name="mail" value="1">Email me a code</button>`)}
${o.passkey ? passkeyButton(o, "step", "Use a passkey") + passkeySaid : ""}`);

export const stillIn = (look: Look, why: string) =>
  page(look, "Still signed in", `${back("/account", "account")}${title("That device is still signed in.")}<p>${esc(why)}</p>`);

export const unavailable = (look: Look) =>
  page(look, "Please wait", `${title("We can't check your sign-in right now. Nothing is lost.")}<a class="button main" href="">Try again</a>`);
