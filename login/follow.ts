// What follows a new account: the project's hook hears of each one after it is kept, and again until it succeeds.
import * as accounts from "./accounts";
import * as changes from "./changes";
import type { Core } from "./core";

const minute = 60_000, patience = 30_000, triesAtMost = 60;

/** Waits for `work` so long and no longer: nothing outside may hold the login's own work for good. The work itself goes on. */
export function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let waited: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, no) => (waited = setTimeout(() => no(new Error("Timeout")), ms)));
  return Promise.race([work, late]).finally(() => clearTimeout(waited));
}

/** `run` goes apart from the mails and backups, so a slow hook holds up only the hooks behind it. */
export function follow(core: Core): { run(): Promise<void>; stop(): Promise<void> } {
  const { db, hooks } = core;
  let notBefore = 0, tries = 0, stopped = false, running: Promise<void> | null = null, leave = () => {};
  const seen = (n: number) => Number(db.meta("told_new") ?? 0) !== n && db.tx(() => db.setMeta("told_new", n));
  async function tell(): Promise<void> {
    const { last, made } = changes.madeSince(db, Number(db.meta("told_new") ?? 0));
    // Without a hook the place moves on too, so a hook added later is not told of everybody at once.
    if (!hooks.newAccount) return void seen(last);
    if (db.now() < notBefore) return;
    for (const { n, account } of made) {
      if (stopped) return;
      const a = accounts.get(db, account);
      if (a) {
        let waited: ReturnType<typeof setTimeout> | undefined;
        try {
          const late = new Promise<never>((_, no) => {
            waited = setTimeout(() => no(new Error("Timeout")), patience);
            leave = () => no(new Error("Stopping"));
          });
          await Promise.race([Promise.resolve(hooks.newAccount({
            user: a.id, confirmed: a.confirmedAt !== null, ...(a.email ? { email: a.email } : {}), ...(a.name ? { name: a.name } : {}),
            ...about(accounts.sourceOf(db, a.id)),
          })), late]);
        } catch (error) {
          if (stopped) return;
          console.error(`The new-account hook failed for ${account}: ${error instanceof Error ? error.name : "Error"}`);
          // Given up after an hour or so, so that one account can't hold back all the others.
          if (++tries < triesAtMost) return void (notBefore = db.now() + minute);
        } finally {
          clearTimeout(waited);
        }
      }
      tries = 0;
      seen(n);
    }
    seen(last);
  }
  return {
    run: () => (running ??= tell().finally(() => (running = null))),
    async stop() {
      stopped = true;
      leave();
      await running;
    },
  };
}

function about(source: ReturnType<typeof accounts.sourceOf>) {
  const { app, way, ...rest } = source ?? ({} as NonNullable<typeof source>);
  return { ...(app ? { app } : {}), ...(way ? { way } : {}), ...(Object.keys(rest).length ? { source: rest } : {}) };
}
