// It keeps running and says what is wrong: nothing outside holds it up, a wrong setting is named, a page that fails
// says so and no more (R-APP-7, R-LOG-1, R-RST-1, R-SEC-4).
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { timed } from "../db/backup";
import { makeSecretFile } from "../db/keys";
import { within } from "../follow";
import { openLog } from "../log";
import type { Backups, Settings } from "../settings";
import { check } from "../settings";
import { command } from "../command";
import { host, minute } from "./support";
import { rmSync } from "node:fs";
import { browser, closesAfterEach, HOST, world } from "./web-support";

closesAfterEach();
const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});
const never = new Promise<never>(() => {});
const until = async (seen: () => boolean) => {
  for (let i = 0; i < 100 && !seen(); i++) await Bun.sleep(50);
  return seen();
};

describe("nothing outside holds the login up", () => {
  test("a call that never answers fails after its time", async () => {
    await expect(within(20, never)).rejects.toThrow("Timeout");
    const hangs: Backups = { put: () => never, list: () => never, fetch: () => never, delete: () => never };
    const t = timed(hangs, 20);
    for (const call of [() => t.list(), () => t.put("a", "b"), () => t.fetch("a", "b"), () => t.delete("a")]) await expect(call()).rejects.toThrow("Timeout");
  });

  test("mails that never leave hold up no backup, and a place for backups that hangs holds up no mail", async () => {
    let backups = 0;
    const stored: string[] = [];
    const slowMail = await host({ send: () => never, settings: { backupFolder: undefined, backupMinutes: 1 }, hooks: {
      backups: { put: async (name) => { backups++; stored.push(name); }, list: async () => stored, fetch: async () => {}, delete: async () => {} },
    } });
    // Their work never ends, so they are not stopped: only their folders go.
    closing.push(async () => slowMail.remove());
    await slowMail.call("/api/sign-in/code", { email: "rita@company.com" });
    void slowMail.login.tick();
    expect(await until(() => backups === 1)).toBe(true);

    let listed = 0;
    const hanging = await host({ settings: { backupFolder: undefined, backupMinutes: 1 }, hooks: {
      backups: { put: () => never, list: async () => (listed++ ? never : []), fetch: () => never, delete: () => never },
    } });
    closing.push(async () => hanging.remove());
    void hanging.login.tick();
    await until(() => listed > 1);
    hanging.at.now += minute;
    await hanging.call("/api/sign-in/code", { email: "rita@company.com" });
    void hanging.login.tick();
    expect(await until(() => hanging.mails.length === 1)).toBe(true);
  }, 60_000);
});

describe("a wrong setting is said at the start", () => {
  const good = { company: "C", contact: "help@company.com", domain: "company.com", loginHost: "login.company.com", proxy: "none",
    folder: "/tmp/x", secretFile: "/tmp/y", backupFolder: "/tmp/z", apps: [{ name: "phone", kind: "ios" }] } as Settings;
  const hooks = { sendMail: async () => {} };
  test("an unknown setting, app field, kind, provider or hook is named; so is a second host", () => {
    expect(() => check(good, hooks)).not.toThrow();
    for (const [change, name] of [
      [{ signup: false }, "signup"],
      [{ apps: [{ name: "phone", kind: "iphone" }] }, "apps.phone.kind"],
      [{ apps: [{ name: "phone", kind: "ios", return: [] }] }, "apps.phone.return"],
      [{ providers: { github: {} } }, "providers.github"],
      [{ providers: { google: { clientID: "x" } } }, "providers.google.clientID"],
      [{ apps: [{ name: "a", kind: "host", address: "https://a.company.com" }, { name: "b", kind: "host", address: "https://b.company.com" }] }, "apps"],
      [{ trustedNetworks: ["office"] }, "trustedNetworks"],
      [{ trustedNetworks: ["10.0.0.0/40"] }, "trustedNetworks"],
    ] as const) expect(() => check({ ...good, ...change } as any, hooks)).toThrow(name);
    expect(() => check(good, { ...hooks, sendSms: () => {} } as any)).toThrow("sendSms");
  });

  test("another secret file than the database was made with stops the start, until it is given up", async () => {
    const h = await host();
    await h.login.stop();
    closing.push(async () => h.remove());
    rmSync(join(h.dir, "secret"));
    makeSecretFile(join(h.dir, "secret"));
    await expect(host({ dir: h.dir, at: h.at })).rejects.toThrow("not the secret file");
    const settings = check({ ...good, folder: join(h.dir, "data"), secretFile: join(h.dir, "secret"), backupFolder: join(h.dir, "away") }, hooks);
    const load = async () => ({ settings, hooks });
    await expect(command(["setup-link", "a@company.com"], () => {}, load)).rejects.toThrow("not the secret file");
    const said: string[] = [];
    await command(["forget-secret"], (line) => said.push(line), load);
    expect(said[0]).toContain("The next start takes");
    const again = await host({ dir: h.dir, at: h.at });
    await again.login.stop();
  });
});

describe("the log's limit holds as rows are written (R-LOG-1)", () => {
  test("no need to wait for the daily tidying", async () => {
    const h = await host();
    closing.push(async () => { await h.login.stop(); h.remove(); });
    let at = Date.UTC(2026, 0, 1);
    const log = openLog(join(h.dir, "small.db"), { days: 30, rows: 50 }, () => at++);
    for (let i = 0; i < 400; i++) log.record({ app: "a", name: "n", result: "done", ms: 1 });
    log.flush();
    expect(log.rows().length).toBeLessThanOrEqual(51);
    // Every one is counted for its day, those cut included.
    expect(log.days().reduce((n, d) => n + d.count, 0)).toBe(400);
    log.close();
  });
});

describe("a page that fails", () => {
  test("says so and no more, and the operators get a fault", async () => {
    const w = await world(), b = browser(w.sites);
    await w.confirmed(b);
    const page = await b.send(`${HOST}/account/profile`);
    const form = { form: page.text.match(/name="form" value="([^"]+)"/)![1]!, as: page.text.match(/name="as" value="([^"]+)"/)![1]! };
    // Letters outside plain text in an address, and in where to go next.
    const changed = await b.send(`${HOST}/account/email`, { form: { ...form, email: "josé@company.com", accept: "" } });
    expect(changed.status).not.toBe(500);
    expect((await b.send(`${HOST}/check-mail`)).status).toBeLessThan(500);
    const next = await b.send(`${HOST}/sign-in?next=%2F%D0%B7%D0%B0%D0%BC%D0%B5%D1%82%D0%BA%D0%B8`);
    expect(next.to).toBe("/%D0%B7%D0%B0%D0%BC%D0%B5%D1%82%D0%BA%D0%B8");
    const odd = await b.send(`${HOST}/sign-in`, { form: { form: "é".repeat(24), email: "a@b.co" } });
    expect(odd.status).toBe(403);
    const db = new Database(join(w.dir, "data", "login.db"));
    db.run("ALTER TABLE sessions RENAME TO gone");
    db.close();
    const broke = await b.send(`${HOST}/account`);
    expect(broke.status).toBe(500);
    expect(broke.text).toContain("Something went wrong. Try again.");
    expect(broke.text).not.toMatch(/sessions|SQLite|kit\.ts/);
    await w.login.tick();
    const log = new Database(join(w.dir, "data", "log.db"), { readonly: true });
    expect(log.query("SELECT count(*) n FROM rows WHERE fault IS NOT NULL AND result = '500'").get()).toEqual({ n: 1 });
    log.close();
  });
});
