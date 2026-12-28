// Every case of cases.json that is built, played against a real login on a real database file.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import file from "../cases.json";
import * as accounts from "../accounts";
import * as authenticator from "../authenticator";
import { openDb } from "../db";
import { makeSecretFile, openKeys } from "../db/keys";
import { createLogin, type Login } from "../index";
import type { Letter } from "../mail";
import * as passwords from "../passwords";
import { usedApp } from "../sessions";
import type { App, Settings } from "../settings";
import { passkeyDevice } from "./passkey-device";
import { standIn } from "./provider-stand";
import { challengeOf } from "../providers";

/** The phases that are built. */
const built = [1, 3, 4, 5];

type Given = { email: string; password?: string; confirmed?: boolean; signedIn?: boolean; deleted?: boolean; apps?: string[]; authenticator?: boolean; secondStep?: boolean };
type Step = {
  call?: string; body?: unknown; answer?: unknown; device?: string; network?: string; key?: string; auth?: string;
  version?: number | null; times?: number; origin?: string; save?: Record<string, string>; before?: Step; keep?: string; wait?: number;
  mails?: { to: string; count: number };
};
type Case = { id: string; phase: number; given: { accounts?: Given[]; apps?: string[]; settings?: Partial<Settings> }; steps: Step[] };

const stand = standIn(), appReturn = "https://company.com/back", verifier = "v".repeat(43);
const webKey = (name: string) => `${name}-`.padEnd(40, "k");
let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function world(given: Case["given"]) {
  const dir = mkdtempSync(join(tmpdir(), "login-case-")), secret = join(dir, "secret");
  mkdirSync(join(dir, "away"));
  makeSecretFile(secret);
  let at = Date.UTC(2026, 0, 1);
  const clock = { now: () => at, wait: (ms: number) => void (at += ms) };
  const apps: App[] = [
    { name: "phone", kind: "ios", returns: [appReturn] },
    ...(given.apps ?? ["web"]).map((name): App => ({ name, kind: "web", address: `https://${name}.company.com`, key: webKey(name) })),
  ];
  const settings: Settings = {
    company: "Company", contact: "help@company.com", domain: "company.com", loginHost: "login.company.com", proxy: "x-forwarded-for",
    folder: join(dir, "data"), secretFile: secret, backupFolder: join(dir, "away"), backupMinutes: 1e9, apps, providers: stand.settings, ...given.settings,
  };

  // What exists before the case begins.
  mkdirSync(settings.folder, { recursive: true });
  const db = openDb(join(settings.folder, "login.db"), clock.now);
  const keys = openKeys(secret), totps: Record<string, string> = {};
  for (const a of given.accounts ?? []) {
    const hashed = a.password === undefined ? undefined : await passwords.hash(a.password);
    db.tx(() => {
      const id = accounts.create(db, { email: a.email, app: "phone", way: "password", confirmed: a.confirmed })!;
      if (hashed) passwords.set(db, id, hashed, passwords.isCommon(a.password!));
      if (a.signedIn) accounts.signedIn(db, id);
      for (const app of a.apps ?? []) usedApp(db, app, id);
      if (a.authenticator) {
        totps[a.email] = authenticator.begin(db, keys, id);
        // Turned on by the code of an earlier half minute, so that the case's own code is a new one.
        if (!authenticator.finish(db, keys, id, authenticator.totp(totps[a.email]!, authenticator.stepOf(clock.now()) - 1))) throw new Error("no app");
        if (a.secondStep) authenticator.setSecondStep(db, id, true);
      }
      if (a.deleted) accounts.erase(db, id);
    });
  }
  db.run("DELETE FROM changes");
  db.close();

  const mails: Letter[] = [];
  stand.clock = clock.now;
  const login: Login = await createLogin(settings, { sendMail: async (letter) => void mails.push(letter) }, { now: clock.now, timer: false, providers: { fetch: stand.fetch } });
  close = async () => {
    await login.stop();
    rmSync(dir, { recursive: true, force: true });
  };
  return { login, mails, clock, totps };
}

const codeOf = (letter: Letter) => letter.text.match(/Code: (\d+)\s(\d+)/)!.slice(1).join("");

