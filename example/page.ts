// What the example's own pages look like: the company's apps, not the login's.
import { ASSETS, esc } from "../login/web/html";

export const page = (title: string, body: string) =>
  new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><link rel="stylesheet" href="${ASSETS}login.css">
<link rel="icon" href="data:,"></head><body><main class="wrap narrow"><div class="card"><h1 class="heading">${esc(title)}</h1>${body}</div></main></body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
