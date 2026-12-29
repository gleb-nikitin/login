// The operator pages: find a user, what happened to their account, new account, status and statistics. They show what
// operator.ts gives and ask for the strong proof first (R-SEC-6).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as operator from "../operator";
import type { Core } from "../core";
import type { Log } from "../log";
import { said } from "../screen";
import type { Session } from "../sessions";
import { back, day, emailField, entered, esc, field, hidden, page, status, alert, title, type Look } from "../web/html";

export type Ask = {
  session: Session; path: string; get: boolean; params: URLSearchParams; data: URLSearchParams; look: Look;
  /** The form token and the account the page was shown to, carried by every form. */
  token: string; as: string;
  /** The address this request came from, for the status page. */
  from: string;
};
/** Of the folder that runs, from its list of files; a folder that was never released has none. */
const version = (): string => {
  const file = join(import.meta.dir, "../release.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { version: string }).version : "not released";
};
export type Shown = { html: string; status?: number } | { go: string };

/** What each tag of a sign-up is called on a user's page. */
const came: Record<string, string> = {
  made: "First signed up", app: "In the app", way: "By", referrer: "From the website", utm_source: "Source", utm_medium: "Medium",
  utm_campaign: "Campaign", utm_term: "Term", utm_content: "Content",
};
const who = { user: "the user", operator: "an operator", system: "the system" };
const date = (at: number) => `${day(at)}, ${new Date(at).toISOString().slice(11, 16)} UTC`;
const nav = (on: string) =>
  `<nav class="switch" aria-label="Operator pages">${[["/operator", "Users"], ["/operator/new", "New account"], ["/operator/statistics", "Statistics"], ["/operator/status", "Status"]]
    .map(([href, label]) => `<a class="button${href === on ? " selected" : ""}" href="${href}"${href === on ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</nav>`;
const form = (a: Ask, action: string, inner: string) => `<form method="post" action="${action}">${hidden("form", a.token)}${hidden("as", a.as)}${entered(inner)}</form>`;
const show = (look: Look, name: string, on: string, body: string, status = 200): Shown =>
  ({ html: page(look, name, body, { wide: true, before: nav(on) }), status });
const list = (items: string[], none: string) => (items.length ? `<ul class="plain">${items.join("")}</ul>` : `<p class="quiet">${esc(none)}</p>`);
const section = (name: string, inner: string) => `<section class="stack" aria-label="${esc(name)}"><h2 class="heading">${esc(name)}</h2>${inner}</section>`;
const table = (head: string[], rows: (string | number)[][], none: string) =>
  rows.length
    ? `<table><thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(String(c))}</td>`).join("")}</tr>`).join("")}</tbody></table>`
    : `<p class="quiet">${esc(none)}</p>`;

export function operatorPages(core: Core, log: Log, app: string) {
  const link = (id: string, text: string) => `<a href="/operator/user?id=${encodeURIComponent(id)}">${esc(text)}</a>`;
  const nameOf = (a: { id: string; email: string | null }) => a.email ?? a.id;

  function users(a: Ask): Shown {
    const q = (a.params.get("q") ?? "").trim();
    const found = q ? operator.search(core, q) : [];
    const results = !q ? "" : list(found.map((u) => `<li>${link(u.id, nameOf(u))}<br><span class="quiet">${esc([u.name, u.blockedAt ? "Blocked" : "", u.closedAt ? "Closed" : ""].filter(Boolean).join(" · ") || u.id)}</span></li>`), "Nobody matches.");
    return show(a.look, "Users", "/operator", `${back("/account", "account")}${title("Users")}
