// What the guide tells a project to copy works as written: the proxy's lines, and the way back from a lost secret file.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { command } from "../command";
import { check, type Settings } from "../settings";
import { host } from "./support";
import { browser } from "./web-support";

const guide = await Bun.file(join(import.meta.dir, "..", "README.md")).text();
/** The fenced block that follows these words. */
const block = (after: string) => guide.slice(guide.indexOf(after)).match(/```\w*\n([\s\S]*?)```/)![1]!;

describe("the guide", () => {
  test("its Caddy lines are lines Caddy reads", async () => {
    const lines = block("Caddy (in front of port 3000");
    // Caddy takes a block only with its braces at the ends of lines; this holds where Caddy is not installed.
    for (const line of lines.split("\n").map((l) => l.trim())) {
      if (line.includes("{")) expect(line).toEndWith("{");
      if (line.includes("}")) expect(line).toBe("}");
    }
    const caddy = process.env.CADDY ?? Bun.which("caddy");
    if (!caddy) return;
    const dir = mkdtempSync(join(tmpdir(), "login-caddy-"));
    writeFileSync(join(dir, "Caddyfile"), lines);
    const adapted = Bun.spawnSync([caddy, "adapt", "--config", join(dir, "Caddyfile"), "--adapter", "caddyfile"]);
    rmSync(dir, { recursive: true });
    expect(adapted.stderr.toString()).not.toContain("Error:");
    expect(adapted.exitCode).toBe(0);
  });

  test("has a refused call say why in the server's output, once a minute, without a word of what was sent", async () => {
    const h = await host();
    const lines: string[] = [], warn = console.warn;
    console.warn = (line: string) => void lines.push(line);
    try {
      await h.call("/api/ways", {}, { app: "nobody-knows" });
      await h.call("/api/ways", {}, { app: "other-made-up" });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("x-app names no app of the settings");
      expect(lines[0]).not.toContain("nobody-knows");
      await h.call("/api/ways", {}, { app: "notes", key: "made-up-key" });
      expect(lines.at(-1)).toContain("x-app-key is not the key of notes");
      expect(lines.join()).not.toContain("made-up-key");
      h.at.now += 61_000;
      await h.call("/api/ways", {}, { app: "nobody-knows" });
      expect(lines).toHaveLength(3);
    } finally {
      console.warn = warn;
      await h.login.stop();
      h.remove();
    }
  });

  test("names every address the login takes", async () => {
    const section = guide.slice(guide.indexOf("### Every address the login takes"), guide.indexOf("**Tags.**"));
    const kit = await Bun.file(join(import.meta.dir, "..", "web", "kit.ts")).text();
    const pages = kit.match(/const PAGES = new Set\(\[([\s\S]*?)\]\)/)![1]!.match(/\/[\w/-]+/g)!;
    const calls = Object.keys((await Bun.file(join(import.meta.dir, "..", "api.json")).json()).paths);
    expect(pages.length).toBeGreaterThan(40);
    expect([...pages, ...calls].filter((path) => !section.includes(`\`${path}\``))).toEqual([]);
  });

  test("its bridge brings a browser of the older login in without a sign-in", async () => {
    // The import goes by the machine's clock, so the server does too.
    const h = await host({ at: { now: Date.now() } });
    const made = join(h.dir, "bridge.ts");
    writeFileSync(made, block("The login's own pages know a browser by the login's cookie"));
    const { bridge } = await import(made);
    const before = process.env.NOTES_KEY;
    process.env.NOTES_KEY = h.key;
    try {
      const settings = {
        company: "Company", contact: "help@company.com", domain: "company.com", loginHost: "login.company.com", proxy: "x-forwarded-for",
        folder: join(h.dir, "data"), secretFile: join(h.dir, "secret"), backupFolder: join(h.dir, "away"),
        apps: [{ name: "notes", kind: "host", address: "https://app.company.com", key: h.key }],
      } as Settings;
      const hooks = { sendMail: async () => {} };
      const file = join(h.dir, "users.jsonl");
      writeFileSync(file, JSON.stringify({ id: "usr_1", email: "rita@company.com", confirmed: true, sessions: [{ id: "old-1", app: "notes", signed_in: h.at.now - 60_000 }] }));
      await h.login.stop();
      await command(["import", file], () => {}, async () => ({ settings: check(settings, hooks), hooks }));
      const again = await host({ dir: h.dir, at: h.at, settings });
      const answers = (await Bun.file(`${file}.answer`).text()).trim().split("\n").map((line) => JSON.parse(line));
      const b = browser({ "https://app.company.com": (req) => again.login.handle(req), "https://login.company.com": (req) => again.login.handle(req) });
      const request = new Request("https://app.company.com/", { headers: { "x-forwarded-for": "198.51.100.7" } });
      const sent = await bridge(again.login, request, answers[0].refresh);
      expect(sent.status).toBe(303);
      const page = await b.visit(sent.headers.get("location")!);
      expect(page.url).toBe("https://app.company.com/account");
      expect(page.text).toContain("rita@company.com");
      // Once: the token is spent.
      again.at.now += 2 * 60_000;
      expect(await bridge(again.login, request, answers[0].refresh)).toBeNull();
      await again.login.stop();
    } finally {
      if (before === undefined) delete process.env.NOTES_KEY;
      else process.env.NOTES_KEY = before;
      h.remove();
    }
  });

  test("its commands for a lost secret file bring the server up again", async () => {
    const first = await host();
    await first.login.stop();
    const settings = {
      company: "Company", contact: "help@company.com", domain: "company.com", loginHost: "login.company.com", proxy: "none",
      folder: join(first.dir, "data"), secretFile: join(first.dir, "secret"), backupFolder: join(first.dir, "away"), apps: [{ name: "phone", kind: "ios" }],
    } as Settings;
    const hooks = { sendMail: async () => {} };
    rmSync(settings.secretFile);
    const section = guide.slice(guide.indexOf("## Settings and the secret"), guide.indexOf("## Backup and restore"));
    const told = [...section.matchAll(/bun login\/command\.ts ([\w-]+)/g)].map((m) => m[1]!);
    expect(told.length).toBeGreaterThan(0);
    for (const name of told) await command([name], () => {}, async () => ({ settings: check(settings, hooks), hooks }));
    const again = await host({ dir: first.dir, at: first.at, settings: { folder: settings.folder, secretFile: settings.secretFile, backupFolder: settings.backupFolder } });
    await again.login.stop();
    again.remove();
  });
});
