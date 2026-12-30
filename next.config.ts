import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { execSync } from "child_process";
import { createHash } from "crypto";
import { readFileSync } from "fs";
import { join } from "path";
import { pruneTraces } from "./scripts/standalone-guard.mjs";
import { desktopBuildFlag } from "./scripts/desktop-build-flag.mjs";
import { LITE_INTL_ASSETS_OFF, LITE_INTL_ASSETS_REQUEST } from "./scripts/lite-intl-assets.mjs";
import { CompileHintsPlugin } from "./scripts/compile-hints.mjs";

// Prefer an explicit build arg (passed in by CI / Docker, where .git is
// excluded from the build context) and fall back to `git rev-parse` for
// local builds.
let gitCommitHash = process.env.GIT_COMMIT?.trim() || "";
if (!gitCommitHash) {
  try {
    gitCommitHash = execSync("git rev-parse --short HEAD").toString().trim();
  } catch {
    gitCommitHash = "unknown";
  }
}
// Normalise full 40-char SHAs (e.g. ${{ github.sha }}) to the short form.
if (/^[0-9a-f]{40}$/i.test(gitCommitHash)) {
  gitCommitHash = gitCommitHash.slice(0, 7);
}

let appVersion = "0.0.0";
try {
  appVersion = readFileSync(join(import.meta.dirname, "VERSION"), "utf-8").trim();
} catch {
  // VERSION file not found
}

// One id per build (#523): the service worker names its caches after it, and
// open tabs compare it with /api/version to learn that a new build was
// deployed. A hash of the commit and the build time, so it doesn't tell
// anyone which commit runs. The config is read again by every process the
// build starts; the first one sets the variable and the others inherit it,
// so all of them use the same id.
// BULWARK_BUILD_SEED gives builds of one release on several platforms the
// same id (#1531): they run the same code, and a load balancer may send a
// tab's check to either.
const buildSeed = process.env.BULWARK_BUILD_SEED?.trim();
if (!process.env.BULWARK_BUILD_ID) {
  process.env.BULWARK_BUILD_ID = createHash("sha256")
    .update(buildSeed ? `seed:${buildSeed}` : `${gitCommitHash}:${appVersion}:${Date.now()}:${Math.random()}`)
    .digest("base64url")
    .slice(0, 16);
}
const buildId = process.env.BULWARK_BUILD_ID;

// Subpath deployment, e.g. NEXT_PUBLIC_BASE_PATH=/webmail. Read at build time
// because Next.js bakes basePath into emitted asset URLs and route metadata.
// Trailing slash is stripped; an empty/missing value disables the feature.
const rawBasePath = process.env.NEXT_PUBLIC_BASE_PATH?.trim() ?? "";
const basePath = rawBasePath.replace(/\/+$/, "");
if (basePath && !basePath.startsWith("/")) {
  throw new Error(
    `NEXT_PUBLIC_BASE_PATH must start with "/" (got: ${JSON.stringify(rawBasePath)})`
  );
}

// Bulwark Lite (see lib/lite.ts and scripts/lite/): the same tree exported as
// static files. `npm run build:lite` sets the flag; a plain `next build` never
// sees it, so the standalone/Docker build is unaffected.
// Locale prefix mode (i18n/routing.ts). Empty is unset, as the Dockerfile
// passes "" without a build arg; anything but the three modes is a typo
// that next-intl would quietly run as "always" (#1626).
const localePrefix = process.env.NEXT_PUBLIC_LOCALE_PREFIX?.trim() || "never";
if (!["never", "always", "as-needed"].includes(localePrefix)) {
  throw new Error(
    `NEXT_PUBLIC_LOCALE_PREFIX must be "never", "always" or "as-needed" (got: ${JSON.stringify(process.env.NEXT_PUBLIC_LOCALE_PREFIX)})`
  );
}

const isLite = process.env.NEXT_PUBLIC_BULWARK_LITE === "1";
if (isLite && localePrefix !== "always") {
  // Without the proxy nothing rewrites /mail to /<locale>/mail.
  throw new Error("Bulwark Lite requires NEXT_PUBLIC_LOCALE_PREFIX=always (use `npm run build:lite`)");
}

