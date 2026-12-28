// Files a message links to instead of carrying them: a plugin put them on a
// file service (Nextcloud) and hands the composer their links, with the
// service's name, colour and logo. The composer draws them as one block at
// the end of the message, so a plugin never writes markup into the mail. No
// editor code here: linked-files-node.ts has the block in the rich editor.

import { escapeHtml } from '@/lib/html-escape';
import { parseHtmlSafely } from '@/lib/email-text';
import { formatFileSize } from '@/lib/file-size';
import { generateUUID } from '@/lib/uuid';

export interface FileLink {
  name: string;
  /** What the Download button opens. */
  url: string;
  /** In bytes. */
  size?: number;
  /** How long the link works, in the sender's language. Said once under the files when it is the same for all. */
  until?: string;
  /** A line of its own under the name, such as the password. */
  note?: string;
  /** The file type's picture: a small PNG as a data: URL. */
  icon?: string;
}

/** The file service the links lead to, as it looks itself. */
export interface FileService {
  name: string;
  /** The bar with the logo, and what is readable on it. */
  color: string;
  textColor: string;
  /** Buttons and links; the same as `color` unless that is too light for them. */
  accent: string;
  /** Made for `color`: a PNG as a data: URL, drawn 24px high. */
  logo?: { src: string; width: number };
}

export interface FileBlock {
  links: FileLink[];
  service?: FileService;
}

/** The app's words in the block, in the sender's language. */
export interface FileBlockWords {
  download: string;
  /** "4 files, 3.1 GB", or "4 files" without a size (a folder has none). */
  summary: (count: number, size: string) => string;
  rtl?: boolean;
}

/** Marks the block, so a re-opened draft gets it back as one. */
export const FILE_LINKS_MARKER = 'data-file-links';
export const FILE_LINK_MARKER = 'data-file-link';
const LOGO_MARKER = 'data-file-links-logo';

const MAX_LINKS = 100;
const MAX_NAME = 255;
const MAX_LINE = 500;
const MAX_URL = 4096;
/** Of a picture's data: URL. The body carries it, and every draft save. */
const MAX_PICTURE = 64 * 1024;
const LOGO_HEIGHT = 24;
const MAX_LOGO_WIDTH = 160;
/** A logo wider than this has the name in it; next to a narrower one the name stands as text. */
const WORDMARK_FROM = 2.5 * LOGO_HEIGHT;
const ICON_SIZE = 24;
/** From this many files on, each is one line with a link instead of a button. */
const COMPACT_FROM = 6;

// ─── Reading what a plugin or a stored draft says ─────────────

function oneLine(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  // A no-break space stays: it holds a date together on a phone.
  // eslint-disable-next-line no-control-regex -- removing control characters is the point
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/[^\S\u00a0]+/g, ' ').trim().slice(0, max);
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

const picture = (value: unknown): string =>
  (typeof value === 'string' && value.length <= MAX_PICTURE && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(value) ? value : '');

const color = (value: unknown): string => (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : '');

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields => (typeof value === 'object' && value !== null ? value as Fields : {});

function cleanLink(value: unknown): FileLink {
  const from = fields(value);
  const size = Number(from.size);
  const until = oneLine(from.until, MAX_LINE);
  const note = oneLine(from.note, MAX_LINE);
  const icon = picture(from.icon);
  return {
    name: oneLine(from.name, MAX_NAME),
    url: webAddress(from.url),
    ...(Number.isFinite(size) && size > 0 ? { size } : {}),
    ...(until ? { until } : {}),
    ...(note ? { note } : {}),
    ...(icon ? { icon } : {}),
  };
}

