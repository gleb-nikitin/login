// What a stranger can try, each beside the same thing done by its owner.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { host, minute } from "./support";

const PASSWORD = "lighthouse keeper on duty";
const rita = { email: "rita@company.com", password: PASSWORD };

describe("a stranger", () => {
  test("cannot lock a user out of their own device by flooding, also after a restart (R-SEC-2)", async () => {
    const h = await host();
    await h.call("/api/sign-up", rita);
    for (let i = 0; i < 30; i++) await h.call("/api/sign-in/password", { email: rita.email, password: `guess number ${i}` }, { device: "s", network: `203.0.113.${i % 6}` });
    for (let i = 0; i < 12; i++) await h.call("/api/sign-in/code", { email: rita.email }, { device: `s${i}`, network: "203.0.113.7" });
    for (let i = 0; i < 12; i++) await h.call("/api/code", { signIn: "sin_x.y", code: "00000000" }, { device: "s", network: "203.0.113.7" });
    expect((await h.call("/api/sign-in/password", rita, { device: "unknown", network: "203.0.113.200" })).no).toBe("limit");
    expect((await h.call("/api/sign-in/password", rita)).done.session).toBeDefined();
    await h.login.stop();
    const again = await host({ dir: h.dir, at: h.at });
    again.devices.set("own", h.devices.get("own")!);
    expect((await again.call("/api/sign-in/password", rita)).done.session).toBeDefined();
    await again.login.stop();
    h.remove();
  }, 120_000);

  test("gets no limit of its own by making up a forwarding header; users behind one server have their own", async () => {
    const h = await host();
    const wrong = (network: string, more = {}) => h.call("/api/sign-in/password", { email: "a@company.com", password: "no no no no no" }, { network, ...more });
    for (let i = 0; i < 5; i++) await wrong(`10.0.0.${i}, 203.0.113.9`);
    expect((await wrong("10.9.9.9, 203.0.113.9")).no).toBe("limit");
    // A web app's server speaks for its users, each with an address of their own.
    const behind = (client: string) => wrong("192.0.2.1", { app: "web", key: "w".repeat(40), client });
    expect((await behind("203.0.113.50")).no).toBe("wrong");
    for (let i = 0; i < 5; i++) await behind("203.0.113.51");
    expect((await behind("203.0.113.51")).no).toBe("limit");
    expect((await behind("203.0.113.52")).no).toBe("wrong");
    await h.login.stop();
    h.remove();
  }, 60_000);

  test("is refused as a web app without its key or without the user's address (R-APP-7); the host with both gets in", async () => {
    const h = await host();
    await h.call("/api/sign-up", rita);
    expect((await h.call("/api/sign-in/password", rita, { app: "notes" })).no).toBe("refused");
    expect((await h.call("/api/sign-in/password", rita, { app: "notes", key: h.key })).no).toBe("refused");
    expect((await h.call("/api/sign-in/password", rita, { app: "notes", key: "x".repeat(40), client: "198.51.100.4" })).no).toBe("refused");
    const made = await h.call("/api/sign-in/password", rita, { app: "notes", key: h.key, client: "198.51.100.4" });
    const { user, session, access } = made.done.session;

    // The host asks inside a transaction of its own database, and hears "no" right after the sign-out.
    const own = new Database(join(h.dir, "host.db"));
    const live = () => own.transaction(() => h.login.live({ user, session }))();
    expect(live()).toMatchObject({ user });
    await h.call("/api/sign-out", { refresh: made.done.session.refresh }, { app: "notes", key: h.key });
    expect(live()).toEqual({ signedOut: true });
    expect((await h.call("/api/account", {}, { token: access })).no).toBe("signed_out");
    own.close();
    await h.login.stop();
    h.remove();
  });

  test("an app that sends an old version, or none, never gets in with less (R-APP-8)", async () => {
    const h = await host();
    const made = await h.call("/api/sign-up", { email: "a@company.com", password: "password123", accept: ["common_password"] });
    await h.login.tick();
    await h.call("/api/account/confirm/code", { code: h.code("a@company.com") }, { token: made.done.session.access });
    // The address is confirmed, so this common password on an unknown device also needs a mailed code, which the app can't ask for.
    const headers = { "content-type": "application/json", "x-app": "phone", "x-forwarded-for": "198.51.100.9" };
    const response = await h.login.handle(new Request("https://login.company.com/api/sign-in/password", { method: "POST", headers, body: JSON.stringify({ email: "a@company.com", password: "password123" }) }));
    const answer = (await response!.json()) as Record<string, unknown>;
    expect(answer.done).toBeUndefined();
    expect(answer.no).toBe("update_app");
    await h.login.stop();
    h.remove();
  });

  test("with log.db broken people still sign in (R-LOG-1)", async () => {
    const h = await host();
    await h.login.stop();
    for (const file of ["log.db", "log.db-wal", "log.db-shm"]) rmSync(join(h.dir, "data", file), { force: true });
    writeFileSync(join(h.dir, "data", "log.db"), "this is not a database");
    h.at.now += minute;
    const again = await host({ dir: h.dir, at: h.at });
    expect((await again.call("/api/sign-up", rita)).done.session).toBeDefined();
    await again.login.tick();
    await again.login.stop();
    h.remove();
  });
});
