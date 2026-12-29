// The operator pages and the setup link, driven as a browser drives them (R-SEC-6, R-BACK-4, R-IN-6, R-LOG-2).
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import * as accounts from "../accounts";
import * as authenticator from "../authenticator";
import { openDb } from "../db";
import { openKeys } from "../db/keys";
import { openLog } from "../log";
import { mailActions } from "../mail-actions";
import { setupLink } from "../operator";
import { defaults, type Checked } from "../settings";
import { day, host, hour, minute } from "./support";
import { closesAfterEach, browser, HOST, LOGIN, PASSWORD, world } from "./web-support";

closesAfterEach();

type World = Awaited<ReturnType<typeof world>>;
type Browser = ReturnType<typeof browser>;
const BOSS = "boss@company.com";

function link(w: World, email: string, operator: boolean) {
  const db = openDb(join(w.dir, "data", "login.db"), w.clock.now);
  try {
    const settings = { loginHost: "login.company.com", apps: [{ name: "notes", kind: "host", address: HOST }] } as Checked;
    return setupLink({ db, mails: mailActions(db, openKeys(join(w.dir, "secret")), defaults), settings }, email, operator);
  } finally {
    db.close();
  }
}
const tokenOf = (made: ReturnType<typeof link>) => {
  if ("error" in made) throw new Error(made.error);
  expect(made.link).toStartWith(`${LOGIN}/setup#`);
  return made.link.split("#")[1]!;
};
const setup = async (b: Browser, fields: Record<string, string>) => JSON.parse((await b.send(`${LOGIN}/setup`, { form: fields })).text) as { panel?: string; say?: string };

/** The next code of the app, one the server has not seen. */
const codeOf = (w: World, secret: string) => {
  w.clock.wait(31_000);
  return authenticator.totp(secret, authenticator.stepOf(w.clock.now()));
};

/** The first operator: a setup link, and an authenticator app set up on its page. */
async function firstOperator(w: World, b: Browser, email = BOSS) {
  const token = tokenOf(link(w, email, true));
  expect((await setup(b, { token, do: "open" })).panel).toContain(email);
  const panel = (await setup(b, { token, do: "app" })).panel!;
  const secret = panel.match(/name="secret" value="([^"]+)"/)![1]!;
  const done = await setup(b, { token, do: "confirm", secret, code: codeOf(w, secret) });
  expect(done.panel).toContain("You are an operator.");
  return { token, secret };
}

/** Signs in by mail on the login's own host name: not yet the strong proof. */
async function byMail(w: World, b: Browser, email = BOSS) {
  await b.post(`${LOGIN}/sign-in`, { way: "link", email });
  await b.post(`${LOGIN}/code`, { code: (await w.mail(email)).code }, `${LOGIN}/check-mail`);
}
/** "Confirm it's you" with a mailed code and the app's code on top. */
async function prove(w: World, b: Browser, secret: string, email = BOSS) {
  await b.send(`${LOGIN}/prove?next=%2Foperator`);
  await b.post(`${LOGIN}/prove`, { mail: "1" }, `${LOGIN}/prove?next=%2Foperator`);
  const asked = await b.post(`${LOGIN}/code`, { code: (await w.mail(email)).code }, `${LOGIN}/check-mail`);
  expect(asked.to).toBe("/second-step");
  return b.post(`${LOGIN}/second-step`, { code: codeOf(w, secret) });
}

/** A form of an operator page, sent with the account the page was shown to. */
async function act(b: Browser, path: string, fields: Record<string, string>, from = path) {
  const as = (await b.send(`${LOGIN}${from}`)).text.match(/name="as" value="([^"]+)"/)?.[1] ?? "";
  return b.post(`${LOGIN}${path}`, { as, ...fields }, `${LOGIN}${from}`);
}

async function operatorWorld() {
  const w = await world(), boss = browser(w.sites);
  const { secret } = await firstOperator(w, boss);
  await byMail(w, boss);
  expect((await prove(w, boss, secret)).to).toBe("/operator");
  return { w, boss, secret };
}
/** Rita, signed up with a password in her own browser. */
async function withRita() {
  const all = await operatorWorld(), rita = browser(all.w.sites);
  await all.w.confirmed(rita);
  const found = await all.boss.send(`${LOGIN}/operator?q=rita`);
  const id = found.text.match(/\/operator\/user\?id=(usr_[\w-]+)/)![1]!;
  const at = `/operator/user?id=${id}`;
  const does = (what: string, more: Record<string, string> = {}) => act(all.boss, "/operator/user", { id, do: what, ...more }, at);
  return { ...all, rita, id, at, does };
}

