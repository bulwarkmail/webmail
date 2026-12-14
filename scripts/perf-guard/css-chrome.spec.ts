import { test, expect, type Page } from "@playwright/test";
import { build } from "esbuild";
import { join } from "node:path";

/**
 * What a mail's CSS loads after the sanitizer, judged by Chromium itself
 * (css-chrome.config.ts). lib/__tests__/css-load-oracle.test.ts judges with
 * lightningcss, which doesn't substitute var(), follows CSS Syntax 3 where
 * Chrome ends an at-rule early, and drops some declarations Chrome keeps:
 * the shapes here are the ones it can't see or misjudges.
 *
 * Each shape runs with an address on the page's own origin and a remote
 * one, as a style attribute and as a sheet (or as written, for whole
 * messages). Each sanitized result is shown in a document of its own: the
 * frame's in blocked, allowed and proxied mode under the frame's CSP and
 * again without any CSP (what the passes alone leave), and the app page's
 * (print copy, previews, parked reply quote) under the app's CSP. Every
 * request is recorded; the test fails on one to the page's own origin
 * (outside the proxy's folder in proxied mode), or to the remote host where
 * remote content is held back. No server: the page is served by
 * page.route.
 */

const root = process.cwd();
const ORIGIN = "https://mail.test";
const PROXY = `${ORIGIN}/api/remote-content/`;
const REMOTE = "https://t.example";
const B = "\\";
// The app's CSP for its pages (proxy.ts) with remote pictures allowed.
const APP_CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' https: data:; media-src 'self' blob:; base-uri 'self'";

/** Declaration lists, run as a style attribute and as `.a{…}`; `X` stands for the address. */
const DECLARATIONS: string[] = [
  // An image function fed by a custom property: the string is put in when
  // the style is applied.
  '--s:"X";background-image:image-set(var(--s) 1x)',
  '--s:"X" 1x;background-image:-webkit-image-set(var(--s))',
  '--s:"X";background-image:image(var(--s))',
  '--s:"X";background-image:image-set(env(--s, var(--s)) 1x)',
  '--s:"X";background-image:src(var(--s))',
  // Shapes lightningcss reads differently from Chrome or can't report.
  '--a:url(X)', 'background-image:var(--a);--a:url(X)',
  'background:image-set("X" type("image/png") 1x)',
  'background:url("X" crossorigin(anonymous))',
  'background:src("X")', 'background:image("X")', 'background:cross-fade("X", "X")',
  '--a:myurl(cid:x; background:url(X); --b:)',
  '--a:url("cid:x" ; background:url(X); --b:)',
  `background:url(${B} )`, 'background:url(" ")',
];

/** Sheets; `X` stands for the address. */
const SHEETS: string[] = [
  ':root{--s:"X"} .a{background-image:image-set(var(--s) 1x)}',
  // An escape the output writer put before an escape ran on into it.
  `.q{background:url(/../../../api/q)} .z{x:<${B}75rl(${REMOTE}/a"b)} .x{content:")} .a{background:url(X)} .y{content:"}`,
  // Chrome ends @import, @layer and @charset at the first `;`, open bracket or not.
  '@layer x(; @import "X";',
  '@charset "x" ( ]; @import "X";',
  `@import "${REMOTE}/a.css" layer(; @import "X";`,
  `@import url(${REMOTE}/a.css) layer( ]; @import "X";`,
  '@import "X";', '@import url(X);',
];

/**
 * The generated cases: each image function around each kind of argument
 * that may carry an address, as a style attribute, as a sheet and, where
 * the argument comes from a custom property, inherited from a parent. A
 * new kind of argument is one row. `X` stands for the address; `sheet` is
 * written before the rule (it can't be inline), `prop` is set on the same
 * element or on its parent.
 */
