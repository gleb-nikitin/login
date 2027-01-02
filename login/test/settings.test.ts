// A missing or wrong setting stops the start and is named.
import { describe, expect, test } from "bun:test";
import { check, type App, type Hooks, type Settings } from "../settings";

const hooks: Hooks = { sendMail: async () => {} };
const good: Settings = {
  company: "Company", contact: "help@company.com", domain: "company.com", moreDomains: ["company.de"], loginHost: "login.company.com",
  proxy: "none", folder: "data", secretFile: "secret", backupFolder: "/mnt/backups",
  apps: [{ name: "site", kind: "host", address: "https://company.com" }, { name: "ios", kind: "ios" }],
};
const web: App = { name: "notes", kind: "web", address: "https://notes.company.de", key: "k".repeat(32) };
const refused = (more: Partial<Settings>, h = hooks) => () => check({ ...good, ...more }, h);

describe("settings", () => {
  test("fills in every default and keeps what the project changes", () => {
    const checked = check({ ...good, limits: { codeTries: 3, mailLife: { reset: 60_000 } } }, hooks);
    expect(checked).toMatchObject({ backupMinutes: 5, logDays: 30, logRows: 1_000_000 });
    expect(checked.limits).toMatchObject({ codeTries: 3, passwordRow: 5, mailLife: { reset: 60_000, confirm: 86_400_000 } });
  });

  test("does not start without a needed one, and names it", () => {
    for (const name of ["company", "contact", "domain", "loginHost", "proxy", "folder", "secretFile"] as const)
      expect(refused({ [name]: "" })).toThrow(name);
    expect(refused({ apps: [] })).toThrow("apps");
    expect(refused({ backupFolder: undefined })).toThrow("backupFolder");
    expect(refused({}, { sendMail: undefined } as unknown as Hooks)).toThrow("sendMail");
    expect(refused({}, { ...hooks, backups: {} as Hooks["backups"] })).toThrow("one of the two");
  });

  test("takes only listed domains and https, except on a developer's machine", () => {
    expect(refused({ loginHost: "login.other.com" })).toThrow("loginHost");
    expect(refused({ apps: [{ ...web, address: "https://notes.other.com" }] })).toThrow("listed domain");
    expect(refused({ apps: [{ ...web, address: "https://evilcompany.com" }] })).toThrow("listed domain");
    expect(refused({ apps: [{ ...web, address: "http://notes.company.com" }] })).toThrow("https");
    expect(refused({ domain: "company.localhost", moreDomains: [], loginHost: "login.company.localhost", apps: [{ name: "a", kind: "host", address: "http://app.company.localhost:3000" }] }))
      .not.toThrow();
  });

  test("every other server has its own long key, every app its own name", () => {
    expect(refused({ apps: [web] })).not.toThrow();
    expect(refused({ apps: [{ ...web, key: "short" }] })).toThrow("key");
    expect(refused({ apps: [web, { ...web, name: "photos" }] })).toThrow("another app's key");
    expect(refused({ apps: [web, web] })).toThrow("twice");
  });

  test("all users is true or false, never a word that reads as one", () => {
    for (const allUsers of ["false", "true", 1, 0, null])
      expect(refused({ apps: [{ ...web, allUsers } as unknown as App] })).toThrow("apps.notes.allUsers");
    for (const allUsers of [true, false, undefined]) expect(refused({ apps: [{ ...web, allUsers } as App] })).not.toThrow();
  });

  test("a limit that is unknown or not a whole number above zero is refused", () => {
    expect(refused({ limits: { codeTries: 0 } })).toThrow("limits.codeTries");
    expect(refused({ limits: { mailLife: { reset: 1.5 } } })).toThrow("limits.mailLife.reset");
    expect(refused({ limits: { codeTrys: 3 } as Settings["limits"] })).toThrow("codeTrys");
  });
});
