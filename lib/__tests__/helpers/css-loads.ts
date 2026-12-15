/**
 * What CSS loads, read by a CSS parser that is not ours: lightningcss
 * (Firefox's CSS crate). Its dependencies give url(), image-set() strings
 * and @import; its url visitor gives every url() it parses. lightningcss
 * refuses to report a relative url() in a custom property ("Ambiguous
 * url"), so the visitor records each url() and hands lightningcss a
 * placeholder in its place; the loads are what the visitor recorded and
 * every other dependency.
 *
 * Where it misses (scripts/perf-guard/css-chrome.spec.ts judges these
 * shapes in Chromium):
 * - It doesn't substitute var(), env() or attr(), so an image-set() fed by
 *   a custom property loads nothing here and does in Chrome.
 * - It follows CSS Syntax 3 on where an at-rule ends; Chrome ends @import,
 *   @layer and @charset at the first `;` even inside an open bracket.
 * - It drops a declaration Chrome keeps or ignores whole for a part it
 *   doesn't know (`url("x" crossorigin(anonymous))` gives no load).
 * - The other way round, it reports a url token inside a value Chrome
 *   drops (a url token inside a url() function, a broken @font-face src).
 *   That errs on the safe side, but a minimised case can name a load Chrome
 *   wouldn't make.
 */
import { transform, transformStyleAttribute } from 'lightningcss';

const PLACEHOLDER = 'about:invalid#css-loads';

function read(run: (options: object) => { dependencies?: unknown }): string[] {
  const visited: string[] = [];
  const visitor = {
    Url: (url: { url: string }) => {
      visited.push(url.url);
      return { ...url, url: PLACEHOLDER };
    },
  };
  const { dependencies } = run({ analyzeDependencies: true, errorRecovery: true, visitor });
  const deps = ((dependencies ?? []) as Array<{ url?: string }>).map((d) => d.url ?? '').filter((url) => url !== PLACEHOLDER);
  return [...visited, ...deps];
}

/** Every address a style attribute's value loads. */
export function loadsOfStyle(style: string): string[] {
  return read((options) => transformStyleAttribute({ code: Buffer.from(style), ...options } as never));
}

/** Every address a sheet loads. */
export function loadsOfSheet(css: string): string[] {
  return read((options) => transform({ filename: 'mail.css', code: Buffer.from(css), ...options } as never));
}
