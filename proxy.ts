import { NextRequest, NextResponse } from "next/server";
import createIntlMiddleware from "next-intl/middleware";
import { routing } from "./i18n/routing";
import { localeFromAcceptLanguage } from "./i18n/locale-matcher";
import { isSameOriginRequest } from "./lib/security/same-origin";
import { rejectFormPost } from "./lib/security/form-posts";
import { SLOT_REFUSED_HEADER } from "./lib/auth/slot-account";
import { slotHoldsAnotherAccount } from "./lib/stalwart/slot-account";
import { getEnabledPluginFrameOrigins } from "./lib/admin/csp-frame-origins";
import { getEnabledPluginMedia } from "./lib/admin/plugin-media-policy";
import {
  inlineAppFrameOrigins,
  parseAppFrameOrigins,
  pickAppFrameOriginsCookie,
} from "./lib/security/app-frame-origins";
import { configManager } from "./lib/admin/config-manager";
import { managedAppOriginsWith } from "./lib/sidebar-apps";
import { defaultSidebarAppLists } from "./lib/admin/policy-scopes";
import { isNoThirdPartyTrafficOn } from "./lib/admin/third-party-mode";
import { listReachableHosts, noThirdPartyCspSources } from "./lib/admin/reachable-hosts";
import { getWopiEditorOrigins } from "./lib/wopi/discovery";
import { detectSetupState } from "./lib/setup/state";
import { isServedOverHttps } from "./lib/security/request-protocol";
import { bootGateResponse } from "./lib/shared-store/boot-gate";
import { IS_DESKTOP_BUILD } from "./lib/desktop/flag";
import { isDesktopBlockedRoute } from "./lib/desktop/blocked-routes";
import { signedOutStartTarget, START_COOKIE } from "./lib/signed-out-start";
import { versionedAssetCacheControl } from "./lib/versioned-assets";
import { parsePluginFrameLabel, pluginFrameOriginFor, webmailOriginOfPluginHost } from "./lib/plugin-sandbox/frame-origin";
import { HOST_ORIGIN_HEADER } from "./lib/plugin-sandbox/protocol";

const intlMiddleware = createIntlMiddleware(routing);

/**
 * next-intl uses best-fit locale matching, which can rank `zh` ahead of
 * `zh-TW` for regional Traditional Chinese tags such as `zh-HK`. Collapse a
 * Chinese Accept-Language list to the exact locale selected by Bulwark's
 * script/region-aware matcher before handing the request to next-intl. URL
 * prefixes and the NEXT_LOCALE cookie still keep their higher precedence.
 */
function withMatchedChineseAcceptLanguage(request: NextRequest): NextRequest {
  const localeCookie = routing.localeCookie;
  const localeCookieName =
    localeCookie === false
      ? null
      : typeof localeCookie === "object" && localeCookie.name
        ? localeCookie.name
        : "NEXT_LOCALE";
  const cookieLocale = localeCookieName ? request.cookies.get(localeCookieName)?.value : undefined;
  if (cookieLocale && (routing.locales as readonly string[]).includes(cookieLocale)) return request;

  const acceptLanguage = request.headers.get("accept-language");
  const locale = localeFromAcceptLanguage(acceptLanguage, routing.locales);
  if (locale !== "zh" && locale !== "zh-TW") return request;
  if (acceptLanguage === locale) return request; // nothing to collapse, keep the original request

  const headers = new Headers(request.headers);
  headers.set("accept-language", locale);
  // A cloned NextRequest re-parses its URL, so `nextConfig` has to be handed
  // over as well: without it the base path stays glued to nextUrl.pathname and
  // next-intl rewrites a sub-path install to /zh-TW/<basePath>/... (a 404)
  // instead of /<basePath>/zh-TW/....
  const basePath = request.nextUrl.basePath;
  return new NextRequest(request, { headers, nextConfig: basePath ? { basePath } : undefined });
}

// Next 16's Proxy always runs on Node.js runtime (a `runtime` in the config
// below is refused). The matcher only leaves out the upload routes; API
// routes, Next internals and static assets still pass through here and are
// short-circuited inline after the setup and CSRF gates.
const PROXY_SKIP_PATTERN = /^\/(?:api|_next)(?:\/|$)/;

