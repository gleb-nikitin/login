// The files a company's domain serves to name its native apps, so that passkeys and mailed links work in them (R-WEB-3, R-MAIL-2).
import type { Core } from "./core";
import { origins } from "./passkeys";
import type { App, Checked } from "./settings";

const APPLE = "/.well-known/apple-app-site-association", ANDROID = "/.well-known/assetlinks.json", WEB = "/.well-known/webauthn";
export const paths = [APPLE, ANDROID, WEB];

type Named = Extract<App, { id?: string }> & { id: string; signer: string | string[] };
const named = (app: App): app is Named => "id" in app && !!app.id && !!app.signer;
/** The addresses on this host name where a mailed link opens this app (the system hands them over, not a browser). */
const links = (app: App, host: string) =>
  (app.returns ?? []).flatMap((r) => (r.startsWith("https://") && new URL(r).hostname === host ? [new URL(r).pathname] : []));

/** Every host name that has something to say: the company's domain and those of the apps' return addresses. */
export function hosts(settings: Checked): string[] {
  const returns = settings.apps.filter(named).flatMap((a) => (a.returns ?? []).filter((r) => r.startsWith("https://")).map((r) => new URL(r).hostname));
  return [...new Set([settings.domain, ...returns])];
}

/** What this host name serves at this path, or null. */
export function domainFile(core: Pick<Core, "settings">, host: string, path: string): object | null {
  const { settings } = core, apps = settings.apps.filter(named);
  // Passkeys belong to the company's domain, so only there is an app named for them.
  const own = host === settings.domain;
  if (path === WEB) return own ? { origins: origins(core).filter((o) => o.startsWith("http")) } : null;
  if (path === APPLE) {
    const apple = apps.filter((a) => a.kind === "ios" || a.kind === "macos").map((a) => ({ appIDs: [`${a.signer}.${a.id}`], paths: links(a, host) }));
    const linked = apple.filter((a) => a.paths.length);
    const keys = own ? apple.flatMap((a) => a.appIDs) : [];
    if (!linked.length && !keys.length) return null;
    return {
      ...(linked.length ? { applinks: { details: linked.map((a) => ({ appIDs: a.appIDs, components: a.paths.map((p) => ({ "/": p })) })) } } : {}),
      ...(keys.length ? { webcredentials: { apps: keys } } : {}),
    };
  }
  if (path !== ANDROID) return null;
  const list = apps.filter((a) => a.kind === "android").flatMap((a) => {
    const relation = [
      ...(links(a, host).length ? ["delegate_permission/common.handle_all_urls"] : []),
      ...(own ? ["delegate_permission/common.get_login_creds"] : []),
    ];
    return relation.length
      ? [{ relation, target: { namespace: "android_app", package_name: a.id, sha256_cert_fingerprints: [a.signer].flat().map((s) => s.toUpperCase()) } }]
      : [];
  });
  return list.length ? list : null;
}
