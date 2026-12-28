// Accounts: one per address, confirmed by the mailbox once, a name up to 64 characters (R-IN-5, R-NEW-2, R-ACC-7, R-SRC-1).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as accounts from "../accounts";
import * as activity from "../activity";
import * as changes from "../changes";
import { world, type World } from "./support";

let w: World, from: string;
beforeEach(() => { w = world(); from = changes.since(w.db, "server", null).number; });
afterEach(() => w.close());

const make = (email: string | null = "Rita@Company.com", more: Partial<accounts.New> = {}) =>
  w.db.tx(() => accounts.create(w.db, { email, app: "notes", way: "password", ...more }));
const heard = () => changes.since(w.db, "server", from).changes.map((c) => c.kind);

describe("accounts", () => {
  test("one address, one account, however it is typed", () => {
    const id = make()!;
    expect(make(" rita@company.com ")).toBeNull();
    expect(accounts.byEmail(w.db, "RITA@COMPANY.COM")).toMatchObject({ id, email: "Rita@Company.com", confirmedAt: null });
    expect(make(null)).not.toBeNull();
    expect(make(null)).not.toBeNull();
    expect(heard()).toEqual(["new", "new", "new"]);
  });
  test("keeps where it came from, once, cut to 100 characters", () => {
    const id = make("a@x.com", { source: { utm_source: "s".repeat(300), utm_campaign: "spring", referrer: "blog.example" } })!;
    expect(w.db.get("SELECT utm_source, utm_campaign, utm_medium, referrer, signup_app, signup_way FROM accounts WHERE id = ?", id))
      .toEqual({ utm_source: "s".repeat(100), utm_campaign: "spring", utm_medium: null, referrer: "blog.example", signup_app: "notes", signup_way: "password" });
  });
  test("the first proof through the mailbox confirms, a second changes nothing", () => {
    const id = make()!;
    w.db.tx(() => accounts.confirm(w.db, id));
    const at = accounts.get(w.db, id)!.confirmedAt;
    w.clock.wait(1000);
    w.db.tx(() => accounts.confirm(w.db, id));
    expect(accounts.get(w.db, id)!.confirmedAt).toBe(at);
  });
  test("a name has up to 64 characters, may be empty, and apps hear of it", () => {
    const id = make()!;
    expect(w.db.tx(() => accounts.rename(w.db, id, "é".repeat(65), "user"))).toBe(false);
    expect(w.db.tx(() => accounts.rename(w.db, id, "😀".repeat(64), "user"))).toBe(true);
    expect(w.db.tx(() => accounts.rename(w.db, id, "", "system"))).toBe(true);
    expect(accounts.get(w.db, id)!.name).toBeNull();
    expect(heard()).toEqual(["new", "renamed", "renamed"]);
    expect(activity.list(w.db, id).map((l) => l.kind)).toContain("name-changed");
  });
  test("remembers that somebody has signed in (R-NEW-3)", () => {
    const id = make()!;
    expect(accounts.get(w.db, id)!.firstInAt).toBeNull();
    w.db.tx(() => accounts.signedIn(w.db, id));
    expect(accounts.get(w.db, id)!.firstInAt).toBe(w.clock.now());
  });
});
