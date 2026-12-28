// `restore`: a backup becomes the database again, with what the apps know better, before anybody is served (R-RST-2 to R-RST-4).
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as accounts from "../accounts";
import * as changes from "../changes";
import { stopAll as stopAllRecoveries } from "../operator";
import { dropWaiting } from "../mail";
import { voidAll } from "../mail-actions";
import { endEverySession } from "../sessions";
import { endAll as endPasses } from "../passes";
import { endAll as endTrips } from "../browser";
import type { Backups } from "../settings";
import { endAll as endSignIns } from "../sign-in";
import type { ListedUser, RestoreList } from "../web/restore-list";
import { nameOf, ours, snapshot, unpack } from "./backup";
import { openDb, type Db } from "./index";

export type Report = {
  /** When the backup was made. */
  madeAt: number;
  /** What the lists change, one line each. */
  changed: string[];
  /** Lines of a list that were not taken, with why. */
  leftOut: string[];
  /** Closed accounts that nothing settles: an operator opens or deletes each. */
  waiting: string[];
};
export type Order = {
  folder: string;
  store: Backups;
  /** The backup's name; the newest if left out. */
  name?: string;
  lists: RestoreList[];
  /** Accounts blocked since the backup, from the operators' mails. */
  blocked: string[];
  /** For a stolen database: every password goes (R-RST-3). */
  distrust?: boolean;
  /** Without it nothing is changed: the report only says what would happen. */
  apply: boolean;
  now?: () => number;
};

const version = (number: string) => number.split(".").map(Number) as [number, number];
const later = (a: [number, number], b: [number, number]) => a[0] - b[0] || a[1] - b[1];

/** The database must not be open anywhere: the login is stopped first. */
function mustBeStopped(database: string): void {
  const db = new Database(database);
  try {
    db.run("PRAGMA busy_timeout = 0");
    db.run("PRAGMA locking_mode = EXCLUSIVE");
    db.run("BEGIN EXCLUSIVE");
    db.run("COMMIT");
  } catch {
    throw new Error("The database is open. Stop the server first, then run restore again.");
  } finally {
    db.close();
  }
}

export async function restore(order: Order): Promise<Report> {
  const { folder, store } = order, now = order.now ?? Date.now;
  const all = ours(await store.list());
  const chosen = order.name ? all.find((b) => b.name === order.name) : all[0];
  if (!chosen) throw new Error(order.name ? `There is no backup called ${order.name}.` : "There are no backups.");
  const database = join(folder, "login.db");
  const present = await Bun.file(database).exists();
  if (present) mustBeStopped(database);

  // A replacement disk has no folder yet.
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const work = mkdtempSync(join(folder, "restore-"));
  try {
    const copy = join(work, "login.db");
    await store.fetch(chosen.name, join(work, "backup.db.gz"));
    await unpack(join(work, "backup.db.gz"), copy);
    const db = openDb(copy, now);
    let report: Report, number: number;
    try {
      // The number after the newest: higher each time, whatever the clock says.
      number = Math.max(all[0]!.number, Number(db.meta("backup") ?? 0)) + 1;
      const preview = Symbol("preview");
      try {
        db.tx(() => {
          report = apply(db, order, chosen.at);
          if (!order.apply) throw preview;
          changes.newEpoch(db, number);
          db.setMeta("backup", number);
          db.setMeta("restored_from", chosen.at);
          db.setMeta("backup_ok_at", db.now());
          db.run("DELETE FROM meta WHERE key IN ('restore_mark', 'backup_started_at')");
        });
      } catch (error) {
        if (error !== preview) throw error;
        return report!;
      }
    } finally {
      db.close();
    }

    // What is restored is not served before the backup place has it under its number, so no older file can start.
    if (present) {
      rmSync(`${database}.before-restore`, { force: true });
      renameSync(database, `${database}.before-restore`);
    }
    for (const rest of ["-wal", "-shm"]) rmSync(`${database}${rest}`, { force: true });
    await snapshot(copy, join(work, "new.db.gz"));
    await store.put(nameOf(number, now()), join(work, "new.db.gz"));
    renameSync(copy, database);
    return report!;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Inside one transaction on the copy. */
function apply(db: Db, order: Order, madeAt: number): Report {
  const report: Report = { madeAt, changed: [], leftOut: [], waiting: [] };
  const epoch = Number(db.meta("epoch") ?? 0);
  const last = db.get<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'changes'")?.seq ?? 0;

  // Only a list that knows of something after the backup's last change counts; of two lines the higher list wins.
  const users = new Map<string, ListedUser>(), deleted = new Set<string>();
  const counting = order.lists.filter((l) => later(version(l.number), [epoch, last]) > 0).sort((a, b) => later(version(a.number), version(b.number)));
  for (const list of counting) {
    for (const user of list.users) { users.set(user.id, user); deleted.delete(user.id); }
    for (const id of list.deleted) { deleted.add(id); users.delete(id); }
  }

  accounts.allUsed(db);
  endEverySession(db);
  endPasses(db);
  endTrips(db);
  endSignIns(db);
  voidAll(db);
  // A move the user may have stopped after the backup does not go on (R-BACK-4).
  stopAllRecoveries(db);
  // Nobody can tell whether an undo was used after the backup: none works, and the addresses they held are free (R-RST-2).
  accounts.voidUndos(db);
  dropWaiting(db);
  accounts.takeRights(db);

  for (const id of deleted) {
    const has = accounts.get(db, id);
    if (has?.deletedAt) continue;
    if (has && !has.closedAt) report.leftOut.push(`${id}: a list has it as deleted, but the backup has it open`);
    else { accounts.erase(db, id); report.changed.push(`${id}: deleted`); }
  }

  const settledOpen = new Set<string>();
  for (const user of users.values()) {
    const has = accounts.get(db, user.id);
    if (has?.deletedAt) continue;
    const owner = user.email ? accounts.byEmail(db, user.email) : undefined;
    const changedHands = has && (user.changedHands ?? 0) > (has.changedHandsAt ?? 0);
    if ((!has || changedHands) && owner && owner.id !== user.id) {
      report.leftOut.push(`${user.id}: its address belongs to ${owner.id}`);
      continue;
    }
    if (!has) {
      accounts.makeAgain(db, user);
      report.changed.push(`${user.id}: made again`);
      continue;
    }
    if (changedHands) {
      accounts.startClean(db, user.id, "system");
      accounts.takeAddress(db, user.id, user.email || null, user.confirmed);
      report.changed.push(`${user.id}: changed hands since, starts clean`);
    }
    if (!user.closed) {
      settledOpen.add(user.id);
      if (has.closedAt) { accounts.reopen(db, user.id); report.changed.push(`${user.id}: open again`); }
    } else if (!has.closedAt) {
      accounts.holdClosed(db, user.id);
      report.changed.push(`${user.id}: closed`);
    }
  }

  // A closed account may have been taken back just after the last thing anybody knows: nothing deletes it by itself.
  report.waiting = accounts.holdAllClosed(db);

  for (const id of order.blocked) {
    if (accounts.block(db, id)) report.changed.push(`${id}: blocked`);
    else if (!accounts.get(db, id)?.blockedAt) report.leftOut.push(`${id}: cannot be blocked, there is no such account`);
  }
  if (order.distrust) {
    accounts.removeAllSecrets(db);
    report.changed.push("every password, passkey and authenticator app removed, and each provider of a confirmed address");
  }
  return report;
}
