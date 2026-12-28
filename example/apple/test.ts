// Runs the Swift kit's tests against the example login started for them: `bun example/apple/test.ts`.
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
    env: { ...process.env, LOGIN_ADDRESS: address }, stdout: "inherit", stderr: "inherit",
  });
  code = await test.exited;
} finally {
  server.kill();
  rmSync(data, { recursive: true, force: true });
}
process.exit(code);
