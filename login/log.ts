// Requests and errors by name, in a file of their own; after a while only counts per day (R-LOG-1). Never stops a sign-in.
import { Database } from "bun:sqlite";
import { privateFile } from "./db";

export type Entry = { app: string; name: string; result: string; ms: number; requestId?: string; fault?: string; place?: string };
export type LogRow = { at: number; app: string; name: string; result: string; ms: number; request_id: string | null; fault: string | null; place: string | null };
export type DayCount = { day: string; app: string; name: string; result: string; fault: string; count: number };
export type Log = ReturnType<typeof openLog>;

const day = 24 * 60 * 60_000;
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

const addToDays = "ON CONFLICT DO UPDATE SET count = count + excluded.count";

/** A file of an older version counted a row for its day when the row went. Those still there are counted here, once. */
function countOnce(db: Database): void {
  db.transaction(() => {
    if (db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version >= 1) return;
    db.run(`INSERT INTO days SELECT date(at / 1000, 'unixepoch'), app, name, result, coalesce(fault, ''), count(*) FROM rows WHERE true
            GROUP BY 1, 2, 3, 4, 5 ${addToDays}`);
    db.run("CREATE INDEX IF NOT EXISTS rows_faults ON rows (at) WHERE fault IS NOT NULL");
    db.run("PRAGMA user_version = 1");
  }).immediate();
}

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
      privateFile(path);
      db = new Database(path, { create: true, strict: true });
      db.run("PRAGMA busy_timeout = 1000");
      db.run("PRAGMA journal_mode = WAL");
      db.run(`CREATE TABLE IF NOT EXISTS rows (at INTEGER NOT NULL, app TEXT NOT NULL, name TEXT NOT NULL, result TEXT NOT NULL,
                ms INTEGER NOT NULL, request_id TEXT, fault TEXT, place TEXT) STRICT`);
      db.run("CREATE INDEX IF NOT EXISTS rows_at ON rows (at)");
      db.run(`CREATE TABLE IF NOT EXISTS days (day TEXT NOT NULL, app TEXT NOT NULL, name TEXT NOT NULL, result TEXT NOT NULL,
                fault TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (day, app, name, result, fault)) STRICT`);
      countOnce(db);
    } catch (error) {
      broke(error);
      db = null;
    }
  }
  let batch: LogRow[] = [];
  /** Requests turned away, counted for their day without a row each (R-LIM-11). */
  let refusals = new Map<string, DayCount>();
  /** How many rows the file holds, so that the limit is applied as rows are written and not once a day. */
  let held = safely((db) => db.query<{ n: number }, []>("SELECT count(*) n FROM rows").get()!.n, 0);

  function flush(): void {
    const rows = batch, turned = refusals;
    batch = [];
    refusals = new Map();
    safely((db) => {
      const insert = db.query("INSERT INTO rows VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      const add = db.query(`INSERT INTO days VALUES (?, ?, ?, ?, ?, ?) ${addToDays}`);
      for (const r of rows) {
        const day = dayOf(r.at), fault = r.fault ?? "", key = `${day} ${r.app} ${r.name} ${r.result} ${fault}`;
        const count = turned.get(key);
        if (count) count.count++;
        else turned.set(key, { day, app: r.app, name: r.name, result: r.result, fault, count: 1 });
      }
      db.transaction(() => {
        for (const r of rows) insert.run(r.at, r.app, r.name, r.result, r.ms, r.request_id, r.fault, r.place);
        for (const d of turned.values()) add.run(d.day, d.app, d.name, d.result, d.fault, d.count);
      }).immediate();
      held += rows.length;
    }, undefined);
    // A hundredth over, so that not every write cuts.
    if (held > keep.rows + Math.ceil(keep.rows / 100)) prune();
  }

  /** Rows too old, or too many, go; their day's count has them already. */
  function prune(): void {
    safely((db) => {
      db.transaction(() => {
        const extra = db.query<{ at: number }, [number]>("SELECT at FROM rows ORDER BY at DESC LIMIT 1 OFFSET ?").get(keep.rows);
        const upTo = Math.max(now() - keep.days * day, extra?.at ?? 0);
        db.query("DELETE FROM rows WHERE at <= ?").run(upTo);
      }).immediate();
      held = db.query<{ n: number }, []>("SELECT count(*) n FROM rows").get()!.n;
    }, undefined);
  }

  return {
    /** Takes these fields and no others, so nothing typed can come along. */
    record(e: Entry): void {
      if (!db) return;
      batch.push({ at: now(), app: e.app, name: e.name, result: e.result, ms: Math.round(e.ms), request_id: e.requestId ?? null, fault: e.fault ?? null, place: e.place ?? null });
      if (batch.length >= 100) flush();
    },
    /** One more request turned away today: no row, so a flood writes nothing. */
    refused(app: string, name: string): void {
      if (!db) return;
      const day = dayOf(now()), key = `${day} ${app} ${name} no:limit `;
      const count = refusals.get(key);
      if (count) count.count++;
      else refusals.set(key, { day, app, name, result: "no:limit", fault: "", count: 1 });
    },
    flush,
    prune,
    /**
     * For the statistics (R-LOG-2): how often each app, name, result and kind of fault came since the day of `from`, and for the faults
     * that still have rows, where in the code and when first and last. `rowsFrom`: the oldest row there is.
     */
    summary(from: number) {
      flush();
      return safely((db) => ({
        counts: db.query<Omit<DayCount, "day">, [string]>(
          "SELECT app, name, result, fault, sum(count) count FROM days WHERE day >= ? GROUP BY 1, 2, 3, 4 ORDER BY count DESC, app, name, result")
          .all(dayOf(from)),
        faults: db.query<{ app: string; name: string; fault: string; place: string | null; count: number; first: number; last: number }, [number]>(
          `SELECT app, name, fault, place, count(*) count, min(at) first, max(at) last FROM rows WHERE at >= ? AND fault IS NOT NULL
           GROUP BY 1, 2, 3, 4 ORDER BY last DESC`).all(from),
        rowsFrom: db.query<{ at: number | null }, []>("SELECT min(at) at FROM rows").get()?.at ?? null,
      }), { counts: [], faults: [], rowsFrom: null });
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
