// What a provider's token and answer must say before they count (R-IN-5, R-IN-6), and what stays the same whoever asks.
import { describe, expect, test } from "bun:test";
import { addresses, fromCode, fromToken, googleWants, Invalid, type Reach } from "../providers";
import { sentences } from "../say";
import type { App } from "../settings";
import { standIn } from "./provider-stand";
import { host } from "./support";

const stand = standIn();
const NOW = Date.UTC(2026, 0, 1);
stand.clock = () => NOW;
const reach = (fetch = stand.fetch): Reach => ({ fetch, at: addresses, now: () => NOW });
const want = { clients: ["web.apps.google"], nonce: "n" };
const token = (more: Record<string, unknown> = {}, audience = "web.apps.google") => stand.token("google", audience, "n", "rita@gmail.com", more);

describe("a provider's token", () => {
  test("counts for a mailbox only where the provider says it checked it", async () => {
    expect(await fromToken(reach(), "google", token(), want)).toMatchObject({ email: "rita@gmail.com", vouched: true });
    expect((await fromToken(reach(), "google", token({ email_verified: false }), want)).vouched).toBe(false);
  });
  test("is refused from another issuer, for another client, out of date or for another request", async () => {
    for (const bad of [token({ iss: "https://evil.example" }), token({}, "other.apps.google"), token({ exp: NOW / 1000 - 3600 }), token({ nonce: "old" })])
      await expect(fromToken(reach(), "google", bad, want)).rejects.toThrow(Invalid);
  });
  test("from an Android app's sheet names the web client as its audience and that app as who asked", async () => {
    const droid = { name: "droid", kind: "android" } as App;
    const p = { google: { clientId: "web.apps.google", secret: "s", apps: { droid: ["debug.apps.google", "release.apps.google"] } } };
    const wants = { ...googleWants(p, droid, "debug.apps.google"), nonce: "n" };
    expect(await fromToken(reach(), "google", token({ azp: "release.apps.google" }), wants)).toMatchObject({ email: "rita@gmail.com" });
    for (const bad of [token({ azp: "stranger.apps.google" }), token(), token({ azp: "debug.apps.google" }, "debug.apps.google")])
      await expect(fromToken(reach(), "google", bad, wants)).rejects.toThrow(Invalid);
  });
  test("a broken answer of the key address is not kept", async () => {
    let broken = true;
    const r = reach((async (url, init) => (broken && url === addresses.google.keys ? Response.json({ oops: true }) : stand.fetch(url, init))) as Reach["fetch"]);
    await expect(fromToken(r, "google", token(), want)).rejects.toThrow("without keys");
    broken = false;
    expect(await fromToken(r, "google", token(), want)).toMatchObject({ vouched: true });
  });
});

describe("Facebook", () => {
  test("is called with a version, and the app's secret goes in a post", async () => {
    for (const address of [addresses.facebook.authorize, addresses.facebook.token, addresses.facebook.me]) expect(address).toMatch(/\/v\d+\.\d\//);
    const calls: { url: string; init?: RequestInit }[] = [];
    const r = reach((async (url, init) => {
      calls.push({ url, init });
      return stand.fetch(url, init);
    }) as Reach["fetch"]);
    const code = stand.back(`${addresses.facebook.authorize}?state=s`, "rita@company.com").code;
    await fromCode(stand.settings, r, "facebook", { code, redirect: "https://login.company.com/provider/return/facebook", nonce: "n" });
    expect(calls[0]!.init?.method).toBe("POST");
    for (const { url } of calls) expect(url).not.toContain("facebook-secret");
  });
});

describe("the password door and the daily number", () => {
  test("an unknown address and a wrong password get the same answer, and both are checked (R-IN-3)", async () => {
    const h = await host();
    try {
      await h.call("/api/sign-up", { email: "rita@company.com", password: "lighthouse keeper on duty" });
      const ask = async (email: string, device: string) => {
        const started = performance.now();
        const answer = await h.call("/api/sign-in/password", { email, password: "not it" }, { device });
        return { answer: { ...answer, request: undefined }, ms: performance.now() - started };
      };
      const wrong = await ask("rita@company.com", "a"), unknown = await ask("nobody@company.com", "b");
      expect(unknown.answer).toEqual(wrong.answer);
      expect(unknown.answer).toMatchObject({ say: sentences.wrong_password });
      // A real password check takes far longer than a look in a table.
      expect(unknown.ms).toBeGreaterThan(wrong.ms / 4);
    } finally {
      await h.login.stop();
      h.remove();
    }
  });
  test("once the company's number of mails is gone, no more is asked for (R-LIM-6)", async () => {
    const h = await host({ settings: { mailsADay: 1 } });
    try {
      expect((await h.call("/api/sign-up", { email: "a@company.com" }, { device: "a" })).ask).toBe("code");
      await h.login.tick();
      expect(await h.call("/api/sign-up", { email: "b@company.com" }, { device: "b" })).toMatchObject({ no: "limit", say: sentences.mail_full });
    } finally {
      await h.login.stop();
      h.remove();
    }
  });
});
