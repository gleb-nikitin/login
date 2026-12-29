// Looks on GitHub for security fixes that concern this copy, finds edits in it, and puts a new release on a branch: bun login/update.ts [--pin | --propose]
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";

const repo = "gleb-nikitin/login";
export type GitHub = { api: string; raw: string };
const github: GitHub = { api: `https://api.github.com/repos/${repo}`, raw: `https://raw.githubusercontent.com/${repo}` };

/** A release that fixes a hole says so in its own list: which versions have it, and what a project does about it. */
export type Security = { affected: string; do: string };
export type Release = { version: string; libraries: Record<string, string>; files: Record<string, string>; security?: Security };

class Stop extends Error {}
export const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

/** Every file of a folder that belongs to it, as paths inside it. `release.json` lists these and not itself. */
export function filesIn(folder: string, at = ""): string[] {
  return readdirSync(join(folder, at), { withFileTypes: true }).flatMap((entry) => {
    const path = at ? `${at}/${entry.name}` : entry.name;
    if (["node_modules", ".data", ".build", ".swiftpm", ".DS_Store"].includes(entry.name) || path === "release.json") return [];
    return entry.isDirectory() ? filesIn(folder, path) : [path];
  }).sort();
}

const version = (text: unknown) => {
  const found = /^v?(\d+\.\d+\.\d+)$/.exec(String(text).trim());
  return found ? found[1]! : null;
};
const order = (a: string, b: string) => Bun.semver.order(a, b);
/** A range such as ">= 1.0.0, < 1.4.1", part by part. */
const rangePart = /^\s*(<=|>=|<|>|=)?\s*v?(\d+\.\d+\.\d+)\s*$/;
export const isRange = (range: unknown) => typeof range === "string" && range.split(",").every((part) => rangePart.test(part));
const libraryName = /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;
/** Words from GitHub are data for the reader, never lines of this check: on one line, in quotes, cut short. */
const quoted = (text: unknown) => JSON.stringify(String(text ?? "").replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ").trim().slice(0, 300));

/** A path from a downloaded list is used only if it stays inside the folder and touches nothing of git. */
const safe = (path: string) => !/^\/|\\|[\x00-\x1f\x7f]/.test(path) && path.split("/").every((part) => part && part !== "." && part !== ".." && part.toLowerCase() !== ".git");

function read(text: string): Release {
  const it = JSON.parse(text) as Release;
  if (!version(it.version) || typeof it.files !== "object" || typeof it.libraries !== "object") throw new Stop("A release.json is not one.");
  const bad = Object.keys(it.files).find((path) => !safe(path));
  if (bad !== undefined) throw new Stop(`A release.json names a path outside its folder: ${quoted(bad)}`);
  // These are printed as commands to run.
  const odd = Object.entries(it.libraries).find(([name, at]) => !libraryName.test(name) || typeof at !== "string" || !/^\d+\.\d+\.\d+$/.test(at));
  if (odd) throw new Stop(`A release.json names a library or a version that is none: ${quoted(odd.join(" "))}`);
  if (it.security !== undefined && (!isRange(it.security?.affected) || typeof it.security.do !== "string")) throw new Stop("A release.json has a security mark that can't be read.");
  return it;
}

async function get(url: string, from: GitHub): Promise<Response> {
  // A token raises GitHub's limit of 60 requests an hour per address. It goes to the API and nowhere else.
  const token = new URL(url).origin === new URL(from.api).origin && /^\/(api\/|repos\/|repositories\/)/.test(new URL(url).pathname) ? process.env.GITHUB_TOKEN : undefined;
  let answer: Response;
  try {
    answer = await fetch(url, {
      headers: { "user-agent": "update-check", accept: "application/vnd.github+json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Stop(`GitHub did not answer (${new URL(url).host}). That is never "no fix": run this again.`);
  }
  if (!answer.ok) throw new Stop(`GitHub answered ${answer.status} for ${url}. That is never "no fix": run this again.${answer.status === 403 || answer.status === 429 ? " GitHub limits how often one address asks: set GITHUB_TOKEN." : ""}`);
  return answer;
}
async function all(url: string, from: GitHub): Promise<any[]> {
  const found: any[] = [];
  let next: string | undefined = `${url}?per_page=100`;
  for (let page = 0; next && page < 20; page++) {
    const answer = await get(next, from);
    found.push(...((await answer.json()) as any[]));
    next = /<([^>]+)>;\s*rel="next"/.exec(answer.headers.get("link") ?? "")?.[1];
  }
  if (next) throw new Stop("GitHub's list is longer than this check reads.");
  return found;
}

/** Whether a version is in an advisory's range, such as ">= 1.0.0, < 1.4.1". What cannot be read counts as in it. */
export function inRange(at: string, range: unknown): boolean {
  return String(range ?? "").split(",").every((part) => {
    const found = rangePart.exec(part);
    if (!found) return true;
    const way = found[1] ?? "=", d = order(at, found[2]!);
    return way === "<" ? d < 0 : way === "<=" ? d <= 0 : way === ">" ? d > 0 : way === ">=" ? d >= 0 : d === 0;
  });
}

/** The edits in a copy: what the next update would wipe out. A file that was left out when it was pinned is none. */
function edits(folder: string, mine: Release, pin: string): string[] {
  const found: string[] = [];
  const pinFile = `${folder}.pin`;
  const [digest, ...rest] = existsSync(pinFile) ? readFileSync(pinFile, "utf8").trim().split("\n") : [];
  if (digest === undefined) found.push(`There is no ${basename(pinFile)}. Review the copy, then: bun ${basename(folder)}/update.ts --pin`);
  else if (digest !== pin) found.push(`release.json is not the one ${basename(pinFile)} was made for.`);
  else {
    const left = new Set(rest.map((line) => line.replace(/^without /, "")));
    for (const path of missing(folder, mine)) if (!left.has(path)) found.push(`Removed from the copy: ${quoted(path)}`);
  }
  for (const path of filesIn(folder)) {
    if (!(path in mine.files)) found.push(`Added to the copy: ${quoted(path)}`);
    else if (sha(readFileSync(join(folder, path))) !== mine.files[path]) found.push(`Edited in the copy: ${quoted(path)}`);
  }
  return found;
}

const missing = (folder: string, mine: Release) => Object.keys(mine.files).filter((path) => !existsSync(join(folder, path)));

/**
 * The versions of one library the project's lock file holds, or null without a lock file. A lock file that can't be read,
 * or names the library in a way that is no version, is never taken as "safe".
 */
function locked(folder: string, library: string): string[] | null {
  for (let at = dirname(folder); ; at = dirname(at)) {
    const file = join(at, "bun.lock");
    if (existsSync(file)) {
      const unreadable = () => new Stop(`${file} can't be read, so the version of ${library} in it is unknown.`);
      let packages: unknown;
      try {
        packages = (Bun.JSONC.parse(readFileSync(file, "utf8")) as { packages?: unknown }).packages;
      } catch {
        throw unreadable();
      }
      if (!packages || typeof packages !== "object") throw unreadable();
      return Object.values(packages).flatMap((entry) => {
        if (!Array.isArray(entry) || typeof entry[0] !== "string") throw unreadable();
        if (!entry[0].startsWith(`${library}@`)) return [];
        const found = version(entry[0].slice(library.length + 1));
        if (!found) throw unreadable();
        return [found];
      });
    }
    if (dirname(at) === at) return null;
  }
}

type Found = { version: string; notes: string };
async function published(from: GitHub): Promise<Found[]> {
  return (await all(`${from.api}/releases`, from))
    .filter((r) => !r.draft && !r.prerelease && version(r.tag_name))
    .map((r) => ({ version: version(r.tag_name)!, notes: String(r.body ?? "") }))
    .sort((a, b) => order(a.version, b.version));
}
const releaseAt = async (from: GitHub, at: string) => {
  const text = await (await get(`${from.raw}/v${at}/login/release.json`, from)).text();
  const it = read(text);
  if (version(it.version) !== at) throw new Stop(`The release v${at} calls itself ${it.version}.`);
  return { text, it };
};

/** The fixes that concern this copy, one sentence each. */
async function concerns(folder: string, mine: Release, releases: Found[], from: GitHub): Promise<string[]> {
  // A fix is named by an advisory, by the release's own mark, or else by notes that begin "Security fix". One never takes
  // away another: the fix concerns the copy if any of them says so.
  const fixes = new Map<string, { affected: boolean; concerning: Set<string>; all: Set<string> }>();
  const fix = (at: string, affected: boolean, why: string) => {
    const known = fixes.get(at) ?? fixes.set(at, { affected: false, concerning: new Set(), all: new Set() }).get(at)!;
    known.affected ||= affected;
    known.all.add(why);
    if (affected) known.concerning.add(why);
  };
  const found: string[] = [];
  const read = new Map<string, Release>();
  const listOf = async (at: string) => read.get(at) ?? read.set(at, (await releaseAt(from, at)).it).get(at)!;
  for (const advisory of await all(`${from.api}/security-advisories`, from)) {
    if (advisory.state && advisory.state !== "published") continue;
    for (const hole of advisory.vulnerabilities ?? []) {
      const affected = inRange(mine.version, hole.vulnerable_version_range);
      const patched = String(hole.patched_versions ?? "").split(",").map((v) => version(v.replace(/[<>= ]/g, ""))).filter((v) => v !== null);
      const why = `Advisory ${quoted(advisory.ghsa_id)}: ${quoted(advisory.summary)} ${quoted(advisory.html_url)}`;
      const out = patched.filter((v) => releases.some((r) => r.version === v));
      if (!out.length && affected) found.push(`A hole with no released fix yet. ${why}`);
      for (const v of out) fix(v, affected, why);
    }
  }
  for (const r of releases) {
    const { security } = await listOf(r.version);
    if (security) fix(r.version, inRange(mine.version, security.affected), `The release says: ${quoted(security.do)}`);
    // The notes are an estimate, for a release that nothing else speaks of.
    else if (!fixes.has(r.version) && /^\W*security fix/i.test(r.notes)) fix(r.version, order(mine.version, r.version) < 0, `The release's notes say: ${quoted(r.notes.trim().split("\n")[0])}`);
  }
  for (const [fixed, { affected, concerning, all: reasons }] of [...fixes].sort((a, b) => order(a[0], b[0]))) {
    const why = [...(concerning.size ? concerning : reasons)].join(" ");
    const i = releases.findIndex((r) => r.version === fixed);
    const now = await listOf(fixed), before = i > 0 ? await listOf(releases[i - 1]!.version) : null;
    if (affected) {
      const changed = Object.keys({ ...before?.files, ...now.files }).filter((path) => before?.files[path] !== now.files[path]);
      // Held: the copy has the file, or the fix adds one to a folder the copy has.
      const held = changed.filter((path) => existsSync(join(folder, path)) || (!before?.files[path] && existsSync(join(folder, dirname(path)))));
      if (held.length) found.push(`Fixed in ${fixed}, which changes ${held.slice(0, 3).map(quoted).join(", ")}${held.length > 3 ? " and more" : ""}. ${why}`);
    }
    // Every library the fix lists, also one the release before did not name: an indirect one may be listed to raise it.
    for (const [library, wanted] of Object.entries(now.libraries)) {
      const have = locked(folder, library);
      if (have === null) found.push(`Fixed in ${fixed} by ${library} ${wanted}, and there is no bun.lock to check. ${why}`);
      else if (have.some((v) => order(v, wanted) < 0)) found.push(`Raise ${library} to ${wanted}: bun add ${library}@${wanted} (fixed in ${fixed}). ${why}`);
    }
  }
  return found;
}

async function git(at: string, args: string[], input?: Uint8Array, env: Record<string, string> = {}): Promise<string> {
  const run = Bun.spawn(["git", ...args], { cwd: at, stdin: input ?? "ignore", stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
  const [out, error, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  if (code !== 0) throw new Stop(`git ${args[0]} failed: ${error.trim()}`);
  return out.trim();
}

/** Commits the new release's folder and pin on a branch of its own, without touching the files at hand. Runs nothing it downloads. */
async function propose(folder: string, mine: Release, from: GitHub, say: (line: string) => void) {
  const newest = (await published(from)).at(-1);
  if (!newest || order(newest.version, mine.version) <= 0) return say(`No release is newer than ${mine.version}.`);
  const top = await git(folder, ["rev-parse", "--show-toplevel"]);
  const inside = relative(realpathSync(top), realpathSync(folder));
  const branch = `${basename(folder)}-${newest.version}`;
  await git(top, ["var", "GIT_COMMITTER_IDENT"]).catch(() => {
    throw new Stop("Git has no name to commit with here. Set one (git config user.name and git config user.email), then run this again.");
  });
  if (await git(top, ["branch", "--list", branch])) return say(`The branch ${branch} is there already. Read it, run the tests, merge it.`);

  const next = await releaseAt(from, newest.version);
  const files = new Map<string, Uint8Array>();
  for (const [path, digest] of Object.entries(next.it.files)) {
    const bytes = new Uint8Array(await (await get(`${from.raw}/v${newest.version}/login/${path.split("/").map(encodeURIComponent).join("/")}`, from)).arrayBuffer());
    if (sha(bytes) !== digest) throw new Stop(`${quoted(path)} of ${newest.version} differs from the release's own release.json. Nothing was changed.`);
    files.set(path, bytes);
  }
  files.set("release.json", new TextEncoder().encode(next.text));

  const temporary = mkdtempSync(join(tmpdir(), "update-"));
  try {
    const env = { GIT_INDEX_FILE: join(temporary, "index") };
    await git(top, ["read-tree", "HEAD"], undefined, env);
    await git(top, ["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", inside], undefined, env);
    const put = async (path: string, bytes: Uint8Array) => {
      const id = await git(top, ["hash-object", "-w", "--no-filters", "--stdin"], bytes);
      await git(top, ["update-index", "--add", "--cacheinfo", `100644,${id},${path}`], undefined, env);
    };
    for (const [path, bytes] of files) await put(`${inside}/${path}`, bytes);
    await put(`${inside}.pin`, new TextEncoder().encode(`${sha(next.text)}\n`));
    const tree = await git(top, ["write-tree"], undefined, env);
    const commit = await git(top, ["commit-tree", tree, "-p", "HEAD", "-m", `${basename(folder)}: ${mine.version} to ${newest.version}`]);
    await git(top, ["update-ref", `refs/heads/${branch}`, commit, ""]);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  say(`${newest.version} is on the branch ${branch}. Read the change (git diff HEAD...${branch}), merge it, raise the libraries, run the tests.`);
  for (const [library, wanted] of Object.entries(next.it.libraries)) if (mine.libraries[library] !== wanted) say(`  bun add ${library}@${wanted}`);
}

/** The exit code: 0 when nothing is wrong. `folder` and `from` are for the tests. */
export async function update(args: string[], say: (line: string) => void, folder = import.meta.dir, from: GitHub = github): Promise<number> {
  try {
    const file = join(folder, "release.json");
    if (!existsSync(file)) throw new Stop("This folder has no release.json: take the copy from a release.");
    const text = readFileSync(file, "utf8"), mine = read(text);
    if (args[0] === "--pin") {
      const wrong = edits(folder, mine, sha(text)).filter((line) => !/release\.json|There is no|^Removed from/.test(line));
      if (wrong.length) throw new Stop(`Not pinned, the folder is not the release:\n${wrong.join("\n")}`);
      writeFileSync(`${folder}.pin`, [sha(text), ...missing(folder, mine).map((path) => `without ${path}`), ""].join("\n"));
      say(`Pinned ${mine.version} in ${basename(folder)}.pin. Commit it with the folder.`);
      return 0;
    }
    if (args[0] === "--propose") {
      await propose(folder, mine, from, say);
      return 0;
    }
    if (args.length) throw new Stop("bun login/update.ts [--pin | --propose]");
    let bad = false;
    for (const line of edits(folder, mine, sha(text))) (say(line), (bad = true));
    const releases = await published(from);
    // A version nobody published can't be checked: that is never "no fix".
    if (!releases.some((r) => r.version === mine.version)) (say(`${mine.version} is not among GitHub's releases, so this copy can't be checked against them. Take a release.`), (bad = true));
    for (const line of await concerns(folder, mine, releases, from)) (say(line), (bad = true));
    const newer = releases.filter((r) => order(r.version, mine.version) > 0).map((r) => r.version);
    if (newer.length) say(`Newer than this copy (${mine.version}): ${newer.join(", ")}. Take the newest in with --propose.`);
    if (!bad) say(`${mine.version}: no security fix concerns this copy, and it has no edits.`);
    return bad ? 1 : 0;
  } catch (error) {
    say(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (import.meta.main) process.exit(await update(process.argv.slice(2), console.log));
