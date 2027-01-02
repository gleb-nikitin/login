// The headless browser of `check-app` when it stops answering, played by a script and a small server.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open } from "../check-app";

const before = { CHROMIUM: process.env.CHROMIUM, GITHUB_ACTIONS: process.env.GITHUB_ACTIONS };
const closing: (() => unknown)[] = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
  for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
});

/** A "browser" that answers the listed protocol methods and no other, and notes its process and profile. */
function pretend(answers: string[]) {
  const folder = mkdtempSync(join(tmpdir(), "pretend-browser-")), note = join(folder, "note"), program = join(folder, "browser");
  const server = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch: (req, server) => (server.upgrade(req) ? undefined : Response.json([{ type: "page", webSocketDebuggerUrl: `ws://127.0.0.1:${server.port}/page` }])),
    websocket: { message(socket, text) { const { id, method } = JSON.parse(String(text)); if (answers.includes(method)) socket.send(JSON.stringify({ id, result: {} })); } },
  });
  writeFileSync(program, `#!/bin/sh\nfor a in "$@"; do case "$a" in --user-data-dir=*) echo "$$ \${a#*=}" > ${note};; esac; done\necho "DevTools listening on ws://127.0.0.1:${server.port}/x" >&2\nexec sleep 30\n`);
  chmodSync(program, 0o755);
  process.env.CHROMIUM = program;
  delete process.env.GITHUB_ACTIONS;
  closing.push(() => server.stop(true), () => rmSync(folder, { recursive: true, force: true }));
  return () => {
    const [pid, profile] = readFileSync(note, "utf8").trim().split(" ");
    let running = true;
    try { process.kill(Number(pid), 0); } catch { running = false; }
    return { running, profile: existsSync(profile!) };
  };
}

describe("check-app with a browser that stops answering", () => {
  for (const method of ["Page.enable", "Runtime.enable"])
    test(`while starting (${method}) leaves no browser and no profile`, async () => {
      const left = pretend(method === "Page.enable" ? [] : ["Page.enable"]);
      await expect(open(true, 500)).rejects.toThrow(`The browser did not answer in 0.5 s: ${method}`);
      expect(left()).toEqual({ running: false, profile: false });
    });

  test("later names the protocol method, never what was sent", async () => {
    const left = pretend(["Page.enable", "Runtime.enable"]);
    const b = await open(true, 500);
    process.env.GITHUB_ACTIONS = "true";
    const said = spyOn(console, "log").mockImplementation(() => {});
    closing.push(() => said.mockRestore());
    const error = await b.run(`signUp("rita@company.com", "lighthouse keeper on duty")`).then(() => "answered", (e) => String(e));
    const words = "The browser did not answer in 0.5 s: Runtime.evaluate";
    expect(error).toBe(`Error: ${words}`);
    expect(said.mock.calls).toEqual([[`::error::${words}`]]);
    await b.close();
    expect(left()).toEqual({ running: false, profile: false });
  });
});
