// The secret file and what it does: keyed digests, encryption and random tokens (R-SEC-4).
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";

export type Keys = ReturnType<typeof openKeys>;

export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

/** Writes a new secret file, readable by its owner alone. Never over an existing one. */
export function makeSecretFile(path: string): void {
  writeFileSync(path, JSON.stringify({ version: 1, key: randomToken() }) + "\n", { mode: 0o600, flag: "wx" });
}

export function openKeys(path: string) {
  if (!existsSync(path)) throw new Error(`The setting secretFile names ${path}, which isn't there. For a new login, make it: bun login/command.ts secret. Else put the old file back.`);
  if (statSync(path).mode & 0o077) throw new Error(`The secret file ${path} is readable by others: chmod 600 it.`);
  const file = JSON.parse(readFileSync(path, "utf8")) as { version?: number; key?: string };
  const master = Buffer.from(file.key ?? "", "base64url");
  if (file.version !== 1 || master.length !== 32) throw new Error(`${path} is not a secret file of this code.`);

  // Every purpose has a key of its own, so what was made for one is worth nothing for another.
  const made = new Map<string, Buffer>();
  const key = (purpose: string) => {
    let k = made.get(purpose);
    if (!k) made.set(purpose, (k = Buffer.from(hkdfSync("sha256", master, "", purpose, 32))));
    return k;
  };
  const mac = (purpose: string, text: string) => createHmac("sha256", key(purpose)).update(text).digest();

  return {
    mac,
    digest: (purpose: string, text: string) => mac(`digest ${purpose}`, text).toString("base64url"),
    seal(purpose: string, text: string): string {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key(`seal ${purpose}`), iv);
      const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
    },
    /** null for anything that was changed, sealed for another purpose or with another file. */
    open(purpose: string, sealed: string): string | null {
      const data = Buffer.from(sealed, "base64url");
      try {
        const decipher = createDecipheriv("aes-256-gcm", key(`seal ${purpose}`), data.subarray(0, 12), { authTagLength: 16 });
        decipher.setAuthTag(data.subarray(12, 28));
        return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
      } catch {
        return null;
      }
    },
  };
}
