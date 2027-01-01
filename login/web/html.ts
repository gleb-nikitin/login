// The pieces every page is made of: the frame around it, a field with room under it, buttons back, escaping.

import { renderSVG } from "uqr";

/** The QR picture, drawn here: the key goes to no other service. */
export const qrOf = (uri: string): string => renderSVG(uri, { border: 2 });

/** A date as people read it, of a moment in UTC. */
export const day = (at: number) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export type Look = {
  /** The name people see in the tab's title. */
  company: string;
  /** A CSS file of the project's own, served after ours. */
  stylesheet?: string;
  /** The same list beside the form in one line per button, if the project sets it. */
  oneLine?: boolean;
  /** What else can be done, under the answer of this one page. */
  also?: string;
  /** The sign-in form of the operator pages alone: no sign-up and nothing beside them. */
  solo?: boolean;
};

export const ASSETS = "/login-assets/";

export function page(look: Look, title: string, body: string, opts: {
  wide?: boolean; before?: string; after?: string; head?: string;
  /** A signed-out step: on a phone a field's label stands inside it. */
  inside?: boolean;
  /** The sign-in and sign-up forms: on a phone the chosen way stands above the list of ways. */
  entry?: boolean;
  /** The body lays out its own cards. */
  bare?: boolean;
} = {}) {
  return `<!doctype html>
<html lang="en"${look.oneLine ? ' data-ways="one-line"' : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${esc(look.company)}</title>${opts.head ?? ""}
<link rel="stylesheet" href="${ASSETS}login.css">
<link rel="icon" href="data:,">
<script type="module" src="${ASSETS}enhance.js"></script>
<script type="module" src="${ASSETS}sso.js"></script>
<script type="module" src="${ASSETS}passkey.js"></script>
</head>
<body>
<main class="wrap ${opts.wide ? "wide" : "narrow"}${opts.inside ? " inside" : ""}${opts.entry ? " entry" : ""}">
${opts.before ?? ""}
${opts.bare ? body : `<div class="card">
${body}
${look.also ? `<p class="quiet also" role="status">${esc(look.also)}</p>` : ""}
</div>`}
${opts.after ?? ""}
</main>
</body>
</html>`;
}

/** Every page past the sign-in and sign-up forms has one, and it says where it goes. */
export const back = (href: string, where: string) => `<a class="button back" href="${esc(href)}"><span aria-hidden="true">‹</span> Back to ${esc(where)}</a>`;

export const status = (text?: string) => (text ? `<p class="notice" role="status">${esc(text)}</p>` : "");
export const alert = (text?: string) => (text ? `<p class="notice" role="alert">${esc(text)}</p>` : "");
export const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`;
/**
 * Enter in a field presses a form's first submit button. Where that would not be the main one (a provider's, a fix for a typo),
 * a copy of the main one, out of sight and out of the tab order, goes first.
 */
export function entered(inner: string): string {
  const submits = [...inner.matchAll(/<button(?![^>]*type="button")([^>]*)>/g)].map((m) => m[1]!);
  const main = submits.find((a) => /class="[^"]*\bmain\b/.test(a)) ?? submits.find((a) => !a.includes("formnovalidate"));
  if (main === undefined || main === submits[0]) return inner;
  const carried = main.match(/ (name|value)="[^"]*"/g)?.join("") ?? "";
  return `<button class="unseen" tabindex="-1" aria-hidden="true"${carried}></button>${inner}`;
}
export const title = (text: string) => `<h1 class="heading">${esc(text)}</h1>`;

type FieldOptions = {
  name: string; label: string; type?: "password"; value?: string; autocomplete?: string; focus?: boolean; email?: boolean; code?: boolean;
  newPassword?: boolean; required?: boolean; maxlength?: number;
  /** What is saved: its form's `.save` button rests while the field holds it. */
  saved?: string;
  /** Its words stand inside it, on every width: no label above. A screen reader still hears them. */
  bare?: boolean;
  /** What is wrong with it, or worth a second look. Already HTML. */
  note?: string; invalid?: boolean;
};

/** Every field keeps one line of room under it, so a warning moves nothing. */
export function field(o: FieldOptions) {
  const extra = o.email ? ' inputmode="email" autocapitalize="none" spellcheck="false" data-email' : o.code ? ' inputmode="numeric"' : "";
  return `<div class="fieldbox${o.bare ? " bare" : ""}"><label for="${o.name}">${esc(o.label)}</label>
<input class="input${o.code ? " code" : ""}" id="${o.name}" name="${o.name}" type="${o.type ?? "text"}" value="${esc(o.value ?? "")}" placeholder="${esc(o.label)}" autocomplete="${o.autocomplete ?? "off"}"${o.required ? " required" : ""}${o.focus ? " autofocus" : ""}${o.maxlength ? ` maxlength="${o.maxlength}"` : ""}${o.invalid ? ' aria-invalid="true"' : ""}${o.newPassword ? " data-hint" : ""}${o.saved !== undefined ? ` data-saved="${esc(o.saved)}"` : ""} aria-describedby="${o.name}-note"${extra}>
<div class="message" id="${o.name}-note" aria-live="polite">${o.note ?? ""}</div></div>`;
}

export const emailField = (value: string, o: Partial<FieldOptions> = {}) =>
  field({ name: "email", label: "Email", value, autocomplete: "username", email: true, ...o });
