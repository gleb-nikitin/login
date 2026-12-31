# A login you build into your own server

Sign-up, sign-in and account recovery for a company's own apps, in TypeScript on Bun. There is no login server to run:
a project copies the `login/` folder into its code base and starts it inside its own server.

## How it looks

The screens as they come, from the example app. A project can restyle them.

| Sign in, on a computer | Your account |
|---|---|
| <img src="screenshots/sign-in.png" width="420" alt="Sign in: the ways to sign in on the left, email and password on the right"> | <img src="screenshots/account.png" width="420" alt="The account page: its sections on the left, name and email on the right"> |

| Sign up, on a phone | Forgot password, on a phone |
|---|---|
| <img src="screenshots/sign-up-phone.png" width="260" alt="Sign up on a phone: the form on top, the other ways under it"> | <img src="screenshots/forgot-phone.png" width="260" alt="Forgot password on a phone, with the authenticator app as another way"> |

| Here | What it is |
|---|---|
| `login/` | the folder a project copies, from a release. Start at `login/README.md` |
| `swift/` | the folder an iPhone or Mac project copies: the forms and the account screen in SwiftUI. Start at `swift/README.md`, which says it is not ready for production and what was never run on Apple hardware |
| `example/` | a host to start and try, a second web app and a Linux app: `bun example/start.ts`; `example/apple/` the iPhone and Mac sample |
| `screenshots/` | the pictures above |
| `check.ts` | `bun run check`, what every change passes; `bun check.ts release <version>` |
| `.github/workflows/check.yml` | runs that check on GitHub |
| `.github/workflows/release.yml` | publishes a release when a version tag is pushed |
| `package.json`, `bun.lock` | the libraries, pinned |
| `SECURITY.md` | how to report a hole, how fixes are announced |
| `CONTRIBUTING.md` | how to send a change |
| `LICENSE`, `NOTICE` | Apache-2.0; what is not under it |
| `.gitignore`, `example/.gitignore` | what stays out of git |

## Releases

A release is a tag such as `v1.0.0`; its notes say what changed and whether it is a security fix. A project copies
`login/` (an iPhone or Mac app also `swift/`) from a release, keeps it unedited, and checks every day whether a fix concerns it (`login/README.md`, "Updates").
