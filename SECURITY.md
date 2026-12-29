# Security

## Reporting a hole

Use GitHub's private form: the repository's **Security** tab, **Report a vulnerability**. Never open an issue or a pull
request for a hole. A fix and the word about it come out together.

## How fixes reach a project

Each project that copied `login/` runs `bun login/update.ts` every day. It turns red when a fix concerns its copy, and
`bun login/update.ts --propose` puts the new folder on a branch of its own for the project to read and merge.

## For the maintainer: a security release

1. Fix the hole and nothing else, with a test that fails without the fix.
2. `bun check.ts release <next version> --security "< <next version>"`, commit, `bun run check`.
3. Push a tag `v<version>` (`git tag -a`); GitHub publishes the release from it. The tag's message starts with `Security fix:` and says whom it concerns and what to do.
4. Publish a security advisory: affected versions as a range such as `< 1.0.1`, the patched version `1.0.1`, and the
   settings it concerns. Lock the release (immutable releases, in the repository's settings).

A release with a fix that only raises a library changes `package.json` and `bun.lock`, and `release.json` with them.
