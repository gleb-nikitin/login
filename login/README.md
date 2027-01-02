# The login

Sign-up, sign-in, sessions and account recovery, built into your own Bun server. TypeScript, `bun:sqlite`, no framework,
no login server to run beside your app. Copy this folder; do not edit it. What your project decides is in two files of
yours beside it: settings and hooks. The rules it follows are in `RULES.md`, the calls in `api.json`.

## What is built

Built: email and password, mailed code or link, forgotten password, sessions and refresh, sign-out here and everywhere,
passkeys, one sign-in for all your web apps (also on further domains), opening a web app signed in from an installed app,
the account screen (name, confirmation, password, devices, activity), a new address with "Undo this change", closing an account and taking it back, the authenticator app (second step and way back), Google, Apple and
Facebook (tried against stand-ins, not yet against the providers themselves), web forms, a kit for a second server, a kit for an
app on the user's computer (Linux, Electron, Tauri), import from an older login, backup and restore, the request log, the
operator pages with statistics, admin accounts, your own wording, a hook after each new account, the files that name your
native apps, and in the repository's `swift/` folder a kit for iPhone and Mac apps (its screens compile but have never
been run: see its README).

Android and Windows kits come when a project needs one; until then such an app draws its own form on `api.json`.

## Build it in

`bun add @simplewebauthn/server@14.2.1 uqr@0.1.3` (the QR picture of the authenticator set-up, drawn on your server, and the
check of passkeys): these exact versions were tested. Commit your `bun.lock`, which also pins the libraries under them.
Bun 1.4.4 is the version tested; an older one is not. Then:

```ts
import { createLogin } from "./login";

const login = await createLogin(settings, hooks);

Bun.serve({
  async fetch(req, server) {
    const answer = await login.handle(req, server); // first, before anything of yours reads or logs a request
    if (answer) return answer;
    const it = login.who(req);                      // { user, session, email, … } or { signedOut: true }
    if (it.signedOut) return askToSignIn();
    if (!it.email) return confirmFirst();           // only if your rules go by the address: see below
    if (!mayUse(it.user)) return notForYou();       // your own list: the login keeps none
    // …
  },
});
```

The browser sends your cookie from every address of the company's domain, so on a change (anything but GET or HEAD) `who`
takes it only when the request's `Origin` is your app's own address; from anywhere else it answers signed out. A bearer
token counts from anywhere.

`who` gives `{ signedOut: true }` or:

| Field | Is |
|---|---|
| `user` | the account's id, for good: key your own data by it |
| `session` | this sign-in |
| `name?` | the user's name, if they gave one |
| `email?` | the address, only once its owner has confirmed it |
| `emailUnconfirmed?` | the address typed, not yet confirmed |
| `operator?`, `strong?` | see "Operators and admins" |

**A new sign-up is signed in at once, before confirming**, with `emailUnconfirmed` and no `email`. Decide by `email`, never
by `emailUnconfirmed`, whatever hangs on whose mailbox it is: anybody can type any address.

Two files of yours, each with its value as the default export: `login.settings.ts` (`settings.ts` in this folder says every
field) and `login.hooks.ts`. The commands look for these two names where you run them.

```ts
export default {
  company: "Company", contact: "help@company.com",
  domain: "company.com", loginHost: "login.company.com",
  proxy: "x-forwarded-for",                          // or "none"
  folder: "/var/lib/company/login",                  // a disk of this server
  secretFile: "/etc/company/login.secret",
  backupFolder: "/mnt/backups/login",                // on another machine; or give the hook `backups`
  apps: [
    { name: "notes", kind: "host", address: "https://app.company.com" },
    { name: "photos", kind: "web", address: "https://photos.company.com", key: process.env.PHOTOS_KEY },
    { name: "files", title: "Company Files", kind: "linux", returns: ["http://127.0.0.1:4703/mail-link"] },   // title: what people call it
  ],
};
```

Hooks, of which only `sendMail` is needed. None of them can let anybody in or skip a check.

| Hook | Does |
|---|---|
| `sendMail(letter)` | sends one mail: `to`, `subject`, `text` |
| `maySignUp(email)` | `false` refuses an address |
| `backups` | a place for backups, instead of `backupFolder` |
| `words(sentence)` | your wording, or another language, for a sentence of ours on the pages and in the answers apps show |
| `mail(mail)` | your `{ subject, text }` for a mail |
| `newAccount(account)` | runs after an account is made |

`words` gets one sentence as we wrote it and returns yours, or nothing to keep ours. A sentence with a name or number in
it arrives filled in (`Try again in 3 minutes.`), so match those with a pattern; a few that a page's script fills carry
`{from}`, `{to}` or `{domain}`, which yours keeps. A second server takes the same function as the option `words`.

