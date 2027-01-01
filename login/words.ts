// A project's own words for ours, put into everything the login sends: pages, the scripts of its pages and the answers
// apps show. The hook gets one sentence, as we wrote it, and returns its own or nothing.
export type Words = (sentence: string) => string | undefined;

/** The sentences our browser scripts write themselves. A part in {braces} is filled in by the script. */
export const scripted = [
  "Show password", "Hide password", "Something went wrong. Open the link from your mail again.", "You switched accounts. Reload this page.",
  "Reload", "Copied", "This device has one already.", "Passkeys don’t work here.", "No passkey used.", "Something went wrong. Try again.",
  "Something went wrong. Open the link again.", "Try again", "‹ Back to sign in", "Switch from {from} to {to}?", "Switch to {to}",
  "Stay as {from}", "Something went wrong. Go back and try again.", "Something went wrong.", "We can't check who is signed in here.",
];

export function say(words: Words, sentence: string): string {
  try {
    const own = words(sentence);
    return typeof own === "string" && own ? own : sentence;
  } catch {
    return sentence;
  }
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
const plain = (html: string) =>
  html.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) =>
    e[0] === "#" ? String.fromCodePoint(Number(e[1] === "x" || e[1] === "X" ? `0${e.slice(1)}` : e.slice(1))) : entities[e.toLowerCase()] ?? all);

/** One piece of text: the space around it stays, the sentence in it may change. null: it stays as it is. */
function changed(words: Words, text: string): string | null {
  const [, before, sentence, after] = text.match(/^(\s*)([\s\S]*?)(\s*)$/)!;
  if (!sentence) return null;
  // A sentence set on two lines is still the one sentence.
  const meant = plain(sentence).replace(/[ \t]*\n\s*/g, " "), own = say(words, meant);
  return own === meant ? null : `${before}${own}${after}`;
}

function page(words: Words, html: string): string {
  let held = "";
  const attributes = ["title", "aria-label", "placeholder"];
  return new HTMLRewriter()
    .on("title", {
      // "Sign in · Company": the company's name is the project's own already.
      text(chunk) {
        held += chunk.text;
        if (!chunk.lastInTextNode) return void chunk.remove();
        const [first, ...rest] = held.split(" · ");
        chunk.replace([changed(words, first!) ?? plain(first!), ...rest.map(plain)].join(" · "), { html: false });
        held = "";
      },
    })
    .on("body *", {
      element(element) {
        for (const name of attributes) {
          const value = element.getAttribute(name);
          const own = value && changed(words, value);
          if (own) element.setAttribute(name, own);
        }
      },
      text(chunk) {
        held += chunk.text;
        if (!chunk.lastInTextNode) return void chunk.remove();
        const own = changed(words, held);
        if (own !== null) chunk.replace(own, { html: false });
        else if (chunk.text !== held) chunk.replace(held, { html: true });
        held = "";
      },
    })
    .transform(html);
}

/** `say`, `also`, a warning's `more` and the hints a form shows while somebody types. */
function answer(words: Words, value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => answer(words, v));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, v]) =>
    [key, typeof v === "string" && /^(say(_\w+)?|also|more)$/.test(key) ? say(words, v) : answer(words, v)]));
}

/** What goes out, with the project's words in it. */
export async function reworded(response: Response | null, words: Words | undefined): Promise<Response | null> {
  const type = response?.headers.get("content-type") ?? "";
  const kind = type.startsWith("text/html") ? "page" : type.startsWith("application/json") ? "answer" : /javascript/.test(type) ? "script" : "";
  if (!words || !response?.body || !kind) return response;
  const sent = await response.text();
  let body = sent;
  if (kind === "page") body = page(words, sent);
  else if (kind === "answer") body = JSON.stringify(answer(words, JSON.parse(sent)));
  else
    for (const sentence of scripted) {
      const own = say(words, sentence);
      if (own !== sentence) body = body.replaceAll(JSON.stringify(sentence), () => JSON.stringify(own));
    }
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(body, { status: response.status, headers });
}
