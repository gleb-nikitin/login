// The waiting mails and the mail actions: R-MAIL-1, R-MAIL-4, R-MAIL-5, R-LIM-1.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mailActions, type MailActions } from "../mail-actions";
import { outbox, type Letter, type Outbox } from "../mail";
import { hour, minute, world, type World } from "./support";

let w: World, a: MailActions;
beforeEach(() => { w = world(); a = mailActions(w.db, w.keys, w.limits); });
afterEach(() => w.close());

const ask = (more: Partial<Parameters<MailActions["create"]>[0]> = {}) =>
  w.db.tx(() => a.create({ purpose: "sign-in", email: "rita@company.com", app: "notes", device: "dev_a", signIn: "sin_1", ...more }));
const type = (code: string, signIn = "sin_1") => w.db.tx(() => a.useCode({ signIn }, code));
const other = (code: string) => String((Number(code) + 1) % 1e8).padStart(8, "0");

describe("mail actions", () => {
  test("a code has 8 digits, also with a zero in front, and is spent once", () => {
    const codes = Array.from({ length: 200 }, (_, i) => ask({ signIn: `sin_${i}`, device: `dev_${i}` }).code);
    for (const c of codes) expect(c).toMatch(/^\d{8}$/);
    const m = ask();
    expect(type(` ${m.code.slice(0, 4)} ${m.code.slice(4)} `)).toMatchObject({ ok: true, action: { email: "rita@company.com", purpose: "sign-in" } });
    expect(type(m.code)).toMatchObject({ ok: false });
    expect(w.db.tx(() => a.useLink(m.token))).toBeNull();
  });
  test("code and link taken at once sign in once", () => {
    const m = ask();
    expect(w.db.tx(() => a.useLink(m.token))).toMatchObject({ signIn: "sin_1" });
    expect(type(m.code)).toMatchObject({ ok: false });
  });
  test("looking at a link spends nothing and tells the code", () => {
    const m = ask();
    expect(a.peek(m.token)).toMatchObject({ signIn: "sin_1", code: m.code });
    expect(a.peek("made-up")).toBeNull();
    expect(type(m.code)).toMatchObject({ ok: true });
    expect(a.peek(m.token)).toBeNull();
  });
  test("the database holds neither code nor token", () => {
    const m = ask();
    const row = JSON.stringify(w.db.all("SELECT * FROM mail_actions"));
    expect(row).not.toContain(m.code);
    expect(row).not.toContain(m.token);
  });
  test("the code works only where it was asked for", () => {
    const m = ask();
    expect(type(m.code, "sin_2")).toMatchObject({ ok: false });
    expect(type(m.code)).toMatchObject({ ok: true });
  });
  test("five wrong tries of any length end it", () => {
    const m = ask();
    for (const c of ["1", "1".repeat(20), other(m.code), ""]) expect(type(c)).toMatchObject({ ok: false });
    expect(type(m.code)).toMatchObject({ ok: true });
    const n = ask();
    for (let i = 0; i < 4; i++) expect(type(other(n.code))).toEqual({ ok: false, none: false });
    expect(type(other(n.code))).toEqual({ ok: false, none: false });
    expect(type(n.code)).toMatchObject({ ok: false });
    expect(w.db.tx(() => a.useLink(n.token))).toBeNull();
  });
  test("lives 10 minutes to sign in, 30 for a new password, 24 hours to confirm", () => {
    for (const [purpose, life] of [["sign-in", 10 * minute], ["reset", 30 * minute], ["confirm", 24 * hour]] as const) {
      const good = ask({ purpose });
      w.clock.wait(life - 1);
      expect(type(good.code)).toMatchObject({ ok: true });
      const late = ask({ purpose });
      w.clock.wait(life);
      expect(type(late.code)).toMatchObject({ ok: false });
    }
  });
  test("a newer one from the same app and device cancels, one from elsewhere does not", () => {
    const first = ask();
    ask({ device: "dev_b", signIn: "sin_2" });
    ask({ app: "gallery", signIn: "sin_3" });
    expect(a.peek(first.token)).not.toBeNull();
    const second = ask();
    expect(a.peek(first.token)).toBeNull();
    expect(type(first.code)).toMatchObject({ ok: false });
    expect(type(second.code)).toMatchObject({ ok: true });
  });
  test("a changed address cancels them all", () => {
    const m = ask({ account: "usr_1" }), n = ask({ account: "usr_1", device: "dev_b", signIn: "sin_2" });
    w.db.tx(() => a.voidFor("usr_1"));
    expect(a.peek(m.token)).toBeNull();
    expect(a.peek(n.token)).toBeNull();
  });
});

describe("outbox (R-MAIL-4)", () => {
  let sent: Letter[], fail: boolean, box: Outbox;
  beforeEach(() => {
    sent = []; fail = false;
    box = outbox(w.db, w.keys, {
      decide: (step) => step.data.nobody ? null : { to: step.to, subject: step.letter, text: String(step.data.code ?? "") },
      send: async (letter) => { if (fail) throw new Error("mail is down"); sent.push(letter); },
    });
  });
  const queue = (data: Record<string, unknown> = { code: "01234567" }) =>
    w.db.tx(() => box.queue({ letter: "sign-in", to: "rita@company.com", data, expiresAt: w.db.now() + 10 * minute }));

  test("keeps the address and code unreadable and sends once", async () => {
    queue();
    expect(JSON.stringify(w.db.all("SELECT * FROM outbox"))).not.toMatch(/rita|01234567/);
    await box.sendDue(); await box.sendDue();
    expect(sent).toEqual([{ to: "rita@company.com", subject: "sign-in", text: "01234567" }]);
    expect(box.today()).toBe(1);
    expect(w.db.all("SELECT to_enc, data_enc FROM outbox")).toEqual([{ to_enc: "", data_enc: "" }]);
  });
  test("tries again later after a failure, and drops it once it is over", async () => {
    queue(); fail = true;
    await box.sendDue();
    fail = false;
    await box.sendDue();
    expect(sent).toEqual([]);
    w.clock.wait(minute);
    await box.sendDue();
    expect(sent).toHaveLength(1);
    queue(); fail = true;
    await box.sendDue();
    w.clock.wait(11 * minute); fail = false;
    await box.sendDue();
    expect(sent).toHaveLength(1);
    expect(w.db.get<{ n: number }>("SELECT count(*) n FROM outbox WHERE dropped_at IS NOT NULL")!.n).toBe(1);
  });
  test("a step may end in no mail", async () => {
    queue({ nobody: true });
    await box.sendDue();
    expect(sent).toEqual([]);
    // Its place in the day was taken when it was queued.
    expect(box.today()).toBe(1);
    w.clock.wait(24 * 60 * minute);
    expect(box.today()).toBe(0);
  });
  test("two copies running side by side send each once", async () => {
    for (let i = 0; i < 5; i++) queue();
    await Promise.all([box.sendDue(), box.sendDue()]);
    expect(sent).toHaveLength(5);
  });
  test("an action spent or replaced meanwhile is not mailed", async () => {
    const m = w.db.tx(() => a.create({ purpose: "sign-in", email: "rita@company.com", app: "notes", device: "d", signIn: "s" }));
    w.db.tx(() => box.queue({ letter: "sign-in", to: "rita@company.com", data: {}, action: m.id, expiresAt: w.db.now() + minute }));
    w.db.tx(() => a.useLink(m.token));
    await box.sendDue();
    expect(sent).toEqual([]);
  });
});
