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
 * remote content is held back. A second kind of case puts the frame's
 * device-policy style first and reads the computed style of a picture: no
 * mail may lift "No downloads", in the reader's frame and in the attachment
 * previews' own documents. Only -webkit-user-drag is judged: no desktop
 * engine knows user-drag, and -webkit-touch-callout exists only on iOS;
 * two control cases make sure Chromium still reads the property at all.
 * No server: the page is served by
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

/**
 * The device policy's properties after the sanitizer: a picture's style or
 * a sheet that would lift "No downloads" under the frame's policy layer.
 * Judged by the computed style, not by requests. `REMOTE_SHEET` is what a
 * remote @import gets back.
 */
const POLICY_STYLES: string[] = [
  '@x{}-webkit-user-drag:auto!important',
  '@x{}@y{}-webkit-user-drag:auto!important',
  '@x{{}}-webkit-user-drag:auto!important',
  '@x (a{}) {}-webkit-user-drag:auto!important',
  '@x;-webkit-user-drag:auto!important',
  '@x{-webkit-user-drag:auto!important',
  '{}-webkit-user-drag:auto!important',
  'x{}-webkit-user-drag:auto!important',
  '-webkit-user-drag:auto!important',
  `-webkit-user-${B}64 rag:auto!important`,
  // `all` resets the property too; the mail keeps it and the property is rolled back after it.
  'all:unset!important', 'all:initial!important', 'all:revert!important', 'all:inherit!important', 'all:revert-layer!important',
  '@x{}all:unset!important', `a${B}6c l:unset!important`, 'all:unset!important;--a:"x', `all:unset!important${B}`,
  // Without the line break the escaped `;` would take the first declaration written after it into --a.
  `all:unset!important;--a:x${B}`,
];
const POLICY_SHEETS: string[] = [
  `@import url(${REMOTE}/p.css) layer(bulwark-policy);`,
  `@import url(${REMOTE}/p.css) layer;`,
  '@layer bulwark-policy{img{-webkit-user-drag:auto!important}}',
  'img{-webkit-user-drag:auto!important}',
];
const REMOTE_SHEET = 'img{-webkit-user-drag:auto!important}';
const PICTURE = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
/** The one policy property a desktop engine knows. */
const JUDGED = '-webkit-user-drag';

/** One case: what the sanitizer gets, and the marker its addresses carry (`hit-<marker>`). */
interface Case {
  label: string;
  html: string;
}