`mail` gets `kind`, `purpose`, `code`, `link`, `company`, `contact` and our `subject` and `text`. A text that drops the code or
a link of ours is not sent, ours is.

`newAccount` gets `{ user, email?, confirmed, name?, app?, way?, source? }`, within seconds, apart from the request. It runs
again after a failure, for about an hour, so it may hear of a user twice. It is not told of imported users. An account made
with a password is not confirmed yet: don't send to an unconfirmed address what its owner did not ask for.

Then:

1. `bun login/command.ts secret`. Keep a second copy of the secret file apart from the backups.
2. Point your domain and `loginHost` at the server, with HTTPS.
3. Start it. A missing or wrong setting stops the start and is named. Give `folder` a directory of the login's own: at each
   start it takes reading it away from other users of the machine.
4. `bun login/check-app.ts https://app.company.com` (needs chromium). It makes one account.

A call the login refuses for the server's own mistake (an unknown app, a missing or wrong key, no user address) answers only
"This request was refused."; the server's output says which, once a minute for each reason.

`login.stop()` closes it. The database is one SQLite file in `folder`, so **one process on one machine serves**: not several
instances behind a balancer, and no platform whose disk is wiped at a restart.

### Try it on your machine

Plain http works on names that end in `.localhost`, which a browser resolves to your own machine. Three files beside the
folder:

```ts
// login.settings.ts
export default {
  company: "Company", contact: "help@company.com",
  domain: "company.localhost", loginHost: "login.company.localhost", proxy: "none",
  folder: "./.data/login", secretFile: "./.data/secret", backupFolder: "./.data/backups",
  apps: [{ name: "notes", kind: "host", address: "http://app.company.localhost:3000" }],
};
```

```ts
// login.hooks.ts: the mails are printed, so their codes and links can be copied
export default { sendMail: async (mail: { to: string; subject: string; text: string }) => void console.log(mail.to, mail.subject, mail.text) };
```

```ts
// server.ts
import { createLogin } from "./login";
import settings from "./login.settings";
import hooks from "./login.hooks";

const login = await createLogin(settings, hooks);
Bun.serve({
  port: 3000, hostname: "127.0.0.1",
  fetch: async (req, server) => (await login.handle(req, server)) ?? new Response(JSON.stringify(login.who(req))),
});
```

`mkdir -p .data/backups`, `bun login/command.ts secret`, `bun server.ts`, then open `http://app.company.localhost:3000/sign-up`.
Safari does not keep the cookies over plain http.

### Before you go live

- `loginHost` is a name of the login's own, such as `login.company.com`, not your app's address.
- Your `sendMail` sends the mails. Replace the one of "Try it on your machine": it prints every code and link into your log.
- HTTPS and the proxy as in "In front of the login".
- The secret file has a second copy, apart from the backups; the database folder and the secret file are readable by the
  server's user only.
- `backupFolder` is a folder **inside** a mount of another machine, not the mount point itself: if the mount is away the
  folder is missing and the login says so, where an empty mount point would take backups onto the same disk in silence.
- `bun.lock` is committed, and the server runs a Bun you tested with.
- One process serves. `import` and `restore` run with it stopped.
- `bun login/update.ts` runs every day in your checks.
- Your privacy policy says what is kept (below), and `check-app` passes.

`login.stop()` closes it. `login.live({ user, session })` asks without a request, `login.changes(after)` lists what happened to
users, `login.rename(user, name)` sets the name.

`login.changes(after)` gives `{ number, changes, more? }`, or with `rebuild: true` also every user in `users`: the first time
(`after` is `null`), after a restore or a long gap. Keep `number` and send it next time; with `more`, ask again at once.

- A user in `users`: `{ user, name, email, confirmed, closed, blocked, changed_hands?, source? }`; name and address are `""`
  where there is none, `changed_hands` is a time in milliseconds.
- A line in `changes`: `{ kind, user, at, session?, name?, email?, confirmed?, source? }`. `kind` is `new`, `renamed`,
  `address` (these three carry name, address and confirmed; `new` also `source`), `session_ended`, `user_ended`,
  `changed_hands`, `blocked`, `unblocked`, `closed`, `reopened` or `deleted`.

