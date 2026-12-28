// A pretend Google, Apple and Facebook, so their buttons can be tried without keys. It signs in as whatever address is
// typed: never put it on a server anybody else can reach.
import { addresses } from "../login/providers";
import { standIn } from "../login/test/provider-stand";
import { esc } from "../login/web/html";
import { page } from "./page";

const names = { google: "Google", apple: "Apple", facebook: "Facebook" };

/** `at`: where this server is reached by the browser, for the pretend pages. `login`: the login's own address. */
export function pretendProviders(at: string, login: string) {
  const places = {
    google: { ...addresses.google, authorize: `${at}/stand-in/google` },
    apple: { ...addresses.apple, authorize: `${at}/stand-in/apple` },
    facebook: { ...addresses.facebook, authorize: `${at}/stand-in/facebook` },
  };
  const stand = standIn(places);

  /** The provider's own page, pretended: whose account, and yes or no. null: not one of its addresses. */
  function answer(req: Request): Response | null {
    const url = new URL(req.url), name = url.pathname.match(/^\/stand-in\/(google|apple|facebook)$/)?.[1] as keyof typeof names | undefined;
    if (!name) return null;
    const asked = url.searchParams, email = (asked.get("as") ?? "").trim();
    const back = URL.parse(asked.get("redirect_uri") ?? "");
    // Back only to this login's own page.
    if (!back || back.origin !== login || !back.pathname.startsWith("/provider/return/")) return new Response("Refused", { status: 400 });
    if (asked.has("agree") || asked.has("cancel")) {
      if (asked.has("cancel")) back.search = new URLSearchParams({ state: asked.get("state")!, error: "access_denied" }).toString();
      else back.search = new URLSearchParams(stand.back(url.href, email || null)).toString();
      return new Response(null, { status: 303, headers: { location: back.href, "cache-control": "no-store" } });
    }
    const carried = [...asked].map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("");
    return page(`Pretend ${names[name]}`, `<p>This stands where ${names[name]}’s page would be. Type the address of the ${names[name]} account.</p>
<form method="get" action="${url.pathname}">${carried}<div class="fieldbox"><label for="as">Email</label><input class="input" id="as" name="as" type="text" inputmode="email" autocapitalize="none" autocomplete="off"><div class="message"></div></div>
<button class="button main" name="agree" value="1">Continue</button><button class="button" name="cancel" value="1">Cancel</button></form>`);
  }

  return { settings: stand.settings, options: { fetch: stand.fetch, at: places }, answer };
}