<form method="get" action="/operator">${field({ name: "q", label: "Email, name or id", value: q, focus: true })}<button class="button main">Search</button></form>${results}`);
  }

  function user(a: Ask, id: string, note: { notice?: string; error?: string; warnings?: string[] } = {}, code = 200): Shown {
    const u = operator.userPage(core, id);
    if (!u) return show(a.look, "No such account", "/operator", `${back("/operator", "users")}${title("There is no such account")}${status(note.notice)}`, note.notice ? 200 : 404);
    const { account: x } = u;
    const button = (action: string, label: string) => form(a, "/operator/user", `${hidden("id", x.id)}${hidden("do", action)}<button class="button">${label}</button>`);
    const states = [
      x.blockedAt ? "Blocked" : "", x.closedAt ? (x.deleteAt === null ? "Closed, waits for you since a restore" : `Closed, deleted on ${day(x.deleteAt)}`) : "",
      x.operatorAt ? `Operator since ${day(x.operatorAt)}` : x.guardedAt ? `Admin account since ${day(x.guardedAt)}` : "",
    ].filter(Boolean);
    const ways = [
      u.password ? "Password" : "", ...u.passkeys.map((p) => `Passkey “${p.label}”, added ${day(p.added)}`),
      u.app ? `Authenticator app, added ${day(u.app.added)}${u.app.secondStep ? ", second step on" : ""}` : "",
      ...u.providers.map((p) => `${p.provider[0]!.toUpperCase()}${p.provider.slice(1)}${p.email ? ` (${p.email})` : ""}, connected ${day(p.added)}`),
    ].filter(Boolean);
    const source = Object.entries(u.source).map(([k, v]) => `<li><span class="quiet">${esc(came[k] ?? k)}</span><br>${esc(k === "made" ? date(Number(v)) : String(v))}</li>`);
    const actions = [
      x.blockedAt ? button("unblock", "Unblock") : button("block", "Block"),
      button("sign-out", "Sign out everywhere"),
      x.closedAt ? button("reopen", "Open the account") : button("close", "Close the account"),
      x.closedAt && x.deleteAt === null ? `<a class="button" href="/operator/user?id=${encodeURIComponent(x.id)}&amp;delete=1">Delete the account</a>` : "",
      x.operatorAt ? button("remove-operator", "Remove the operator right") : button("make-operator", "Make operator"),
    ].join("");
    const moving = !a.get && a.data.get("do") === "recover" ? note.error : undefined;
    const aboutNote = moving?.startsWith("Say what shows");
    const warned = note.warnings ?? [], typed = a.data.get("email") ?? "";
    const past = u.pastMoves.map((m) => `<li>${m.stopped ? "Stopped" : "Moved"}: to ${esc(m.email)}<br><span class="quiet">asked ${date(m.asked)}. ${esc(m.note)}</span></li>`);
    const move = (u.recovery
      ? `<p>Moves to <strong>${esc(u.recovery.email)}</strong> on ${date(u.recovery.due)}. A code mailed to the current address stops it, and so does the user on their account page.</p><p class="quiet">${esc(u.recovery.note)}</p>
${form(a, "/operator/user", `${hidden("id", x.id)}${hidden("do", "stop-move")}<button class="button">Stop the move</button>`)}`
      : `<p class="quiet">For somebody who lost the mailbox and every other way in. Both addresses are mailed, and it happens in 72 hours.</p>
${form(a, "/operator/user", `${hidden("id", x.id)}${hidden("do", "recover")}${warned.length ? hidden("warned", typed) : ""}${emailField(typed, { label: "New email", autocomplete: "off", focus: !!moving && !aboutNote, invalid: !!moving && !aboutNote, note: aboutNote ? "" : esc(moving ?? "") })}
${field({ name: "note", label: "What shows they are the owner", value: a.data.get("note") ?? "", focus: aboutNote, invalid: aboutNote, note: aboutNote ? esc(moving!) : "" })}${warned.length
        ? `<button class="button kept" name="accept" value="${esc(warned.join(" "))}" data-kept="${esc(typed)}"><span class="anyway">Move it anyway</span><span class="usual">Move to the new address</span></button>`
        : '<button class="button">Move to the new address</button>'}`)}`) + (past.length ? list(past, "") : "");
    return show(a.look, nameOf(x), "/operator", `${back("/operator", "users")}${title(nameOf(x))}${status(note.notice)}${moving ? "" : alert(note.error)}
