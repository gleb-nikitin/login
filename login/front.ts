// What holds before a request is read or counted: whose address it is, how much of its body is taken, and how many
// requests one network may make (R-APP-7, R-LIM-11). No database, so turning a request away costs nothing.
import { isIP } from "node:net";
import type { Server } from "bun";

const minute = 60_000;

/** The one address in a header's value, the last entry, without a port or brackets. null: there is none. */
export function address(value: string | null | undefined): string | null {
  let text = value?.split(",").at(-1)?.trim();
  if (!text) return null;
  const bracketed = text.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketed) text = bracketed[1]!;
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(text)) text = text.slice(0, text.indexOf(":"));
  return isIP(text) ? text : null;
}

/**
 * The user's address: from the connection, or from the one header your proxy writes. null: a proxy is named and the
 * request holds no address of it, so it did not come through that proxy. "unknown": there is no proxy and the server
 * was not handed over, so nobody can tell; such a request is counted under no network's budget.
 */
export function addressOf(proxy: string, req: Request, server: Server<unknown> | undefined): string | null {
  if (proxy !== "none") return address(req.headers.get(proxy));
  return server?.requestIP(req)?.address ?? "unknown";
}

/** The most any form or call of ours needs. */
const most = 64 * 1024;

/** The body as text, read up to 64 KB and no further, whatever the request says of its length. null: it is longer. */
export async function readBody(req: Request, limit = most): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? 0) > limit) return null;
  if (!req.body) return "";
  const reader = req.body.getReader(), parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(parts).toString("utf8");
    size += value.byteLength;
    if (size > limit) {
      reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
}

export type Budget = ReturnType<typeof requestBudget>;

/**
 * So many requests a minute for one network, in memory: one small entry for each network seen in the last two minutes,
 * and never more than `room` of them (the longest unseen goes first).
 */
export function requestBudget(perMinute: number, now: () => number, room = 200_000) {
  const seen = new Map<string, { from: number; n: number }>();
  let swept = now(), refused = 0;
  return {
    /** 0: taken and counted. Else in how many milliseconds this network is taken again; nothing is counted then. */
    take(net: string): number {
      const at = now();
      if (at - swept >= minute) {
        for (const [key, e] of seen) if (at - e.from >= minute) seen.delete(key);
        swept = at;
      }
      let entry = seen.get(net);
      if (!entry || at - entry.from >= minute) {
        seen.delete(net);
        if (seen.size >= room) seen.delete(seen.keys().next().value!);
        seen.set(net, (entry = { from: at, n: 0 }));
      }
      if (entry.n >= perMinute) {
        refused++;
        return entry.from + minute - at;
      }
      entry.n++;
      return 0;
    },
    /** How many were turned away since this was asked last. */
    turnedAway(): number {
      const n = refused;
      refused = 0;
      return n;
    },
    get size() {
      return seen.size;
    },
  };
}
