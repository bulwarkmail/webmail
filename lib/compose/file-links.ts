// Files a message links to instead of carrying them: a plugin put them on a
// file service (Nextcloud) and hands the composer their links. The composer
// draws them as one block at the end of the message, a row per file with a
// Download button, so every plugin's links look the same and a plugin never
// writes markup into the mail. No editor code here: linked-files-node.ts has
// the block in the rich editor.

import { escapeHtml } from '@/lib/html-escape';
import { parseHtmlSafely } from '@/lib/email-text';

export interface FileLink {
  name: string;
  /** What the Download button opens. */
  url: string;
  /** One line under the name, in the sender's language: size, expiry, password. */
  details?: string;
}

/** Marks the block, so a re-opened draft gets it back as one. */
export const FILE_LINKS_MARKER = 'data-file-links';
const FILE_MARKER = 'data-file-link';

const MAX_LINKS = 100;
const MAX_NAME = 255;
const MAX_DETAILS = 500;
const MAX_URL = 4096;

function oneLine(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex -- removing control characters is the point
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function webAddress(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_URL) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
  } catch {
    return '';
  }
}

/** Links a plugin hands in, checked and cleaned. Throws on what can't be a link to a file. */
export function readFileLinks(value: unknown, where: string): FileLink[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_LINKS) {
    throw new Error(`${where} must be a list of 1 to ${MAX_LINKS} links`);
  }
  return value.map((entry: unknown) => {
    const { name, url, details } = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
    const link = { name: oneLine(name, MAX_NAME), url: webAddress(url), details: oneLine(details, MAX_DETAILS) };
    if (!link.name) throw new Error(`${where}: each link needs a name`);
    if (!link.url) throw new Error(`${where}: each link needs an http(s) address`);
    return link.details ? link : { name: link.name, url: link.url };
  });
}

/** `added` after what is there, each address once. */
export function mergeFileLinks(present: readonly FileLink[], added: readonly FileLink[]): FileLink[] {
  const known = new Set(present.map((link) => link.url));
  return [...present, ...added.filter((link) => !known.has(link.url) && known.add(link.url))];
}

// Mail clients drop stylesheets, so every style is inline, and tables hold
// the columns (Outlook). The name keeps the message's own colour, which a
// client's dark mode takes along. A table per file, so the plain-text part
// has a blank line between them.
const CELL = 'padding:12px 0;border-top:1px solid #d4d4d8;vertical-align:middle;';
const BUTTON = 'display:inline-block;padding:8px 16px;border-radius:6px;background-color:#185aea;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;';

function fileHtml(link: FileLink, label: string): string {
  const details = link.details ? `<div style="font-size:13px;color:#6b7280;">${escapeHtml(link.details)}</div>` : '';
  return `<table ${FILE_MARKER}="" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;"><tbody><tr>`
    + `<td style="${CELL}word-break:break-word;"><div style="font-weight:600;">${escapeHtml(link.name)}</div>${details}</td>`
    + `<td width="16" style="${CELL}width:16px;"></td>`
    + `<td style="${CELL}width:1%;white-space:nowrap;"><a href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(`${label} ${link.name}`)}" style="${BUTTON}">${escapeHtml(label)}</a></td>`
    + '</tr></tbody></table>';
}

/** The block as it goes out and into the draft. `label` is the button's text. */
export function fileLinksHtml(links: readonly FileLink[], label: string): string {
  if (links.length === 0) return '';
  return `<div ${FILE_LINKS_MARKER}="" style="margin:24px 0 0;max-width:560px;">${links.map((link) => fileHtml(link, label)).join('')}</div>`;
}

/** The block's files and button text, read back from its element (a re-opened draft, a paste). */
export function parseFileLinks(block: Element): { links: FileLink[]; label: string } {
  let label = '';
  const links = Array.from(block.querySelectorAll(`[${FILE_MARKER}]`)).flatMap((file): FileLink[] => {
    const anchor = file.querySelector('a[href]');
    const [name, details] = Array.from(file.querySelectorAll('td:first-child > div'));
    const link = {
      name: oneLine(name?.textContent, MAX_NAME),
      url: webAddress(anchor?.getAttribute('href')),
      details: oneLine(details?.textContent, MAX_DETAILS),
    };
    if (!link.name || !link.url) return [];
    label ||= oneLine(anchor?.textContent, 60);
    return [link.details ? link : { name: link.name, url: link.url }];
  });
  return { links: links.slice(0, MAX_LINKS), label };
}

/** The files as lines of a plain-text message. */
export function fileLinksText(links: readonly FileLink[]): string {
  return links.map((link) => `${link.name}${link.details ? ` (${link.details})` : ''}\n${link.url}`).join('\n\n');
}

const isBlock = (node: Element) => node.hasAttribute(FILE_LINKS_MARKER);

/** Whether the message itself links to files; a block in the mail it quotes doesn't count. */
export function hasFileLinks(html: string): boolean {
  return html.includes(FILE_LINKS_MARKER) && Array.from(parseHtmlSafely(html).body.children).some(isBlock);
}

/**
 * The links put into a body that isn't in the editor yet: into the block it
 * has, else above the quote (`quoteStart`, a selector), else at the end.
 */
export function addFileLinksToHtml(html: string, added: readonly FileLink[], label: string, quoteStart: string): string {
  const { body } = parseHtmlSafely(html);
  const children = Array.from(body.children);
  const block = children.find(isBlock);
  const present = block ? parseFileLinks(block) : { links: [], label: '' };
  const next = fileLinksHtml(mergeFileLinks(present.links, added), present.label || label);
  if (block) block.outerHTML = next;
  else {
    const quote = children.find((node) => node.matches(quoteStart));
    if (quote) quote.insertAdjacentHTML('beforebegin', next);
    else body.insertAdjacentHTML('beforeend', next);
  }
  return body.innerHTML;
}