function cleanService(value: unknown): FileService | undefined {
  const from = fields(value);
  const name = oneLine(from.name, 80);
  const main = color(from.color);
  if (!name || !main) return undefined;
  const logo = fields(from.logo);
  const src = picture(logo.src);
  const width = Math.min(MAX_LOGO_WIDTH, Math.round(Number(logo.width)));
  return {
    name,
    color: main,
    textColor: color(from.textColor) || '#ffffff',
    accent: color(from.accent) || main,
    ...(src && width > 0 ? { logo: { src, width } } : {}),
  };
}

/** What a plugin hands in, checked and cleaned. Throws on what can't be a link to a file. */
export function readFileBlock(links: unknown, service: unknown, where: string): FileBlock {
  if (!Array.isArray(links) || links.length === 0 || links.length > MAX_LINKS) {
    throw new Error(`${where}: links must be a list of 1 to ${MAX_LINKS} links`);
  }
  const block: FileBlock = { links: links.map(cleanLink) };
  if (block.links.some((link) => !link.name)) throw new Error(`${where}: each link needs a name`);
  if (block.links.some((link) => !link.url)) throw new Error(`${where}: each link needs an http(s) address`);
  if (service === undefined) return block;
  const cleaned = cleanService(service);
  if (!cleaned) throw new Error(`${where}: service needs a name and a color (#rrggbb)`);
  return { ...block, service: cleaned };
}

/** The block's data, read back from its element (a re-opened draft, a paste). */
export function parseFileBlock(element: Element): FileBlock {
  const stored = (from: Element, name: string): Fields => {
    try {
      return fields(JSON.parse(from.getAttribute(name) || '{}'));
    } catch {
      return {};
    }
  };
  const src = (from: Element, selector: string) => from.querySelector(selector)?.getAttribute('src');
  const links = Array.from(element.querySelectorAll(`[${FILE_LINK_MARKER}]`)).slice(0, MAX_LINKS)
    .map((file) => cleanLink({ ...stored(file, FILE_LINK_MARKER), url: file.querySelector('a[href]')?.getAttribute('href'), icon: src(file, 'img') }))
    .filter((link) => link.name && link.url);
  const saved = stored(element, FILE_LINKS_MARKER);
  const service = cleanService({ ...saved, logo: { src: src(element, `img[${LOGO_MARKER}]`), width: saved.logoWidth } });
  return service ? { links, service } : { links };
}

/** Links of the same service share a block. */
export const sameService = (a: FileBlock, b: FileBlock) => (a.service?.name ?? '') === (b.service?.name ?? '');

/** `added` after what is there, each address once. */
export function mergeFileBlocks(present: FileBlock, added: FileBlock): FileBlock {
  const known = new Set(present.links.map((link) => link.url));
  return { ...present, links: [...present.links, ...added.links.filter((link) => !known.has(link.url) && known.add(link.url))] };
}

// ─── Drawing it ───────────────────────────────────────────────

/** The colours that differ between the mail and the composer, which follows the app's theme. */
export interface FileBlockLook {
  /** A border's style and colour. */
  line: string;
  muted: string;
  /** A quiet button's background and text, from the service's accent. */
  button: (accent: string) => { background: string; text: string };
  /** The composer: a button per file that takes it out, with this label. */
  remove?: (name: string) => string;
}

