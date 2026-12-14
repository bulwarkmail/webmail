/**
 * URLs in a mail's HTML as the browser reads them, for the checks that decide
 * whether a resource or a link may load. A check that reads a URL differently
 * from the browser lets through what the browser then fetches.
 */

import { trimEndOf } from './trim-end';

/**
 * An attribute's URL as the URL parser takes it: C0 controls and spaces
 * trimmed at both ends, tab, LF and CR removed anywhere. Nothing else goes:
 * a space or another control character inside the scheme (`h ttps:`,
 * `c id:`) leaves no scheme, and the browser reads the value as a path
 * relative to the document.
 */
export function browserUrlInput(value: string): string {
  // Index loops, not a `[\u0000- ]+$` pattern: that one rescans every run of
  // spaces inside the value and takes time quadratic in its length.
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) <= 0x20) start++;
  while (end > start && value.charCodeAt(end - 1) <= 0x20) end--;
  return value.slice(start, end).replace(/[\t\n\r]/g, '');
}

/** The URL the browser loads for `value` in a document based at `base`; null when it doesn't parse. */
export function resolveLikeBrowser(value: string, base: string): URL | null {
  try {
    return new URL(browserUrlInput(value), base);
  } catch {
    return null;
  }
}

/**
 * Whether `url` goes to the host of `appOrigin` over the web: http or https
 * (a browser upgrades an http picture on an https page to https), on any
 * port, since cookies are the host's whatever the port.
 */
export function isAppHostUrl(url: URL, appOrigin: string): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  try {
    return url.hostname === new URL(appOrigin).hostname;
  } catch {
    return false;
  }
}

/** One image candidate of a srcset: its URL and what follows it (`2x`, `300w`). */
export interface SrcsetCandidate {
  url: string;
  descriptor: string;
}

/**
 * A srcset's candidates by the HTML parsing rules: a URL is a run of
 * non-whitespace (a data: URL keeps its commas), its descriptors run to the
 * next comma outside parentheses. Splitting on every comma would cut a
 * data: URL in two and miss the candidate after it.
 */
export function parseSrcset(value: string): SrcsetCandidate[] {
  const candidates: SrcsetCandidate[] = [];
  const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
  let i = 0;
  while (i < value.length) {
    while (i < value.length && (isSpace(value[i]) || value[i] === ',')) i++;
    if (i >= value.length) break;
    const start = i;
    while (i < value.length && !isSpace(value[i])) i++;
    let url = value.slice(start, i);
    let descriptor = '';
    if (url.endsWith(',')) {
      url = trimEndOf(url, ',');
    } else {
      const from = i;
      let depth = 0;
      while (i < value.length) {
        const c = value[i];
        if (c === '(') depth++;
        else if (c === ')') depth = Math.max(0, depth - 1);
        else if (c === ',' && depth === 0) break;
        i++;
      }
      descriptor = value.slice(from, i).trim();
    }
    if (url) candidates.push({ url, descriptor });
  }
  return candidates;
}

/** A srcset written back from its candidates. */
export function formatSrcset(candidates: SrcsetCandidate[]): string {
  return candidates.map((c) => (c.descriptor ? `${c.url} ${c.descriptor}` : c.url)).join(', ');
}
