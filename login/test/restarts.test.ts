// The host is stopped in the middle of a sign-up, and two copies of it run side by side: nothing is lost or counted anew.
import { describe, expect, test } from "bun:test";
import { host, minute } from "./support";

describe("restarts", () => {
  test("a sign-up and its waiting mail survive a stop; the mail then works once", async () => {
    const first = await host({ send: async () => { throw new Error("the mail server is away"); } });
    const asked = await first.call("/api/sign-up", { email: "rita@company.com" });
    expect(asked.ask).toBe("code");
    await first.login.tick();
    await first.login.stop();

    first.at.now += 2 * minute;
    const again = await host({ dir: first.dir, at: first.at });
    again.devices.set("own", first.devices.get("own")!);
    await again.login.tick();
    expect(again.mails).toHaveLength(1);
    const code = again.code("rita@company.com");
    expect((await again.call("/api/code", { signIn: asked.signIn, code })).done.session.user).toStartWith("usr_");
    expect((await again.call("/api/code", { signIn: asked.signIn, code })).no).toBe("link_over");
    await again.login.stop();
    again.remove();
  });

  test("two copies at once send each mail once and count the same limits", async () => {
    const one = await host();
    const two = await host({ dir: one.dir, at: one.at });
    for (let i = 0; i < 5; i++) await (i % 2 ? one : two).call("/api/sign-in/code", { email: `u${i}@company.com` }, { device: `d${i}` });
    await Promise.all([one.login.tick(), two.login.tick()]);
    expect(one.mails.length + two.mails.length).toBe(5);
    expect(new Set([...one.mails, ...two.mails].map((m) => m.to)).size).toBe(5);

    // Six wrong passwords, spread over both copies: the sixth waits in that network.
    await one.call("/api/sign-up", { email: "rita@company.com", password: "lighthouse keeper on duty" });
    const answers = [];
    for (let i = 0; i < 6; i++)
      answers.push((await (i % 2 ? one : two).call("/api/sign-in/password", { email: "rita@company.com", password: "no no no no no" }, { device: "stranger", network: "203.0.113.9" })).no);
    expect(answers).toEqual(["wrong", "wrong", "wrong", "wrong", "wrong", "limit"]);
    await one.login.stop();
    await two.login.stop();
    one.remove();
  }, 60_000);
});
