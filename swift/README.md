# The login for iPhone and Mac

Sign-up, sign-in, recovery and the account screen inside your app, in SwiftUI. Your app shows its own screens and talks
to the login on your server; a browser opens only for Google and Facebook. Copy this folder into your project; do not
edit it. iOS 17 and macOS 14 or later, Swift 6. No third-party library. Apache-2.0 (`LICENSE`); `NOTICE` says what is not under it.

## What has been tried, and what has not

| Files | Tried |
|---|---|
| `Sources/LoginKit` (calls, tokens, the form's steps, the account) | tested against a running login and against every case of the contract, on Linux and on a Mac (GitHub's runner). Compiled for iPhone, never run on one. |
| `KeychainStore` in `Sources/LoginKit/Store.swift` | compiles. **Never run.** |
| `Sources/LoginUI` (the screens, the system sheets, the logos) and the sample, `../example/apple/App.swift` | the screens of 1.6.0, its new look included, compiled for iPhone and Mac. Changed after that and **not compiled yet**: `LoginView.swift`, `AccountView.swift`, `Theme.swift` and the sample's home screen, which the Swift compiler has only parsed. Nobody here has run any of the screens, at large text sizes or with VoiceOver either. |

So: build it, run it, and try every way in on a device before you ship. Please send back what you had to change.

## Not ready for production

The screens and the key store were never run. Known gaps besides that:

- Keychain items outlive the app, so a sign-in can still be there after it is deleted and installed again, and so can a
  waiting code step within its 30 minutes.
- Offline, the app has only the remembered name and ID, and the sign-in may have been ended elsewhere.
  `person.checked` is false until the login has answered: show nothing of the person before that, and offer a sign-out,
  as the sample does.

## The mailed link

While "Check your mail" shows and the app is in front, `LoginView` asks the login every 3 seconds, and once on each
return, whether the link was tapped in another browser (`SignInFlow.check()`, R-MAIL-2). The code field works all along.
A form of your own calls `check()` the same way while `listens` is true, until `mailedUntil`.

## What it keeps on the device

In the key store: the sign-in's token, the person's name, ID and address, and, while a mailed code is waited for, what
that step needs: the sign-in can be resumed for 30 minutes, and what is kept for it is removed on "Back", once somebody is
in, or else the next time the form reads it after those 30 minutes. Never a password or a code.

## Build it in

1. Copy this folder to your project, such as `Vendor/Login`, and add it in Xcode: File, Add Package Dependencies, Add Local.
   Take both libraries, `LoginKit` and `LoginUI`.
2. In the login's settings, name your app: `{ name: "iphone", kind: "ios", returns: ["yourapp://login"] }` (`"macos"` for
   the Mac). Register the scheme `yourapp` in the app's Info (URL Types).
3. In your app:

```swift
let store = KeychainStore()
let client = LoginClient(LoginConfiguration(address: URL(string: "https://app.company.com")!, app: "iphone"), store: store)
let session = LoginSession(client, store: store)

LoginView(session: session, options: LoginOptions(returnURL: URL(string: "yourapp://login")))   // while nobody is signed in
AccountView(session: session, webApps: [WebApp(title: "Photos", app: "photos")])                // the account screen
await session.onChange { person in … }                                                          // Person?; see `checked` above
let token = await session.accessToken()                                                          // for your own API
```

`LoginView` takes the mailed links that open the app while it shows. While somebody is signed in, hand them over in one
place of your own, `.onOpenURL { url in Task { sentence = await session.said(link: url) } }`, and show the sentence, as the
sample's home screen does. A second handler would spend the same link twice.

Your API gets `Authorization: Bearer <token>` and asks the login who it is (`login.who(request)` in the host, or
`/api/who` from another server). Keep `session` one for the whole app: a refresh token works once, and `LoginSession`
makes one refresh at a time.

**Leaving ways out.** `LoginOptions(returnURL: …, hidden: ["passkey", "mail"])` hides ways the user would pick, on the
sign-in, sign-up and account screens: "password", "mail" (the emailed link and code), "passkey", "google", "apple",
"facebook". Hiding "apple" hides Google and Facebook too. Give the same `options` to `LoginView` and `AccountView`.
Without "password", "Forgot password?" reads "Can’t get in?" and offers the authenticator app. What the login itself asks
for still comes: a mailed code to confirm an address or in place of the authenticator app's, and the password an account
already has after "It was me". With "mail" hidden, sign-up asks for a password. If the account has no other way to prove itself, a hidden one is offered there. If nothing
is left to press, the screen says so and names `LoginOptions.hidden`: try it once on both sides before you ship.

**The account screen** has four parts, one open at a time: Profile, Ways to sign in, Devices, Security; tabs on the left
on a wide screen, a list on a phone.

**The look** is that of the web pages: soft raised and pressed shapes on a pale sage surface, a coral main button. It is
light only, so the screens ask for the light scheme while they show. `LoginOptions`, in your own code, holds the tint
(yours also colours the main button), the cards' corner radius, one line per way and the return address. Do not edit
this folder.

**Passkeys, Sign in with Apple, mailed links.** Add the capabilities Associated Domains (`webcredentials:company.com`,
`applinks:app.company.com`) and Sign in with Apple, and give the app its `id` and `signer` in the settings (the login's
README says how). For Apple's own sheet, put the app's bundle id under `providers.apple.apps`. In an app from Apple's store
Google and Facebook show only where Apple does (its rule 4.8).

## Update

Each release has `release.json` here: the version, every file with its hash, and what was never run on Apple hardware.
There is no update command in Swift. Watch the [releases](https://github.com/gleb-nikitin/login/releases) and the
[security advisories](https://github.com/gleb-nikitin/login/security/advisories) (GitHub: Watch, Custom, both). When one
appears, compare its version with yours and read whether it concerns you; put the new folder in place of the old one on a branch of its own, run your tests and try the
sign-in by hand.

## The files

- `Package.swift`: the two libraries and the tests.
- `Sources/LoginKit`: `JSON.swift`, `Answer.swift` (the one shape of an answer and what a form shows next), `Client.swift`,
  `Store.swift`, `LoginSession.swift` (tokens, refresh, sign-out), `Flow.swift` (the form), `AccountModel.swift`, `Hints.swift`.
- `Sources/LoginUI`: `LoginView.swift`, `AccountView.swift`, `Fields.swift`, `Sheets.swift`, `Theme.swift`, and
  `Logos.xcassets`: each `Contents.json` with `google.svg`, `apple.svg` and `facebook.svg`, which belong to Google, Apple and
  Meta and are not under this licence.
- `Tests/LoginKitTests`: `swift test` in this folder alone runs `CasesTests.swift` (the contract's cases, from `cases.json`)
  and `FormTests.swift` (what the screens are told, against a played login). `LiveTests.swift` needs a running login: from a
  copy of the whole repository `bun example/apple/test.ts`, else `LOGIN_ADDRESS=… swift test` against your own test server,
  which must have the example's test mailbox at `/mailbox`.
- `release.json`: see Update.