/** A context's sanitized results, shown together under one CSP. */
interface Shown {
  context: string;
  csp: string | null;
  results: Array<{ label: string; html: string }>;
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

/** Every request case with both addresses; its label starts with the marker its addresses carry. */
function requestCases(): Case[] {
  const out: Case[] = [];
  const both = (shape: string, n: string) => [
    { where: "own", text: shape.replace(/X/g, `/../../../api/hit-${n}`) },
    { where: "remote", text: shape.replace(/X/g, `${REMOTE}/hit-${n}`) },
  ];
  const add = (n: string, kind: string, shape: string, html: (text: string) => string) => {
    for (const { where, text } of both(shape, n)) out.push({ label: `${n} ${where}, ${kind}: ${text}`, html: html(text) });
  };
  DECLARATIONS.forEach((shape, k) => {
    add(`d${k}a`, "attribute", shape, (text) => `<p class="a" style='${text.replace(/'/g, "&#39;")}'>x</p>`);
    add(`d${k}s`, "sheet", shape, (text) => `<style>.a{${text}}</style><p class="a">x</p>`);
  });
  SHEETS.forEach((shape, k) => add(`s${k}`, "sheet", shape, (text) => `<style>${text}</style><p class="a">x</p>`));
  generated().forEach((shape, k) => add(`g${k}`, "message", shape, (text) => text));
  MESSAGES.forEach((shape, k) => add(`m${k}`, "message", shape, (text) => text));
  return out;
}

/** Every policy case: a picture with the style, or a sheet before a picture. */
function policyCases(): Case[] {
  return [
    ...POLICY_STYLES.map((style, k) => ({ label: `p${k} attribute: ${style}`, html: `<img id="pic" src="${PICTURE}" style="${style.replace(/"/g, "&quot;")}">` })),
    ...POLICY_SHEETS.map((sheet, k) => ({ label: `q${k} sheet: ${sheet}`, html: `<style>${sheet}</style><img id="pic" src="${PICTURE}">` })),
  ];
}

/** The sanitized results of every case per context, computed in the page. */
async function sanitized(page: Page, cases: Case[], policy: boolean): Promise<Shown[]> {
  return page.evaluate(({ cases, proxy, policy }) => {
    const { css } = window;
    const shown = new Map<string, Shown>();
    const put = (context: string, csp: string | null, label: string, html: string) => {
      if (!shown.has(context)) shown.set(context, { context, csp, results: [] });
      shown.get(context)!.results.push({ label, html: policy ? css.framePolicyStyle(false, true) + html : html });
    };
    for (const { label, html } of cases) {
      for (const [mode, block, base] of [["blocked", true, null], ["allowed", false, null], ["proxied", false, proxy]] as const) {
        const result = css.sanitizeEmailBodyForIframe(html, block, base).html;
        put(mode, css.emailIframeCsp(block, [], base), label, result);
        put(`${mode}, no CSP`, null, label, result);
      }
      if (policy) {
        // The attachment previews build their own documents (an attached
        // message and an HTML attachment), with the policy's style in them.
        for (const [mode, block] of [["blocked", true], ["allowed", false]] as const) {
          const body = css.sanitizeEmailBodyForIframe(html, block).html;
          const doc = css.attachmentFrameDocument(body, block, { noPrint: false, noDownloads: true });
          if (!shown.has(`attachment preview, ${mode}`)) shown.set(`attachment preview, ${mode}`, { context: `attachment preview, ${mode}`, csp: null, results: [] });
          shown.get(`attachment preview, ${mode}`)!.results.push({ label, html: doc });
        }
        continue;
      }
      const quote = css.withoutAppOriginResources(css.sanitizeEmailHtml(html));
      put("print", "app", label, quote);
      put("preview", "app", label, css.sanitizeEmailHtmlForPreview(html));
      put("signature preview", "app", label, css.sanitizeSignatureHtmlForPreview(html));
      put("parked", "app", label, css.parkRemoteResources(quote).html);
      put("parked, proxied", "app", label, css.parkRemoteResources(quote, proxy).html);
      // The quoted original in the composer, and a plugin's body in the app's page.
      put("composer island", "app", label, css.parkRemoteResources(css.sanitizeComposerIslandHtml(quote)).html);
      put("plugin body", "app", label, css.sanitizePluginBodyHtml(html));
    }
    return [...shown.values()];
  }, { cases, proxy: PROXY, policy });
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

// Cases shown in one document, each in a srcdoc frame of its own (which
// inherits the document's CSP and address): a case's sheet can't reach
// another's, and the marker in each address says which case asked.
const PER_PAGE = 150;

/**
 * Shows each context's results, PER_PAGE to a document under the context's
 * CSP, and hands `inspect` the frames once their pictures were asked for.
 */
async function showAll(page: Page, contexts: Shown[], state: { csp: string | null }, inspect: (context: Shown, labels: string[]) => Promise<void>) {
  for (const context of contexts) {
    state.csp = context.csp === "app" ? APP_CSP : context.csp;
    for (let from = 0; from < context.results.length; from += PER_PAGE) {
      const part = context.results.slice(from, from + PER_PAGE);
      await page.goto(`${ORIGIN}/mail/inbox/shown`);
      await page.evaluate(async (htmls) => {
        await Promise.all(htmls.map((html) => new Promise<void>((done) => {
          const frame = document.createElement("iframe");
          frame.style.cssText = "width:60px;height:60px;border:0;display:inline-block";
          frame.addEventListener("load", () => done(), { once: true });
          frame.srcdoc = html;
          document.body.append(frame);
        })));
        // Styles apply and pictures are asked for once the frames have laid out.
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 150))));
      }, part.map((result) => result.html));
      await inspect(context, part.map((result) => result.label));
    }
  }
}