<p>${x.name ? `${esc(x.name)}<br>` : ""}<span class="quiet">${esc(x.id)}</span>${x.email ? `<br><span class="quiet">${x.confirmedAt !== null ? "Email confirmed" : "Email not confirmed"}</span>` : ""}</p>
${states.length ? `<p><strong>${states.map(esc).join(" · ")}</strong></p>` : ""}
${section("Ways in", list(ways.map((w) => `<li>${esc(w)}</li>`), "Only the mailbox."))}
${section("Signed in", list(u.devices.map((d) => `<li>${esc(d.label)}<br><span class="quiet">${esc(d.app)}, last used ${date(d.used)}</span></li>`), "Nowhere."))}
${section("Where they came from", list(source, "Unknown."))}
${section("Actions", `<div class="stack">${actions}</div>`)}
${section("Lost the mailbox", move)}
${section("History", list(u.history.map((h) => `<li>${esc(said[h.kind] ?? h.kind)}<br><span class="quiet">${date(h.at)}, by ${h.operator ? esc(h.operator) : who[h.by]}</span></li>`), "Nothing."))}`, code);
  }

  function userAction(a: Ask): Shown {
    const id = a.data.get("id") ?? "", what = a.data.get("do");
    const out = what === "block" ? operator.block(core, a.session, id) : what === "unblock" ? operator.unblock(core, a.session, id)
      : what === "sign-out" ? operator.signOutAll(core, a.session, id) : what === "close" ? operator.close(core, a.session, id)
        : what === "reopen" ? operator.reopen(core, a.session, id) : what === "delete" ? operator.remove(core, a.session, id)
          : what === "make-operator" ? operator.setOperator(core, a.session, id, true) : what === "remove-operator" ? operator.setOperator(core, a.session, id, false)
            : what === "recover" ? operator.recover(core, a.session, id, a.data.get("email") ?? "", a.data.get("note") ?? "",
              // "Move it anyway" was about the address it was said of.
              a.data.get("warned") === a.data.get("email") ? (a.data.get("accept") ?? "").split(" ").filter(Boolean) : [])
              : what === "stop-move" ? operator.stopMove(core, a.session, id) : { error: "Something went wrong. Try again." };
    // Signing out everywhere may have ended this very session.
    if (!core.sessions.live(a.session.account, a.session.id)) return { go: "/sign-in?next=%2Foperator" };
    const warned = "warnings" in out ? (out.warnings as { id: string }[]).map((w) => w.id) : undefined;
    return user(a, id, "said" in out ? { notice: out.said } : { error: out.error, warnings: warned }, "said" in out ? 200 : 422);
  }

  function confirmDelete(a: Ask, id: string): Shown {
    const u = operator.userPage(core, id);
    if (!u) return user(a, id);
    return show(a.look, "Delete the account", "/operator", `${back(`/operator/user?id=${encodeURIComponent(id)}`, "the account")}${title("Delete this account?")}
<p><strong>${esc(nameOf(u.account))}</strong> is erased at once, in your apps too. It can’t be undone.</p>
${form(a, "/operator/user", `${hidden("id", id)}${hidden("do", "delete")}<button class="button main">Delete now</button>`)}`);
  }

  function newAccount(a: Ask): Shown {
    const email = a.data.get("email") ?? "", name = a.data.get("name") ?? "";
    let done: string | undefined, error: string | undefined, made: string | undefined, warned: string[] = [];
    if (!a.get) {
      // "Make it anyway" was about the address it was said of.
      const accept = a.data.get("warned") === email ? (a.data.get("accept") ?? "").split(" ").filter(Boolean) : [];
      const out = operator.newAccount(core, a.session, app, { email, name, accept });
      if ("said" in out) [done, made] = [out.said, out.id];
      else [error, warned] = [out.error, (out.warnings ?? []).map((w) => w.id)];
    }
    const body = `${back("/operator", "users")}${title("New account")}
${done && made ? `${status(done)}<p>${link(made, email.trim())}</p>` : ""}
${form(a, "/operator/new", `${warned.length ? hidden("warned", email) : ""}${emailField(done ? "" : email, { label: "Their email", autocomplete: "off", note: esc(error ?? ""), invalid: !!error, focus: true })}
${field({ name: "name", label: "Their name (if you like)", value: done ? "" : name, maxlength: 64 })}
${warned.length
      ? `<button class="button main kept" name="accept" value="${esc(warned.join(" "))}" data-kept="${esc(email)}"><span class="anyway">Make it anyway</span><span class="usual">Make the account</span></button>`
      : '<button class="button main">Make the account</button>'}`)}`;
    return show(a.look, "New account", "/operator/new", body, error ? 422 : 200);
  }

  function statusPage(a: Ask): Shown {
    const s = operator.statusPage(core);
    return show(a.look, "Status", "/operator/status", `${back("/operator", "users")}${title("Status")}
