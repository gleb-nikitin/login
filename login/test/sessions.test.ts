// Sessions: lifetime, what ends, one refresh at a time (R-SES-2, R-SES-3, R-SES-4).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as changes from "../changes";
import { sessions, type Sessions } from "../sessions";
import { account, day, minute, world, type World } from "./support";

let w: World, s: Sessions, rita: string;
beforeEach(() => { w = world(); s = sessions(w.db, w.keys, w.limits); rita = account(w); });
afterEach(() => w.close());

const start = (kind: "installed" | "web" | "host" = "installed", more: { browser?: string; app?: string } = {}) =>
  w.db.tx(() => s.start({ account: rita, app: more.app ?? "notes", kind, device: "dev_a", browser: more.browser, label: "Mac", way: "password", version: 1 }));

describe("sessions", () => {
  test("an installed app gets tokens, the access one works for 10 minutes", () => {
    const a = start();
    expect(s.byAccess(a.access!)).toMatchObject({ id: a.id, account: rita });
    w.clock.wait(10 * minute);
    expect(s.byAccess(a.access!)).toBeNull();
    expect(s.live(rita, a.id)).not.toBeNull();
  });
  test("the host's own pages get a cookie value and no tokens", () => {
    const a = start("host");
    expect(a.refresh).toBeUndefined();
    expect(s.byCookie(a.cookie!)).toMatchObject({ id: a.id });
  });
  test("the database holds no token or cookie", () => {
    const a = start(), b = start("host"), rows = JSON.stringify(w.db.all("SELECT * FROM sessions"));
    for (const secret of [a.access!, a.refresh!, b.cookie!]) expect(rows).not.toContain(secret.split(".").at(-1)!);
  });
  test("ends after 30 days without use and 180 days after signing in", () => {
    const idle = start(), used = start("host");
    for (let i = 0; i < 6; i++) { w.clock.wait(29 * day); s.byCookie(used.cookie!); }
    expect(s.byCookie(used.cookie!)).not.toBeNull();
    expect(s.live(rita, idle.id)).toBeNull();
    w.clock.wait(7 * day);
    expect(s.byCookie(used.cookie!)).toBeNull();
  });
  test("a blocked or closed account has no live session", () => {
    const a = start();
    for (const column of ["blocked_at", "closed_at"]) {
      w.db.run(`UPDATE accounts SET ${column} = 1`);
      expect(s.byAccess(a.access!)).toBeNull();
      expect(s.refresh(a.refresh!, "dev_a")).toBeNull();
      w.db.run(`UPDATE accounts SET ${column} = NULL`);
    }
    expect(s.byAccess(a.access!)).not.toBeNull();
  });
  test("the refresh token works once, and the same device may repeat it within a minute", () => {
    const a = start(), b = s.refresh(a.refresh!, "dev_a")!;
    expect(b.refresh).not.toBe(a.refresh);
    w.clock.wait(minute);
    expect(s.refresh(a.refresh!, "dev_a")).toEqual(b);
    expect(s.byAccess(b.access)).toMatchObject({ id: a.id });
    expect(s.refresh(b.refresh, "dev_a")).not.toBeNull();
  });
  test("used again later, by another device, or two turns old, it ends the session", () => {
    for (const misuse of [
      (old: string) => { w.clock.wait(minute + 1); return s.refresh(old, "dev_a"); },
      (old: string) => s.refresh(old, "dev_b"),
      (old: string, newer: string) => { s.refresh(newer, "dev_a"); return s.refresh(old, "dev_a"); },
    ]) {
      const a = start(), b = s.refresh(a.refresh!, "dev_a")!;
      expect(misuse(a.refresh!, b.refresh)).toBeNull();
      expect(s.live(rita, a.id)).toBeNull();
    }
  });
  test("a made-up or altered token changes nothing", () => {
    const a = start(), [id, , family] = a.refresh!.split(".");
    for (const bad of ["", "x.y.z.w", `${id}.5.${family}.forged`, a.refresh! + "x", a.access!]) expect(s.refresh(bad, "dev_a")).toBeNull();
    expect(s.live(rita, a.id)).not.toBeNull();
  });
  test("a token of ours stays known as ours when the database never saw it (R-RST-2)", () => {
    const a = start(), b = start("host");
    w.db.run("DELETE FROM sessions");
    expect(s.ours(a.refresh!)).toBe(true);
    expect(s.ours(a.access!)).toBe(true);
    expect(s.ours(b.cookie!)).toBe(true);
    expect(s.ours(a.access! + "x")).toBe(false);
  });
  test("sign-out ends what the table says, and other servers hear of it", () => {
    const app = start(), one = start("web", { browser: "brw_1" }), two = start("web", { browser: "brw_1", app: "photos" }), far = start("web", { browser: "brw_2" });
    const from = changes.since(w.db, "server", null).number;
    w.db.tx(() => s.end(app.id, "signed-out"));
    expect(s.live(rita, app.id)).toBeNull();
    expect(s.live(rita, one.id)).not.toBeNull();
    w.db.tx(() => s.endInBrowser("brw_1", "signed-out", { account: rita }));
    expect([one, two, far].map((x) => !!s.live(rita, x.id))).toEqual([false, false, true]);
    w.db.tx(() => s.endAccount(rita, "password-changed"));
    expect(s.live(rita, far.id)).toBeNull();
    w.db.tx(() => { s.endAccount(rita, "signed-out"); s.end(app.id, "signed-out"); });
    expect(changes.since(w.db, "server", from).changes.map((c) => c.kind))
      .toEqual(["session-ended", "session-ended", "session-ended", "user-ended", "user-ended"]);
  });
  test("an ended session never comes back", () => {
    const a = start();
    w.db.tx(() => s.end(a.id, "signed-out"));
    expect(s.refresh(a.refresh!, "dev_a")).toBeNull();
    expect(s.byAccess(a.access!)).toBeNull();
  });
  test("lists what is live", () => {
    const a = start(), b = start("web");
    w.db.tx(() => s.end(a.id, "signed-out"));
    expect(s.list(rita).map((x) => x.id)).toEqual([b.id]);
  });
});
