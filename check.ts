// The check every change passes: `bun run check`. Also writes a release's list of files: `bun check.ts release 1.0.1`.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { browsers } from "./login/check-app";
import { filesIn, isRange, sha, type Release, type Security } from "./login/update";

const root = import.meta.dir;
const read = (path: string) => readFileSync(join(root, path), "utf8");
function git(...args: string[]): string | null {
  const run = Bun.spawnSync(["git", ...args], { cwd: root });
  return run.exitCode === 0 ? run.stdout.toString().trim() : null;
}
const libraries = (): Record<string, string> => {
  const lock = read("bun.lock");
  return Object.fromEntries(Object.keys(JSON.parse(read("package.json")).dependencies).map((name) => {
    const found = lock.split(`["${name}@`)[1]?.split('"')[0];
    if (!found) throw new Error(`bun.lock has no ${name}: run bun install.`);
    return [name, found];
  }));
};
const listed = (folder: string) => Object.fromEntries(filesIn(join(root, folder)).map((path) => [path, sha(readFileSync(join(root, folder, path)))]));
const manifest = (version: string, security?: Security): Release => ({ version, libraries: libraries(), files: listed("login"), ...(security ? { security } : {}) });
/** A copy of the Swift folder alone still has the contract's cases, for its own tests. */
const cases = "swift/Tests/LoginKitTests/cases.json";
/** The Swift folder's list also says what nobody has run on Apple hardware, and where a newer one is found. */
const swiftManifest = (version: string, security?: Security) => {
  const files = listed("swift");
  return {
    version,
    ...(security ? { security } : {}),
    releases: "https://github.com/gleb-nikitin/login/releases",
    advisories: "https://github.com/gleb-nikitin/login/security/advisories",
    files,
    neverRun: [...Object.keys(files).filter((path) => path.startsWith("Sources/LoginUI/")),
      "Sources/LoginKit/Store.swift: KeychainStore only", "../example/apple/App.swift"],
    neverOnIPhone: Object.keys(files).filter((path) => path.endsWith(".swift")),
  };
};
const lists = { login: manifest, swift: swiftManifest };

/** What of the old contract is gone or changed. A description may change; anything may be added, a required input may not. */
export function broken(old: unknown, now: unknown, at = "", sent = false): string[] {
  if (Array.isArray(old)) {
    if (!Array.isArray(now)) return [at];
    // Each old item is still there in some form.
    return old.flatMap((item, i) => (now.some((other) => !broken(item, other, at, sent).length) ? [] : [`${at}/${i}`]));
  }
  if (old && typeof old === "object") {
    if (!now || typeof now !== "object") return [at];
    const before = old as Record<string, unknown>, after = now as Record<string, unknown>;
    const asked = (of: Record<string, unknown>) => (Array.isArray(of.required) ? (of.required as string[]) : []);
    // What a caller sends may ask for less, what an answer holds may promise more.
    const required = sent ? asked(after).filter((name) => !asked(before).includes(name)) : asked(before).filter((name) => !asked(after).includes(name));
    return [
      ...required.map((name) => `${at}/required ${name}`),
      // Releases up to 1.4 carried `x-phase`, a note on the order of building that no caller reads.
      ...Object.keys(before).filter((key) => !["description", "summary", "required", "x-phase"].includes(key))
        .flatMap((key) => broken(before[key], after[key], `${at}/${key}`, sent || key === "requestBody")),
    ];
  }
  return old === now ? [] : [at];
}

/** The contract with every `$ref` put in its place, so that what a caller sends is compared as sent. */
export function inlined(document: any): unknown {
  const at = (ref: string) => ref.replace(/^#\//, "").split("/").reduce((node, key) => node?.[key], document);
  const walk = (node: any, seen: string[]): any => {
    if (Array.isArray(node)) return node.map((item) => walk(item, seen));
    if (!node || typeof node !== "object") return node;
    const { $ref, ...rest } = node;
    if (typeof $ref === "string" && !seen.includes($ref)) return walk({ ...at($ref), ...rest }, [...seen, $ref]);
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, walk(value, seen)]));
  };
  const { components: { schemas: _, ...components } = {} as any, ...rest } = document;
  return walk({ ...rest, components }, []);
}

/** A port nobody listens on. */
function freePort(): number {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const { port } = server;
  server.stop(true);
  return port!;
}

/** The example, started for one run of `check-app`: the pages and their scripts in a real browser. */
async function tryExample(tmp: string): Promise<number> {
  const data = join(tmp, "example"), ports = { HOST_PORT: String(freePort()), PHOTOS_PORT: String(freePort()), FILES_PORT: String(freePort()) };
  const env = { ...process.env, ...ports, EXAMPLE_DATA: data, TMPDIR: tmp };
  const server = Bun.spawn(["bun", "example/host.ts"], { cwd: root, env, stdout: "ignore", stderr: "inherit" });
  try {
    let up = false;
    for (let i = 0; i < 300 && !up && server.exitCode === null; i++) {
      await Bun.sleep(100);
      up = await fetch(`http://127.0.0.1:${ports.HOST_PORT}/mailbox`).then((r) => r.ok, () => false);
    }
    if (!up) return (steps.push("The example did not start."), console.log("The example did not start."), 1);
    return await Bun.spawn(["bun", "login/check-app.ts", `http://app.company.localhost:${ports.HOST_PORT}`], { cwd: root, env, stdout: "inherit", stderr: "inherit" }).exited;
  } finally {
    server.kill();
    await server.exited;
  }
}

