// What the tests share: a throwaway database with a clock the test moves.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type Db } from "../db";
import { makeSecretFile, openKeys, type Keys } from "../db/keys";
import { createLogin } from "../index";
import type { Letter } from "../mail";
import { defaults, type Hooks, type Limits, type Settings } from "../settings";

export const minute = 60_000, hour = 60 * minute, day = 24 * hour;

export function world() {
  const dir = mkdtempSync(join(tmpdir(), "login-"));
  let at = Date.UTC(2026, 0, 1);
  const clock = { now: () => at, wait: (ms: number) => { at += ms; } };
  const secret = join(dir, "secret");
  makeSecretFile(secret);
  const keys: Keys = openKeys(secret);
  const limits: Limits = structuredClone(defaults);
  const db: Db = openDb(join(dir, "login.db"), clock.now);
  return { dir, db, keys, limits, clock, secret, close: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}
export type World = ReturnType<typeof world>;

/** Who asks for a password's work: an account and the network it comes from. */
export const asker = (account = "usr_1", network = "10.0.0.1") => ({ account, networks: { own: network, wider: null } });

export function account(w: World, email: string | null = "rita@company.com", confirmed = true): string {
  const id = w.db.newId("usr");
  w.db.tx(() => {
    w.db.run("INSERT INTO accounts (id, email, email_norm, confirmed_at, created_at) VALUES (?, ?, ?, ?, ?)", id, email, email, confirmed ? w.db.now() : null, w.db.now());
  });
  return id;
}

/** A login on its own folder that a test can stop and start again, with the calls of the contract at hand. */
export async function host(options: {
  dir?: string; at?: { now: number }; send?: (letter: Letter) => Promise<void>; hooks?: Partial<Hooks>; settings?: Partial<Settings>;
} = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "login-host-")), at = options.at ?? { now: Date.UTC(2026, 0, 1) };
  if (!options.dir) {
    makeSecretFile(join(dir, "secret"));
    mkdirSync(join(dir, "away"));
  }
  const mails: Letter[] = [];
  const key = "k".repeat(40);
  const remove = () => rmSync(dir, { recursive: true, force: true });
  const login = await createLogin({
    company: "Company", contact: "help@company.com", domain: "company.com", loginHost: "login.company.com", proxy: "x-forwarded-for",
    folder: join(dir, "data"), secretFile: join(dir, "secret"), backupFolder: join(dir, "away"), backupMinutes: 1e9,
    apps: [{ name: "phone", kind: "ios" }, { name: "notes", kind: "host", address: "https://app.company.com", key }, { name: "web", kind: "web", address: "https://web.company.com", key: "w".repeat(40) }],
    ...options.settings,
  }, { sendMail: options.send ?? (async (letter) => void mails.push(letter)), ...options.hooks }, { now: () => at.now, timer: false }).catch((refused) => {
    // A test of a refused start has no login to remove the folder by.
    if (!options.dir) remove();
    throw refused;
  });

  const devices = new Map<string, string>();
  async function call(path: string, body: object, more: { device?: string; network?: string; app?: string; key?: string; client?: string; token?: string } = {}) {
    const device = more.device ?? "own", app = more.app ?? "phone";
    const headers: Record<string, string> = { "content-type": "application/json", "x-app": app, "x-version": "1", "x-forwarded-for": more.network ?? "198.51.100.1" };
    if (devices.has(device)) headers["x-device"] = devices.get(device)!;
    if (more.key) headers["x-app-key"] = more.key;
    if (more.client) headers["x-client-address"] = more.client;
    if (more.token) headers.authorization = `Bearer ${more.token}`;
    const response = (await login.handle(new Request(`https://login.company.com${path}`, { method: "POST", headers, body: JSON.stringify(body) })))!;
    const given = response.headers.get("x-device");
    if (given) devices.set(device, given);
    return (await response.json()) as Record<string, any>;
  }
  const code = (to: string) => mails.findLast((m) => m.to === to)!.text.match(/Code: (\d+)\s(\d+)/)!.slice(1).join("");
  return { dir, at, login, mails, call, code, devices, key, remove };
}