for (const c of (file.cases as unknown as Case[]).filter((c) => built.includes(c.phase))) {
  describe("case", () => {
    test(c.id, async () => {
      const w = await world(c.given);
      const saved: Record<string, string> = {}, devices: Record<string, string> = {};
      // The one browser of a case: it keeps the login's cookie.
      let cookie: string | undefined;
      // Its one passkey, and the options the login sent last.
      const passkey = passkeyDevice();
      let options: Parameters<typeof passkey.sign>[0] | undefined;
      // What the last start of a provider sign-in asked for.
      let asked: { nonce?: string; url?: string } = {};
      const newest = (to: string) => {
        const found = w.mails.findLast((m) => m.to.toLowerCase() === to.toLowerCase());
        if (!found) throw new Error(`no mail to ${to}`);
        return found;
      };
      const fill = (text: string, n: number): string => text.replace(/\{([a-z][a-z0-9]*)(?::([^}]+))?\}/gi, (all, name: string, to?: string) => {
        if (name === "code" && to) return codeOf(newest(to!));
        if (name === "totp") return authenticator.totp(w.totps[to!]!, authenticator.stepOf(w.clock.now()));
        if (name === "codespaced") return codeOf(newest(to!)).replace(/(....)/, "$1 ");
        if (name === "wrongcode") return String((Number(codeOf(newest(to!))) + 1) % 1e8).padStart(8, "0");
        if (name === "link") return newest(to!).text.match(/#(\S+)/)![1]!;
        if (name === "n") return String(n);
        if (name === "google" && to) return stand.token("google", "phone.apps.google", asked.nonce!, to);
        if (name === "return") return appReturn;
        if (name === "verifier") return verifier;
        if (name === "challenge") return challengeOf(verifier);
        return saved[name] ?? all;
      });
      const filled = <T>(value: T, n: number): T => JSON.parse(JSON.stringify(value ?? null), (_, v) => {
        // The case's own phone app signs as the company's domain.
        const through = typeof v === "string" ? v.match(/^\{facebook:(.+)\}$/) : null;
        if (through) return stand.back(asked.url!, through[1]!);
        if (v === "{passkey:new}") return passkey.create(options!, "https://company.com");
        if (v === "{passkey:sign}") return passkey.sign(options!, "https://company.com");
        if (v === "{passkey:id}") return passkey.id;
        return typeof v === "string" ? fill(v, n) : v;
      }) as T;

      const match = (actual: unknown, expected: unknown, path: string): void => {
        if (expected === "*") return expect(actual, path).toBeDefined();
        if (expected === null) return expect(actual, path).toBeUndefined();
        if (Array.isArray(expected)) {
          expect((actual as unknown[])?.length, path).toBe(expected.length);
          return expected.forEach((e, i) => match((actual as unknown[])[i], e, `${path}.${i}`));
        }
        if (typeof expected === "object") {
          expect(typeof actual, `${path} is ${JSON.stringify(actual)}`).toBe("object");
          return Object.entries(expected).forEach(([k, e]) => match((actual as Record<string, unknown>)[k], e, `${path}.${k}`));
        }
        expect(actual, path).toEqual(expected);
      };

      const play = async (step: Step, index: number): Promise<void> => {
        if (step.before) await play(step.before, index);
        if (step.wait) return w.clock.wait(step.wait * 1000);
        if (step.keep) {
          saved.keptcode = codeOf(w.mails.at(-1)!);
          return;
        }
        if (step.mails) {
          return expect(w.mails.filter((m) => m.to === step.mails!.to).length, `step ${index}: mails to ${step.mails.to}`).toBe(step.mails.count);
        }
        for (let n = 1; n <= (step.times ?? 1); n++) {
          const device = step.device ?? "default", network = step.network ?? "198.51.100.1";
          const headers: Record<string, string> = { "content-type": "application/json", "x-app": "phone", "x-forwarded-for": network };
          if (step.version !== null) headers["x-version"] = String(step.version ?? 1);
          if (devices[device]) headers["x-device"] = devices[device]!;
          if (step.key) {
            const app = step.key === "wrong" ? "web" : step.key;
            Object.assign(headers, { "x-app": app, "x-app-key": step.key === "wrong" ? "w".repeat(40) : webKey(app), "x-client-address": network });
          }
          if (step.origin) {
            headers.origin = step.origin.startsWith("https:") ? step.origin : `https://${step.origin}.company.com`;
            if (step.origin !== "login") headers["x-app"] = step.origin;
            if (cookie) headers.cookie = cookie;
          }
          if (step.auth && step.auth !== "nothing") headers.authorization = `Bearer ${saved[step.auth]}`;
          const response = await w.login.handle(new Request(`https://login.company.com${step.call}`, { method: "POST", headers, body: JSON.stringify(filled(step.body, n)) }));
          const answer = (await response!.json()) as Record<string, unknown>;
          devices[device] = response!.headers.get("x-device") ?? devices[device]!;
          cookie = response!.headers.get("set-cookie")?.split(";")[0] ?? cookie;
          const made = (answer.done as { secret?: string } | undefined)?.secret;
          options = (answer.done as { options?: typeof options } | undefined)?.options ?? options;
          const started = answer.done as { nonce?: string; url?: string } | undefined;
          if (step.call!.includes("provider") && (started?.nonce || started?.url)) asked = started;
          if (made) for (const a of c.given.accounts ?? []) w.totps[a.email] = made;
          match(answer, filled(step.answer, n), `step ${index} ${step.call}: ${JSON.stringify(answer)}`);
          for (const [name, path] of Object.entries(step.save ?? {}))
          {
            // "done.url#" is what stands behind the "#", "done.url?code" a value of the query.
            const [, at = path, mark, key] = String(path).match(/^(.*?)(?:([#?])(\w*))?$/) ?? [];
            const value = String(at.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], answer));
            saved[name] = mark === "#" ? new URL(value).hash.slice(1) : mark === "?" ? new URL(value).searchParams.get(key!)! : value;
          }
          await w.login.tick();
        }
      };
      for (const [i, step] of c.steps.entries()) await play(step, i + 1);
    }, 60_000);
  });
}