// On GitHub a failed run is also written as `::error::` lines, which show without signing in. Anybody can read them,
// so they name things of this repository only: never a run's output, which can hold a password, an address or a path.
const onGitHub = !!process.env.GITHUB_ACTIONS;
const steps: string[] = [];

/** The failed tests of a JUnit report, by file, line and name. What a test said about its failure is left out. */
export function failedTests(report: string): string[] {
  const plain = (text: string) => text.replace(/&(lt|gt|quot|apos|amp);/g, (_, name) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[name as "lt"]);
  return [...report.matchAll(/<testcase\s([^>]*?)(?<!\/)>([\s\S]*?)<\/testcase>/g)].filter(([, , inside]) => inside!.includes("<failure")).map(([, attributes, inside]) => {
    const of = (name: string) => plain(attributes!.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1] ?? "");
    const type = inside!.match(/<failure type="(\w+)"/)?.[1];
    return `${of("file")}:${of("line")} ${of("name")}${type ? ` (${type})` : ""}`;
  });
}

/** GitHub shows ten of a step's error lines. */
function annotate(found: string[]) {
  const escape = (text: string) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  const all = [...found, ...steps];
  for (const line of all.length > 10 ? [...all.slice(0, 9), `and ${all.length - 9} more`] : all) console.log(`::error::${escape(line)}`);
}

