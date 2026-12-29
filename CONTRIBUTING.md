# Sending a change

Projects that use this code send their changes back here. A copy is never edited: what settings and hooks do not offer
is added here.

A pull request:

- brings one change and names the rule it touches (`login/RULES.md`);
- has a test that fails without it;
- brings pictures, at a narrow and a wide width, if it changes a form;
- only adds to the contract (`login/api.json`) and to the database: a released step never changes;
- passes `bun run check`, which needs no secret. Where there is a chromium, it also tries the example's pages in it. It
  fails on a statement that reads a whole table that grows with the users (`login/test/plans.ts` names the ones allowed to);

It comes under the same licence (Apache-2.0). It is public and shows who uses this code: do not name your product in it.
A hole in security is never a pull request: see `SECURITY.md`.

## Releases, for the maintainer

`bun check.ts release <version>` writes `login/release.json` and `swift/release.json` (a security fix adds
`--security "<range of versions that have the hole>"`, with `--do "<what a project does>"` if taking the release is not all);
commit them, `bun run check`, then push a tag
`v<version>` whose message says what changed, whether it is a security fix, whom it concerns and what to do (`git tag -a`);
GitHub publishes the release from it (`.github/workflows/release.yml`). Within version 1, calls,
fields and tables are only added, so any release goes over any older one.
