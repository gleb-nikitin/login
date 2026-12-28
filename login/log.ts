// Requests and errors by name, in a file of their own; after a while only counts per day (R-LOG-1). Never stops a sign-in.
import { Database } from "bun:sqlite";

export type Entry = { app: string; name: string; result: string; ms: number; requestId?: string; fault?: string; place?: string };
export type LogRow = { at: number; app: string; name: string; result: string; ms: number; request_id: string | null; fault: string | null; place: string | null };
export type DayCount = { day: string; app: string; name: string; result: string; fault: string; count: number };
export type Log = ReturnType<typeof openLog>;

const day = 24 * 60 * 60_000;

export function openLog(path: string, keep: { days: number; rows: number }, now: () => number = Date.now, broke: (error: unknown) => void = () => {}) {
  let db: Database | null = null;
  const safely = <T>(work: (db: Database) => T, otherwise: T): T => {
    try {
      return db ? work(db) : otherwise;
    } catch (error) {
      broke(error);
      return otherwise;
    }
  };
  if (keep.days > 0) {
    try {
      db = new Database(path, { create: true, strict: true });
      db.run("PRAGMA busy_timeout = 1000");
      db.run("PRAGMA journal_mode = WAL");
      db.run(`CREATE TABLE IF NOT EXISTS rows (at INTEGER NOT NULL, app TEXT NOT NULL, name TEXT NOT NULL, result TEXT NOT NULL,
                ms INTEGER NOT NULL, request_id TEXT, fault TEXT, place TEXT) STRICT`);
      db.run("CREATE INDEX IF NOT EXISTS rows_at ON rows (at)");
      db.run(`CREATE TABLE IF NOT EXISTS days (day TEXT NOT NULL, app TEXT NOT NULL, name TEXT NOT NULL, result TEXT NOT NULL,
                fault TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (day, app, name, result, fault)) STRICT`);
    } catch (error) {
      broke(error);
      db = null;
    }
  }
  let batch: LogRow[] = [];

  function flush(): void {
    const rows = batch;
    batch = [];
    safely((db) => {
      const insert = db.query("INSERT INTO rows VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      db.transaction(() => {
        for (const r of rows) insert.run(r.at, r.app, r.name, r.result, r.ms, r.request_id, r.fault, r.place);
      }).immediate();
    }, undefined);
  }

  return {
    /** Takes these fields and no others, so nothing typed can come along. */
    record(e: Entry): void {
      if (!db) return;
      batch.push({ at: now(), app: e.app, name: e.name, result: e.result, ms: Math.round(e.ms), request_id: e.requestId ?? null, fault: e.fault ?? null, place: e.place ?? null });
      if (batch.length >= 100) flush();
    },
    flush,
    /** Rows too old, or too many, are added to their day's count and go. */
    prune(): void {
      safely((db) => {
        db.transaction(() => {
          const extra = db.query<{ at: number }, [number]>("SELECT at FROM rows ORDER BY at DESC LIMIT 1 OFFSET ?").get(keep.rows);
          const upTo = Math.max(now() - keep.days * day, extra?.at ?? 0);
          db.query(`INSERT INTO days SELECT date(at / 1000, 'unixepoch'), app, name, result, coalesce(fault, ''), count(*) FROM rows WHERE at <= ?
                    GROUP BY 1, 2, 3, 4, 5 ON CONFLICT DO UPDATE SET count = count + excluded.count`).run(upTo);
          db.query("DELETE FROM rows WHERE at <= ?").run(upTo);
        }).immediate();
      }, undefined);
    },
    rows: () => safely((db) => db.query("SELECT * FROM rows ORDER BY at").all() as LogRow[], []),
    days: () => safely((db) => db.query("SELECT * FROM days ORDER BY day, app, name, result, fault").all() as DayCount[], []),
    close(): void {
      flush();
      safely((db) => db.close(), undefined);
      db = null;
    },
  };
}
