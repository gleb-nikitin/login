// The commands somebody with access to the server runs: bun login/command.ts <command>. Stop the server before `restore`.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fitting, forgetSecret, openDb } from "./db";
import { backup, folderBackups, timed } from "./db/backup";
import { address } from "./front";
import { limitBook } from "./limits";
import { importUsers } from "./db/import";
import { domainFile, hosts, paths } from "./domain-files";
import { makeSecretFile, openKeys } from "./db/keys";
import { mailActions } from "./mail-actions";
import { setupLink } from "./operator";
import { restore } from "./db/restore";
import { sessions } from "./sessions";
import { restoreList } from "./web/restore-list";
import { openStore } from "./web/store";
import { check, type Checked, type Hooks, type Settings } from "./settings";

const usage = `bun login/command.ts <command> [--settings login.settings.ts] [--hooks login.hooks.ts]

  secret                  writes a new secret file where the settings say; never over an old one
  import <file>           takes the users of an older login in, one line each (login/README.md, "Import")
  setup-link <address>    prints a link that adds a passkey or an authenticator app, once, within 30 minutes; with
    [--operator]          --operator it also gives the operator right, and makes the account if there is none
  lift <address>          lets a network's new devices type passwords again after many wrong tries from it
  forget-secret           lets the server start with a new secret file when the old one is lost for good (the guide)
  backup                  makes a backup now
  restore [<backup>] --lists <file,file|none> --blocked <id,id|none> [--distrust] [--yes]
                          the newest backup unless one is named. Without --yes it only says what would change.
  domain-files <folder>   writes the files that name your native apps, for the hosts this server does not serve
  list <web.db> <app>     on a server with the web kit: writes what it knows of its users, for a restore`;

class Wrong extends Error {}

