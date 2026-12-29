// The waiting mails: queued with the change that causes them, sent after it, retried until they are over (R-MAIL-4).
import type { Db } from "./db";
import type { Keys } from "./db/keys";

/** What the host's function sends. */
export type Letter = { to: string; subject: string; text: string; html?: string };
/** `first` is true on the first take: what must be written once is written then. */
export type Step = { letter: string; to: string; data: Record<string, unknown>; action: string | null; first: boolean };
export type Post = {
  /** Runs inside a transaction: what follows from a step, a letter or nothing (R-IN-3). */
  decide: (step: Step) => Letter | null;
  send: (letter: Letter) => Promise<void>;
  /** Called when a send fails; never gets the letter. */
  failed?: (error: unknown) => void;
};
export type Outbox = ReturnType<typeof outbox>;

const minute = 60_000, day = 24 * 60 * minute;

/** A restore: what waited to be sent belongs to a state that is gone. Inside the caller's transaction. */
export const dropWaiting = (db: Db): void =>
  void db.run("UPDATE outbox SET dropped_at = ?, to_enc = '', data_enc = '' WHERE sent_at IS NULL AND dropped_at IS NULL", db.now());

/** What a backup's copy leaves out: a restore drops what waits. */
export const leftOutOfBackups = ["DELETE FROM outbox WHERE sent_at IS NULL AND dropped_at IS NULL"];

export function outbox(db: Db, keys: Keys, post: Post) {
  type Row = { id: string; action_id: string | null; letter: string; to_enc: string; data_enc: string; tries: number; expires_at: number };
  // Once a mail is sent or given up, its address, code and link are emptied; the row stays to be counted.
  const settle = (column: "sent_at" | "dropped_at", id: string) =>
    db.run(`UPDATE outbox SET ${column} = ?, to_enc = '', data_enc = '' WHERE id = ?`, db.now(), id);
  const drop = (id: string) => settle("dropped_at", id);

  /** Takes one row for this copy and decides what it sends. A crash leaves it to be taken again. */
  function claim(id: string): { id: string; letter: Letter } | null {
    return db.tx(() => {
      const row = db.get<Row>(
        "UPDATE outbox SET tries = tries + 1 WHERE id = ? AND next_at <= ? AND sent_at IS NULL AND dropped_at IS NULL RETURNING *", id, db.now());
      if (!row) return null;
      db.run("UPDATE outbox SET next_at = ? WHERE id = ?", db.now() + Math.min(minute * 2 ** (row.tries - 1), 15 * minute), id);
      const spent = row.action_id && !db.get("SELECT 1 FROM mail_actions WHERE id = ? AND spent_at IS NULL AND void_at IS NULL", row.action_id);
      const to = keys.open("mail", row.to_enc), data = keys.open("mail", row.data_enc);
      if (spent || row.expires_at <= db.now() || to === null || data === null) { drop(id); return null; }
      const letter = post.decide({ letter: row.letter, to, data: JSON.parse(data), action: row.action_id, first: row.tries === 1 });
      if (!letter) { drop(id); return null; }
      return { id, letter };
    });
  }

  return {
    /** Inside the transaction of the change it tells of. */
    queue(mail: { letter: string; to: string; data?: Record<string, unknown>; action?: string; expiresAt: number }): void {
      db.run("INSERT INTO outbox (id, action_id, letter, to_enc, data_enc, next_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        db.newId("out"), mail.action ?? null, mail.letter, keys.seal("mail", mail.to), keys.seal("mail", JSON.stringify(mail.data ?? {})),
        db.now(), mail.expiresAt);
    },
    async sendDue(): Promise<void> {
      const due = db.all<{ id: string }>("SELECT id FROM outbox WHERE sent_at IS NULL AND dropped_at IS NULL AND next_at <= ? ORDER BY next_at LIMIT 100", db.now());
      for (const { id } of due) {
        try {
          const taken = claim(id);
          if (!taken) continue;
          await post.send(taken.letter);
          settle("sent_at", id);
        } catch (error) {
          post.failed?.(error);
        }
      }
    },
    /** For the operators' status page: mails that wait, those that failed at least once, and those given up in the last day. */
    state: () => db.get<{ waiting: number; failing: number; dropped: number }>(
      `SELECT count(*) waiting, count(*) FILTER (WHERE tries > 0) failing,
              (SELECT count(*) FROM outbox WHERE coalesce(sent_at, dropped_at) > ? AND dropped_at IS NOT NULL) dropped
       FROM outbox WHERE sent_at IS NULL AND dropped_at IS NULL`, db.now() - day)!,
    /**
     * What the company's daily number is spent on (R-LIM-6): the mails sent in the last 24 hours and those still to go,
     * so that no mail is promised twice. One given up, or too old to be sent, counts no more.
     */
    today: () => db.get<{ n: number }>(
      `SELECT (SELECT count(*) FROM outbox WHERE sent_at > ?)
            + (SELECT count(*) FROM outbox WHERE sent_at IS NULL AND dropped_at IS NULL AND next_at > 0 AND expires_at > ?) n`,
      db.now() - day, db.now())!.n,
    prune(limit: number): number {
      return db.trim("outbox", "coalesce(sent_at, dropped_at) <= ?", limit, db.now() - 30 * day);
    },
  };
}