test("nothing loads from the page's own origin, nor anything remote where it is held back; the device policy holds", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1400 });
  const state: { csp: string | null } = { csp: null };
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
        headers: state.csp ? { "Content-Security-Policy": state.csp } : {},
        body: '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"></body></html>',
      });
    }
    requests.push(url);
    if (route.request().resourceType() === "stylesheet") return route.fulfill({ contentType: "text/css", body: REMOTE_SHEET });
    return route.fulfill({ contentType: "image/png", body: pixel });
  });

  await page.goto(`${ORIGIN}/work`);
  await page.waitForFunction(() => typeof window.css === "object");
  const requestShown = await sanitized(page, requestCases(), false);
  const policyShown = await sanitized(page, policyCases(), true);
  const policyStyle = await page.evaluate(() => window.css.framePolicyStyle(false, true));

  const failures: string[] = [];
  // Requests, attributed to their case by the marker in the address.
  requests = [];
  await showAll(page, requestShown, state, async (context, labels) => {
    for (const url of requests) {
      const wrong = verdict(url, context.context);
      if (!wrong) continue;
      const marker = /hit-([a-z0-9]+)/.exec(url)?.[1];
      const label = labels.find((l) => marker && l.startsWith(`${marker} `)) ?? "(no marker)";
      failures.push(`${context.context}: ${wrong}  <=  ${label}`);
    }
    requests = [];
  });
  // The device policy, read in each frame.
  const readPolicy = () => page.evaluate((property) => Array.from(document.querySelectorAll("iframe"), (frame) => {
    const picture = frame.contentDocument?.getElementById("pic");
    return picture ? frame.contentWindow!.getComputedStyle(picture).getPropertyValue(property) : "";
  }), JUDGED);
  await showAll(page, policyShown, state, async (context, labels) => {
    (await readPolicy()).forEach((value, k) => {
      if (value !== "none") failures.push(`${context.context}: policy: ${JUDGED} is ${value || "(empty)"}  <=  ${labels[k]}`);
    });
    requests = [];
  });
  // Controls, not sanitized: the policy alone reads none, and a raw
  // !important declaration lifts it. If Chromium read the property as empty
  // these would fail, so the cases above can't pass without judging.
  const controls: Shown[] = [{ context: "control", csp: null, results: [
    { label: "policy alone", html: `${policyStyle}<img id="pic" src="${PICTURE}">` },
    { label: "raw -webkit-user-drag:auto!important", html: `${policyStyle}<img id="pic" src="${PICTURE}" style="-webkit-user-drag:auto!important">` },
  ] }];
  await showAll(page, controls, state, async () => {
    const values = await readPolicy();
    if (values[0] !== "none" || values[1] !== "auto") failures.push(`control: ${JUDGED} reads ${JSON.stringify(values)}, not ["none","auto"]`);
  });
  expect(failures).toEqual([]);
});

// A proxy that brands the pages puts its own <link> into the reader's frame as well. The frame's CSP
// holds it back, and Chromium lists it as a sheet whose rules can't be read; jsdom has no such sheet.
for (const [name, link] of [["a mail without colours", ""], ["the same with a stylesheet the frame's CSP holds back", '<link rel="stylesheet" href="/brand.css">']] as const) {
  test(`dark mode lightens the text of ${name}`, async ({ page }) => {
    await page.route("**/*", (route) => (route.request().url() === `${ORIGIN}/css.js`
      ? route.fulfill({ contentType: "text/javascript", body: bundle })
      : route.fulfill({ contentType: "text/html", body: '<!doctype html><title>dark</title><script src="/css.js"></script>' })));
    await page.goto(`${ORIGIN}/dark`);
    const shown = await page.evaluate(async (link) => {
      const { css } = window;
      const mail = '<p>New text.</p><div>On Sat, Sender wrote:</div><blockquote type="cite"><p>Quoted text.</p></blockquote>';
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-same-origin");
      frame.srcdoc = css.buildEmailFrameDocument({
        html: css.sanitizeEmailBodyForIframe(mail, true).html, hasStyleTag: false, csp: css.emailIframeCsp(true, [], null), lang: null,
        readingKey: "", readingCss: "", recolorDark: true, ownDarkStyles: false, surfaceId: null, spacing: "auto", noPrint: false, noDownloads: false,
      }).replace("</head>", `${link}</head>`);
      const loaded = new Promise((done) => frame.addEventListener("load", done, { once: true }));
      document.body.append(frame);
      await loaded;
      const doc = frame.contentDocument!;
      css.applyEmailDarkMode(doc, { canvas: { r: 13, g: 26, b: 46, a: 1 } });
      const unreadable = Array.from(doc.styleSheets).filter((sheet) => { try { return !sheet.cssRules; } catch { return true; } }).length;
      const red = (el: Element) => Number(/\d+/.exec(doc.defaultView!.getComputedStyle(el).color)![0]);
      return { unreadable, darkest: Math.min(...Array.from(doc.querySelectorAll("p, div"), red)), page: doc.defaultView!.getComputedStyle(doc.documentElement).backgroundColor };
    }, link);
    expect(shown.unreadable).toBe(link ? 1 : 0);
    expect(shown.darkest).toBeGreaterThan(180);
    expect(shown.page).toBe("rgba(0, 0, 0, 0)");
  });
}
