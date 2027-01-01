// What an app that brings its users over, and signs them in through its own server, needs of the login.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { command } from "../command";
import * as passwords from "../passwords";
import { check } from "../settings";
import { asker, host } from "./support";

const COMMON = "password123";
const EMAIL = "rita@company.com";

async function login() {
  const h = await host();
  const settings = { company: "Company", contact: "help@company.com", domain: "company.com", loginHost: "login.company.com", proxy: "none",
    folder: join(h.dir, "data"), secretFile: join(h.dir, "secret"), backupFolder: join(h.dir, "away"), apps: [{ name: "phone", kind: "ios" as const }] };
  const bring = async (line: object) => {
    const file = join(h.dir, "users.jsonl");
    await Bun.write(file, JSON.stringify(line) + "\n");
    await command(["import", file], () => {}, async () => ({ settings: check(settings, { sendMail: async () => {} }), hooks: { sendMail: async () => {} } }));
  };
  const end = async () => {
    await h.login.stop();
    h.remove();
  };
  return { ...h, bring, end };
}
const signIn = (h: Awaited<ReturnType<typeof login>>, device: string, network: string) =>
  h.call("/api/sign-in/password", { email: EMAIL, password: COMMON }, { device, network });

describe("a common password brought in by an import (R-IN-2)", () => {
  test("is asked for no mailed code on any new device, and is still no second way in (R-BACK-2)", async () => {
    const h = await login();
    await h.bring({ id: "usr_rita", email: EMAIL, confirmed: true, password: await passwords.hash(COMMON, asker()) });
    const first = await signIn(h, "one", "203.0.113.1");
    expect(first.done.session).toBeDefined();
    const second = await signIn(h, "two", "203.0.113.2");
    expect(second.done.session).toBeDefined();
    await h.login.tick();
    expect(h.mails.filter((m) => m.text.includes("Code:"))).toEqual([]);
    const account = await h.call("/api/account", {}, { device: "one", token: first.done.session.access });
    expect(account.done.account.only_way).toContain("lose this account");
    await h.end();
  });

  test("the same password set at the login is still asked, also after an import", async () => {
    const h = await login();
    await h.bring({ id: "usr_rita", email: EMAIL, confirmed: true, password: await passwords.hash(COMMON, asker()) });
    const own = await signIn(h, "own", "203.0.113.1");
    const changed = await h.call("/api/account/password", { password: COMMON, accept: ["common_password"] }, { device: "own", token: own.done.session.access });
    expect(changed.done.session).toBeDefined();
    expect(await signIn(h, "new", "203.0.113.3")).toMatchObject({ ask: "code", why: "common_password" });
    await h.end();
  });
});