/**
 * Routes the proxy does not run for: the ones that take uploads over 10 MB.
 * For every request it runs for, Next first copies the body for it, up to
 * proxyClientMaxBodySize (10 MB) and silently cutting off the rest; raising
 * that limit made any unauthenticated POST hold up to it in memory. These
 * handlers gate cross-origin requests themselves (the WOPI file routes are
 * token-authed) and cap what they read. Next tests the raw and the decoded
 * path; the proxy is skipped only when both are one of these exactly.
 * next.config.ts gives them the headers the proxy would have set.
 * A literal: Next reads it at build time.
 *
 * The bare "/" entry is for sub-path installs: Next glues the base path in
 * front of each source, so the second pattern only matches /webmail/... and
 * never /webmail itself. That request then skipped the locale redirect and
 * ended on a 404 (#1455).
 */
export const config = {
  matcher: ["/", "/((?!api/webdav$|api/plugin-proxy$|api/wopi/files/[^/]+/contents$).*)"],
};

// What Next serves from public/: a single dotted segment at the root
// (/sw.js, /favicon.ico, /manifest.webmanifest) and the branding/,
// notification/, demo/, plugin-sandbox-assets/, sqlite3mc/ and pdfjs/ asset folders. The upstream matcher treated EVERY path whose
// last segment has a dot as a static file, but the [[...segments]] catch-alls
// under /<locale>/mail, /calendar, /contacts and /files make
// /en/mail/folder/inbox/statement.pdf a real signed-in page, and it rendered
// without a CSP or any other security header (GHSA-xvjh-v9c6-qcvc). Only what
// is genuinely static may skip locale routing and the headers.
const STATIC_ASSET_PATTERN = /^\/[^/]+\.[^/]+$|^\/(?:branding|notification|demo|plugin-sandbox-assets|sqlite3mc|pdfjs)\//;

export function isStaticAssetPath(pathname: string): boolean {
  return STATIC_ASSET_PATTERN.test(pathname);
}

/**
 * Hand the route every request header the client sent, plus `extra`.
 *
 * Next forwards ONLY the request headers listed in
 * `x-middleware-override-headers` and deletes every other one. A bare
 * NextResponse.next() carries no such list, so listing just x-nonce/x-pathname
 * on it (as this proxy used to) stripped RSC, Next-Router-State-Tree,
 * Next-Url, Cookie, Accept-Language, ... from every page request that skips
 * the intl middleware: all locale-prefixed paths - i.e. every page of a
 * NEXT_PUBLIC_LOCALE_PREFIX=always (Docker) build - plus /admin, /protocol,
 * /setup, /connector and the plugin sandbox. Since Next 16.3 the server recomputes the
 * `_rsc` cache-busting hash from those router headers
 * (experimental.validateRSCRequestHeaders, on by default) and answers a
 * mismatch with a 307 to the "expected" URL; the client re-requests, the
 * headers are stripped again, and every navigation and link prefetch spun
 * through a 307/200 loop for about a second - the old view stayed on screen
 * for that long on each top-level switch and after login (#919).
 *
 * When the response already lists headers (the intl middleware's rewrite
 * passes the full set), only `extra` is appended.
 */
function forwardRequestHeaders(
  response: NextResponse,
  request: NextRequest,
  extra: Record<string, string>,
): NextResponse {
  // A redirect renders no route, so there is nothing to forward to.
  if (response.headers.has("location")) return response;
  const listed = new Set(
    (response.headers.get("x-middleware-override-headers") ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean),
  );
  if (listed.size === 0) {
    for (const [name, value] of request.headers) {
      listed.add(name);
      response.headers.set(`x-middleware-request-${name}`, value);
    }
  }
  for (const [name, value] of Object.entries(extra)) {
    listed.add(name);
    response.headers.set(`x-middleware-request-${name}`, value);
  }
  response.headers.set("x-middleware-override-headers", Array.from(listed).join(","));
  return response;
}

/**
 * The path Next routes on. `nextUrl.pathname` keeps percent-escapes, but the
 * route matcher decodes them, so `/api/%61uth/session` reaches the
 * `/api/auth/session` handler. Security decisions must use the decoded form
 * or an escaped spelling walks around them.
 */
