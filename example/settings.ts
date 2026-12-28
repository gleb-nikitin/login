// The example company's settings: three apps on names a developer's machine answers to by itself.
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeSecretFile } from "../login/db/keys";
import { randomToken } from "../login/db/keys";
import type { Settings } from "../login";

export const data = process.env.EXAMPLE_DATA ?? join(import.meta.dir, ".data");
export const ports = { host: Number(process.env.HOST_PORT ?? 4701), photos: Number(process.env.PHOTOS_PORT ?? 4702), files: Number(process.env.FILES_PORT ?? 4703) };
export const hostAt = `http://app.company.localhost:${ports.host}`;
export const loginAt = `http://login.company.localhost:${ports.host}`;
export const photosAt = `http://photos.company.localhost:${ports.photos}`;
export const filesAt = `http://127.0.0.1:${ports.files}`;

mkdirSync(join(data, "backups"), { recursive: true, mode: 0o700 });
const secretFile = join(data, "secret");
if (!existsSync(secretFile)) makeSecretFile(secretFile);
const keyFile = join(data, "photos-key");
if (!existsSync(keyFile)) writeFileSync(keyFile, randomToken(), { mode: 0o600 });
export const photosKey = readFileSync(keyFile, "utf8");

export const settings: Settings = {
  company: "Company", contact: "help@company.example", domain: "company.localhost", loginHost: "login.company.localhost", proxy: "none",
  folder: join(data, "login"), secretFile, backupFolder: join(data, "backups"),
  apps: [
    { name: "notes", kind: "host", address: hostAt },
    { name: "photos", kind: "web", address: photosAt, key: photosKey },
    { name: "files", kind: "linux", returns: [`${filesAt}/mail-link`] },
    { name: "iphone", kind: "ios", returns: ["company-example://login"] },
    { name: "mac", kind: "macos", returns: ["company-example://login"] },
  ],
};