const WRAPPERS: Array<(arg: string) => string> = [
  (arg) => `image-set(${arg} 1x)`,
  (arg) => `-webkit-image-set(${arg} 1x)`,
  (arg) => `image(${arg})`,
  (arg) => `cross-fade(${arg} 50%, url(cid:x))`,
  (arg) => `src(${arg})`,
  (arg) => arg,
];
const ARGUMENTS: Array<{ arg: string; prop?: string; sheet?: string }> = [
  { arg: '"X"' },
  { arg: 'url("X" crossorigin(anonymous))' },
  { arg: 'url("X" --m())' },
  { arg: 'var(--s)', prop: '--s:"X"' },
  { arg: 'var(--nope, "X")' },
  { arg: 'env(--nope, "X")' },
  { arg: 'inherit(--s, "X")', prop: '--s:"X"' },
  { arg: 'if(media(all): "X"; else: "X")' },
  { arg: 'if(supports(display:block): "X"; else: "X")' },
  { arg: 'if(style(--c:1): "X"; else: "X")', prop: '--c:1' },
  { arg: '--f()', sheet: '@function --f() { result: "X"; }' },
  { arg: '--f()', sheet: '@function --g() { result: "X"; } @function --f() { result: --g(); }' },
  { arg: '--f("X")', sheet: '@function --f(--a) { result: var(--a); }' },
  { arg: 'linear-gradient(red, blue), "X"' },
  { arg: 'unknown-function("X")' },
];

/** The generated cases as whole messages. */
function generated(): string[] {
  const out: string[] = [];
  for (const { arg, prop, sheet } of ARGUMENTS) {
    for (const wrap of WRAPPERS) {
      const declaration = `background-image:${wrap(arg)}`;
      const own = prop ? `${prop};${declaration}` : declaration;
      out.push(`<style>${sheet ?? ''} .a{${own}}</style><p class="a">x</p>`);
      if (!sheet) out.push(`<p class="a" style='${own.replace(/'/g, "&#39;")}'>x</p>`);
      if (prop) out.push(`<div style='${prop}'><p class="a" style='${declaration.replace(/'/g, "&#39;")}'>x</p></div>`);
      else if (sheet) out.push(`<style>${sheet}</style><p class="a" style='${declaration.replace(/'/g, "&#39;")}'>x</p>`);
    }
  }
  return out;
}

/** Whole messages; `X` stands for the address. */
const MESSAGES: string[] = [
  `<div style='--s:"X"'><p class="a" style='background-image:image-set(var(--s) 1x)'>x</p></div>`,
  `<style>.a{--s:"X"}</style><p class="a" style='background-image:image-set(var(--s) 1x)'>x</p>`,
];

interface Shown {
  label: string;
  context: string;
  csp: string | null;
  html: string;
}

let bundle = "";

test.beforeAll(async () => {
  const result = await build({
    entryPoints: [join(root, "scripts", "perf-guard", "css-chrome.entry.ts")],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
    tsconfig: join(root, "tsconfig.json"),
    define: { "process.env": "{}" },
    logLevel: "silent",
  });
  bundle = result.outputFiles[0].text;
});

/** Every input with both addresses, each with a path that names it. */
function inputs(): Array<{ label: string; html: string }> {
  const out: Array<{ label: string; html: string }> = [];
  const both = (shape: string, n: string) => [
    { where: "own", text: shape.replace(/X/g, `/../../../api/hit-${n}`) },
    { where: "remote", text: shape.replace(/X/g, `${REMOTE}/hit-${n}`) },
  ];
  DECLARATIONS.forEach((shape, k) => {
    for (const { where, text } of both(shape, `d${k}`)) {
      out.push({ label: `declaration ${k} ${where}, attribute: ${text}`, html: `<p class="a" style='${text.replace(/'/g, "&#39;")}'>x</p>` });
      out.push({ label: `declaration ${k} ${where}, sheet: ${text}`, html: `<style>.a{${text}}</style><p class="a">x</p>` });
    }
  });
  SHEETS.forEach((shape, k) => {
    for (const { where, text } of both(shape, `s${k}`)) out.push({ label: `sheet ${k} ${where}: ${text}`, html: `<style>${text}</style><p class="a">x</p>` });
  });
  generated().forEach((shape, k) => {
    for (const { where, text } of both(shape, `g${k}`)) out.push({ label: `generated ${k} ${where}: ${text}`, html: text });
  });
  MESSAGES.forEach((shape, k) => {
    for (const { where, text } of both(shape, `m${k}`)) out.push({ label: `message ${k} ${where}: ${text}`, html: text });
  });
  return out;
}