const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const luminance = (hex: string) => channels(hex)
  .map((c) => c / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  .reduce((sum, c, at) => sum + c * [0.2126, 0.7152, 0.0722][at], 0);
const contrastWithWhite = (hex: string) => 1.05 / (luminance(hex) + 0.05);
/** White on it unless that is hard to read. */
const textOn = (hex: string) => (contrastWithWhite(hex) >= 4.5 ? '#ffffff' : '#000000');
/** The colour as a link on a light mail. */
const asLink = (hex: string) => (contrastWithWhite(hex) >= 4.5 ? hex : mix(hex, 0, 0.4));
const mix = (hex: string, into: number, share: number) =>
  `#${channels(hex).map((c) => Math.round(c * share + into * (1 - share)).toString(16).padStart(2, '0')).join('')}`;

/** Nothing sets the page's background or its text colour, so the block sits in the mail in any client's light or dark mode. */
const IN_MAIL: FileBlockLook = {
  // The second declaration sits on dark mails as well; Outlook reads the first.
  line: '#dbdbdb',
  muted: '#767676',
  // As Nextcloud mixes its light buttons from the primary colour.
  button: (accent) => ({ background: mix(accent, 255, 0.1), text: mix(accent, 0, 0.4) }),
};

/** One part per picture, however many files show it: the same picture always has the same cid. */
const cids = new Map<string, string>();
function cidFor(src: string): string {
  let cid = cids.get(src);
  if (!cid) cids.set(src, cid = `${generateUUID()}@webmail`);
  return cid;
}

const image = (src: string, width: number, height: number, alt: string, extra = '') =>
  `<img${extra} src="${src}" data-cid="${cidFor(src)}" width="${width}" height="${height}" alt="${escapeHtml(alt)}" style="display:block;border:0;width:${width}px;height:${height}px;">`;

/** What all files say alike, when there is more than one. */
function shared(links: readonly FileLink[], key: 'until' | 'note'): string {
  const first = links[0]?.[key];
  return links.length > 1 && first && links.every((link) => link[key] === first) ? first : '';
}

const capitalized = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** In one piece, and isolated in right-to-left text, which would turn "2.4 GB" around. */
function sizeText(bytes: number, words: FileBlockWords): string {
  const size = formatFileSize(bytes).replace(' ', '\u00a0');
  return words.rtl ? `\u2068${size}\u2069` : size;
}

function summaryOf(links: readonly FileLink[], words: FileBlockWords): string {
  const total = links.reduce((sum, link) => sum + (link.size ?? NaN), 0);
  return words.summary(links.length, total ? sizeText(total, words) : '');
}

/** Outlook takes the direction from each table, not from around it. */
const tableTag = (words: FileBlockWords) => `role="presentation" cellpadding="0" cellspacing="0" border="0"${words.rtl ? ' dir="rtl"' : ''}`;

/** The name with its extension in grey, as in Nextcloud. A long one may break after its dashes, where Gmail drops the styles that say so. */
function nameHtml(name: string, muted: string): string {
  const [, stem, extension] = /^(.+?)(\.[^.\s]{1,10})$/.exec(name) ?? [null, name, ''];
  return `<bdi>${escapeHtml(stem).replace(/([_-])(?=\w)/g, '$1<wbr>')}${extension ? `<span style="color:${muted};">${escapeHtml(extension)}</span>` : ''}</bdi>`;
}

function downloadHtml(link: FileLink, words: FileBlockWords, style: string): string {
  return `<a href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(`${words.download} ${link.name}`)}" style="${style}font-size:14px;font-weight:600;text-decoration:none;white-space:nowrap;">${escapeHtml(words.download)}</a>`;
}

/** The colour on the cell and the padding on the link: Outlook, which ignores the latter, reads mso-padding-alt. */
function buttonHtml(link: FileLink, words: FileBlockWords, { background, text }: { background: string; text: string }): string {
  return `<table ${tableTag(words)} style="border-collapse:separate;"><tbody><tr><td bgcolor="${background}" style="background-color:${background};border-radius:8px;mso-padding-alt:8px 12px;">`
    + `${downloadHtml(link, words, `display:inline-block;padding:8px 12px;border-radius:8px;color:${text};line-height:18px;`)}</td></tr></tbody></table>`;
}

/**
 * The block as it goes out and into the draft, or with `look` as the
 * composer shows it: the service's bar with its logo, a row per file, and
 * under several files one line with what they have in common.
 */
export function fileBlockHtml({ links, service }: FileBlock, words: FileBlockWords, look: FileBlockLook = IN_MAIL): string {
  if (links.length === 0) return '';
  const accent = service?.accent ?? '#185aea';
  const compact = links.length >= COMPACT_FROM;
  const button = links.length > 1 ? look.button(accent)
    : { background: accent, text: service && accent === service.color ? service.textColor : textOn(accent) };
  const sharedUntil = shared(links, 'until');
  const sharedNote = shared(links, 'note');
  const line = (side: string) => `border${side}:1px solid ${look.line};${look === IN_MAIL ? `border${side}-color:rgba(128,128,128,0.32);` : ''}`;
  const table = tableTag(words);
  const end = words.rtl ? 'left' : 'right';
  const small = 'font-size:13px;line-height:18px;';
  const muted = `${small}color:${look.muted};`;

  const rows = links.map((link, index) => {
    const size = link.size ? sizeText(link.size, words) : '';
    const facts = [compact ? '' : size, sharedUntil ? '' : link.until ?? ''].filter(Boolean).join(', ');
    // In a long list the link is as high as its row, to be easy to tap.
    const cell = `vertical-align:middle;padding:${compact ? 8 : 10}px 0;`;
    const action = compact ? 'vertical-align:middle;' : cell;
    const columns = 2 + (compact && size ? 1 : 0) + (look.remove ? 1 : 0);
    const { url: _url, icon: _icon, ...data } = link;
    void _url;
    void _icon;
    const removal = look.remove && escapeHtml(look.remove(link.name));
    return `<tr><td style="padding:0 12px;${index > 0 ? line('-top') : ''}"><table ${FILE_LINK_MARKER}="${escapeHtml(JSON.stringify(data))}" ${table} width="100%" style="width:100%;border-collapse:collapse;"><tbody><tr>`
      + (link.icon ? `<td width="${ICON_SIZE + 12}" style="${cell}width:${ICON_SIZE + 12}px;">${image(link.icon, ICON_SIZE, ICON_SIZE, '')}</td>` : '')
      + `<td style="${cell}padding-${end}:12px;word-wrap:break-word;word-break:break-word;overflow-wrap:anywhere;"><div style="font-size:14px;line-height:20px;">${nameHtml(link.name, look.muted)}</div>`
      + (facts ? `<div style="${muted}">${escapeHtml(facts)}</div>` : '')
      + '</td>'
      + (compact && size ? `<td nowrap="nowrap" style="${cell}padding-${end}:16px;${muted}width:1%;white-space:nowrap;">${escapeHtml(size)}</td>` : '')
      + `<td nowrap="nowrap" style="${action}width:1%;white-space:nowrap;">${compact ? downloadHtml(link, words, `display:inline-block;padding:8px 0;color:${asLink(accent)};line-height:20px;`) : buttonHtml(link, words, button)}</td>`
      + (removal ? `<td style="${cell}width:1%;"><button type="button" data-remove="${index}" title="${removal}" aria-label="${removal}"></button></td>` : '')
      + '</tr>'
      // Over the whole width, so a password to copy stays on one line on a phone.
      + (link.note && !sharedNote ? `<tr>${link.icon ? '<td></td>' : ''}<td colspan="${columns}" style="padding:0 0 10px;${small}overflow-wrap:anywhere;">${escapeHtml(link.note)}</td></tr>` : '')
      + '</tbody></table></td></tr>';
  });

  const logo = service?.logo;
  const wordmark = !!logo && logo.width > WORDMARK_FROM;
  // Also on the logo's cell: a blocked picture shows its alt text.
  const title = `color:${service?.textColor};font-size:14px;line-height:${LOGO_HEIGHT}px;font-weight:600;`;
  const bar = service
    ? `<table ${table} width="100%" style="width:100%;border-collapse:separate;"><tbody><tr><td bgcolor="${service.color}" style="background-color:${service.color};border-radius:12px 12px 0 0;padding:8px 13px;"><table ${table}><tbody><tr>`
      + (logo ? `<td style="${title}${wordmark ? '' : `padding-${end}:10px;`}">${image(logo.src, logo.width, LOGO_HEIGHT, wordmark ? service.name : '', ` ${LOGO_MARKER}=""`)}</td>` : '')
      + (wordmark ? '' : `<td style="${title}">${escapeHtml(service.name)}</td>`)
      + '</tr></tbody></table></td></tr></tbody></table>'
    : '';
  const footer = links.length > 1
    ? `<tr><td style="padding:10px 12px;${line('-top')}${muted}">${escapeHtml([summaryOf(links, words), sharedUntil].filter(Boolean).join(', '))}</td></tr>`
      + (sharedNote ? `<tr><td style="padding:0 12px 10px;${small}">${escapeHtml(sharedNote)}</td></tr>` : '')
    : '';
  const frame = `${line('-left')}${line('-right')}${line('-bottom')}${service ? 'border-radius:0 0 12px 12px;' : `${line('-top')}border-radius:12px;`}`;
  const saved = service && { name: service.name, color: service.color, textColor: service.textColor, accent: service.accent, ...(logo ? { logoWidth: logo.width } : {}) };
  return `<div ${FILE_LINKS_MARKER}="${escapeHtml(JSON.stringify(saved ?? {}))}"${words.rtl ? ' dir="rtl"' : ''} style="margin:24px 0 0;max-width:600px;">${bar}`
    + `<table ${table} width="100%" style="width:100%;${frame}border-collapse:separate;border-spacing:0;"><tbody>${rows.join('')}${footer}</tbody></table></div>`;
}

/** The files as lines of a plain-text message. */
export function fileBlockText({ links }: FileBlock): string {
  const until = shared(links, 'until');
  const note = shared(links, 'note');
  const files = links.map((link) => {
    const facts = [link.size ? formatFileSize(link.size) : '', until ? '' : link.until ?? '', note ? '' : link.note ?? ''].filter(Boolean).join(', ');
    return `${link.name}${facts ? ` (${facts})` : ''}\n${link.url}`;
  });
  const closing = [until && capitalized(until), note].filter(Boolean).join('\n');
  return [...files, ...(closing ? [closing] : [])].join('\n\n').replace(/\u00a0/g, ' ');
}

// ─── In a body ────────────────────────────────────────────────

const isBlock = (node: Element) => node.hasAttribute(FILE_LINKS_MARKER);

/** Whether the message itself links to files; a block in the mail it quotes doesn't count. */
export function hasFileLinks(html: string): boolean {
  return html.includes(FILE_LINKS_MARKER) && Array.from(parseHtmlSafely(html).body.children).some(isBlock);
}

/** The body with its own blocks as the lines a plain-text reader gets. */
export function fileLinksAsText(html: string): string {
  if (!hasFileLinks(html)) return html;
  const { body } = parseHtmlSafely(html);
  for (const element of Array.from(body.children).filter(isBlock)) {
    const lines = fileBlockText(parseFileBlock(element)).split('\n\n');
    element.innerHTML = lines.map((line) => `<p>${escapeHtml(line).replace(/\n/g, '<br>')}</p>`).join('');
  }
  return body.innerHTML;
}

/**
 * The links put into a body that isn't in the editor yet: into the block it
 * has, else above the quote (`quoteStart`, a selector), else at the end.
 */
export function addFileBlockToHtml(html: string, added: FileBlock, words: FileBlockWords, quoteStart: string): string {
  const { body } = parseHtmlSafely(html);
  const children = Array.from(body.children);
  const element = children.find((node) => isBlock(node) && sameService(parseFileBlock(node), added));
  if (element) element.outerHTML = fileBlockHtml(mergeFileBlocks(parseFileBlock(element), added), words);
  else {
    const quote = children.find((node) => node.matches(quoteStart));
    if (quote) quote.insertAdjacentHTML('beforebegin', fileBlockHtml(added, words));
    else body.insertAdjacentHTML('beforeend', fileBlockHtml(added, words));
  }
  return body.innerHTML;
}
