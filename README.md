# A login you build into your own server

Sign-up, sign-in and account recovery for a company's own apps, in TypeScript on Bun. There is no login server to run:
a project copies the `login/` folder into its code base and starts it inside its own server.

| Here | What it is |
|---|---|
| `login/` | the folder a project copies, from a release. Start at `login/README.md` |
| `swift/` | the folder an iPhone or Mac project copies: the forms and the account screen in SwiftUI. Start at `swift/README.md`, which says it is not ready for production and what was never tried on Apple hardware |
| `example/` | a host to start and try, a second web app and a Linux app: `bun example/start.ts`; `example/apple/` the iPhone and Mac sample |
| `check.ts` | `bun run check`, what every change passes; `bun check.ts release <version>` |
| `.github/workflows/check.yml` | runs that check on GitHub |
| `package.json`, `bun.lock` | the libraries, pinned |
| `SECURITY.md` | how to report a hole, how fixes are announced |
| `CONTRIBUTING.md` | how to send a change |
| `LICENSE`, `NOTICE` | Apache-2.0; what is not under it |
| `.gitignore`, `example/.gitignore` | what stays out of git |

## Releases

A release is a tag such as `v1.0.0`; its notes say what changed and whether it is a security fix. A project copies
`login/` (an iPhone or Mac app also `swift/`) from a release, keeps it unedited, and checks every day whether a fix concerns it (`login/README.md`, "Updates").
