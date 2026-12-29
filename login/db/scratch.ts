// The working directories of backups and restores, and the removal of abandoned ones (R-RST-1).
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

/*
 * Working directories for backups and restores. They hold whole copies of the database, so what a stopped server left behind
 * is removed at the next start. The folder may hold other things, the backups included, and other servers may be at work in
 * it: only a directory that provably is one of these, and that nobody holds, is removed. Each carries a lock file that its
 * maker keeps locked for as long as it lives (the system lets go when the process ends, however it ends) and that says
 * what it is. In any doubt the directory stays.
 */
const prefix = "login-work-", lock = "owner.lock", proof = "login_work_directory";

/** A new one inside `folder`. `done` removes it. */
export function scratch(folder: string): { path: string; done: () => void } {
  const path = mkdtempSync(join(folder, prefix));
  const held = new Database(join(path, lock));
  // Exclusive mode keeps the lock after the commit, so nobody ever sees the table in a file that is not locked.
  held.run("PRAGMA locking_mode = EXCLUSIVE");
  held.run(`CREATE TABLE ${proof} (at INTEGER)`);
  return {
    path,
    done() {
      rmSync(path, { recursive: true, force: true });
      held.close();
    },
  };
}

/** Removes those inside `folder` whose maker is gone. */
export function clearAbandoned(folder: string): void {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
    const path = join(folder, entry.name);
    try {
      const held = new Database(join(path, lock), { readwrite: true, create: false });
      try {
        // Refused while its maker, or another server clearing it, holds it.
        held.run("BEGIN EXCLUSIVE");
        if (held.query("SELECT 1 FROM sqlite_master WHERE name = ?").get(proof)) rmSync(path, { recursive: true, force: true });
      } finally {
        held.close();
      }
    } catch {
      // Not one of ours, or in use: it stays.
    }
  }
}