describe("the setup link", () => {
  test("makes the first operator, once, within 30 minutes, and is never a sign-in", async () => {
    const w = await world(), b = browser(w.sites);
    expect(link(w, "max@company.com", false)).toEqual({ error: "There is no account with this address. Only --operator makes one." });
    const { token } = await firstOperator(w, b);
    expect((await setup(b, { token, do: "open" })).panel).toContain("no longer works");
    const late = tokenOf(link(w, BOSS, true));
    w.clock.wait(31 * minute);
    expect((await setup(b, { token: late, do: "app" })).panel).toContain("no longer works");
    const older = tokenOf(link(w, BOSS, true)), newer = tokenOf(link(w, BOSS, true));
    expect((await setup(b, { token: older, do: "open" })).panel).toContain("no longer works");
    expect((await setup(b, { token: newer, do: "open" })).panel).toContain(BOSS);
    // Handed in where a mailed link goes, it shows no code and signs nobody in.
    const opened = await b.post(`${HOST}/mail-link`, { token: newer });
    expect(opened.text).toContain("no longer works");
  });

  test("a request from elsewhere is refused", async () => {
    const w = await world(), b = browser(w.sites);
    const token = tokenOf(link(w, BOSS, true));
    expect((await b.send(`${LOGIN}/setup`, { form: { token, do: "open" }, origin: "https://evil.example" })).status).toBe(403);
  });
});

describe("the strong proof (R-SEC-6)", () => {
  test("an operator who came in by mail opens no operator page, until the app's code on top, for an hour", async () => {
    const w = await world(), boss = browser(w.sites);
    const { secret } = await firstOperator(w, boss);
    expect((await boss.send(`${LOGIN}/operator`)).to).toBe("/sign-in?next=%2Foperator");
    await byMail(w, boss);
    const page = await boss.send(`${LOGIN}/operator`);
    expect(page.status).toBe(403);
    expect(page.text).toContain("Confirm it’s you");
    expect((await act(boss, "/operator/user", { id: "usr_x", do: "block" }, "/account")).status).toBe(403);
    await prove(w, boss, secret);
    expect((await boss.send(`${LOGIN}/operator`)).status).toBe(200);
    expect((await boss.send(`${LOGIN}/operator/status`)).text).toContain("This request came from 198.51.100.7.");
    expect((await boss.send(`${LOGIN}/operator/status`)).text).toContain("0 networks are stopped now");
    w.clock.wait(hour + minute);
    expect((await boss.send(`${LOGIN}/operator`)).status).toBe(403);
  });

  test("the app's code alone never opens a guarded account", async () => {
    const { w, secret } = await operatorWorld(), thief = browser(w.sites);
    const answer = await thief.post(`${HOST}/authenticator`, { email: BOSS, code: codeOf(w, secret) });
    expect(answer.status).toBe(422);
    expect(answer.text).toContain("That code isn’t right.");
  });

  test("a user without the right sees that the pages are for operators", async () => {
    const w = await world(), rita = browser(w.sites);
    await w.confirmed(rita);
    // The pages are on the login's own host name; the host's address has none.
    expect((await rita.send(`${HOST}/operator`)).status).toBe(404);
    await rita.post(`${LOGIN}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD });
    const page = await rita.send(`${LOGIN}/operator`);
    expect(page.status).toBe(403);
    expect(page.text).toContain("This page is for operators");
    expect((await rita.send(`${HOST}/account`)).text).not.toContain("Operator pages");
  });

  test("the host guards an admin only with a confirmed address and a passkey or app; who says strong after the proof", async () => {
    const { w, rita, id } = await withRita();
    expect(w.login.guard(id, true)).toEqual({ ok: false, why: "The account needs a passkey or an authenticator app first." });
    await rita.post(`${HOST}/account/authenticator`, { as: id, do: "start" }, `${HOST}/account`);
    const setUp = await rita.post(`${HOST}/account/authenticator`, { as: id, do: "start" }, `${HOST}/account`);
    const secret = setUp.text.match(/name="secret" value="([^"]+)"/)![1]!;
    await rita.post(`${HOST}/account/authenticator`, { as: id, do: "confirm", code: codeOf(w, secret) }, `${HOST}/account`);
    expect(w.login.guard(id, true)).toEqual({ ok: true });
    expect(w.login.who(w.request(HOST, rita))).not.toHaveProperty("strong");
    // Confirming with the password now asks for the app's code too.
    await rita.send(`${HOST}/prove`);
    expect((await rita.post(`${HOST}/prove`, { password: PASSWORD })).to).toBe("/second-step");
    await rita.post(`${HOST}/second-step`, { code: codeOf(w, secret) });
    const who = w.login.who(w.request(HOST, rita));
    expect(who).toHaveProperty("strong", true);
    expect(who).not.toHaveProperty("operator");
    await rita.post(`${LOGIN}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD });
    expect((await rita.send(`${LOGIN}/operator`)).status).toBe(403);
    expect(w.login.guard(id, false)).toEqual({ ok: true });
  });
});

