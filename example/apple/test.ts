// Runs the Swift kit's tests against the example login started for them: `bun example/apple/test.ts`.
// On GitHub a failure is also written as `::error::` lines, which show without signing in.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const data = mkdtempSync(join(tmpdir(), "swift-kit-"));
const ports = { HOST_PORT: "4821", PHOTOS_PORT: "4822", FILES_PORT: "4823" };
const server = Bun.spawn(["bun", join(import.meta.dir, "..", "host.ts")], { env: { ...process.env, ...ports, EXAMPLE_DATA: data }, stdout: "inherit", stderr: "inherit" });
const address = `http://127.0.0.1:${ports.HOST_PORT}`;
let code = 1;
try {
  for (let i = 0; i < 100 && !(await fetch(`${address}/mailbox`).then((r) => r.ok, () => false)); i++) await Bun.sleep(100);
  const test = Bun.spawn(["swift", "test", "--package-path", join(import.meta.dir, "..", "..", "swift")], {
    env: { ...process.env, LOGIN_ADDRESS: address }, stdout: "pipe", stderr: "pipe",
  });
  const said: string[] = [];
  const copy = async (from: ReadableStream<Uint8Array>, to: NodeJS.WriteStream) => {
    const text = new TextDecoder();
    for await (const part of from) {
      to.write(part);
      said.push(text.decode(part, { stream: true }));
    }
  };
  await Promise.all([copy(test.stdout, process.stdout), copy(test.stderr, process.stderr)]);
  code = await test.exited;
  if (code && process.env.GITHUB_ACTIONS) annotate(said.join(""));
} finally {
  server.kill();
  rmSync(data, { recursive: true, force: true });
}
process.exit(code);

/** GitHub shows ten of a step's error lines: the compiler's and the tests' first, then how the run ended. */
function annotate(output: string) {
  // The compiler colours its words, on Linux too.
  const lines = Bun.stripANSI(output).split("\n");
  const errors = [...new Set(lines.filter((line) => /: error:|^error:|recorded an issue|^✘/.test(line)))].slice(0, 9);
  const escape = (text: string) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  for (const line of [...errors, lines.slice(-30).join("\n").slice(-3000)]) console.log(`::error::${escape(line)}`);
}
