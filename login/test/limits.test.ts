// Section K, each limit on both sides.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as limits from "../limits";
import { account, day, hour, minute, world, type World } from "./support";

let w: World, l: limits.LimitBook;
beforeEach(() => { w = world(); l = limits.limitBook(w.db, w.keys, w.limits); });
afterEach(() => w.close());

const who = (network = "10.0.0.1", known = false, device = "dev_a") => ({ network, known, device });
const email = "rita@company.com";
/** Takes a try and leaves it counted as wrong. */
const wrong = (what: limits.Secret, from = who(), address = email) => l.take(what, address, from);
const passes = (what: limits.Secret, n: number, from = who(), address = email) => {
  for (let i = 0; i < n; i++) expect(wrong(what, from, address)).not.toHaveProperty("limit");
};

describe("passwords (R-LIM-3)", () => {
  test("the sixth wrong one in a row waits 15 minutes in that network only", () => {
    passes("password", 5);
    expect(wrong("password")).toEqual({ limit: "R-LIM-3", waitMs: 15 * minute });
    passes("password", 1, who("10.0.9.9"));
    w.clock.wait(15 * minute);
    passes("password", 5);
  });
  test("a right one ends the run", () => {
    for (let i = 0; i < 3; i++) {
      passes("password", 4);
      const t = l.take("password", email, who());
      expect(t).not.toHaveProperty("limit");
      (t as limits.Ticket).right();
    }
  });
  test("the 21st within an hour waits on every unknown device, not on the user's own", () => {
    for (let n = 0; n < 4; n++) passes("password", 5, who(`10.1.${n}.1`));
    expect(wrong("password", who("10.2.0.1"))).toMatchObject({ limit: "R-LIM-3" });
    passes("password", 5, who("10.2.0.1", true));
    w.clock.wait(hour + 1);
    passes("password", 1, who("10.2.0.1"));
  });
  test("an address is the same however it is typed, an IPv6 network is its /64", () => {
    passes("password", 5, who("2001:db8:1:2::1"), " Rita@Company.com ");
    expect(wrong("password", who("2001:db8:1:2:ffff::9"))).toMatchObject({ limit: "R-LIM-3" });
    passes("password", 1, who("2001:db8:1:3::1"));
  });
});

describe("mailed codes (R-LIM-2)", () => {
  test("after ten wrong ones in a day typed codes stop for unknown devices", () => {
    passes("code", 10);
    expect(wrong("code", who("10.9.9.9"))).toMatchObject({ limit: "R-LIM-2" });
    passes("code", 1, who("10.9.9.9", true));
    w.clock.wait(day + 1);
    passes("code", 1);
  });
});

describe("authenticator codes (R-LIM-7)", () => {
  test("five wrong as the only proof leave the second step its own five", () => {
    passes("app-only", 5);
    expect(wrong("app-only")).toMatchObject({ limit: "R-LIM-7", waitMs: day });
    passes("second-step", 5);
    expect(wrong("second-step")).toMatchObject({ limit: "R-LIM-7" });
    passes("app-only", 5, who("10.0.0.1", true));
  });
});

describe("mails (R-LIM-4, R-LIM-5)", () => {
  const ask = (from = who(), address = email) => l.mail(address, from);
  test("five to one address in 15 minutes, twenty a day", () => {
    for (let n = 0; n < 4; n++) {
      for (let i = 0; i < 5; i++) expect(ask(who(`10.3.${n}.${i}`))).toBeNull();
      expect(ask(who("10.4.0.1"))).toMatchObject({ limit: "R-LIM-4" });
      w.clock.wait(15 * minute + 1);
    }
    expect(ask()).toMatchObject({ limit: "R-LIM-4" });
    expect(ask(who("10.0.0.1", true))).toBeNull();
  });
  test("30 requests from one network, then nothing there but still sign-ins and new accounts", () => {
    for (let i = 0; i < 30; i++) expect(ask(who(), `u${i}@x.com`)).toBeNull();
    expect(ask(who(), "u31@x.com")).toEqual({ limit: "R-LIM-5", waitMs: 15 * minute });
    expect(l.newAccount(who())).toBeNull();
    passes("password", 1);
    expect(ask(who("10.0.0.1", true), "u31@x.com")).toBeNull();
  });
  test("30 new accounts and 30 wrong sign-ins from one network", () => {
    for (let i = 0; i < 30; i++) expect(l.newAccount(who())).toBeNull();
    expect(l.newAccount(who())).toMatchObject({ limit: "R-LIM-5" });
    for (let i = 0; i < 30; i++) passes("password", 1, who("10.5.0.1"), `u${i}@x.com`);
    expect(wrong("password", who("10.5.0.1"), "z@x.com")).toMatchObject({ limit: "R-LIM-5" });
    expect(wrong("password", who("10.5.0.2"), "z@x.com")).not.toHaveProperty("limit");
  });
  test("a right try does not count against the network", () => {
    for (let i = 0; i < 40; i++) (l.take("password", `u${i}@x.com`, who()) as limits.Ticket).right();
  });
  test("counts outlive a restart", async () => {
    passes("password", 5);
    const { openDb } = await import("../db");
    const again = openDb(w.dir + "/login.db", w.clock.now);
    expect(limits.limitBook(again, w.keys, w.limits).take("password", email, who())).toMatchObject({ limit: "R-LIM-3" });
    again.close();
  });
});

describe("devices", () => {
  test("a device is known only to the account it signed in to", () => {
    const rita = account(w), tom = account(w, "tom@company.com");
    const d = l.device(undefined);
    expect(d.token).toBeDefined();
    expect(l.device(d.token)).toEqual({ id: d.id });
    expect(l.device("made-up").id).not.toBe(d.id);
    expect(l.isKnown(d.id, rita)).toBe(false);
    w.db.tx(() => l.markKnown(d.id, rita));
    expect(l.isKnown(d.id, rita)).toBe(true);
    expect(l.isKnown(d.id, tom)).toBe(false);
    w.db.tx(() => l.forget(rita));
    expect(l.isKnown(d.id, rita)).toBe(false);
  });
});
