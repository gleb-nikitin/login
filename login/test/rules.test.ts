// What holds for the code as a whole: who writes what, who starts a session, and what never reaches a log.
import { describe, expect, spyOn, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { host } from "./support";

const root = join(import.meta.dir, "..");
const sources = (readdirSync(root, { recursive: true }) as string[])
  .filter((file) => file.endsWith(".ts") && !file.startsWith("test/") && !file.includes("node_modules"))
  .map((file) => ({ file, text: readFileSync(join(root, file), "utf8") }));

describe("the code", () => {
  test("every source file says in its first line what it is for", () => {
    for (const { file, text } of sources) expect(text.split("\n")[0], file).toMatch(/^\/\/ \S/);
  });

  test("each table has one file that writes it", () => {
    const writers = new Map<string, Set<string>>();
    for (const { file, text } of sources) {
      // The kit's own web.db is another database, and migrations only make tables.
      if (file === "db/migrations.ts" || file === "web/store.ts") continue;
      for (const [, table] of text.matchAll(/(?:INSERT(?: OR IGNORE)? INTO|UPDATE|DELETE FROM) ([a-z_]+)\b/g))
        writers.set(table!, (writers.get(table!) ?? new Set()).add(file));
    }
    // `meta` belongs to the folder db/, which also restores.
    writers.delete("meta");
    for (const [table, files] of writers) expect([...files], table).toHaveLength(1);
  });

  test("only sign-in.ts starts a session, and the import (R-IN-1)", () => {
    // By whatever name the sessions are held: a start takes the account it is for.
    const starting = sources.filter(({ text }) => /sessions\.start\b|\.start\(\s*\{\s*account\b/.test(text)).map((s) => s.file).sort();
    expect(starting).toEqual(["db/import.ts", "sign-in.ts"]);
  });

  test("no password, code or token typed reaches a log or the server's output (R-APP-6, R-LOG-1)", async () => {
    const said: unknown[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) => spyOn(console, name).mockImplementation((...all) => void said.push(...all)));
    const h = await host();
    const password = "a very particular passphrase", wrong = "another particular passphrase";
    const made = await h.call("/api/sign-up", { email: "rita@company.com", password });
    await h.call("/api/sign-in/password", { email: "rita@company.com", password: wrong });
    await h.call("/api/sign-in/code", { email: "rita@company.com" });
    await h.login.tick();
    const code = h.code("rita@company.com");
    await h.call("/api/code", { signIn: "sin_nothing.here", code });
    await h.login.stop();
    const log = ["log.db", "log.db-wal"].map((f) => {
      try {
        return readFileSync(join(h.dir, "data", f)).toString("latin1");
      } catch {
        return "";
      }
    }).join("");
    for (const secret of [password, wrong, code, made.done.session.access, made.done.session.refresh, "rita@company.com", "198.51.100.1"]) {
      expect(log).not.toContain(secret);
      expect(said.join(" ")).not.toContain(secret);
    }
    spies.forEach((s) => s.mockRestore());
    h.remove();
  });
});
