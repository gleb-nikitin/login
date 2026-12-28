# The sample app for iPhone and Mac

`App.swift` is one SwiftUI app for both. **It compiles, but has never been run.** `Package.swift` is there so that the
workflow on GitHub can build it. `test.ts` runs the Swift kit's tests against
the example login (needs a Swift toolchain): `bun example/apple/test.ts`.

1. Start the example: `bun example/start.ts`.
2. In Xcode make a new Multiplatform App, add the folder `swift/` as a local package (both libraries), and replace the
   generated app file with `App.swift`.
3. In the target's Info add the URL scheme `company-example`, and allow local networking (`NSAllowsLocalNetworking`):
   the example is plain HTTP on your own machine.
4. Run it on the Mac or a simulator. The mails are at `http://app.company.localhost:4701/mailbox`. A real phone can't reach
   that name: give the example an address of your own network with HTTPS.

Passkeys and Sign in with Apple need your own domain and Apple developer account.
