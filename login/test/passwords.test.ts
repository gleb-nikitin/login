// Passwords: how they are kept and which count as common (R-BACK-2, R-SEC-4).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as passwords from "../passwords";
import { account, world, type World, asker } from "./support";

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
    const id = account(w), hash = await passwords.hash("caf\u00e9 pass ", asker());
    expect(hash).toStartWith("$argon2id$v=19$m=65536,t=3,p=1$");
    w.db.tx(() => passwords.set(w.db, id, hash, false));
    const kept = passwords.of(w.db, id)!;
    expect(await passwords.check(kept.hash, "cafe\u0301 pass ", asker())).toBe(true);
    expect(await passwords.check(kept.hash, "caf\u00e9 pass", asker())).toBe(false);
    w.db.tx(() => passwords.remove(w.db, id));
    expect(passwords.of(w.db, id)).toBeUndefined();
  });
  test("no password at all costs a check as well and opens nothing (R-IN-3)", async () => {
    const t = performance.now();
    expect(await passwords.check(undefined, "anything", asker())).toBe(false);
    expect(performance.now() - t).toBeGreaterThan(20);
  });
  test("four at a time and 32 waiting, then it says it is busy", async () => {
    const all = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => passwords.check(undefined, "x", asker(`usr_${i}`, `10.0.${i}.1`))));
    expect(all.filter((r) => r.status === "rejected")).toHaveLength(4);
    expect(all.filter((r) => r.status === "rejected").every((r) => r.reason instanceof passwords.Busy)).toBe(true);
  }, 60_000);
  test("one account has one at a time, so its many tries leave the others room", async () => {
    const order: string[] = [];
    const one = (account: string, network: string) => passwords.check(undefined, "x", asker(account, network)).then(() => order.push(account));
    await Promise.all([...Array.from({ length: 6 }, () => one("usr_many", "10.0.0.1")), one("usr_rita", "10.0.0.2")]);
    // Rita came last and waited for no more than one of the six.
    expect(order.indexOf("usr_rita")).toBeLessThan(2);
  }, 60_000);
  test("one network holds eight places and one IPv6 /48 sixteen; the places come back", async () => {
    const many = (n: number, wider: string | null, own: (i: number) => string) => Promise.allSettled(
      Array.from({ length: n }, (_, i) => passwords.check(undefined, "x", { account: `usr_${i}`, networks: { own: own(i), wider } })));
    const taken = (all: PromiseSettledResult<boolean>[]) => all.filter((r) => r.status === "fulfilled").length;
    for (let round = 0; round < 2; round++) expect(taken(await many(12, null, () => "10.0.0.1"))).toBe(8);
    expect(taken(await many(24, "2001:db8:1", (i) => `2001:db8:1:${i}`))).toBe(16);
  }, 60_000);
});