describe("the operator pages (review F22)", () => {
  test("answer on the login's host name alone: an operator signed in to the app has a link there and no page at home", async () => {
    const { w, boss } = await operatorWorld();
    await boss.send(`${HOST}/prove`);
    const inApp = browser(w.sites);
    await inApp.post(`${HOST}/sign-in`, { way: "mail", email: BOSS });
    await inApp.post(`${HOST}/code`, { code: (await w.mail(BOSS)).code }, `${HOST}/check-mail`);
    expect((await inApp.send(`${HOST}/account`)).text).toContain(`href="${LOGIN}/operator"`);
    for (const path of ["/operator", "/operator/status", "/operator/user?id=usr_x"]) expect((await inApp.send(`${HOST}${path}`)).status).toBe(404);
    expect((await inApp.post(`${HOST}/operator/user`, { id: "usr_x", do: "block" }, `${HOST}/account`)).status).toBe(404);
    expect((await boss.send(`${LOGIN}/operator`)).status).toBe(200);
  });
});

describe("what an operator does", () => {
  test("finds a user, blocks them, every operator is mailed the id, and unblocks", async () => {
    const { w, id, at, does, boss } = await withRita();
    expect((await boss.send(`${LOGIN}${at}`)).text).toContain("rita@company.com");
    expect((await does("block")).text).toContain("Blocked.");
    await w.login.tick();
    const mail = w.mails.findLast((m) => m.to === BOSS && m.subject === "An account was blocked")!;
    expect(mail.text).toContain(id);
    const again = browser(w.sites);
    expect((await again.post(`${HOST}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD })).text).toContain("This account is blocked.");
    expect((await does("unblock")).text).toContain("Unblocked.");
    expect((await again.post(`${HOST}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD })).status).toBe(303);
  });

  test("signs a user out everywhere, closes and opens an account", async () => {
    const { rita, does } = await withRita();
    expect((await rita.send(`${HOST}/account`)).status).toBe(200);
    await does("sign-out");
    expect((await rita.send(`${HOST}/account`)).status).toBe(303);
    expect((await does("close")).text).toContain("Closed. It is deleted in 7 days");
    expect((await does("delete")).text).toContain("Only an account a restore left closed");
    expect((await does("reopen")).text).toContain("Opened.");
  });

  test("the only operator can't be blocked, closed or lose the right, by the pages or on their own screen", async () => {
    const { w, boss } = await operatorWorld();
    const found = await boss.send(`${LOGIN}/operator?q=boss`), id = found.text.match(/id=(usr_[\w-]+)/)![1]!;
    for (const what of ["block", "close", "remove-operator"])
      expect((await act(boss, "/operator/user", { id, do: what }, `/operator/user?id=${id}`)).text).toContain("This is the only operator.");
    expect(w.login.guard(id, false)).toEqual({ ok: false, why: "An operator’s account stays guarded." });
  });

  test("makes a second operator only of an account with a passkey or app, and then the first may go", async () => {
    const { w, boss, does } = await withRita();
    expect((await does("make-operator")).text).toContain("needs a passkey or an authenticator app");
    const max = browser(w.sites);
    const second = await firstOperator(w, max, "max@company.com");
    expect(second.secret).toBeDefined();
    const found = await boss.send(`${LOGIN}/operator?q=boss`), id = found.text.match(/id=(usr_[\w-]+)/)![1]!;
    expect((await act(boss, "/operator/user", { id, do: "remove-operator" }, `/operator/user?id=${id}`)).text).toContain("No longer an operator.");
    expect((await boss.send(`${LOGIN}/operator`)).status).toBe(403);
  });

  test("makes an account for somebody, who signs in with a mailed code and reads that it existed", async () => {
    const { w, boss } = await operatorWorld();
    const typo = await act(boss, "/operator/new", { email: "max@gmial.com", name: "Max" });
    expect(typo.text).toContain("Make it anyway");
    const made = await act(boss, "/operator/new", { email: "max@company.com", name: "Max" });
    expect(made.text).toContain("Account made.");
    await w.login.tick();
    expect(w.mails.findLast((m) => m.to === "max@company.com")!.text).toContain("Your account is ready. Sign in with a code by email");
    const max = browser(w.sites);
    await max.post(`${HOST}/sign-in`, { way: "link", email: "max@company.com" });
    await max.post(`${HOST}/code`, { code: (await w.mail("max@company.com")).code }, `${HOST}/check-mail`);
    expect((await max.send(`${HOST}/account`)).text).toContain("This account already existed.");
    expect((await act(boss, "/operator/new", { email: "max@company.com", name: "" })).text).toContain("This email has an account.");
  });
});

