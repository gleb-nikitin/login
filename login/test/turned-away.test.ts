// A page or call turned away for a minute loses nothing: it says so, and the next try is the same one (R-LIM-11).
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import api from "../api.json";
import { sentences } from "../say";
import { minute } from "./support";
import { browser, closesAfterEach, HOST, LOGIN, world } from "./web-support";

closesAfterEach();

/** As much of a page as the two scripts touch here. Setting markup or text replaces what stands in an element. */
function element(tag = "div"): any {
  let text = "";
  const e: any = {
    tag, children: [] as any[], dataset: {}, className: "", disabled: false, on: {} as Record<string, (event: any) => void>,
    append: (...more: any[]) => e.children.push(...more),
    setAttribute: () => {},
    addEventListener: (type: string, run: (event: any) => void) => (e.on[type] = run),
    querySelector: (name: string) => e.children.find((c: any) => c.tag === name) ?? null,
    querySelectorAll: () => [],
    classList: { add: () => {}, toggle: () => {} },
    get textContent() { return text; },
    set textContent(value: string) { text = value; e.children = []; },
    set innerHTML(markup: string) { e.children = [...markup.matchAll(/<([a-z0-9]+)/g)].map((m) => element(m[1])); },
  };
  return e;
}
const settled = () => Bun.sleep(5);

/** Runs one of the pages' scripts against the elements it finds and the answers its requests get. */
async function script(name: "sso" | "enhance", found: Record<string, any>, url: string, answers: object[],
  { all = {} as Record<string, any[]> } = {}) {
  const store = new Map<string, string>();
  const at = new URL(url), went: string[] = [], asked: string[] = [];
  const location = { pathname: at.pathname, search: at.search, hash: at.hash, replace: (to: string) => went.push(to), assign: (to: string) => went.push(to), reload: () => went.push("reload") };
  const document = { querySelector: (s: string) => found[s] ?? null, querySelectorAll: (s: string) => all[s] ?? [], createElement: element, documentElement: element() };
  const heard: Record<string, ((event: any) => void)[]> = {};
  const session = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  const fetch = async (_: string, init: { body: URLSearchParams }) => {
    asked.push(String(init.body));
    return { json: async () => answers.shift() };
  };
  const source = await Bun.file(join(import.meta.dir, "..", "web", "assets", `${name}.js`)).text();
  const listen = (type: string, run: (event: any) => void) => (heard[type] ??= []).push(run);
  new Function("document", "location", "history", "fetch", "addEventListener", "sessionStorage", source)(document, location, { replaceState: () => (location.hash = "") }, fetch, listen, session);
  await settled();
  return { went, asked, fire: (type: string, event: object) => heard[type]?.forEach((run) => run(event)) };
}
const retry = (place: any) => place.children.find((c: any) => c.tag === "button");

describe("turned away for now", () => {
  const no = { say: sentences.too_many };

  test("back from another domain: the sentence, a way back, and another try with the same code", async () => {
    const place = element();
    place.dataset.return = "form-token";
    const page = await script("sso", { "[data-return]": place }, `${HOST}/login-trip?code=abc`, [no, { next: "/sign-in" }]);
    expect(page.went).toEqual([]);
    expect(place.children.map((c: any) => c.textContent)).toContain(sentences.too_many);
    expect(place.children.some((c: any) => c.tag === "a")).toBe(true);
    retry(place).onclick();
    await settled();
    expect(page.went).toEqual(["/sign-in"]);
    expect(page.asked[1]).toBe(page.asked[0]!);
  });

  test("a pass an app sent the browser with is tried again, though it has left the address bar", async () => {
    const place = element();
    Object.assign(place.dataset, { login: LOGIN, app: "photos", form: "form-token", next: "/", same: "" });
    const page = await script("sso", { "[data-arrive]": place }, `${HOST}/login-pass#the-pass`, [no, { next: "/" }]);
    retry(place).onclick();
    await settled();
    expect(page.went).toEqual(["/"]);
    expect(page.asked[1]).toContain("pass=the-pass");
  });

  test("\"Try again\" keeps a mailed link's token in the address", async () => {
    const w = await world({ home: "/", limits: { networkRequestsPerMinute: 2 } }), b = browser(w.sites);
    await b.send(`${HOST}/sign-in`);
    await b.send(`${HOST}/sign-in`);
    const busy = await b.send(`${HOST}/mail-link`);
    expect(busy.status).toBe(429);
    expect(busy.text).toContain("data-again");
    for (const [hash, went] of [["#token", ["reload"]], ["", []]] as const) {
      const link = element("a");
      const page = await script("enhance", { "[data-again]": link }, `${HOST}/mail-link${hash}`, []);
      let held = false;
      link.on.click({ preventDefault: () => (held = true) });
      expect(page.went).toEqual([...went]);
      expect(held).toBe(!!hash);
    }
  });

  test("the link's own request is answered in words, and tried again from the page", async () => {
    const w = await world({ home: "/", limits: { networkRequestsPerMinute: 3 } }), b = browser(w.sites);
    expect((await b.post(`${HOST}/sign-in`, { way: "link", email: "rita@company.com" })).to).toBe("/check-mail");
    const { link } = await w.mail(), [address, token] = link.split("#") as [string, string];
    const opened = await b.send(address);
    const form = opened.text.match(/data-link="([^"]+)"/)![1]!;
    const refused = await b.send(address, { form: { form, token } });
    expect(refused.status).toBe(429);
    expect(JSON.parse(refused.text)).toEqual({ say: sentences.too_many });
    w.clock.wait(minute + 1000);
    expect((await b.send(address, { form: { form, token } })).status).toBe(200);

    const place = element();
    place.dataset.link = form;
    const page = await script("enhance", { "[data-link]": place }, link, [no, { next: "/create" }]);
    expect(place.children.find((c: any) => c.tag === "p").textContent).toBe(sentences.too_many);
    retry(place).onclick();
    await settled();
    expect(page.went).toEqual(["/create"]);
    expect(page.asked[1]).toContain(`token=${token}`);
  });

  test("a call's refusal has only the fields the contract names", async () => {
    const w = await world({ home: "/", limits: { networkRequestsPerMinute: 1 } });
    const call = async () => (await w.login.handle(new Request(`${LOGIN}/api/ways`, {
      method: "POST", body: "{}", headers: { "content-type": "application/json", "x-version": "1", "x-app": "files", "x-forwarded-for": "203.0.113.9" },
    })))!;
    await call();
    const refused = await call();
    expect(refused.status).toBe(429);
    const body = await refused.json() as object, contract = api.components.schemas.No;
    expect(Object.keys(body).filter((k) => !(k in contract.properties))).toEqual([]);
    expect(body).toMatchObject({ no: "limit", flood: true });
  });
});

