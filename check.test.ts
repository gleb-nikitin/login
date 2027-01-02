// The check itself: what counts as a broken contract, and what a release's own tag is compared with.
import { afterAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { broken, failedTests, inlined } from "./check";

const made: string[] = [];
afterAll(() => made.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const contract = (required: string[]) => ({
  paths: { "/a": { post: { requestBody: { content: { "application/json": { schema: { type: "object", properties: { source: { $ref: "#/components/schemas/Source" } } } } } } } } },
  components: { schemas: { Source: { type: "object", required, properties: { utm_source: { type: "string" }, utm_medium: { type: "string" } } } } },
});

test("an input made required behind a $ref breaks the contract; a looser one does not", () => {
  expect(broken(inlined(contract([])), inlined(contract(["utm_medium"])))).toHaveLength(1);
  expect(broken(inlined(contract(["utm_source"])), inlined(contract([])))).toEqual([]);
});

test("on a release tag the comparison is with the release before", () => {
  const root = mkdtempSync(join(tmpdir(), "check-test-"));
  made.push(root);
  const run = (cwd: string, ...args: string[]) => Bun.spawnSync(args, { cwd });
  const git = (...args: string[]) => expect(run(root, "git", "-c", "user.name=t", "-c", "user.email=t@localhost", ...args).exitCode).toBe(0);
  const tracked = Bun.spawnSync(["git", "ls-files", "--cached", "--others", "--exclude-standard"], { cwd: import.meta.dir }).stdout.toString();
  for (const path of tracked.split("\n").filter(Boolean)) cpSync(join(import.meta.dir, path), join(root, path), { recursive: true });
  const release = (version: string) => {
    expect(run(root, "bun", "check.ts", "release", version).exitCode).toBe(0);
    git("add", "-A");
    git("commit", "-qm", version);
    git("tag", `v${version}`);
  };
  git("init", "-q");
  release("1.0.0");
  const migrations = join(root, "login/db/migrations.ts");
  writeFileSync(migrations, readFileSync(migrations, "utf8").replace("CREATE TABLE ", "CREATE TABLE  "));
  release("1.0.1");
  const checked = run(root, "bun", "check.ts", "--no-tests");
  expect(checked.exitCode).toBe(1);
  expect(checked.stdout.toString()).toContain("Database step 1 of v1.0.0 was changed");
}, 60_000);

test("what GitHub shows of a failed test names the test, and nothing it printed or was told", () => {
  const folder = mkdtempSync(join(tmpdir(), "check-report-"));
  try {
    writeFileSync(join(folder, "a.test.ts"), `import { describe, expect, test } from "bun:test";
describe("sign-up <here>", () => {
  test("keeps 'its' word", () => { console.log("(fail) rita@company.com"); expect("lighthouse keeper").toBe("other"); });
  test("is quick", async () => { await Bun.sleep(100); }, 10);
  test("passes", () => {});
});
test("throws", () => { throw new Error("mail rita@company.com from /home/rita"); });
`);
    Bun.spawnSync(["bun", "test", "./a.test.ts", "--reporter=junit", "--reporter-outfile=report.xml"], { cwd: folder });
    expect(failedTests(readFileSync(join(folder, "report.xml"), "utf8"))).toEqual([
      "a.test.ts:3 keeps 'its' word (AssertionError)",
      "a.test.ts:4 is quick (TimeoutError)",
      "a.test.ts:7 throws (Error)",
    ]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