describe("a notice to operators", () => {
  const MAX = "max@company.com";
  async function twoOperators() {
    const all = await withRita(), max = browser(all.w.sites);
    await firstOperator(all.w, max, MAX);
    const found = await all.boss.send(`${LOGIN}/operator?q=max`);
    const maxId = found.text.match(/\/operator\/user\?id=(usr_[\w-]+)/)![1]!;
    const onMax = (what: string, more: Record<string, string> = {}) =>
      act(all.boss, "/operator/user", { id: maxId, do: what, ...more }, `/operator/user?id=${maxId}`);
    await all.w.login.tick();
    all.w.mails.length = 0;
    return { ...all, onMax };
  }
  const heard = (w: World) => w.mails.filter((m) => m.subject === "An account was blocked").map((m) => m.to).sort();

  for (const [state, act_] of [["blocked", "block"], ["closed", "close"]] as const) {
    test(`is not queued for a ${state} operator`, async () => {
      const { w, does, onMax } = await twoOperators();
      expect((await onMax(act_)).status).toBe(200);
      await w.login.tick();
      w.mails.length = 0;
      await does("block");
      await w.login.tick();
      expect(heard(w)).toEqual([BOSS]);
    });
  }
  for (const [state, what, more] of [["blocked", "block", {}], ["closed", "close", {}], ["no longer an operator", "remove-operator", {}]] as const) {
    test(`that waits is not sent on retry to one who is now ${state}`, async () => {
      const { w, does, onMax } = await twoOperators();
      w.mailOut(true);
      await does("block");
      await w.login.tick();
      expect(heard(w)).toEqual([]);
      expect((await onMax(what, more)).status).toBe(200);
      w.mailOut(false);
      w.clock.wait(5 * minute);
      await w.login.tick();
      // The notice of max's own block, if any, is queued after max is out.
      expect(heard(w)).not.toContain(MAX);
      expect(heard(w)).toContain(BOSS);
    });
  }
  // The company's contact address may be an operator's own.
  const CONTACT = "help@company.com";
  for (const [state, act_] of [["blocked", "block"], ["closed", "close"]] as const) {
    test(`that waits is not sent to a ${state} operator whose address is the company's contact`, async () => {
      const { w, boss, does } = await withRita(), help = browser(w.sites);
      await firstOperator(w, help, CONTACT);
      const id = (await boss.send(`${LOGIN}/operator?q=help`)).text.match(/\/operator\/user\?id=(usr_[\w-]+)/)![1]!;
      await w.login.tick();
      w.mails.length = 0;
      w.mailOut(true);
      await does("block");
      await w.login.tick();
      expect((await act(boss, "/operator/user", { id, do: act_ }, `/operator/user?id=${id}`)).status).toBe(200);
      w.mailOut(false);
      w.clock.wait(5 * minute);
      await w.login.tick();
      expect(heard(w)).not.toContain(CONTACT);
      expect(heard(w)).toContain(BOSS);
    });
  }
});

