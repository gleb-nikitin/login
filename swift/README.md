# The login for iPhone and Mac

Sign-up, sign-in, recovery and the account screen inside your app, in SwiftUI. Your app shows its own screens and talks
to the login on your server; a browser opens only for Google and Facebook. Copy this folder into your project; do not
edit it. iOS 17 and macOS 14 or later, Swift 6. No third-party library. Apache-2.0 (`LICENSE`); `NOTICE` says what is not under it.

## What has been tried, and what has not

| Files | Tried |
|---|---|
| `Sources/LoginKit` (calls, tokens, the form's steps, the account) | tested against a running login and against every case of the contract, on Linux and on a Mac (GitHub's runner). Compiled for iPhone, never run on one. |
| `KeychainStore` in `Sources/LoginKit/Store.swift` | compiles. **Never run.** |
| `Sources/LoginUI` (the screens, the system sheets, the logos) and the sample, `../example/apple/App.swift` | compile for iPhone and Mac. **Never run:** nobody has seen these screens. |

So: build it, run it, and try every way in on a device before you ship. Please send back what you had to change.

## Not ready for production

A review on Linux found these faults in the kit. They are not fixed. Fix them in your copy, or live with them knowingly:

1. If the device's key store loses a write while "Sign out on all devices" fails, the sign-in form shows no warning,
   and other devices stay signed in.
2. If the server cannot be reached while a password change asks for a fresh proof, nothing is shown, and the new
   password stays in the app's memory.
3. After a mailed link is opened while the account screen is up, that screen is stale. Close and reopen it before
   changing anything (pulling to refresh is not enough): "Secure my account" can say a password will keep working
   and then remove it.
4. At start the app shows the remembered name and ID until the server answers, even if the sign-in was ended
   elsewhere, and offline they stay. Never show anything private on the strength of them. The sample offers no
   sign-out when it starts offline.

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
await session.onChange { person in … }                                                          // Person? as it changes
let token = await session.accessToken()                                                          // for your own API
```

`LoginView` takes the mailed links that open the app while it shows. While somebody is signed in, hand them over in one
place of your own, `.onOpenURL { url in Task { sentence = await session.said(link: url) } }`, and show the sentence, as the
sample's home screen does. A second handler would spend the same link twice.

Your API gets `Authorization: Bearer <token>` and asks the login who it is (`login.who(request)` in the host, or
`/api/who` from another server). Keep `session` one for the whole app: a refresh token works once, and `LoginSession`
makes one refresh at a time.

**The look** is `LoginOptions`, in your own code: tint, corner radius, one line per way, the return address. Do not edit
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