describe("one press, and what a button says of it", () => {
  test("\"Sign in on iPhone\" pressed twice asks once", async () => {
    const place = element(), button = element("button");
    place.dataset.link = "form-token";
    place.querySelector = () => button;
    const page = await script("enhance", { "[data-link]": place }, `${HOST}/mail-link#token`, [{ panel: "<button data-tap></button>" }, { panel: "<p></p>" }]);
    button.onclick();
    button.onclick();
    await settled();
    expect(page.asked).toHaveLength(2);
    expect(page.asked[1]).toContain("tap=1");
  });

  /** A field with what is saved in it and its form's button, as the account page holds them. */
  function saved(name: string, value: string) {
    const b = element("button"), listeners: Record<string, ((event: any) => void)[]> = {};
    let markup = `Save ${name}`;
    Object.defineProperty(b, "innerHTML", { get: () => markup, set: (v: string) => (markup = v) });
    Object.defineProperty(b, "textContent", { get: () => markup, set: (v: string) => (markup = v) });
    b.dataset = { word: `${name} saved` };
    let submit: (event: any) => void = () => {};
    const form = { querySelector: () => b, addEventListener: (_: string, run: (event: any) => void) => (submit = run) };
    const input: any = {
      name, value, dataset: { saved: value }, form, invalid: false,
      hasAttribute: (a: string) => a === "aria-invalid" && input.invalid,
      addEventListener: (type: string, run: (event: any) => void) => (listeners[type] ??= []).push(run),
      dispatchEvent: (e: Event) => listeners[e.type]?.forEach((run) => run(e)),
      type: (text: string) => { input.value = text; input.invalid = false; input.dispatchEvent(new Event("input")); },
    };
    return { input, b, submit: (event: object) => submit(event) };
  }

  test("an address put back rests again, after a refusal and after a warning", async () => {
    const email = saved("email", "rita@company.com");
    // The page as a refused or doubted address leaves it: the field holds what was typed, and says so.
    email.input.value = "rita@gmial.com";
    email.input.invalid = true;
    email.b.innerHTML = "<span>Continue anyway</span>";
    await script("enhance", {}, `${HOST}/account/profile`, [], { all: { "input[data-saved]": [email.input] } });
    expect(email.b.disabled).toBe(false);
    email.input.type("rita@company.com");
    expect([email.b.disabled, email.b.textContent]).toEqual([true, "email saved"]);
    email.input.type("");
    expect([email.b.disabled, email.b.innerHTML]).toEqual([false, "<span>Continue anyway</span>"]);
  });

  test("an unchanged value is not sent, by Enter or any button; a changed one is", async () => {
    const email = saved("email", "rita@company.com");
    await script("enhance", {}, `${HOST}/account/profile`, [], { all: { "input[data-saved]": [email.input] } });
    const held = () => {
      let prevented = false;
      email.submit({ preventDefault: () => (prevented = true) });
      return prevented;
    };
    expect(held()).toBe(true);
    email.input.type("rita@gmial.com");
    expect(held()).toBe(false);
    email.input.type(" rita@company.com ");
    expect(held()).toBe(true);
  });
});
