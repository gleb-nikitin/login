// The contract and its cases agree: every call exists, every answer is one the call declares, every value a step needs is one an earlier step must give.
import { describe, expect, test } from "bun:test";
import api from "../api.json";
import file from "../cases.json";

type Schema = {
  $ref?: string; type?: string; enum?: unknown[]; properties?: Record<string, Schema>; required?: string[]; items?: Schema;
  additionalProperties?: boolean | Schema; oneOf?: Schema[]; allOf?: Schema[]; if?: Schema; then?: Schema; const?: unknown;
};
type Step = {
  call?: string; body?: Record<string, unknown>; answer?: Record<string, unknown>; save?: Record<string, string>; auth?: string; keep?: string; times?: number;
};
const components = api.components.schemas as unknown as Record<string, Schema>;
const paths = api.paths as unknown as Record<string, { post: {
  security?: Record<string, unknown>[]; "x-phase": number;
  requestBody: { content: { "application/json": { schema: Schema } } };
  responses: Record<string, { content: { "application/json": { schema: Schema } } }>;
} }>;
const cases = file.cases as unknown as { id: string; phase: number; steps: Step[] }[];

const placeholder = (v: unknown) => typeof v === "string" && /\{[^}]+\}/.test(v);

/** What is wrong with `value`. `partial`: an expected answer, where fields may be left out, "*" is anything and null means absent. */
function wrong(value: unknown, schema: Schema, partial: boolean, at = "$"): string[] {
  if (schema.$ref) return wrong(value, components[schema.$ref.split("/").at(-1)!]!, partial, at);
  if (partial && value === "*") return [];
  if (placeholder(value)) return [];
  const out: string[] = [];
  for (const s of schema.allOf ?? []) out.push(...wrong(value, s, partial, at));
  if (schema.oneOf) {
    const tried = schema.oneOf.map((s) => wrong(value, s, partial, at));
    if (!tried.some((t) => !t.length)) out.push(`${at}: none of ${tried.map((t) => t[0]).join(" | ")}`);
  }
  if (schema.if && !wrong(value, schema.if, false, at).length && !partial) out.push(...wrong(value, schema.then!, partial, at));
  if ("const" in schema && value !== schema.const) out.push(`${at}: not ${schema.const}`);
  if (schema.enum && !schema.enum.includes(value)) out.push(`${at}: ${String(value)} is not one of them`);
  if (schema.type === "string" && typeof value !== "string") out.push(`${at}: not text`);
  if (schema.type === "boolean" && typeof value !== "boolean") out.push(`${at}: not yes or no`);
  if (schema.type === "integer" && !Number.isInteger(value)) out.push(`${at}: not a number`);
  if (schema.type === "array") {
    if (!Array.isArray(value)) out.push(`${at}: not a list`);
    else if (schema.items) value.forEach((v, i) => out.push(...wrong(v, schema.items!, partial, `${at}[${i}]`)));
  }
  const object = typeof value === "object" && value !== null && !Array.isArray(value);
  if (schema.type === "object" && !object) out.push(`${at}: not an object`);
  if (object) {
    const o = value as Record<string, unknown>;
    if (!partial) for (const k of schema.required ?? []) if (!(k in o)) out.push(`${at}.${k}: missing`);
    for (const [k, v] of Object.entries(o)) {
      const inner = schema.properties?.[k];
      if (inner) { if (!(partial && v === null)) out.push(...wrong(v, inner, partial, `${at}.${k}`)); }
      else if (schema.additionalProperties === false) out.push(`${at}.${k}: not a field`);
      else if (typeof schema.additionalProperties === "object") out.push(...wrong(v, schema.additionalProperties, partial, `${at}.${k}`));
    }
  }
  return out;
}

/** Whether every answer of this branch that matches the expected one must carry `path`. */
function certain(schema: Schema, expected: unknown, path: string[]): boolean {
  if (schema.$ref) return certain(components[schema.$ref.split("/").at(-1)!]!, expected, path);
  if (!path.length) return true;
  // A field the schema itself requires is there whatever alternative of it holds.
  if (schema.oneOf && !(schema.required ?? []).includes(path[0]!)) {
    const matching = schema.oneOf.filter((s) => !wrong(expected, s, true).length);
    return matching.length > 0 && matching.every((s) => certain(s, expected, path));
  }
  const [head, ...rest] = path;
  const e = (typeof expected === "object" && expected ? expected : {}) as Record<string, unknown>;
  const holds = (schema.required ?? []).includes(head!) || (schema.if && !wrong(e, schema.if, false).length && (schema.then?.required ?? []).includes(head!));
  // A step's own condition (if/then) names a field without describing it again.
  if (holds && !rest.length) return true;
  if (holds && schema.properties?.[head!]) return certain(schema.properties[head!]!, e[head!], rest);
  return (schema.allOf ?? []).some((s) => certain(s, expected, path));
}