export async function command(args: string[], say: (line: string) => void, load = loadProject): Promise<void> {
  const flags = new Map<string, string>(), words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--yes" || a === "--distrust" || a === "--operator") flags.set(a, "");
    else if (a.startsWith("--")) flags.set(a, args[++i] ?? "");
    else words.push(a);
  }
  const [name, argument] = words;
  if (!name) throw new Wrong(usage);
  // A server with the web kit has no settings of the login: its file is enough.
  if (name === "list") {
    const app = words[2];
    if (!argument || !app || !existsSync(argument)) throw new Wrong("list needs the web kit's file and this server's name in the login's settings.");
    const store = openStore(argument, "none");
    try {
      const number = store.cursor()?.number;
      if (!number) throw new Wrong("No changes have been taken from the login yet.");
      const { users, deleted } = store.listed();
      say(JSON.stringify(restoreList(app, number, users, deleted)));
    } finally {
      store.close();
    }
    return;
  }
  const { settings, hooks } = await load(flags.get("--settings") ?? "login.settings.ts", flags.get("--hooks") ?? "login.hooks.ts");
  const store = () => timed(hooks.backups ?? folderBackups(settings.backupFolder!));
  const database = join(settings.folder, "login.db");

  if (name === "secret") {
    if (existsSync(settings.secretFile)) throw new Wrong(`${settings.secretFile} is there already. It is never written over.`);
    makeSecretFile(settings.secretFile);
    say(`Written: ${settings.secretFile}. Keep a second copy in a safe place, apart from the backups.`);
  } else if (name === "setup-link") {
    if (!argument) throw new Wrong("setup-link needs the account's email address.");
    if (!existsSync(database)) throw new Wrong(`There is no database at ${database}. Start the server once first.`);
    const keys = openKeys(settings.secretFile), db = openDb(database);
    try {
      fitting(db, keys);
      const made = setupLink({ db, mails: mailActions(db, keys, settings.limits), settings }, argument, flags.has("--operator"));
      if ("error" in made) throw new Wrong(made.error);
      say(`Open this within 30 minutes. It works once, and is for the account's owner alone:\n${made.link}`);
    } finally {
      db.close();
    }
  } else if (name === "domain-files") {
    if (!argument) throw new Wrong("domain-files needs a folder to write into.");
    // Only what this run writes is in it, so a removed app leaves no file behind to be published.
    if (existsSync(argument) && readdirSync(argument).length) throw new Wrong(`${argument} is not empty. Give a new folder, and publish what is in it in place of the old files.`);
    let written = 0;
    for (const host of hosts(settings)) {
      for (const path of paths) {
        const file = domainFile({ settings }, host, path);
        if (!file) continue;
        const to = join(argument, host, path);
        mkdirSync(dirname(to), { recursive: true });
        writeFileSync(to, JSON.stringify(file, null, 2) + "\n");
        written++;
        say(`${to}: publish it at https://${host}${path}, as application/json and without a redirect.`);
      }
    }
    if (!written) say("No app has an id and a signer, so there is nothing to publish.");
  } else if (name === "import") {
    if (!argument) throw new Wrong("import needs the file.");
    // A project brings its users before it ever starts the server.
    mkdirSync(settings.folder, { recursive: true, mode: 0o700 });
    const keys = openKeys(settings.secretFile), db = openDb(database);
    try {
      fitting(db, keys);
      const done = importUsers(db, sessions(db, keys, settings.limits), settings.limits, settings.apps, await Bun.file(argument).text());
      say(`Imported ${done.accounts} accounts and ${done.deleted} deleted ids.`);
      if (done.kept.length) say(`Kept as they are, because somebody signed in or changed them here: ${done.kept.join(", ")}`);
      const answer = `${argument}.answer`;
      rmSync(answer, { force: true });
      writeFileSync(answer, done.sessions.map((s) => JSON.stringify(s) + "\n").join(""), { mode: 0o600, flag: "wx" });
      say(`${done.sessions.length} sessions go on; their new ids and first refresh tokens are in ${answer}. Delete it and ${argument} once your code has them.`);
    } finally {
      db.close();
    }
  } else if (name === "lift") {
    const who = address(argument);
    if (!who) throw new Wrong("lift needs the network's address, such as 203.0.113.9.");
    if (!existsSync(database)) throw new Wrong(`There is no database at ${database}.`);
    const keys = openKeys(settings.secretFile), db = openDb(database);
    try {
      fitting(db, keys);
      const gone = limitBook(db, keys, settings.limits).lift(who);
      say(gone ? `Lifted: ${gone} counted tries of this network are gone.` : "Nothing was counted against this network.");
    } finally {
      db.close();
    }
  } else if (name === "forget-secret") {
    if (!existsSync(database)) throw new Wrong(`There is no database at ${database}.`);
    const db = openDb(database);
    try {
      forgetSecret(db);
      say("Done. The next start takes the secret file it finds. Everybody signs in again, and authenticator apps are set up anew.");
    } finally {
      db.close();
    }
  } else if (name === "backup") {
    if (!existsSync(database)) throw new Wrong(`There is no database at ${database}.`);
    const db = openDb(database);
    try {
      const result = await backup(db, settings.folder, store(), 0);
      if ("done" in result) say(`Backup ${result.done}.`);
      else if ("old" in result) throw new Wrong("The backup place holds a higher number: this database is an old one. Nothing was sent.");
      else if ("failed" in result) throw result.failed;
    } finally {
      db.close();
    }
  } else if (name === "restore") {
    const lists = flags.get("--lists"), blocked = flags.get("--blocked");
    if (!lists || !blocked)
      throw new Wrong("restore needs --lists (the apps' lists, or `none`) and --blocked (ids blocked since the backup, from the operators' mails, or `none`).");
    const many = (value: string) => (value === "none" ? [] : value.split(",").filter(Boolean));
    const report = await restore({
      folder: settings.folder, store: store(), name: argument, distrust: flags.has("--distrust"), apply: flags.has("--yes"),
      lists: await Promise.all(many(lists).map((file) => Bun.file(file).json())), blocked: many(blocked),
    });
    say(`Backup of ${new Date(report.madeAt).toISOString()}.`);
    for (const line of report.changed) say(`  ${line}`);
    if (report.leftOut.length) say("Left out:");
    for (const line of report.leftOut) say(`  ${line}`);
    if (report.waiting.length) say(`Closed accounts that wait for an operator to open or delete them: ${report.waiting.join(", ")}`);
    if (flags.has("--yes") && existsSync(`${database}.before-restore`))
      say(`The database as it was before the restore stays at ${database}.before-restore: delete it when you no longer need it. The restored one is the backup's, so what was deleted since can be in it again.`);
    say(flags.has("--yes") ? "Restored. Start the server." : "Nothing was changed. Add --yes to restore.");
  } else throw new Wrong(usage);
}

/** The project's two files, each with its value as the default export. */
async function loadProject(settingsFile: string, hooksFile: string): Promise<{ settings: Checked; hooks: Hooks }> {
  const read = async (file: string) => {
    if (!existsSync(file)) throw new Wrong(`There is no ${file}. Run this from the folder that has it, or name it.`);
    return (await import(resolve(file))).default;
  };
  const settings = (await read(settingsFile)) as Settings, hooks = (await read(hooksFile)) as Hooks;
  return { settings: check(settings, hooks), hooks };
}

if (import.meta.main) {
  try {
    await command(process.argv.slice(2), console.log);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