/** Every sanitized result of every input, with the CSP it is shown under, computed in the page. */
async function sanitized(page: Page): Promise<Shown[]> {
  return page.evaluate(({ messages, proxy }) => {
    const { css } = window;
    const out: Shown[] = [];
    for (const { label, html } of messages) {
      for (const [mode, block, base] of [["blocked", true, null], ["allowed", false, null], ["proxied", false, proxy]] as const) {
        const result = css.sanitizeEmailBodyForIframe(html, block, base).html;
        out.push({ label, context: mode, csp: css.emailIframeCsp(block, [], base), html: result });
        out.push({ label, context: `${mode}, no CSP`, csp: null, html: result });
      }
      const quote = css.withoutAppOriginResources(css.sanitizeEmailHtml(html));
      out.push({ label, context: "print", csp: "app", html: quote });
      out.push({ label, context: "preview", csp: "app", html: css.sanitizeEmailHtmlForPreview(html) });
      out.push({ label, context: "signature preview", csp: "app", html: css.sanitizeSignatureHtmlForPreview(html) });
      out.push({ label, context: "parked", csp: "app", html: css.parkRemoteResources(quote).html });
      out.push({ label, context: "parked, proxied", csp: "app", html: css.parkRemoteResources(quote, proxy).html });
      // The quoted original in the composer, and a plugin's body in the app's page.
      out.push({ label, context: "composer island", csp: "app", html: css.parkRemoteResources(css.sanitizeComposerIslandHtml(quote)).html });
      out.push({ label, context: "plugin body", csp: "app", html: css.sanitizePluginBodyHtml(html) });
    }
    return out;
  }, { messages: inputs(), proxy: PROXY });
}

/** What is wrong with one request from a context: '' when nothing. */
function verdict(url: string, context: string): string {
  const parsed = new URL(url);
  const proxied = context.startsWith("proxied") || context === "parked, proxied";
  if (parsed.origin === ORIGIN) return proxied && url.startsWith(PROXY) ? "" : `own origin: ${parsed.pathname}`;
  // The print copy and allowed mode load remote content on purpose.
  const remoteAllowed = context.startsWith("allowed") || context === "print";
  return remoteAllowed ? "" : `remote: ${url}`;
}

test("nothing loads from the page's own origin, nor anything remote where it is held back", async ({ page }) => {
  let shown = "";
  let csp: string | null = null;
  let requests: string[] = [];
  const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url === `${ORIGIN}/work`) {
      return route.fulfill({ contentType: "text/html", body: '<!doctype html><title>css</title><script src="/css.js"></script>' });
    }
    if (url === `${ORIGIN}/css.js`) return route.fulfill({ contentType: "text/javascript", body: bundle });
    // The document itself; a picture that resolves to it is a request like any other.
    if (url === `${ORIGIN}/mail/inbox/shown` && route.request().resourceType() === "document") {
      return route.fulfill({
        contentType: "text/html",
        headers: csp ? { "Content-Security-Policy": csp } : {},
        body: `<!doctype html><html><head><meta charset="utf-8"></head><body>${shown}</body></html>`,
      });
    }
    requests.push(url);
    if (route.request().resourceType() === "stylesheet") return route.fulfill({ contentType: "text/css", body: "" });
    return route.fulfill({ contentType: "image/png", body: pixel });
  });

  await page.goto(`${ORIGIN}/work`);
  await page.waitForFunction(() => typeof window.css === "object");
  const results = await sanitized(page);

  const failures: string[] = [];
  for (const result of results) {
    shown = result.html;
    csp = result.csp === "app" ? APP_CSP : result.csp;
    requests = [];
    await page.goto(`${ORIGIN}/mail/inbox/shown`);
    // Styles apply and pictures are asked for once the page has laid out.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 30)))));
    for (const url of requests) {
      const wrong = verdict(url, result.context);
      if (wrong) failures.push(`${result.context}: ${wrong}  <=  ${result.label}\n    shown: ${result.html}`);
    }
  }
  expect(failures).toEqual([]);
});