export function routePathOf(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

/**
 * Paths under /api/ that must accept requests without a same-origin browser
 * context: the office editor's WOPI host calls the file endpoints
 * server-to-server with a token of its own, not the session cookie.
 */
function isOriginGateExempt(routePath: string): boolean {
  return routePath.startsWith("/api/wopi/files/");
}

/**
 * frame-ancestors for the mail UI. It always includes 'self': the PDF preview
 * frames a blob: document, and Safari enforces the page's frame-ancestors on
 * that document too, so without 'self' the preview stays blank (#1301).
 * 'none' in ALLOWED_FRAME_ANCESTORS means "no other site" here. The value
 * can be saved in the admin dashboard, so a source that would end the
 * directive (`;`, `,`) or break the header is dropped rather than written
 * into it.
 */
export function mailFrameAncestors(allowed: string | undefined): string {
  const sources = (typeof allowed === "string" ? allowed : "").trim().split(/\s+/)
    .filter((s) => s && s.toLowerCase() !== "'none'" && /^[!-~]+$/.test(s) && !/[;,]/.test(s));
  if (!sources.some((s) => s.toLowerCase() === "'self'")) sources.unshift("'self'");
  return sources.join(" ");
}

/** The origin the browser asked, behind a reverse proxy too (as lib/security/same-origin.ts reads it). */
function requestOrigin(request: NextRequest): string {
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
  return `${isServedOverHttps(request) ? "https" : "http"}://${host}`;
}

function isPrivilegedSandboxPath(pathname: string): boolean {
  return pathname === "/plugin-sandbox-privileged" || pathname.startsWith("/plugin-sandbox-privileged/");
}

const PROBE_PATHS = new Set(["/api/health", "/api/health/live", "/api/health/ready", "/api/ready", "/api/metrics"]);

function isSetupPath(pathname: string): boolean {
  return (
    pathname === "/setup" ||
    pathname.startsWith("/setup/") ||
    pathname.startsWith("/api/setup")
  );
}

/**
 * A redirect to `pathname` (without the base path) on the origin of
 * request.url. Not request.nextUrl: Next renames a 127.x or [::1] host there
 * to "localhost", and with skipProxyUrlNormalize (next.config.ts) Next no
 * longer turns that back into a relative Location. On HOSTNAME=127.0.0.1 the
 * browser would be sent to https://localhost:3000/... (#1487).
 */
function redirectTo(request: NextRequest, pathname: string, search: string): NextResponse {
  return NextResponse.redirect(new URL(`${request.nextUrl.basePath}${pathname}${search}`, request.url));
}

/** The redirect of a signed-out first visit to the sign-in page, or null (lib/signed-out-start.ts). */
function signedOutStartRedirect(
  request: NextRequest,
  pathname: string,
  intlResponse: NextResponse | null,
  locales: readonly string[],
): NextResponse | null {
  const basePath = request.nextUrl.basePath;
  let intlRedirect: string | null = null;
  const location = intlResponse?.headers.get("location");
  if (location) {
    const path = routePathOf(new URL(location, request.url).pathname);
    intlRedirect = basePath && path.startsWith(basePath) ? path.slice(basePath.length) || "/" : path;
  }
  const target = signedOutStartTarget({
    method: request.method,
    pathname,
    search: request.nextUrl.search,
    header: (name) => request.headers.get(name),
    cookieNames: request.cookies.getAll().map((cookie) => cookie.name),
    locales,
    intlRedirect,
    demoMode: configManager.get<boolean>("demoMode", false) === true,
  });
  if (!target) return null;
  const response = redirectTo(request, target, "");
  // It depends on this browser's cookies: no cache may keep it for another.
  response.headers.set("Cache-Control", "private, no-store");
  // Whatever the locale middleware set (its locale cookie) still applies.
  for (const cookie of intlResponse?.cookies.getAll() ?? []) response.cookies.set(cookie);
  response.cookies.set(START_COOKIE, "1", {
    maxAge: 60,
    path: basePath || "/",
    sameSite: "lax",
    secure: isServedOverHttps(request),
  });
  return response;
}

export async function proxy(request: NextRequest) {
  // The probes answer without config or store, so a replica that is still
  // starting (or lost its shared store) can say so (#1066). The metrics
  // endpoint, too: a scrape shouldn't fail while a replica boots.
  const probePath = routePathOf(request.nextUrl.pathname);
  if (PROBE_PATHS.has(probePath)) {
    const probe = NextResponse.next();
    probe.headers.set("X-Content-Type-Options", "nosniff");
    probe.headers.set("X-Frame-Options", "DENY");
    return probe;
  }
  // With a shared store, nothing else is served until boot finished.
  const notReady = bootGateResponse(probePath);
  if (notReady) return notReady;

  // Resolve setup state before deciding what to skip. The first call after
  // boot triggers the config load; subsequent calls are in-memory.
  await configManager.ensureLoaded();
  const setupState = detectSetupState();
  // Raw form for what is echoed back (x-pathname); decoded form for every
  // decision about the request.
  const rawPathname = request.nextUrl.pathname;
  const pathname = routePathOf(rawPathname);

  // PLUGIN_FRAME_SUBDOMAIN (lib/plugin-sandbox/frame-origin.ts): privileged
  // plugin frames load from <label>.<webmail host>. On that host this server
  // is the privileged sandbox document and its assets, and nothing else: no
  // mail UI, no API and no sign-in page under a second origin.
  const frameLabel = parsePluginFrameLabel(configManager.get<string>("pluginFrameSubdomain", ""));
  const pluginHostOf = frameLabel ? webmailOriginOfPluginHost(requestOrigin(request), frameLabel) : null;
  if (pluginHostOf && !isPrivilegedSandboxPath(pathname) && !pathname.startsWith("/plugin-sandbox-assets/")) {
    return new NextResponse("Not Found", {
      status: 404,
      headers: { "content-type": "text/plain", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY" },
    });
  }

  if (setupState === "bootstrap") {
    // Wizard active. Redirect HTML pages to /setup; let asset/internal
    // requests through so the wizard UI can render. Block non-setup APIs
    // with a 503 so cached SPA code doesn't silently call them.
    const allowed =
      isSetupPath(pathname) ||
      pathname === "/api/health" ||
      // The build id: the host agent (deploy/agent) checks by it that Caddy
      // reaches the container it just started, also before the wizard ran.
      pathname === "/api/version" ||
      pathname.startsWith("/_next/") ||
      pathname.startsWith("/branding/") ||
      // Public read endpoint - serves wizard-uploaded branding assets so
      // image previews work during the wizard. No auth on the GET route.
      pathname.startsWith("/api/admin/branding/") ||
      isStaticAssetPath(pathname);

    if (!allowed) {
      if (pathname.startsWith("/api/")) {
        return new NextResponse(
          JSON.stringify({ error: "setup_required", message: "Initial setup has not completed." }),
          { status: 503, headers: { "content-type": "application/json" } },
        );
      }
      return redirectTo(request, "/setup", request.nextUrl.search);
    }
  } else if (isSetupPath(pathname)) {
    // Configured / env-managed: wizard is no longer reachable.
    //  - HTML /setup pages → redirect to admin login so users who reload
    //    the URL after setup don't see a dead "Not Found" page.
    //  - /api/setup/* → 404 (no reason to expose these endpoints).
    if (pathname.startsWith("/api/setup")) {
      return new NextResponse("Not Found", { status: 404 });
    }
    return redirectTo(request, "/admin/login", "");
  }

  // Outer CSRF gate for every API route (GHSA-qvr9-m8cq-7wvg,
  // GHSA-9mvj-98f5-9q6g). The identity cookies are SameSite=Lax, which a
  // same-site sibling origin still receives, so any route that acts with
  // them needs an origin check. The state-changing handlers check this
  // themselves as well; this layer covers any route added later.
  // GET/HEAD/OPTIONS pass through untouched.
  if (pathname.startsWith("/api/") && !isOriginGateExempt(pathname)) {
    if (!isSameOriginRequest(request)) {
      return NextResponse.json({ error: "Cross-origin request rejected" }, { status: 403 });
    }
    // Same origin, but a submitted form rather than the app's own script.
    const form = rejectFormPost(request, pathname);
    if (form) return form;
  }

  // For every route that acts as the login in a cookie slot: not as another
  // one than the page has there (lib/auth/slot-account.ts).
  if (pathname.startsWith("/api/") && await slotHoldsAnotherAccount(request)) {
    return NextResponse.json(
      { error: "slot_of_other_account" },
      { status: 409, headers: { [SLOT_REFUSED_HEADER]: "1", "Cache-Control": "no-store" } },
    );
  }

  if (IS_DESKTOP_BUILD && isDesktopBlockedRoute(pathname)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (PROXY_SKIP_PATTERN.test(pathname) || isStaticAssetPath(pathname)) {
    // No page CSP here, but what comes back can still be a document: the
    // not-found shell for a missing /foo.html or an unknown /api route. It
    // must not be framed or sniffed into another type. API routes set their
    // own CSP where they need one, so only non-API paths get frame-ancestors.
    const skipped = NextResponse.next();
    skipped.headers.set("X-Content-Type-Options", "nosniff");
    skipped.headers.set("X-Frame-Options", "DENY");
    if (!pathname.startsWith("/api/")) {
      skipped.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
      const cacheControl = await versionedAssetCacheControl(pathname);
      if (cacheControl) skipped.headers.set("Cache-Control", cacheControl);
    }
    return skipped;
  }

  const nonce = crypto.randomUUID();
  const isDev = process.env.NODE_ENV === "development";
  // The plugin-sandbox iframe document needs `'unsafe-eval'` to run plugin
  // bundles via `new Function`. The untrusted route is null-origin
  // (sandbox="allow-scripts"); the privileged route is same-origin
  // (allow-same-origin) so a vetted plugin gets real WebCrypto + IndexedDB.
  // Both get the SAME CSP relaxations (unsafe-eval);
  // the privileged route's extra power comes from the iframe sandbox flag the
  // host sets, gated by signature + admin approval, NOT from a wider CSP.
  const isSandboxPath =
    pathname === "/plugin-sandbox" ||
    pathname.startsWith("/plugin-sandbox/") ||
    pathname === "/plugin-sandbox-privileged" ||
    pathname.startsWith("/plugin-sandbox-privileged/");

  // The sandbox routes are only ever loaded as iframes by the host bridge.
  // Refuse them as a top-level document (window.open() from another site, a
  // typed URL): the browser sets `Sec-Fetch-Dest` and page script cannot
  // forge it; browsers without it fall through to the runtime's own host gate.
  // They also disappear entirely while the plugin feature is off, so a stock
  // install never serves a document carrying 'unsafe-eval'
  // (GHSA-96cx-gx36-3g79). Other destinations pass - `iframe` for the bridge,
  // `empty` for the router's own RSC refetches - and framing by any site
  // outside the mail UI's frame-ancestors is blocked by the CSP below.
  // With a plugin origin set, the privileged document is served there and
  // only there. The webmail's own origin refuses it, so a privileged frame
  // can never run with the webmail's origin by mistake (a browser that has
  // not read the setting yet, a webmail opened by IP address).
  const privilegedOnWrongHost = isPrivilegedSandboxPath(pathname) && frameLabel !== "" && !pluginHostOf;
  if (isSandboxPath) {
    const pluginsEnabled = configManager.getPolicy().features?.pluginsEnabled === true;
    if (!pluginsEnabled || privilegedOnWrongHost || request.headers.get("sec-fetch-dest") === "document") {
      return new NextResponse("The plugin sandbox is only served inside the webmail.", {
        status: 403,
        headers: { "content-type": "text/plain" },
      });
    }
  }

  const scriptSrc = isSandboxPath
    ? `'self' 'nonce-${nonce}' 'unsafe-eval'`
    : isDev
    ? `'self' 'nonce-${nonce}' 'unsafe-eval'`
    : `'self' 'nonce-${nonce}'`;

  // A plugin reaches the network only through api.http.fetch, which the host
  // checks against the manifest's httpOrigins (H-03). The sandbox document
  // itself gets its own origin and nothing else, so fetch(), images, fonts
  // and CSS url() can't carry data to a host the manifest didn't name.
  // What a CSP doesn't cover, and what this one allows because the document's
  // own script needs it (the nonce), is closed by the Connection-Allowlist
  // below and by the runtime (lib/plugin-sandbox/frame-network.ts).
  //
  // With no third-party traffic (#903) the page itself gets the same kind of
  // fence: its own origin plus the hosts the deployment configured (JMAP
  // servers, OAuth issuer, relays, a self-hosted directory, sidebar apps,
  // WOPI, LibreTranslate, branding images). It catches whatever the in-app
  // switches miss, privileged plugins and plugin avatar URLs included.
  const noThirdParty = !isSandboxPath && await isNoThirdPartyTrafficOn();
  const ownHosts = noThirdParty
    ? noThirdPartyCspSources(
        listReachableHosts({ get: (key) => configManager.get(key), policy: configManager.getPolicy(), env: process.env }),
        configManager.get<boolean>("allowCustomJmapEndpoint", false) === true,
      )
    : null;
  const own = (sources: string[]) => (sources.length > 0 ? ` ${sources.join(" ")}` : "");
  const isUntrustedSandbox = isSandboxPath && !isPrivilegedSandboxPath(pathname);
  const connectSrc = isSandboxPath
    ? `'self'`
    : ownHosts ? `'self'${own(ownHosts.connect)}`
    : isDev ? `'self' http: https: ws: wss:` : `'self' https:`;
  const imgSrc = isSandboxPath ? `'self' data: blob:`
    : ownHosts ? `'self' data: blob:${own(ownHosts.other)}` : `'self' data: blob: https:`;
  const fontSrc = isSandboxPath ? `'self' data:`
    : ownHosts ? `'self' data:${own(ownHosts.other)}` : `'self' https: data:`;
  const mediaSrc = ownHosts ? `'self' blob:${own(ownHosts.other)}` : `'self' blob:`;

  // The admin dashboard and the setup wizard are never framed. The embedding
  // allowance is for the mail UI a portal wraps; a framed admin page is a
  // clickjacking target with nothing to gain from being embedded.
  //
  // The sandbox routes get the mail UI's list. The browser checks
  // frame-ancestors against every ancestor, not just the parent, so with
  // 'self' alone a portal that frames the mail UI blocks every plugin frame
  // inside it (#1533). The parent is still the webmail itself: the runtime
  // only takes messages from its parent posting from its own origin.
  const isAdminOrSetupPath = /^\/(?:admin|setup)(?:\/|$)/.test(pathname);
  // On the plugin host the parent is not 'self' but the webmail this host
  // belongs to, so that origin is named, with the same portals around it.
  const mailAncestors = mailFrameAncestors(configManager.get<string>("allowedFrameAncestors", ""));
  const frameAncestors = isAdminOrSetupPath
    ? "'none'"
    : pluginHostOf ? `${pluginHostOf} ${mailAncestors}` : mailAncestors;

  // Plugins may declare iframe origins they need (e.g. for embedded video).
  // Each origin is validated at install time and re-validated here. None
  // while the admin has plugins turned off: no plugin runs then.
  const pluginFrameOrigins = configManager.getPolicy().features?.pluginsEnabled === true
    ? await getEnabledPluginFrameOrigins()
    : [];

  // Sidebar Apps set to open "inline" are a per-user setting the proxy can't
  // read, so the client mirrors their origins into a cookie (#787). Ignored
  // when the admin has turned the feature off, so a stale cookie can't keep
  // widening the CSP after the fact.
  const policy = configManager.getPolicy();
  const sidebarAppsEnabled = policy.features?.sidebarAppsEnabled !== false;
  const appFrameOrigins = sidebarAppsEnabled
    ? parseAppFrameOrigins(pickAppFrameOriginsCookie(
        (name) => request.cookies.get(name)?.value,
        isServedOverHttps(request),
      ))
    : [];

  // Apps the operator pins for everyone (#931) are known server-side, so their
  // origins go straight into the header - no cookie handshake, and no reload
  // the first time a user opens one. They survive the gate above, which only
  // governs the apps users add themselves. A scope's own apps (#1806) count
  // too: which scope the page is for isn't known here.
  const managedAppLists = defaultSidebarAppLists(policy);
  const managedAppFrameOrigins = managedAppLists.flatMap((apps) => inlineAppFrameOrigins(apps));

  // WOPI document editor (#425): the editor is launched by POSTing the access
  // token into an iframe on its origin, so that origin must be allowed in both
  // frame-src AND form-action (which is otherwise 'self'). The browser loads
  // it from the origins the editor's discovery names, which are not that of
  // wopiClientUrl when discovery is fetched over an internal address (#1130).
  const wopiOrigins = await getWopiEditorOrigins();

  // The origin privileged plugin frames load from, when one is set.
  const privilegedFrameOrigin = !pluginHostOf && configManager.getPolicy().features?.pluginsEnabled === true
    ? pluginFrameOriginFor(requestOrigin(request), frameLabel)
    : null;

  const frameOrigins: string[] = [];
  const seenFrameOrigins = new Set<string>();
  // An untrusted plugin frame embeds what plugins declare, not the page's apps and editors.
  const framedOrigins = isUntrustedSandbox
    ? pluginFrameOrigins
    : [...(privilegedFrameOrigin ? [privilegedFrameOrigin] : []), ...pluginFrameOrigins, ...managedAppFrameOrigins, ...appFrameOrigins, ...wopiOrigins, ...(ownHosts?.other ?? [])];
  for (const origin of framedOrigins) {
    const key = origin.toLowerCase();
    if (seenFrameOrigins.has(key)) continue;
    seenFrameOrigins.add(key);
    frameOrigins.push(origin);
  }

  const frameSrc =
    frameOrigins.length > 0
      ? `frame-src 'self' blob: ${frameOrigins.join(" ")}`
      : `frame-src 'self' blob:`;

  const csp = [
    `default-src 'self'`,
    `script-src ${scriptSrc}`,
    `style-src 'self' 'unsafe-inline'`,
    `img-src ${imgSrc}`,
    `font-src ${fontSrc}`,
    `connect-src ${connectSrc}`,
    frameSrc,
    `object-src 'self' blob:`,
    `base-uri 'self'`,
    // Plugin frames may use <form> for its submit event (allow-forms), but a
    // form must not post anywhere: that would be a way out past connect-src.
    isSandboxPath ? `form-action 'none'` : `form-action ${["'self'", ...wopiOrigins].join(" ")}`,
    `frame-ancestors ${frameAncestors}`,
    `media-src ${mediaSrc}`,
    // A plugin frame may run work it has to stop at a deadline (send checks'
    // admin patterns) in a worker made from a blob; it gets the frame's own
    // connect-src, so it reaches nothing the frame can't.
    ...(isSandboxPath ? [`worker-src 'self' blob:`] : []),
  ].join("; ");

  // Skip intl middleware for routes outside the localized app tree.
  const isAdminRoute = pathname === '/admin' || pathname.startsWith('/admin/');
  const isProtocolRoute = pathname === '/protocol' || pathname.startsWith('/protocol/');
  const isSetupRoute = pathname === '/setup' || pathname.startsWith('/setup/');
  // Connector links (/connector/<target>) are published in docs and READMEs
  // and must not carry a locale. Letting next-intl rewrite them to
  // /en/connector/... 404s, which breaks every link already in the wild.
  const isConnectorRoute = pathname === '/connector' || pathname.startsWith('/connector/');
  // Where a message link lands when the browser skips the reader frame's
  // click listener (app/(main)/open-link). Not localized either.
  const isOpenLinkRoute = pathname === '/open-link' || pathname.startsWith('/open-link/');
  // The plugin sandbox lives in its own root layout under app/(sandbox)/ and
  // is not part of the localized tree. Letting next-intl rewrite the path to
  // /en/plugin-sandbox 404s, which kills the iframe and disables every plugin.
  const isSandboxRoute = isSandboxPath;

  // When localePrefix is 'always', paths that already have a locale prefix
  // (e.g. /en/settings) should not be re-processed by the intl middleware -
  // doing so can trigger rewrite loops when combined with a proxy basePath.
  const locales = routing.locales as readonly string[];
  const hasLocalePrefix = locales.some(
    (l) => pathname === `/${l}` || pathname.startsWith(`/${l}/`)
  );

  let intlResponse: ReturnType<typeof intlMiddleware> | null = null;
  if (
    !isAdminRoute &&
    !isProtocolRoute &&
    !isSetupRoute &&
    !isSandboxRoute &&
    !isConnectorRoute &&
    !isOpenLinkRoute &&
    pathname !== '/book' && pathname !== '/book/' &&
    pathname !== '/poll' && pathname !== '/poll/' &&
    !hasLocalePrefix
  ) {
    try {
      intlResponse = intlMiddleware(withMatchedChineseAcceptLanguage(request));
    } catch (error) {
      console.error('Locale middleware error:', error);
    }
  }
  // A first visit (no session cookie, no kept accounts) goes straight to the
  // sign-in page instead of starting the mail view (lib/signed-out-start.ts).
  const startRedirect = IS_DESKTOP_BUILD ? null : signedOutStartRedirect(request, pathname, intlResponse, locales);
  const response = startRedirect ?? intlResponse ?? NextResponse.next();

  // Expose the nonce AND the request pathname to server components as request
  // headers. The root (main)/layout renders <html> ABOVE the [locale] segment,
  // so getLocale() can't resolve the active locale there and falls back to the
  // default - emitting <html lang="en"> on e.g. /de pages, which makes browsers
  // offer to "translate this page". The layout reads x-pathname to recover it.
  // The sandbox document names the webmail's origin to a frame on the plugin
  // host (sandbox-document.ts). Always set, so a header of that name sent by
  // the client never reaches the route.
  forwardRequestHeaders(response, request, {
    "x-nonce": nonce,
    "x-pathname": rawPathname,
    [HOST_ORIGIN_HEADER]: isPrivilegedSandboxPath(pathname) && pluginHostOf ? pluginHostOf : "",
  });

  response.headers.set("X-Content-Type-Options", "nosniff");

  // X-Frame-Options only supports DENY/SAMEORIGIN. When frame-ancestors
  // specifies explicit origins, we rely solely on the CSP header.
  if (frameAncestors === "'none'") {
    response.headers.set("X-Frame-Options", "DENY");
  } else if (frameAncestors === "'self'") {
    response.headers.set("X-Frame-Options", "SAMEORIGIN");
  }

  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set("X-XSS-Protection", "0");
  // Only on a request that arrived over TLS (directly, via the reverse
  // proxy's X-Forwarded-Proto, or as COOKIE_SECURE=true declares): a
  // plain-http dev or LAN install must not be pinned to https by a header it
  // cannot honour. No includeSubDomains, which would speak for the operator's
  // other hosts.
  if (isServedOverHttps(request)) {
    response.headers.set("Strict-Transport-Security", "max-age=63072000");
  }
  // Camera and microphone are off. An inline app the operator granted them
  // (its policy entry's `allow`) is named here, as no frame's `allow` can
  // widen this header; a frame gets a feature only while this document has it
  // too, so `self` comes with it.
  // The same while an enabled privileged plugin declares one (#2274): its
  // frames load from here, or from the plugin origin, whose own documents then
  // need `self` too. Never in the untrusted sandbox document, nor in the
  // desktop app, which leaves these permissions out.
  const pluginMedia = !IS_DESKTOP_BUILD
    && configManager.getPolicy().features?.pluginsEnabled === true
    && (!isSandboxPath || isPrivilegedSandboxPath(pathname))
    ? await getEnabledPluginMedia()
    : { camera: false, microphone: false };
  const mediaAllowlist = (feature: "camera" | "microphone") => {
    const origins = [...new Set([
      ...(pluginMedia[feature] && privilegedFrameOrigin ? [privilegedFrameOrigin] : []),
      ...managedAppLists.flatMap((apps) => managedAppOriginsWith(apps, feature)),
    ])];
    return pluginMedia[feature] || origins.length > 0 ? ["self", ...origins.map((origin) => `"${origin}"`)].join(" ") : "";
  };
  response.headers.set(
    "Permissions-Policy",
    `camera=(${mediaAllowlist("camera")}), microphone=(${mediaAllowlist("microphone")}), geolocation=(), payment=()`
  );
  response.headers.set("Content-Security-Policy", csp);
  if (isUntrustedSandbox) {
    // Everything that opens a connection, also what a CSP leaves out:
    // navigations, prerendering, DNS and connection hints and WebRTC
    // (Chromium 152 and later; other browsers ignore the header). Redirects
    // are refused with it, except while a plugin embeds outside pages, which
    // often answer with one; frame-src checks where those lead.
    const reachable = ["response-origin", ...pluginFrameOrigins.map((origin) => `"${origin}"`)];
    response.headers.set("Connection-Allowlist", `(${reachable.join(" ")})${pluginFrameOrigins.length > 0 ? "; redirects=allow" : ""}`);
    // Firefox resolves the host of a <link rel="dns-prefetch"> without this.
    response.headers.set("X-DNS-Prefetch-Control", "off");
  }

  return response;
}