const answers = (call: string) => {
  const r = paths[call]!.post.responses;
  return { oneOf: [...(r["200"]!.content["application/json"].schema.oneOf ?? []), r["4XX"]!.content["application/json"].schema] } as Schema;
};

describe("contract", () => {
  test("every call has a case, every case calls what exists", () => {
    const called = new Set(cases.flatMap((c) => c.steps.map((s) => s.call).filter(Boolean)));
    expect([...called].filter((c) => !paths[c!])).toEqual([]);
    expect(Object.keys(paths).filter((p) => !called.has(p))).toEqual([]);
  });

  test("an answer that leaves out what the next step needs is not valid", () => {
    const short = (call: string, answer: unknown) => wrong(answer, answers(call), false).length > 0;
    expect(short("/api/sign-in/password", { ask: "code" })).toBe(true);
    expect(short("/api/sign-in/password", { ask: "code", signIn: "s" })).toBe(false);
    expect(short("/api/link", { ask: "show_code" })).toBe(true);
    expect(short("/api/web/pass/take", { ask: "switch", from: "a", to: "b" })).toBe(true);
    expect(short("/api/sign-up", { ask: "accept" })).toBe(true);
    expect(short("/api/server/changes", { done: { number: "0.1", changes: [], rebuild: true } })).toBe(true);
    expect(short("/api/account/email", { ask: "code" })).toBe(true);
    expect(short("/api/account/email", { ask: "code", undo: false })).toBe(false);
    for (const call of ["/api/provider/start", "/api/account/provider/connect"]) {
      expect(short(call, { done: { signIn: "s" } })).toBe(true);
      expect(short(call, { done: { signIn: "s", url: "u" } })).toBe(false);
    }
  });

  for (const c of cases) {
    test(c.id, () => {
      const problems: string[] = [];
      const saved = new Set<string>(["n", "keptcode", "challenge", "verifier", "return"]);
      const steps = c.steps.flatMap((s) => {
        const before = (s as { before?: Step }).before;
        return before ? [before, s] : [s];
      });
      for (const [i, step] of steps.entries()) {
        const where = `step ${i + 1} ${step.call ?? ""}`;
        const names = JSON.stringify(step.body ?? {}).matchAll(/\{([A-Za-z]+)\}/g);
        for (const [, name] of names) if (!saved.has(name!)) problems.push(`${where}: {${name}} was never saved`);
        for (const [, name] of JSON.stringify(step.answer ?? {}).matchAll(/\{([A-Za-z]+)\}/g)) if (!saved.has(name!)) problems.push(`${where}: {${name}} was never saved`);
        if (!step.call) continue;
        const op = paths[step.call]!.post;
        if (op["x-phase"] > c.phase) problems.push(`${where}: built in phase ${op["x-phase"]}, the case is of phase ${c.phase}`);
        if (step.auth && step.auth !== "nothing") {
          if (!saved.has(step.auth)) problems.push(`${where}: auth ${step.auth} was never saved`);
          if (!op.security?.some((s) => "access" in s)) problems.push(`${where}: the call takes no access token`);
        }
        const request = op.requestBody.content["application/json"].schema;
        // A refused request may be wrong on purpose; any other must be one the call takes.
        const refused = (step.answer as { no?: string } | undefined)?.no === "invalid";
        if (!refused) problems.push(...wrong(step.body, request, false).map((p) => `${where} request ${p}`));
        if (step.answer) problems.push(...wrong(step.answer, answers(step.call), true).map((p) => `${where} answer ${p}`));
        for (const [name, from] of Object.entries(step.save ?? {})) {
          const path = from.replace(/[#?].*$/, "").split(".");
          if (!certain(answers(step.call), step.answer, path)) problems.push(`${where}: cannot save ${name}, the answer need not have ${from}`);
          saved.add(name);
        }
      }
      expect(problems).toEqual([]);
    });
  }
});
