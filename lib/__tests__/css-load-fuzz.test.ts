/**
 * A differential test of the CSS passes against lightningcss: CSS made from
 * a seeded random walk over fragments that each mean something to the
 * tokenizer (quotes, comments, url( in its forms, image-set(, @import, `<!--`,
 * escapes, brackets, line breaks), run as a style attribute and as a sheet
 * through the passes the sanitizer runs on a node, in blocked, allowed and
 * proxied mode and for the app's own page. lightningcss says what the
 * output loads; the rule is the oracle test's (css-load-oracle.test.ts):
 * nothing from the app's origin outside the proxy's folder, nothing remote
 * in blocked or proxied mode.
 *
 * A failure prints the seed, the case and the input cut down to what still
 * fails. More cases, for a nightly or local run:
 *
 *   CSS_FUZZ_CASES=200000 CSS_FUZZ_FROM=0 CSS_FUZZ_SEED=1 (vitest on this file)
 */
import { describe, expect, it } from 'vitest';
import { loadsOfSheet as readSheet, loadsOfStyle as readStyle } from './helpers/css-loads';
import {
  blockAppOriginResourcesOnNode,
  blockExternalResourcesOnNode,
  proxyExternalResourcesOnNode,
} from '../email-external-resources';
import { restrictPolicyCssOnNode } from '../email-policy-css';

const ORIGIN = window.location.origin;
const BASE = `${ORIGIN}/mail/inbox/`;
const PROXY = `${ORIGIN}/api/remote-content/`;
const B = '\\';

const FRAGMENTS = [
  'url(', 'URL(', `u${B}72l(`, `${B}75 rl(`, 'image-set(', '-webkit-image-set(', '@import ', `@${B}69mport `,
  '"', "'", '/*', '*/', '<!--', '-->', '(', ')', ';', '{', '}', B, `${B}"`, '\n', ' ', ' ',
  '--x:', 'a:', 'background:', '1', '#', '@', 'cid:x', 'https://t.example/x', '/../../../api/x', '/api/y.css', '1x',
  // Whole loads, so a case often holds one that what comes before it may hide.
  'background:url(/../../../api/x);', "background:url('https://t.example/x');", 'background:image-set("/../../../api/x" 1x);',
  '.a{background:url(/../../../api/x)}', '@import "https://t.example/y.css";', 'url("cid:x" ',
  // At-rules and blocks of a sheet, and what sits in them.
  '@media screen{', '@font-face{src:', '@charset "x";', '@namespace x ', '@layer x(', '@IMPORT ', '@ImPort url(',
  'layer(', 'supports(', 'format("woff")', 'type("image/png")', '[title="url(', '[', ']', 'src(', 'image(', 'cross-fade(',
  'var(--s)', '--s:"/../../../api/x";', 'env(',
  // `<` and escapes next to it, long escapes and control characters.
  '<', `${B}75rl(`, `<${B}75rl(`, `${B}3c `, `${B}000075`, `${B}2f*`, `${B}(`, `${B})`, `${B}${B}`, `${B}d800`, `${B}0`,
  '\0', '\r\n', '\f', '\t', 'https:\\\\t.example/x', '//t.example/x',
  // Values put together when the style is applied, and what may stand in an image function.
  'if(', 'media(all):', 'style(--c:1):', 'supports(display:block):', 'else:', '--f(', 'inherit(', '@function --f(){result:"/../../../api/x";}',
  'linear-gradient(red,blue)', 'calc(1x)', 'crossorigin(anonymous)', 'url("cid:x" ',
];

// About 1 ms a case on a fast machine: the default keeps the file to a few seconds.
const CASES = Number(process.env.CSS_FUZZ_CASES || 2500);
const FROM = Number(process.env.CSS_FUZZ_FROM || 0);
const SEED = Number(process.env.CSS_FUZZ_SEED || 20261214);

