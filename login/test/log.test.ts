// The request log: names, never what was typed; old rows become counts per day (R-LOG-1).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { openLog } from "../log";
import { day, world, type World } from "./support";

let w: World;
beforeEach(() => { w = world(); });
afterEach(() => w.close());

const open = (more = {}) => openLog(join(w.dir, "log.db"), { days: 30, rows: 1_000_000, ...more }, w.clock.now);
const row = { app: "notes", name: "password", result: "done", ms: 12 };

describe("log", () => {
  test("writes in a batch and keeps the columns named, nothing else", () => {
    const log = open();
    log.record({ ...row, email: "rita@company.com" } as never);
    expect(log.rows()).toEqual([]);
    log.flush();
    expect(log.rows()).toEqual([{ at: w.clock.now(), app: "notes", name: "password", result: "done", ms: 12, request_id: null, fault: null, place: null }]);
    log.close();
  });
  test("after 30 days a row is only a count of its day", () => {
    const log = open();
    log.record(row); log.record(row); log.record({ ...row, result: "no", fault: "TypeError" });
    log.flush();
    w.clock.wait(31 * day);
    log.record(row);
    log.flush(); log.prune(); log.prune();
    expect(log.rows()).toHaveLength(1);
    expect(log.days().map((d) => [d.result, d.fault, d.count])).toEqual([["done", "", 2], ["no", "TypeError", 1], ["done", "", 1]]);
    log.close();
  });
  test("over the most rows the oldest go first", () => {
    const log = open({ rows: 3 });
    for (let i = 0; i < 5; i++) { log.record({ ...row, ms: i }); w.clock.wait(1); }
    log.flush(); log.prune();
    expect(log.rows().map((r) => r.ms)).toEqual([2, 3, 4]);
    log.close();
  });
  test("days 0 switches it off, and a broken file stops nothing", () => {
    const off = open({ days: 0 });
    off.record(row); off.flush();
    expect(off.rows()).toEqual([]);
    const broken = openLog(join(w.dir, "no", "such", "log.db"), { days: 30, rows: 9 });
    broken.record(row); broken.flush(); broken.prune(); broken.close();
  });
});
