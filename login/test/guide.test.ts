// What the guide tells a project to copy works as written: the proxy's lines, and the way back from a lost secret file.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { command } from "../command";
import { check, type Settings } from "../settings";
import { host } from "./support";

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