${section("Backups", `<p>${s.backupAt ? `The last one arrived ${date(s.backupAt)}.` : "None has arrived yet."}</p>${s.restoredFrom ? `<p class="quiet">Restored from the backup of ${date(s.restoredFrom)}.</p>` : ""}`)}
${section("Mail", `<p>${s.mails.waiting} waiting, ${s.mails.failing} of them failed at least once.</p>`)}
${section("Networks", `<p>${s.networks === 1 ? "1 network is" : `${s.networks} networks are`} stopped now after many wrong tries.</p><p class="quiet">This request came from ${esc(a.from)}. If that is not your own address, the setting proxy is wrong.</p>`)}
${section("Version", `<p>${esc(version())}</p>`)}
${section("Database", `<p>Migration ${s.migration}.</p>`)}
${section("Closed accounts a restore left", list(s.waiting.map((w) => `<li>${link(w.id, nameOf(w))}<br><span class="quiet">Open it or delete it.</span></li>`), "None."))}
${section("Moves to a new address", list(s.recoveries.map((r) => `<li>${link(r.account, r.email)}<br><span class="quiet">${date(r.due)}</span></li>`), "None."))}
${section("Operators", list(s.operators.map((o) => `<li>${link(o.id, nameOf(o))}<br><span class="quiet">since ${day(o.operatorAt!)}</span></li>`), "None."))}`);
  }

  function statistics(a: Ask): Shown {
    const days = [7, 30, 90].includes(Number(a.params.get("days"))) ? Number(a.params.get("days")) : 30;
    const s = operator.statistics(core, log, days);
    const counted = (rows: [string, number][]) => table(["", "Sign-ups"], rows, "No sign-ups.");
    return show(a.look, "Statistics", "/operator/statistics", `${back("/operator", "users")}${title("Statistics")}
<nav class="switch" aria-label="Period">${[7, 30, 90].map((n) => `<a class="button${n === days ? " selected" : ""}" href="/operator/statistics?days=${n}"${n === days ? ' aria-current="page"' : ""}>${n} days</a>`).join("")}</nav>
${section("Sign-ups", `<p>${s.total} signed up. The sign-up form was opened ${s.formOpened === 1 ? "once" : `${s.formOpened} times`}.</p>`)}
${section("By source", counted(s.source))}${section("By campaign", counted(s.campaign))}${section("By app", counted(s.app))}${section("By way in", counted(s.way))}
${section("What users ran into", table(["Where", "What", "Times"], s.ranInto.map((r) => [r.name, r.result, r.count]), "Nothing."))}
${section("Pages and calls", table(["App and name", "Times"], [...s.calls].sort((x, y) => y[1] - x[1]), "Nothing."))}
${section("Faults", `${table(["Kind", "Times"], [...s.faults], "None.")}${s.places.length
      ? list(s.places.map((p) => `<li>${esc(`${p.fault} at ${p.place ?? "?"} (${p.name})`)}<br><span class="quiet">${p.count} ${p.count === 1 ? "time" : "times"}. First ${date(p.first)}, last ${date(p.last)}.</span></li>`), "")
      : ""}${s.placesFrom ? `<p class="quiet">Where and when are known back to ${date(s.placesFrom)}.</p>` : days > 30 ? '<p class="quiet">Over 90 days only counts are kept.</p>' : ""}`)}`);
  }

  return {
    /** Whether the account is an operator's, for the link on its own screen. */
    is: (session: Session) => operator.isOperator(core, session.account),
    page(a: Ask): Shown {
      if (!operator.isOperator(core, a.session.account))
        return { html: page(a.look, "Operators only", `${back("/account", "account")}${title("This page is for operators")}`), status: 403 };
      if (!operator.opensOperator(core, a.session)) {
        const next = `${a.path}${a.params.size ? `?${a.params}` : ""}`;
        return {
          html: page(a.look, "Confirm it’s you", `${back("/account", "account")}${title("Confirm it’s you")}
<p>Operator pages need your passkey, or a code of your authenticator app, used within the last hour.</p>
<a class="button main" href="/prove?next=${encodeURIComponent(a.get ? next : "/operator")}">Confirm with passkey or code</a>`), status: 403,
        };
      }
      if (a.path === "/operator/user") return !a.get ? userAction(a) : a.params.has("delete") ? confirmDelete(a, a.params.get("id") ?? "") : user(a, a.params.get("id") ?? "");
      if (a.path === "/operator/new") return newAccount(a);
      if (!a.get) return { go: a.path };
      return a.path === "/operator/status" ? statusPage(a) : a.path === "/operator/statistics" ? statistics(a) : users(a);
    },
  };
}
