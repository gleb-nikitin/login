// A database an older version wrote is opened by this one and goes on: its sign-ins, its password, its authenticator app.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as authenticator from "../authenticator";
import * as old from "./database-1.0.0";
import { host, minute } from "./support";

test("a database of version 1.0.0", async () => {
  const dir = mkdtempSync(join(tmpdir(), "login-old-"));
  try {
    for (const folder of ["data", "away"]) mkdirSync(join(dir, folder), { mode: 0o700 });
    writeFileSync(join(dir, "secret"), old.secretFile, { mode: 0o600 });
    const file = new Database(join(dir, "data", "login.db"), { create: true });
    file.exec(old.dump);
    file.close();
    chmodSync(join(dir, "data", "login.db"), 0o600);

    const h = await host({ dir, at: { now: old.at + minute } });
    h.devices.set("own", old.device);
    try {
      const next = await h.call("/api/refresh", { refresh: old.refresh });
      const token = next.done.session.access;
      expect((await h.call("/api/account", {}, { token })).done.account).toMatchObject({ email: "rita@company.com", password: true, authenticator: { on: true } });
      expect((await h.call("/api/sign-in/password", { email: "rita@company.com", password: "lighthouse keeper on duty" })).done.session.user).toBe(next.done.session.user);
      const code = authenticator.totp(old.appSecret, authenticator.stepOf(h.at.now));
      const back = await h.call("/api/authenticator/sign-in", { email: "rita@company.com", code }, { device: "another" });
      expect(back.done.session.user).toBe(next.done.session.user);
    } finally {
      await h.login.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