describe("the mailbox and everything else lost (R-BACK-4)", () => {
  const move = async () => {
    const all = await withRita();
    const said = await all.does("recover", { email: "rita@new.com", note: "Called back on the number on file." });
    expect(said.text).toContain("Both addresses have been mailed.");
    await all.w.login.tick();
    return all;
  };

  test("both addresses hear the day, the new one is held, and after 72 hours only it opens the account", async () => {
    const { w, at, boss } = await move();
    expect(w.mails.findLast((m) => m.to === "rita@company.com")!.subject).toBe("Your account is being moved");
    expect(w.mails.findLast((m) => m.to === "rita@new.com")!.subject).toBe("Your account moves to this address");
    const other = browser(w.sites);
    expect((await other.post(`${HOST}/sign-up`, { way: "password", email: "rita@new.com", password: PASSWORD })).text).toContain("This email has an account.");
    w.clock.wait(3 * day + minute);
    await w.login.tick();
    expect((await boss.send(`${LOGIN}${at}`)).status).not.toBe(200);
    const old = browser(w.sites);
    expect((await old.post(`${HOST}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD })).status).toBe(422);
    expect((await old.post(`${HOST}/sign-in`, { way: "password", email: "rita@new.com", password: PASSWORD })).status).toBe(422);
    const hers = browser(w.sites);
    await hers.post(`${HOST}/sign-in`, { way: "link", email: "rita@new.com" });
    const next = await hers.post(`${HOST}/code`, { code: (await w.mail("rita@new.com")).code }, `${HOST}/check-mail`);
    expect(next.to).toBe("/new-password");
  });

  test("what is wrong with a move stands under its field, and nothing moves", async () => {
    const { does } = await withRita();
    expect((await does("recover", { email: "rita@new.com", note: "" })).text).toContain('id="note-note" aria-live="polite">Write down');
    expect((await does("recover", { email: "rita", note: "Called back." })).text).toContain('id="email-note" aria-live="polite">Enter the new email address.');
  });

  test("a code mailed to the current address, typed in time, stops the move", async () => {
    const { w, at, boss, secret } = await move();
    const rita = browser(w.sites);
    await rita.post(`${HOST}/sign-in`, { way: "link", email: "rita@company.com" });
    await rita.post(`${HOST}/code`, { code: (await w.mail()).code }, `${HOST}/check-mail`);
    w.clock.wait(4 * day);
    await w.login.tick();
    await byMail(w, boss);
    await prove(w, boss, secret);
    const page = (await boss.send(`${LOGIN}${at}`)).text;
    expect(page).toContain("rita@company.com");
    expect(page).toContain("The move to another address was stopped");
  });
});

describe("closed accounts a restore left over (R-RST-2)", () => {
  test("an operator deletes what nobody took back", async () => {
    const { w, at, id, rita } = await withRita();
    await rita.post(`${HOST}/sign-in`, { way: "password", email: "rita@company.com", password: PASSWORD });
    expect((await rita.post(`${HOST}/account/close`, { as: id }, `${HOST}/account`)).text).toContain("Your account is closed");
    await w.restoreFrom();
    // A restore takes the right from everybody: the server's command gives it again.
    const boss = browser(w.sites), { secret } = await firstOperator(w, boss);
    await byMail(w, boss);
    await prove(w, boss, secret);
    const status = (await boss.send(`${LOGIN}/operator/status`)).text;
    expect(status).toContain("Closed accounts a restore left");
    expect(status).toContain(id);
    const asked = await boss.send(`${LOGIN}${at}&delete=1`);
    expect(asked.text).toContain("Delete this account?");
    expect((await act(boss, "/operator/user", { id, do: "delete" }, `${at}&delete=1`)).text).toContain("Deleted.");
  });
});

describe("statistics (R-LOG-2)", () => {
  test("show numbers and no people: a listed campaign by name, an address as a tag as other", async () => {
    const { w, boss } = await operatorWorld();
    for (const [email, tags] of [["a@company.com", "utm_source=someone%40mail.com&utm_campaign=spring"], ["b@company.com", ""]] as const) {
      const b = browser(w.sites);
      await b.send(`${HOST}/sign-up?${tags}`);
      await b.post(`${HOST}/sign-up?${tags}`, { way: "password", email, password: PASSWORD, ...Object.fromEntries(new URLSearchParams(tags)) });
    }
    await w.login.tick();
    const page = (await boss.send(`${LOGIN}/operator/statistics?days=7`)).text;
    expect(page).toContain("By source");
    expect(page).toContain("<td>other</td>");
    expect(page).toContain("<td>unknown</td>");
    expect(page).not.toContain("someone@mail.com");
    expect(page).not.toContain("a@company.com");
    expect(page).not.toContain("spring");
    expect((await boss.send(`${LOGIN}/operator/statistics?days=90`)).status).toBe(200);
  });
});

describe("after the phase 5 review", () => {
  test("a blocked or closed operator does not count as the other one (R-SEC-6)", async () => {
    const { w, boss } = await operatorWorld();
    const id = (await boss.send(`${LOGIN}/operator?q=boss`)).text.match(/\/operator\/user\?id=(usr_[\w-]+)/)![1]!;
    const db = openDb(join(w.dir, "data", "login.db"), w.clock.now);
    try {
      for (const [other, column] of [["usr_blocked", "blocked_at"], ["usr_closed", "closed_at"]] as const) {
        db.run(`INSERT INTO accounts (id, operator_since, ${column}) VALUES (?, 1, 1)`, other);
        expect(accounts.onlyOperator(db, id), column).toBe(true);
      }
      db.run("INSERT INTO accounts (id, operator_since) VALUES ('usr_usable', 1)");
      expect(accounts.onlyOperator(db, id)).toBe(false);
      expect(accounts.onlyOperator(db, "usr_nobody")).toBe(false);
    } finally {
      db.close();
    }
  });

  test("over 90 days no place and no time of a fault is shown (R-LOG-1)", async () => {
    const { w, boss } = await operatorWorld();
    const log = openLog(join(w.dir, "data", "log.db"), { days: 30, rows: 1000 }, w.clock.now);
    log.record({ app: "notes", name: "hook sendMail", result: "500", ms: 1, fault: "Error", place: "mail.ts:12" });
    log.flush();
    log.close();
    expect((await boss.send(`${LOGIN}/operator/statistics?days=7`)).text).toContain("mail.ts:12");
    const long = (await boss.send(`${LOGIN}/operator/statistics?days=90`)).text;
    expect(long).not.toContain("mail.ts:12");
    expect(long).toContain("Over 90 days only counts are kept.");
  });

  test("the setup page's forms are counted by name, and it has the key's copy button and the apps (R-LOG-1)", async () => {
    const w = await world(), b = browser(w.sites);
    const token = tokenOf(link(w, BOSS, true));
    await setup(b, { token, do: "open" });
    const panel = (await setup(b, { token, do: "app" })).panel!;
    expect(panel).toContain("data-copy=");
    expect(panel).toContain("https://ente.io/auth");
    await w.login.tick();
    const db = new Database(join(w.dir, "data", "log.db"), { readonly: true });
    const names = JSON.stringify(db.query("SELECT * FROM rows").all());
    db.close();
    expect(names).toContain("form /setup open");
    expect(names).toContain("form /setup app");
    expect(names).not.toContain(token);
  });

  test("on the login's own host name the account screen works and a mailed link signs in there (R-ACC-7, R-MAIL-2)", async () => {
    const { w, boss } = await operatorWorld();
    const account = (await boss.send(`${LOGIN}/account`)).text;
    const as = account.match(/name="as" value="([^"]+)"/)![1]!;
    expect((await boss.post(`${LOGIN}/account/name`, { as, name: "The Boss" }, `${LOGIN}/account`)).to).toBe("/account");
    expect((await boss.send(`${LOGIN}/account`)).text).toContain("The Boss");
    const b = browser(w.sites);
    w.clock.wait(61_000);
    await b.post(`${LOGIN}/sign-in`, { way: "link", email: BOSS });
    const link = (await w.mail(BOSS)).link!;
    expect(link).toStartWith(`${LOGIN}/mail-link#`);
    await b.send(`${LOGIN}/mail-link`);
    const answer = JSON.parse((await b.post(`${LOGIN}/mail-link`, { token: link.split("#")[1]! }, `${LOGIN}/mail-link`)).text);
    expect(answer.next).toBeString();
  });

  test("an app of the company may have any name: the operators' own sign-ins never count as its use (R-APP-5)", async () => {
    let handle: (req: Request) => Promise<Response | null> = async () => null;
    const h = await host({ settings: { apps: [
      { name: "notes", kind: "host", address: HOST },
      { name: "login-operator", kind: "web", address: "https://photos.company.com", key: "a-key-long-enough-for-the-settings-check-000" },
    ] } });
    try {
      handle = (req) => h.login.handle(req);
      const b = browser({ [HOST]: handle, [LOGIN]: handle });
      await b.post(`${LOGIN}/sign-in`, { way: "link", email: BOSS });
      await h.login.tick();
      expect(h.mails.at(-1)!.text).toContain(`${LOGIN}/mail-link#`);
      expect((await b.send(`${LOGIN}/create`)).to).toBe(`${HOST}/sign-up`);
      expect((await b.send(`${LOGIN}/sign-up`)).to).toBe(`${HOST}/sign-up`);
    } finally {
      await h.login.stop();
      h.remove();
    }
  });
});