/** mulberry32: a small seeded generator, so each case comes back from its number. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Case `n` of the walk: its fragments. */
function fragmentsOf(n: number): string[] {
  const next = random(SEED ^ Math.imul(n + 1, 0x9e3779b1));
  const length = 3 + Math.floor(next() * 14);
  return Array.from({ length }, () => FRAGMENTS[Math.floor(next() * FRAGMENTS.length)]);
}

// Most modes leave a case as it is: each text is read once per case.
const seen = new Map<string, string[]>();
function cached(key: string, read: () => string[]): string[] {
  let loads = seen.get(key);
  if (!loads) seen.set(key, (loads = read()));
  return loads;
}
function loadsOfStyle(style: string): string[] {
  return cached(`a${style}`, () => readStyle(style));
}
function loadsOfSheet(css: string): string[] {
  return cached(`s${css}`, () => readSheet(css));
}

type Mode = 'blocked' | 'allowed' | 'proxied' | 'page';

function verdict(url: string, mode: Mode): string {
  if (!url || url.startsWith('#')) return '';
  let resolved: URL;
  try {
    resolved = new URL(url, BASE);
  } catch {
    return '';
  }
  if (resolved.origin === ORIGIN) return mode === 'proxied' && resolved.href.startsWith(PROXY) ? '' : `app origin: ${resolved.href}`;
  if (!/^https?:$/.test(resolved.protocol)) return '';
  return mode === 'blocked' || mode === 'proxied' ? `remote: ${resolved.href}` : '';
}

/** The passes the sanitizer's hook runs on one node, in its order. */
function runPasses(node: Element, mode: Mode): void {
  if (mode !== 'page') restrictPolicyCssOnNode(node);
  blockAppOriginResourcesOnNode(node, ORIGIN);
  if (mode === 'blocked') blockExternalResourcesOnNode(node);
  if (mode === 'proxied') proxyExternalResourcesOnNode(node, PROXY);
}

const MODES: Mode[] = ['blocked', 'allowed', 'proxied', 'page'];

/** The first wrong load of `css` as a style attribute or as a sheet, or ''. */
function problem(css: string): string {
  seen.clear();
  for (const mode of MODES) {
    // Not an HTML element: jsdom parses an HTML element's style attribute
    // itself, and that parse can stall on generated CSS. The passes read
    // the attribute as text either way.
    const p = document.createElementNS('urn:x-css-fuzz', 'p');
    p.setAttribute('style', css);
    runPasses(p, mode);
    for (const url of loadsOfStyle(p.getAttribute('style') ?? '')) {
      const wrong = verdict(url, mode);
      if (wrong) return `attribute, ${mode}: ${wrong}`;
    }
    const style = document.createElement('style');
    style.textContent = css;
    runPasses(style, mode);
    for (const url of loadsOfSheet(style.textContent ?? '')) {
      const wrong = verdict(url, mode);
      if (wrong) return `sheet, ${mode}: ${wrong}`;
    }
  }
  return '';
}

/** The fragments cut down, one at a time, to what still fails. */
function minimise(fragments: string[]): string[] {
  let current = fragments;
  for (let k = 0; k < current.length;) {
    const shorter = [...current.slice(0, k), ...current.slice(k + 1)];
    if (problem(shorter.join(''))) current = shorter;
    else k++;
  }
  return current;
}

describe('the CSS passes against lightningcss on generated CSS', () => {
  it(`finds no wrong load in ${CASES} cases from case ${FROM}`, () => {
    const failures: string[] = [];
    for (let n = FROM; n < FROM + CASES && failures.length < 5; n++) {
      const fragments = fragmentsOf(n);
      const wrong = problem(fragments.join(''));
      if (!wrong) continue;
      const small = minimise(fragments).join('');
      failures.push(`seed ${SEED}, case ${n}: ${problem(small) || wrong}\n  input:     ${JSON.stringify(fragments.join(''))}\n  minimised: ${JSON.stringify(small)}`);
    }
    expect(failures).toEqual([]);
  }, 120_000);
});