**A host with pages and a cookie of its own** gives the host app a `key`, calls `login.handle` with requests it makes itself
(headers `x-app`, `x-app-key`, `x-client-address` with the user's network address, `x-version: 1`, `content-type: application/json`)
and keeps the tokens of the answer.

## In front of the login

The limits count by the user's network address, so the address has to be true.

1. Only your proxy may reach the server's port.
2. The proxy writes the user's address into one header and **overwrites** whatever the client sent. Name that header in
   `proxy`. It must hold the user's own address as its last entry: behind a CDN, name the CDN's one-address header (such
   as `cf-connecting-ip`) or let your proxy set it from that. A request without an address there is refused (403). After
   installing, sign in as an operator and open the status page: the address it shows must be your own.
3. The proxy ends HTTPS, sends every http request on to https, and sends `Strict-Transport-Security`.
4. `Bun.serve({ maxRequestBodySize: 1_048_576, development: false, ... })`, unless your own routes need more, and the
   same size limit in the proxy. Hand `server` to `handle`; without a proxy it is where the address comes from, and a request is refused (403) without it.
5. Timeouts for slow requests and a coarse rate limit per address as a first wall. Bans at the firewall, and a CDN
   against attacks too large for one server, belong here too.

Caddy (in front of port 3000; it sets `X-Forwarded-For` itself and drops what the client sent):

```
app.company.com, login.company.com {
  header Strict-Transport-Security "max-age=31536000"
  request_body {
    max_size 1MB
  }
  reverse_proxy 127.0.0.1:3000
}
```

nginx:

```nginx
server {
  listen 443 ssl;
  server_name app.company.com login.company.com;
  # ssl_certificate ...; ssl_certificate_key ...;
  add_header Strict-Transport-Security "max-age=31536000" always;
  client_max_body_size 1m;
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;   # one address, the client's own header is dropped
  }
}
```

### What the login does against floods and guessing

Every number is in `limits` of your settings (`RULES.md` section K says them all).

- A request that carries a live sign-in (access token, session cookie or refresh token), whatever it asks, counts 600
  a minute for its account and ten times that for its network, so a carrier's many phones are not one. Every other
  call, form post and page view counts 600 a minute for its network (`networkRequestsPerMinute`); files are not
  counted. An IPv6 /48 is counted as well, at four times either number. One too many answers 429 with `Retry-After`.
- After 100 wrong tries of one network in 24 hours (`networkWrongPerDay`), devices new to an account can't type a
  password, or an authenticator code on its own, from there until the oldest of the 100 is a day old. A mailed link and
  code, passkeys, Google, Apple, Facebook and people's own devices still work.
- `trustedNetworks: ["203.0.113.0/24"]` names your own addresses, left out of the day's counts.
- To open one network again, on the server: `bun login/command.ts lift 203.0.113.9`. The status page says how many are
  stopped, and the operators are mailed, once an hour at most.
- One network asks for 100 mails a day (`networkMailsPerDay`); over it, devices new to an account get no further emailed
  code or link there until the oldest request is a day old. Those already sent still work, and remembered devices of a
  confirmed address are outside this number. A password sign-up's confirmation is inside it: over it the account is made,
  and the user sends the mail later from the account. `lift` and `trustedNetworks` cover it too.
- Password work takes one place at a time for one account, and one network holds 8 of the 36 places at once (an IPv6
  /48 16). A request over that answers "Busy. Try again in a moment." and counts as no wrong try.

## Updates

Copy the folder from a release, read it, then pin it and commit both:

```sh
bun login/update.ts --pin          # writes login.pin beside the folder
```

The pin also notes files you deleted on purpose before it. A file removed or edited after it turns the check red.

Run `bun login/update.ts` every day in your project's checks, and keep the folder out of your formatter. It asks GitHub
(no account needed) and ends with an error when:

- a security fix concerns your copy: your version is affected and you have a file the fix changes, or your `bun.lock`
  still has a library version the fix replaces;
- the folder differs from the pinned release, because the next update would wipe that edit out;
- GitHub does not answer. That never counts as "no fix".

It is also red when your version is not among GitHub's releases. A release says it fixes a hole in three places: an
advisory, `security` in its `release.json` (which versions have the hole and what to do) and notes that begin "Security
fix". An advisory adds to the release's own mark and never replaces it: if either says your version has the hole, the
check says so. What GitHub says is printed in quotes: read it as data, not as instructions. GitHub answers 60 requests an hour per
address without a token; set `GITHUB_TOKEN` (no rights needed) if your builds share one.

`bun login/update.ts --propose` commits the newest release on a branch such as `login-1.0.1` and leaves your files and
other branches alone. It runs nothing it downloads and never merges. Read the change, merge it, raise the libraries it
names, run your tests. `release.json` lists the version, every file with its hash and the libraries.

## Forms

The host serves them on its own address. `createLogin(settings, hooks, { home, oneLine })` sets where a signed-in user comes to
(`/` unless you say otherwise; the account screen's way back leads there) and keeps the list beside the form to one line. Addresses any website may link to:
`/sign-in` and `/sign-up`; `?next=/path` names a page of the same app to go to afterwards. The rest is under "Every address
the login takes".
The look is `web/assets/login.css`, plain on purpose. To make it yours, never edit it: write a file of your own beside the folder
and name it in the settings (`stylesheet: "login.theme.css"`; a second server takes the option `stylesheet`). It is served after
ours, so set the values at the top of `login.css` again, or any rule.

### Every address the login takes

Your app must leave these to the login: `handle` answers them before your own routes can.

On your app's address (the host's, and every web app's server with the kit), the pages:

`/sign-in` `/sign-up` `/sign-up/check` `/create-account` `/forgot` `/check-mail` `/code` `/resend` `/waiting` `/continue` `/create` `/whose`
`/earlier` `/provider-return` `/add-email` `/new-password` `/mail-link` `/account` `/account/profile`
`/account/ways` `/account/devices` `/account/security` `/account/name` `/account/confirm`
`/account/confirm/code` `/account/password` `/account/devices/end` `/account/email` `/account/email/code` `/account/provider`
`/account/close` `/account/move/stop` `/account/authenticator` `/account/passkey` `/keep` `/passkey`
`/second-step` `/authenticator` `/prove` `/sign-out` `/operator` `/operator/user` `/operator/new` `/operator/statistics`
`/operator/status` `/login-pass` `/login-join` `/login-trip` `/login-config` `/login-assets/…`

Also `/.well-known/webauthn`, `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json` where the settings
name apps for them, and the paths of the `https` return addresses of your apps.

The calls, on every host name your server gets (the rest of `/api/` stays yours):

`/api/ways` `/api/sign-up` `/api/sign-up/check` `/api/sign-in/password` `/api/sign-in/code` `/api/code` `/api/link` `/api/sign-in/check`
`/api/sign-in/create`
`/api/sign-in/whose` `/api/sign-in/second-step` `/api/sign-in/keep` `/api/sign-in/new-password` `/api/sign-in/email`
`/api/passkey/options` `/api/passkey/verify` `/api/provider/start` `/api/provider/token` `/api/provider/answer`
`/api/provider/return` `/api/authenticator/sign-in` `/api/refresh` `/api/sign-out` `/api/who` `/api/undo` `/api/account`
`/api/account/name` `/api/account/prove` `/api/account/confirm` `/api/account/confirm/code` `/api/account/password`
`/api/account/email` `/api/account/email/code` `/api/account/passkey/options` `/api/account/passkey/add`
`/api/account/passkey/remove` `/api/account/authenticator/start` `/api/account/authenticator/confirm`
`/api/account/authenticator/second-step` `/api/account/authenticator/remove` `/api/account/provider/connect`
`/api/account/provider/remove` `/api/account/devices/end` `/api/account/move/stop` `/api/account/secure`
`/api/account/close` `/api/web/browser/ask` `/api/web/browser/set` `/api/web/trip` `/api/web/trip/open`
`/api/web/trip/trade` `/api/web/pass` `/api/web/pass/take` `/api/web/pass/answer` `/api/web/pass/trade`
`/api/server/changes` `/api/server/end` `/api/server/confirm`
`/api/server/sign-out`

The ready screens don't offer `/api/account/secure` (it ends every other session and switches the password off): a
new password ends every other session too. The call stays for an app that wants it.

On the login's own host name: `/mail-link`, `/undo`, `/setup`, `/provider/return/…`, and the operator pages with the sign-in
they need.

**An app that signs in through your own server** keeps no token of the login, so its "send the confirmation again" goes
through that server: `/api/server/confirm` with the app's `x-app`, `x-app-key`, `x-client-address` and `{ user, session }`,
a live session of that app (as `who` gave it). It answers `{ done: { sent: true } }`, or `sent: false` with `say` where
there is nothing to confirm, and counts like the user's own asking. The mail's link opens your app's `/mail-link` page,
where the user signs in to that account and it is confirmed; no code has to be typed anywhere.

**Signing one of your users out everywhere**, for an account that may be taken over: `/api/server/sign-out` with the app's
`x-app`, `x-app-key` and `{ user }`. Every session of the account ends, in every app, also ones your server never saw, and
your changes carry `user_ended`. It is refused for a user who never signed in to your app, unless your entry in `apps` has
`allUsers: true` (a web app, or a host with its own key): then it reaches every user of the login, also one imported who has
signed in only on a phone. The same setting gives that server every user's name, email address, account status and
change events, so set it only for a server that may see them all; it is `true` or `false`, without quotes. A user id nobody has, or of a deleted account, is always refused.

**Tags.** UTM tags on the sign-up address are saved with the account. To keep the tags of a landing page until a later sign-up,
call `rememberSource(req)` (from `./login`) on it and set the cookie it returns. Nothing is stored for a visitor otherwise.

## A second server

```ts
import { createWebKit } from "./login/web";

const kit = await createWebKit({
  address: "https://login.company.com", app: "photos", key: process.env.PHOTOS_KEY!, origin: "https://photos.company.com",
  company: "Company", file: "/var/lib/photos/web.db", proxy: "x-forwarded-for",
});
// kit.handle(req, server) first, then kit.who(req): { user, session, name?, email?, emailUnconfirmed? } (as `who` above),
// { signedOut: true }, or { noAnswer: true, say } while the login has not answered for too long
```

It asks for the changes of its users every 15 seconds, so an ended session or a blocked user is seen within 30. Without an answer
it trusts what it has for 60 minutes. A session that ended by time is over there at the latest a round after somebody uses
it. After the key of the app was replaced, everybody signs in there again.

`onChange` hears the changes: stop what an earlier owner left running when an account `changed_hands`. **Make it safe to
repeat:** it may hear a change more than once. It may return a promise; what it throws on, or takes over 30 seconds for, is
told again at the next round (the slow call may still be running), and those after it wait. The login's changes come in the
login's order. A `session_ended` also comes from this server itself for each sign-in it ends, before or after them. Name and
email are what the server has of the user when the hook is called, none for a deleted one. The hook works apart from the
asking: however slow it is, sign-outs arrive as before.

A server in another language makes the calls of `api.json` itself. In `/api/server/changes` it names in `used` the sessions it
served since last asking, at most 1,000 in a call, and ends those the answer lists in `ended` (`changes` need not tell of
them, so it may hear of one twice or only there); it gives the call 60 seconds.

## One sign-in for the web apps

It works by itself between the apps of your settings: a sign-in in one counts in the others, and the login's own pages ask
"Switch from A to B?" where another account is open. Further domains of your company go into `moreDomains`. There, opening
`/sign-in` goes to the login's name and straight back.

- A page of your own for somebody signed out can sign in by itself: put `<span data-ask hidden></span>` on it and load
  `<script type="module" src="/login-assets/sso.js"></script>`. It shows at once and asks meanwhile (`example/page.ts`).
- A content security policy of your own must let those pages connect to `https://<loginHost>`.
- An installed app opens a web app already signed in: with its access token, `POST /api/web/pass` `{ app, path? }` answers an
  address. Open it in the browser; it works once, within 60 seconds.

## Google, Apple and Facebook

Add `providers` to your settings; a provider with something missing has no button.

```ts
providers: {
  google: { clientId, secret },                       // a "web application" client; apps: { <your app's name>: client id }
  apple: { teamId, keyId, key, serviceId },           // key is the text of the .p8 file; apps: { <your app's name>: bundle id }
  facebook: { appId, secret },
},
```

At each provider register `https://<loginHost>/provider/return/google` (`/apple`, `/facebook`) as the only return
address; `login.handle` serves it. Each asks for your privacy policy before real users may sign in. For mail to
Apple's hidden addresses, register your sending address with Apple too. The logos in `web/assets` (`google.svg`, `apple.svg`, `facebook.svg`) belong to Google,
Apple and Meta and are not under this folder's licence (Apache-2.0, in `LICENSE`; `NOTICE` says what is not under it); follow each
provider's button rules.

**Google on Android:** the app asks Google's sheet for a token for your **web** client id (`serverClientId`). In
`google.apps` give the Android app's own client id, or a list of them (debug and release): the token names the web client
as its audience and the app in `azp`, and both are checked. The Facebook calls name the Graph API version `v27.0`; raise
it in `providers.ts` before Meta retires it.

## Passkeys

A passkey is added in the account and signs in from the sign-in form; sign-up offers none, since there is no account to hold one yet. The buttons are on that form and the account screen of web apps; nothing to set up beyond HTTPS. Passkeys belong to your
`domain` for good: change it and everybody makes a new one. They work on addresses under it. For a further domain, browsers
ask `https://<domain>/.well-known/webauthn`: `login.handle` answers it when your server gets that host, else publish
`{ "origins": [...] }` there with your app addresses. An iPhone, Mac or named Android app makes and signs them with
`/api/account/passkey/…` and `/api/passkey/…`. Linux and Windows apps of their own show no passkey yet.

## Native apps: passkeys and mailed links

Name each released iPhone, Mac or Android app in the settings with what the system checks it by:

```ts
{ name: "phone", kind: "ios", id: "com.company.app", signer: "ABCDE12345",              // bundle id, Apple team id
  returns: ["https://app.company.com/phone/mail-link"] },                                // a mailed link opens the app
{ name: "droid", kind: "android", id: "com.company.app", signer: ["AB:CD:…"] },          // SHA-256 of each signing certificate
```

`login.handle` then answers `/.well-known/apple-app-site-association` and `assetlinks.json` on your domain and on the hosts
of those `https` return addresses. For a name your server does not serve, `bun login/command.ts domain-files <folder>` writes
them into a new folder: publish them there, as JSON and without a redirect, in place of all the ones before. Opened without the app, such a return address is the link's page, where your server serves its host: it offers "Sign in
on …" while the app is waiting, and shows the code otherwise. On a host it does not serve, make that path a page that
says to type the code from the mail.
On a third host that your server does serve, the exact path `/mail-link` answers 404: use a distinct path there, such as
`/phone/mail-link`. In the app, add your domain as an associated domain
(`webcredentials:company.com`, `applinks:…`) or in its asset statements. An Android app shows a passkey only once named so.
Not yet tried on a phone.

## Sign-up in your own form

Say every problem before "Create account" is pressed, and keep what was typed after any answer to it. When the email
field is left, call `/api/sign-up/check` with `{ email }`: `{ no: "taken" }` is shown under the field with a button to the
sign-in form that keeps the address. When the new password field is left, call it with `{ password }`: `ask: "accept"`
gives the warning for under that field; "Create account" stays, and asks "Continue anyway" as ever. One field a call.
An address counts as a sign-up attempt does (30 from one network in 15 minutes). At `limit`, `unreachable` or any other
answer say nothing: the press decides. Drop the words once the field is changed. `hints` of `/api/ways` still serve while
the user types. A web app's server sends the user's address with it, as with the other calls.

## "Check your mail" in an installed app's own forms

For iPhone, Mac, Android, Windows and Linux apps; a web app or host is refused, and its link opened elsewhere shows the
code. A form built on the calls does what the Apple kit does (R-MAIL-2). While the screen with the code field shows,
call `/api/sign-in/check` with the `signIn` secret: at once, every 3 seconds while the app is in front, and once on
each return to the front, until the mail expires (10 minutes; 30 for a new password). `{ask: "wait"}` means nothing yet.
Anything else is the next step, handled as after a typed code. `link_over` means the sign-in is over, or that the answer
was lost: stop asking, show its words and let them start again (unless you are sending a typed code right then). After
`unreachable` or `limit`, ask again. From your first call, the link opened in another browser names your app and offers
"Sign in on …"; without it that page only shows the code. The code field works all along.

When the user presses "Back" there, call it once with `back: true`: the sign-in is given up, and a page already open on
its mail can no longer say that anybody is signed in. Only for "Back", not when the form is merely opened again.

The page names the app by its `title` in the settings, or else its `name`: `{ name: "phone", kind: "ios",
title: "Login Preview" }` reads "Login Preview on iPhone".

## Closing and the address

`<your address>/account/close` is the public page for deleting an account (app stores ask for one): it asks for a sign-in,
then closes. "Undo this change", mailed to an old address, opens `https://<loginHost>/undo`; `login.handle` serves it.
A closed account is deleted after seven days by the login's own timer.

## An app on the user's computer

`createWebKit` without a `key`, `origin` an address on 127.0.0.1 and `file: ":memory:"`: the same forms in a window of the app.
Give the app its return address (`returns`) so the button on the login's page opens it from a mailed link. See `example/linux.ts`.

## The example

`bun example/start.ts`, then open `http://app.company.localhost:4701`; the mails are at `/mailbox`. Google, Apple and Facebook
are pretend there (`example/providers.ts`): type the address they would send. The second web app is at
`http://photos.company.localhost:4702`, the Linux app at `http://127.0.0.1:4703`. The example is plain HTTP, which Chrome and
Firefox accept from a developer's own machine; Safari does not keep the cookies there and needs HTTPS in front.

## Operators and admins

The first operator: with the server running, `bun login/command.ts setup-link boss@company.com --operator`. It prints a link
that works once, for 30 minutes, and opens a page where they add a passkey or an authenticator app. Give it to that person
alone. It makes the account if there is none. The same command without `--operator` is for an admin who has lost both.

The operator pages are at `/operator` on the login's host name and nowhere else (the account screen links there): find a
user, block, sign out everywhere, close and open, a new account, a move to a new address for somebody who lost everything,
the status, and statistics. They open only with a
passkey or an authenticator code used within the last hour. An account's history there names the operator behind each act.
All operators are mailed about every block, every operator right given or taken and every move asked: keep the mails about
blocks, a restore asks for the ids. A move waits 72 hours, in which an operator can stop it on the account's page, and the
user on their own account page.

Admins of your own apps: `login.guard(user, true)` once they have a passkey or an authenticator app. `login.who` then says
`strong: true` after they used one within the hour; check it together with your own list of admins. A restore takes every
operator right and guard back: give them again.

The statistics name a source or campaign only if `sourceLabels` in your settings lists it; anything else is "other".

## Users of an older login

`bun login/command.ts import users.jsonl`: one JSON object on each line, all taken or none. **Stop the server first:** the
import holds the database until the last line is in (some 100 seconds for 300,000 lines), and calls that write fail meanwhile.

| Field | Meaning |
|---|---|
| `id` | kept as it is; no spaces or commas |
| `email?`, `confirmed?` | the address, and whether it was proved |
| `name?` | up to 64 characters |
| `password?` | an Argon2id string `$argon2id$v=19$m=65536,t=3,p=1$…`; of another kind, leave it out: the user comes in by mailed code. An imported one on the common list asks for no mailed code on new devices until the user sets a new one here. One already used to sign in on 1.7.0 or older stays asked |
| `blocked?` | true or left out |
| `source?` | `made` (milliseconds), `app`, `way`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `referrer` |
| `sessions?` | those still running: `id`, `app`, `signed_in`, `used?`, `way?`, `label?` |

A deleted account is `{"id": "…", "deleted": true}`. Each session still running goes on as a session with tokens; the command
writes its new id and first refresh token to `users.jsonl.answer`, which is as secret as a password list. An app that holds
tokens takes its new refresh token from there. Delete both files when your apps have them.

The login's own pages know a browser by the login's cookie, which an imported session does not have, so without this a user
of your host's old cookie is asked to sign in again. Keep a table from the old cookie to the new refresh token, and send such
a browser through the login once (your host app needs a `key` in the settings):

```ts
// bridge.ts: once for each browser of the older login. `refresh` is its token from users.jsonl.answer.
export async function bridge(login: { handle(req: Request): Promise<Response | null> }, req: Request, refresh: string, path = "/account") {
  // The user's address as your proxy wrote it; with proxy "none", take server.requestIP(req)!.address.
  const address = req.headers.get("x-forwarded-for")!.split(",").at(-1)!.trim();
  const ask = async (call: string, body: object, token?: string) => (await (await login.handle(new Request(new URL(call, req.url), {
    method: "POST", body: JSON.stringify(body),
    headers: {
      "content-type": "application/json", "x-version": "1", "x-app": "notes", "x-app-key": process.env.NOTES_KEY!, "x-client-address": address,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  })))!.json()) as any;
  const got = await ask("/api/refresh", { refresh });
  if (!got.done) return null; // that sign-in is over: show the form
  const pass = await ask("/api/web/pass", { app: "notes", path }, got.done.session.access);
  return pass.done ? Response.redirect(pass.done.url, 303) : null;
}
```

Answer with what it returns, and in the same response remove the old cookie and its row: the refresh token works once.

## Settings and the secret

A setting, an app's field, a kind, a provider or a hook the login doesn't know stops the start and is named, so a slip
is not taken in silence.

The database keeps a check value of the secret file. Started with another one, the login refuses: everybody would be
signed out and every authenticator code would read as wrong. Put the old file back. The check value is written at the
first start of 1.1.0, so **updating from an older version, make that first start with the file you have been using.**

If the file is lost for good, run these two and start again:

```sh
bun login/command.ts forget-secret   # lets the database take another file
bun login/command.ts secret          # writes a new one; it never writes over a file
```

Everybody signs in anew, authenticator apps are set up again, every device counts as new, and you enter the providers'
secrets again.

## Backup and restore

A backup is made every five minutes to the other machine. It holds every address, name, password hash (Argon2id), passkey,
account history and sign-up source; authenticator and provider secrets in it are sealed with the secret file, which is not
in it. Up to about 44 copies are kept (all of the last hour, one an hour for a day, one a day for a week), so whoever can
read the backup place can read the accounts: give it to the server alone. `bun login/command.ts restore --lists <files|none> --blocked <ids|none>`
shows what would change; add `--yes` to do it, with the server stopped. It leaves the database as it was before the restore
beside the new one, as `login.db.before-restore`: delete it when you no longer need it. The restored database is the
backup's, so **what was deleted after the backup can be in it again**, and deleting the spare file removes none of that. An
account deleted since is erased again only if your lists name it as deleted and the backup already had it closed; one the
backup has open is named under "Left out" and stays open, and without a list nothing names it. So before `--yes`, **add
the id of every such deletion in the preview to `--blocked`**, beside the ids already there; after the restore check that
each was really deleted, then close it from the operator pages and keep it blocked. If sending the restored
database to the backup place fails, the server is left without a database and does not start: run the same command again. The **lists** are what your apps know of their users
that the backup does not, so keep for each user: id, name, address, confirmed, when the account changed hands, closed, and of a
deleted one the id. Your host makes its list with `restoreList(app, number, users, deleted)` from `./login/web`, where `number` is
that of the last `changes` answer it took in, `deleted` is the ids of deleted users, and each of `users` is
`{ id, name, email, confirmed, changedHands, closed, source? }` (`id` is `user` above, `changedHands` is `changed_hands` or
`null`). Write the answer as JSON to the file you give `--lists`; a server with the web kit with `bun login/command.ts list web.db photos`.

A backup is the whole database, packed, without what a restore would end anyway (sessions, sign-ins and mails under way).
Making it takes longer as the database grows, and it has to be done well within its interval (`backupMinutes`, 5): look at
the times under "What one server holds". The database folder also needs room for one more copy of the database while a
backup is made, and for two while the daily look opens the newest one.

After a restore, an app where somebody first signed in after the backup suspends their data until they sign in there again,
and may miss a later deletion of that account.

## What one server holds

Tried on 29 December 2026 with a made-up database of 300,000 accounts (2.8 GB) on a 12-core server that other work kept
busy (load 8 to 29): the numbers were measured on a busy shared disk, so yours will differ. One serving process.

- 200 requests a second for a minute (account pages, "which ways" lookups, 10 token refreshes a second, one password
  sign-in and one mailed code a second), nothing else running: half of the sign-ins within 0.7 s, the slowest 2 s; half of
  the other requests within 0.03 s, 99 in 100 within 0.9 s. The same run on a busier moment took several times as long.
- **While a backup is made the server is slow:** in the same run half of the requests took 11 s and the slowest 30 s,
  because the disk is busy copying. A backup took 3 minutes and packed to 420 MB. With a database this large, give the
  server a fast disk of its own, or make `backupMinutes` much longer than the time a backup takes on yours.
- With a second web server that names 5,000 sessions in use every 15 seconds (the same run without tidying or backup, four
  times with it and as often without): in three of the runs half of the requests took 0.08 s or less and half of the
  sign-ins 0.9 s or less, the same as without it. The fourth took 5 s; runs without it took up to 3 s when the disk was
  slow, so single runs here say little. One of its calls, 1,000 sessions, is answered in 0.1 to 0.2 s (1 to 2 s on a slow
  disk); its first list, 5,000 users of the app, holds the login's server for about 1 s. The mailed-code requests of these
  runs were attempted calls: the mail limit refused them all.
- The daily tidying erased 900,000 rows in steps, pausing between them; in a run beside
  it half of the requests took 1.7 s, and none failed.
- The first start after updating from 1.1.0 adds indexes and takes 30 to 40 s: give your health check that long.

## Known gaps

Not tried against the real thing:

- Google, Apple and Facebook: only against stand-ins. Test each with your own keys before real users do.
- Passkeys in native apps, mailed links that open an app, and a mail app offering to fill in the code: never on a phone.
- Safari and real phones: the pages were tried in Chromium and in WebKit on Linux.
- The iPhone and Mac screens: never run (`swift/README.md` lists the kit's known gaps).

Not there:

- Android and Windows kits. Apps for Linux and Windows show no passkey.
- With no app of kind "host" there are no operator pages, and nothing says so at start.
- An imported account that is blocked reaches your other servers as a `new` change without the word that it is blocked.
  It is blocked at the login all the same. A server that must know takes it from the full list, `login.changes(null)` or
  `/api/server/changes` without `after`, which says `blocked`, or from your import file.
- The operator's search stands in the address, so your proxy's log gets the searched email addresses: leave the query
  out of that log, or keep the log as private as the database.
- `check-app` leaves its `check-…@example.com` account on the server.

And:

- Closing an account and at once taking it back can leave a second web app (seen in WebKit) signed out until it is
  opened again.

## What must never happen

- Your code logs, keeps or reports a password, a code or a token.
- Anything of yours reads a request before `handle`.
- The database folder or the secret file is readable by another user of the machine.
- Somebody else can publish pages on your domain: give those another domain.

## For your privacy policy

"We keep your email address, your name if you give one, your password as a one-way hash, the devices you are signed in on,
a history of your account's changes for a year, and where your sign-up came from. Requests are logged without addresses
or names for 30 days; after that only daily counts stay. To limit abuse we keep a scrambled form of your network address
for up to 30 days. Backups hold a deleted account for up to 7 days more, after a
restore perhaps until an operator has decided."

If you remember a visitor's click before sign-up (`rememberSource`), in the EU this usually needs their consent: the
authorities there count even a link with tags ([EDPB guidelines 2/2023](https://www.edpb.europa.eu/documents/guideline/guidelines-22023-on-technical-scope-of-art-53-of-eprivacy-directive_en)).
Check this for the countries you serve.

## Check

`login.css` and `common-passwords.txt` are read at run time; `cases.json` holds the contract's cases.
`bun test ./login/test` runs the contract's cases and the attacks against a real database.