// Browser source maps, for resolving the stack traces in error reports.
// Only CI turns them on (BULWARK_SOURCE_MAPS=1): it uploads them to the
// error tracker and removes every .map file before anything ships
// (scripts/sourcemaps.mjs). A plain build makes none.
const sourceMaps = process.env.BULWARK_SOURCE_MAPS === "1";

const nextConfig: NextConfig = {
  output: isLite ? "export" : "standalone",
  productionBrowserSourceMaps: sourceMaps,
  // No `X-Powered-By: Next.js`; headers() below sends
  // `X-Powered-By: bulwarkmail.org` instead, without a version.
  poweredByHeader: false,
  generateBuildId: async () => buildId,
  // Keep proxy rewrites on the origin the server listens on. Next renames a
  // 127.x or [::1] host to "localhost" in each proxy rewrite, but its router
  // compares the rewrite with the listen address. On HOSTNAME=127.0.0.1 every
  // locale rewrite then looked external and was proxied back to the server
  // itself, over TLS when X-Forwarded-Proto said https: EPROTO and a 500
  // behind a reverse proxy (#1046, #1487, vercel/next.js#94745). With this set,
  // request.url is the URL the router built; proxy.ts builds its redirects
  // from it as well.
  skipProxyUrlNormalize: true,
  // Directory-style pages (out/en/mail/index.html) are what static hosts and
  // the shipped SPA-fallback rules expect.
  ...(isLite ? { trailingSlash: true } : {}),
  // Nothing uses next/image, so /_next/image answers 404.
  images: { unoptimized: true },
  allowedDevOrigins: ["192.168.1.51"],
  agentRules: false,
  basePath: basePath || undefined,
  // esbuild ships native binaries + a README the bundler can't parse; load
  // it from node_modules at runtime instead of trying to bundle it. Used by
  // PLUGIN_DEV_DIR's on-the-fly bundler. ioredis (the shared store, #1066)
  // and @prometheus-io/client (/api/metrics) are loaded from node_modules
  // too, so the proxy and the route bundles don't each carry a copy.
  serverExternalPackages: ["esbuild", "ioredis", "@prometheus-io/client"],
  // The build's type check leaves out tests, which are a third of the files
  // and push tsc past the default heap on a 4 GB machine (#1431).
  // `npm run typecheck` still checks them with tsconfig.json.
  typescript: {
    tsconfigPath: "tsconfig.build.json",
  },
  // next-intl's plugin adds a webpack hook, and with one Next runs the client,
  // server and edge compilers in its main process on one heap, which outgrew
  // Node's default limit of about 2.2 GB (#1510). In workers each compiler has
  // its own heap, freed when it finishes. Turbopack builds don't read this.
  experimental: {
    webpackBuildWorker: true,
  },
  // No proxyClientMaxBodySize: Next copies every body proxy.ts runs for up to
  // that size before routing, so it stays at the 10 MB default. The routes
  // that take bigger uploads (WOPI saves, WebDAV, /api/plugin-proxy) are left
  // out of the proxy's matcher instead.
  // How many such copies exist at once is bounded at the socket, before Next
  // reads a body: lib/security/request-body-budget.ts.
  // Response headers are the host's job in a static export (see out/_headers).
  ...(isLite
    ? {}
    : {
        async headers() {
          return [
            {
              // Lets people see a site runs Bulwark. No version, so it tells
              // a scanner nothing about which fixes are missing.
              source: "/:path*",
              headers: [
                { key: "X-Powered-By", value: "bulwarkmail.org" },
                // Which build answered (#523): the service worker files a page
                // or a chunk under that build, not under its own.
                { key: "X-Bulwark-Build", value: buildId },
              ],
            },
            {
              // Untrusted plugin iframes have opaque origins and load these public,
              // immutable chunks in CORS mode. Next prefixes this source with basePath.
              source: "/_next/static/:path*",
              headers: [{ key: "Access-Control-Allow-Origin", value: "*" }],
            },
            {
              // The plugin sandbox document's script and stylesheet
              // (scripts/build-plugin-sandbox.mjs): module scripts, so the
              // opaque-origin frames fetch them in CORS mode. Content-hashed.
              source: "/plugin-sandbox-assets/:path*",
              headers: [
                { key: "Access-Control-Allow-Origin", value: "*" },
                { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
              ],
            },
            {
              // The local store's database engine, in a folder named after its version.
              source: "/sqlite3mc/:path*",
              headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
            },
            // The upload routes proxy.ts's matcher leaves out, with the
            // headers it sets on every other API response.
            ...["/api/webdav", "/api/plugin-proxy", "/api/wopi/files/:fileId/contents"].map((source) => ({
              source,
              headers: [
                { key: "X-Content-Type-Options", value: "nosniff" },
                { key: "X-Frame-Options", value: "DENY" },
              ],
            })),
          ];
        },
      }),
  // Sibling repos checked out under ./repos/ are unrelated source trees that
  // Turbopack's NFT can otherwise rope into the trace when dynamic fs calls
  // confuse it. Keeps the build from ballooning memory tracing dead code.
  // These excludes are not what keeps private state out of the build: they
  // miss several traces. runAfterProductionCompile below and the final check
  // in scripts/standalone-guard.mjs do that.
  // Only "./repos" goes under "*": that key also feeds the next-server trace,
  // where Next matches each glob anywhere in the path, so "./data/**/*" would
  // drop node_modules/next/dist/lib/metadata/* and the server would not start.
  // "!(next-server)" matches every route but not that trace, and per route
  // Next anchors the globs to the project root.
  outputFileTracingExcludes: {
    "*": ["./repos/**/*"],
    "!(next-server)": ["./data/**/*", "./local-data/**/*", "./.env*"],
  },
  ...(isLite
    ? {}
    : {
        compiler: {
          runAfterProductionCompile: async ({ distDir, projectDir }) => {
            pruneTraces({ distDir, projectDir });
          },
        },
      }),
  // Only Lite draws a page before it has a catalog: everywhere else
  // IntlProvider's Lite-only English and skeletons (half a megabyte of
  // script) are swapped for an empty module. And the scripts a page starts
  // with tell Chrome to compile them while they download (scripts/compile-hints.mjs).
  // Webpack builds only (the Docker image, the desktop app); a Turbopack
  // build keeps the Lite assets and has no hints, which costs size and start
  // time, not behaviour.
  webpack: (config, { webpack, isServer, dev }) => {
    if (!isLite) {
      config.plugins.push(new webpack.NormalModuleReplacementPlugin(LITE_INTL_ASSETS_REQUEST, (resource: { request: string }) => {
        resource.request = LITE_INTL_ASSETS_OFF;
      }));
    }
    if (!isServer && !dev) config.plugins.push(new CompileHintsPlugin(webpack));
    return config;
  },
  turbopack: {
    root: process.env.NEXT_TURBOPACK_ROOT || import.meta.dirname,
    ...(sourceMaps ? { debugIds: true } : {}),
  },
  env: {
    NEXT_PUBLIC_GIT_COMMIT: gitCommitHash,
    NEXT_PUBLIC_BUILD_ID: buildId,
    // A dev server may announce another version, e.g. to try a plugin that needs the next release.
    NEXT_PUBLIC_APP_VERSION: process.env.NEXT_PUBLIC_APP_VERSION || appVersion,
    NEXT_PUBLIC_BASE_PATH: basePath,
    NEXT_PUBLIC_DEV_MOCK_JMAP: process.env.DEV_MOCK_JMAP ?? "",
    NEXT_PUBLIC_BULWARK_LITE: isLite ? "1" : "",
    // Always a literal, so setting the variable when starting a server build
    // does nothing (lib/desktop/flag.ts).
    NEXT_PUBLIC_BULWARK_DESKTOP: desktopBuildFlag(),
  },
};

const withNextIntl = createNextIntlPlugin();
export default withNextIntl(nextConfig);
