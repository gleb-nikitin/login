// Passwords: how they are kept and which count as common (R-BACK-2, R-SEC-4).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as passwords from "../passwords";
import { account, world, type World } from "./support";

let w: World;
beforeEach(() => { w = world(); });
afterEach(() => w.close());

describe("passwords", () => {
  test("common is on the list of 100,000 or up to 4 characters", () => {
    for (const p of ["password123", "Password123", "qwerty", "a", "zq!9", "ünï"]) expect(passwords.isCommon(p)).toBe(true);
    for (const p of ["zq!9k", "correct horse battery staple"]) expect(passwords.isCommon(p)).toBe(false);
  });
  test("the hint list is the 1,000 most used", () => {
    expect(passwords.mostUsed()).toHaveLength(1000);
    expect(passwords.mostUsed()[0]).toBe("123456");
  });
  test("1 to 256 characters, counted as characters", () => {
    expect(passwords.fits("")).toBe(false);
    expect(passwords.fits("a")).toBe(true);
    expect(passwords.fits("😀".repeat(256))).toBe(true);
    expect(passwords.fits("a".repeat(257))).toBe(false);
  });
  test("is kept as Argon2id at 64 MiB and 3 passes; the same text typed another way opens it, spaces count", async () => {
    const id = account(w), hash = await passwords.hash("caf\u00e9 pass ");
    expect(hash).toStartWith("$argon2id$v=19$m=65536,t=3,p=1$");
    w.db.tx(() => passwords.set(w.db, id, hash, false));
    const kept = passwords.of(w.db, id)!;
    expect(await passwords.check(kept.hash, "cafe\u0301 pass ")).toBe(true);
    expect(await passwords.check(kept.hash, "caf\u00e9 pass")).toBe(false);
    w.db.tx(() => passwords.remove(w.db, id));
    expect(passwords.of(w.db, id)).toBeUndefined();
  });
  test("no password at all costs a check as well and opens nothing (R-IN-3)", async () => {
    const t = performance.now();
    expect(await passwords.check(undefined, "anything")).toBe(false);
    expect(performance.now() - t).toBeGreaterThan(20);
  });
  test("four at a time and 32 waiting, then it says it is busy", async () => {
    const all = await Promise.allSettled(Array.from({ length: 40 }, () => passwords.check(undefined, "x")));
    expect(all.filter((r) => r.status === "rejected")).toHaveLength(4);
    expect(all.filter((r) => r.status === "rejected").every((r) => r.reason instanceof passwords.Busy)).toBe(true);
  }, 60_000);
});