/** The tests in a temp folder of their own: a `login-*` folder left in it is a fault. Then the pages in a browser. */
async function run(): Promise<boolean> {
  const tmp = mkdtempSync(join(tmpdir(), "check-run-"));
  try {
    // Every password is hashed at full cost: about a second on a busy machine, against Bun's 5 seconds a test.
    // Beside the temp folder, not in it: nothing there counts as left behind.
    const report = `${tmp}.xml`;
    const tests = await Bun.spawn(["bun", "test", "--timeout", "30000", "--preload", "./login/test/plans.ts", "./login/test", "./check.test.ts",
      ...(onGitHub ? ["--reporter=junit", `--reporter-outfile=${report}`] : [])], { cwd: root, env: { ...process.env, TMPDIR: tmp }, stdout: "inherit", stderr: "inherit" }).exited;
    if (tests !== 0) {
      const named = existsSync(report) ? failedTests(readFileSync(report, "utf8")) : [];
      steps.push(...(named.length ? named : ["The tests failed and named no test: see the log."]));
    }
    rmSync(report, { force: true });
    const left = readdirSync(tmp).filter((name) => name.startsWith("login-"));
    if (left.length) {
      console.log(`The tests left ${left.length} folders behind, such as ${left[0]}: close what a test opens.`);
      steps.push(`The tests left ${left.length} folders behind.`);
    }
    let pages = 0;
    if (browser()) pages = await tryExample(tmp);
    else console.log("No chromium: the pages were not tried in a browser.");
    if (pages !== 0) steps.push("The pages of the example failed in the browser (check-app): see the log.");
    return tests === 0 && !left.length && pages === 0;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
const browser = () => process.env.CHROMIUM ?? browsers.map((name) => Bun.which(name)).find(Boolean);

/** Text that must never be in a public repository. */
const secrets = [/-----BEGIN [A-Z ]*PRIVATE KEY-----\s*[A-Za-z0-9+/=]{40}/, /\bgh[pousr]_[A-Za-z0-9]{36}/, /\bgithub_pat_[A-Za-z0-9_]{40}/,
  /\bAKIA[0-9A-Z]{16}\b/, /\bAIza[0-9A-Za-z_-]{35}\b/, /\bsk-[A-Za-z0-9_-]{32,}/, /\bxox[baprs]-[0-9A-Za-z-]{20,}/];

async function faults(): Promise<string[]> {
  const found: string[] = [];
  // On GitHub a skipped browser test would pass unseen.
  if (process.env.CI && !browser()) found.push("No chromium found: the tests of the pages in a browser would be skipped.");
  const listed = git("ls-files", "--cached", "--others", "--exclude-standard");
  if (listed === null) return ["This is not a git repository."];
  const files = listed.split("\n").filter((path) => existsSync(join(root, path)) && statSync(join(root, path)).isFile());
  const readmes = files.filter((path) => basename(path) === "README.md").map(read).join("\n");
  for (const path of files) {
    const text = read(path);
    // Two looks: a source file says what it is for, and a README lists the rest.
    if (/\.(ts|js|css|swift)$/.test(path)) {
      if (!/^(\/\/|\/\*)/.test(text)) found.push(`${path}: its first line must say what it is for.`);
    } else if (basename(path) !== "README.md" && !readmes.includes(basename(path))) found.push(`${path}: no README lists it.`);
    if (/(^|\/)\.env($|\.)|\.(pem|key|secret)$/.test(path) || secrets.some((s) => s.test(text))) found.push(`${path}: looks like it holds a secret.`);
  }

  // On a release's own tag the comparison is with the release before it.
  const tag = git("tag", "--points-at", "HEAD", "--list", "v*");
  const last = git("describe", "--tags", "--match", "v*", "--abbrev=0", tag ? "HEAD^" : "HEAD");
  if (last) {
    const api = git("show", `${last}:login/api.json`);
    if (api) for (const at of broken(inlined(JSON.parse(api)), inlined(JSON.parse(read("login/api.json"))))) found.push(`The contract of ${last} is only added to, but changed at ${at}`);
    const migrations = git("show", `${last}:login/db/migrations.ts`);
    if (migrations) {
      const folder = mkdtempSync(join(tmpdir(), "check-"));
      writeFileSync(join(folder, "old.ts"), migrations);
      const before: string[] = (await import(join(folder, "old.ts"))).steps, now: string[] = (await import("./login/db/migrations")).steps;
      rmSync(folder, { recursive: true, force: true });
      before.forEach((step, i) => step !== now[i] && found.push(`Database step ${i + 1} of ${last} was changed: a released step never does.`));
    }
  }

  if (read(cases) !== read("login/cases.json")) found.push(`${cases} differs from login/cases.json: bun check.ts release <version>`);

  // The guide tells a project to add exactly the libraries this was tested with.
  const added = `bun add ${Object.entries(libraries()).map(([name, at]) => `${name}@${at}`).join(" ")}`;
  if (!read("login/README.md").includes(added)) found.push(`login/README.md must say: ${added}`);
  // A security release says so twice: the mark in its list, and the words older copies read at the head of its notes.
  if (tag && existsSync(join(root, "login/release.json"))) {
    const marked = !!(JSON.parse(read("login/release.json")) as Release).security;
    for (const name of tag.split("\n")) {
      const head = git("tag", "-l", "--format=%(contents:subject)", name) ?? "";
      if (marked !== /^security fix/i.test(head)) found.push(marked
        ? `The tag ${name} must begin "Security fix:": release.json is marked, and older copies read only the words.`
        : `The tag ${name} says security fix, but release.json has no mark: bun check.ts release <version> --security "<range>"`);
    }
  }

  // A release's list must be true: on its tag, and as long as nothing has been released.
  if (tag || !git("tag", "--list", "v*")) {
    for (const [folder, list] of Object.entries(lists)) {
      const file = `${folder}/release.json`;
      const written = existsSync(join(root, file)) ? read(file) : "";
      const { version = "", security } = written ? (JSON.parse(written) as Release) : {};
      if (!written || written !== text(list(version, security))) found.push(`${file} differs from the files: bun check.ts release <version>`);
      else if (tag && !tag.split("\n").includes(`v${version}`)) found.push(`The tag ${tag} is not ${file}'s version ${version}.`);
    }
  }
  return found;
}
const text = (release: object) => JSON.stringify(release, null, 1) + "\n";

if (import.meta.main) {
  // Bun in a child that sees this writes `::error` lines of its own, with a failure's values and paths.
  delete process.env.GITHUB_ACTIONS;
  const [command, version, ...more] = process.argv.slice(2);
  if (command === "release") {
    const usage = 'bun check.ts release <version such as 1.0.1> [--security "<range such as < 1.0.1>" [--do "<what to do>"]]';
    if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error(usage);
    const flags: Record<string, string> = {};
    for (let i = 0; i < more.length; i += 2) {
      if (!["--security", "--do"].includes(more[i]!) || !more[i + 1]) throw new Error(usage);
      flags[more[i]!.slice(2)] = more[i + 1]!;
    }
    if ((flags.do && !flags.security) || (flags.security !== undefined && !isRange(flags.security))) throw new Error(usage);
    const security = flags.security ? { affected: flags.security, do: flags.do ?? `Take ${version} in: bun login/update.ts --propose` } : undefined;
    writeFileSync(join(root, cases), read("login/cases.json"));
    for (const [folder, list] of Object.entries(lists)) writeFileSync(join(root, folder, "release.json"), text(list(version!, security)));
    console.log(`Written: login/release.json and swift/release.json ${version}. Commit them, then tag v${version}${security ? ' with notes that begin "Security fix:"' : ""}.`);
  } else {
    const found = await faults();
    for (const line of found) console.log(line);
    const passed = command === "--no-tests" || await run();
    if (found.length || !passed) {
      if (onGitHub) annotate(found);
      process.exit(1);
    }
    console.log("check passed");
  }
}
