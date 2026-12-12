import { escapeHtml, sanitizeEmailHtml } from './email-sanitization';
import type { EmailTemplate, TemplateSender } from './template-types';
import { BUILT_IN_PLACEHOLDERS } from './template-types';
import { generateUUID } from './utils';
import { isValidEmail } from './validation';

// {{name}} or {{name:default}}. In a subject or a plain body the default is
// text and may hold "<" and ">" ({{contact:Jane <jane@x.com>}}). In an HTML
// body those are markup, so a default stops at a tag; a "<" typed in the
// editor is stored as &lt; there.
const TEXT_PLACEHOLDER_REGEX = /\{\{(\w+)(?::([^{}\n]*))?\}\}/g;
const HTML_PLACEHOLDER_REGEX = /\{\{(\w+)(?::([^{}<>\n]*))?\}\}/g;
const MAX_TEMPLATE_NAME_LENGTH = 200;

const placeholderRegex = (html?: boolean) => (html ? HTML_PLACEHOLDER_REGEX : TEXT_PLACEHOLDER_REGEX);

/** A shared template's sender, if it names a real address and a known mode. */
export function parseTemplateSender(value: unknown): TemplateSender | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (raw.mode !== 'mailbox' && raw.mode !== 'static') return undefined;
  if (typeof raw.email !== 'string') return undefined;
  const email = raw.email.trim();
  return isValidEmail(email) ? { mode: raw.mode, email } : undefined;
}

export function extractPlaceholders(text: string, options: { html?: boolean } = {}): string[] {
  const matches = new Set<string>();
  let match: RegExpExecArray | null;
  const regex = new RegExp(placeholderRegex(options.html).source, 'g');
  while ((match = regex.exec(text)) !== null) {
    matches.add(match[1]);
  }
  return Array.from(matches);
}

/**
 * Fill in {{placeholders}}. Values are text: escaped for an HTML template,
 * kept as typed for a plain one, so "Smith <j@x.com>" survives either way.
 */
export function substitutePlaceholders(
  text: string,
  values: Record<string, string>,
  options: { html?: boolean } = {},
): string {
  return text.replace(placeholderRegex(options.html), (full, name) => {
    if (values[name] === undefined) return full;
    return options.html ? escapeHtml(values[name]) : values[name];
  });
}

export function hasUnresolvedPlaceholders(text: string, options: { html?: boolean } = {}): boolean {
  return new RegExp(placeholderRegex(options.html).source).test(text);
}

export function validateTemplateName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'empty';
  if (trimmed.length > MAX_TEMPLATE_NAME_LENGTH) return 'too_long';
  return null;
}

export interface AutoFillContext {
  senderName?: string;
  locale?: string;
}

export function getAutoFilledPlaceholders(
  context: AutoFillContext
): Record<string, string> {
  const now = new Date();
  const locale = context.locale || 'en';

  const values: Record<string, string> = {
    date: now.toLocaleDateString(locale, { year: 'numeric', month: 'long', day: 'numeric' }),
    // The locale's all-numeric form (19.10.2026, 10/19/2026), and the parts
    // for any other order or separator (#1284).
    short_date: now.toLocaleDateString(locale, { year: 'numeric', month: '2-digit', day: '2-digit' }),
    day: String(now.getDate()).padStart(2, '0'),
    month: String(now.getMonth() + 1).padStart(2, '0'),
    year: String(now.getFullYear()),
    day_of_week: now.toLocaleDateString(locale, { weekday: 'long' }),
  };

  if (context.senderName) {
    values.sender_name = context.senderName;
  }

  return values;
}

export function getPlaceholdersFromTemplate(template: EmailTemplate): string[] {
  return Array.from(new Set([
    ...extractPlaceholders(template.subject),
    ...extractPlaceholders(template.body, { html: !!template.isHTML }),
  ]));
}

export function getPlaceholderDefaults(template: EmailTemplate): Map<string, string> {
  const defaults = new Map<string, string>();
  const collect = (text: string, html: boolean) => {
    for (const [, name, value] of text.matchAll(placeholderRegex(html))) {
      if (value === undefined || defaults.has(name)) continue;
      defaults.set(name, html ? new DOMParser().parseFromString(value, 'text/html').body.textContent ?? '' : value);
    }
  };
  collect(template.subject, false);
  collect(template.body, !!template.isHTML);
  return defaults;
}

export function isBuiltInPlaceholder(name: string): boolean {
  return (BUILT_IN_PLACEHOLDERS as readonly string[]).includes(name);
}

export function filterTemplates(templates: EmailTemplate[], query: string): EmailTemplate[] {
  const lower = query.toLowerCase();
  return templates.filter(
    (t) =>
      t.name.toLowerCase().includes(lower) ||
      t.subject.toLowerCase().includes(lower) ||
      t.category.toLowerCase().includes(lower)
  );
}

const SIGNATURE_START_SELECTOR = '[data-signature-block="separator"], [data-signature-block="start"]';
const SIGNATURE_END_SELECTOR = '[data-signature-block="end"]';

// Compose bodies carry the embedded signature bracketed by
// data-signature-block markers (see email-composer's
// buildEmbeddedSignatureHtml). Applying a template must replace only the
// message content, so splice the template above the signature range instead
// of overwriting the whole body.
export function spliceTemplateAboveSignature(prevHtml: string, templateHtml: string): string {
  const doc = new DOMParser().parseFromString(prevHtml, 'text/html');
  const startEl = doc.querySelector(SIGNATURE_START_SELECTOR);
  if (!startEl) return templateHtml;
  const endEl = doc.querySelector(SIGNATURE_END_SELECTOR);
  const host = doc.createElement('div');
  let cursor: Node | null = startEl;
  while (cursor) {
    host.appendChild(cursor.cloneNode(true));
    if (cursor === endEl) break;
    cursor = cursor.nextSibling;
  }
  return templateHtml + host.innerHTML;
}

/**
 * Whether a compose body holds anything the user wrote above the embedded
 * signature. A fresh compose body is just an empty paragraph plus the
 * signature range, so this stays false until the user types something -
 * the composer then inserts the template at the caret rather than splicing
 * it over the draft (#540).
 */
export function composeBodyHasUserContent(prevHtml: string): boolean {
  if (!prevHtml.trim()) return false;

  const doc = new DOMParser().parseFromString(prevHtml, 'text/html');
  const startEl = doc.querySelector(SIGNATURE_START_SELECTOR);
  if (startEl) {
    // Drop the signature range [start … end] inclusive, mirroring the
    // traversal spliceTemplateAboveSignature uses to keep it.
    const endEl = doc.querySelector(SIGNATURE_END_SELECTOR);
    let cursor: Node | null = startEl;
    while (cursor) {
      const next: Node | null = cursor.nextSibling;
      const isEnd = cursor === endEl;
      cursor.parentNode?.removeChild(cursor);
      if (isEnd) break;
      cursor = next;
    }
  }

  if (doc.body.textContent?.trim()) return true;
  // Text-free content still counts as a draft worth keeping.
  return doc.body.querySelector('img, table, hr, [data-quoted-html]') !== null;
}

const DATA_IMAGE = /^data:(image\/(?:png|jpe?g|gif|webp|bmp|avif));base64,([a-z0-9+/=\s]+)$/i;

function dataImageFile(src: string, name: string): File | null {
  const match = DATA_IMAGE.exec(src);
  if (!match) return null;
  try {
    const binary = atob(match[2].replace(/\s+/g, ''));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const type = match[1].toLowerCase();
    return new File([bytes], `${name}.${type.slice('image/'.length).replace('jpeg', 'jpg')}`, { type });
  } catch {
    return null;
  }
}

/**
 * A template's images arrive as data: URIs (an imported templates file, or a
 * template saved from a message with a pasted image). Sent as they are, Gmail
 * and Outlook don't show them, so hand each one to `upload` - the composer's
 * pasted-image upload - and tag it with the returned cid; the send path then
 * turns it into a cid: part (#1490). An image whose upload fails is left as is.
 */
export async function embedTemplateImages(
  html: string,
  upload: (file: File) => Promise<{ cid: string } | null>,
): Promise<string> {
  if (!/<img\b[^>]*\bsrc\s*=\s*["']?\s*data:image\//i.test(html)) return html;
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const images = Array.from(doc.querySelectorAll('img[src]'))
    .map((img) => ({ img, src: img.getAttribute('src')!.trim() }))
    .filter(({ src }) => DATA_IMAGE.test(src));
  if (images.length === 0) return html;
  // The same image shown twice goes out as one part.
  const sources = Array.from(new Set(images.map(({ src }) => src)));
  const cids = new Map(await Promise.all(sources.map(async (src, i) => {
    const file = dataImageFile(src, `image-${i + 1}`);
    return [src, file ? (await upload(file))?.cid : undefined] as const;
  })));
  let changed = false;
  for (const { img, src } of images) {
    const cid = cids.get(src);
    if (!cid) continue;
    img.setAttribute('data-cid', cid);
    changed = true;
  }
  return changed ? doc.body.innerHTML : html;
}

// Names, subjects, categories and plain bodies are text, shown as text and
// escaped wherever they go into HTML. Running them through an HTML sanitizer
// cut "<sales@example.com>" out and turned "&" into "&amp;".
function sanitizeText(value: unknown): string {
  return String(value || '');
}

/**
 * An HTML template body from outside the app (a templates file, a synced
 * settings blob written by another client) as the store may hold it. Bodies
 * the plugin API creates are sanitised at creation; these were kept raw and
 * reached the composer's placeholder preview as markup in the app document.
 */
function sanitizeTemplateHtml(value: unknown): string {
  return sanitizeEmailHtml(String(value || ''));
}

interface ExportData {
  version: 1;
  type: 'webmail-templates';
  exportedAt: string;
  templates: EmailTemplate[];
}

export function exportTemplates(templates: EmailTemplate[]): string {
  const data: ExportData = {
    version: 1,
    type: 'webmail-templates',
    exportedAt: new Date().toISOString(),
    templates,
  };
  return JSON.stringify(data, null, 2);
}

export interface ImportResult {
  templates: EmailTemplate[];
  errors: string[];
}

// --- Cross-device sync (settings blob) helpers -----------------------------
// Templates ride along in the per-account settings sync blob (see
// settings-store exportSettings/importSettings, #825). Unlike the file import
// below, synced templates keep their ids so the same template converges to a
// single entry across devices instead of duplicating on every server load.

// The merge itself lives in template-merge so the settings API route can use
// it without pulling DOMPurify into the server bundle.
export {
  mergeSyncedTemplates,
  TEMPLATE_TOMBSTONE_TTL_MS,
  type SyncedTemplateState,
} from './template-merge';

/** `createdAt` / `updatedAt` of a synced template that has none. */
const UNKNOWN_TIME = new Date(0).toISOString();

/**
 * Structurally validates a `templates` value from a synced settings blob or
 * settings-file import. Returns null when the value is not an array (a blob
 * from a build that predates template sync), so callers can leave the local
 * store untouched; malformed entries are dropped, ids are preserved.
 */
export function parseSyncedTemplates(value: unknown): EmailTemplate[] | null {
  if (!Array.isArray(value)) return null;

  const templates: EmailTemplate[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const t = item as Record<string, unknown>;
    if (typeof t.id !== 'string' || !t.id || seen.has(t.id)) continue;
    if (typeof t.name !== 'string' || !t.name.trim()) continue;
    seen.add(t.id);

    const recipients = t.defaultRecipients as Record<string, unknown> | undefined;
    // A fixed time, not now: a copy without a date must never win a merge
    // by `updatedAt` against one that has a date.
    const now = UNKNOWN_TIME;

    templates.push({
      id: t.id,
      name: sanitizeText(t.name),
      subject: sanitizeText(t.subject),
      body: t.isHTML ? sanitizeTemplateHtml(t.body) : sanitizeText(t.body),
      isHTML: Boolean(t.isHTML),
      category: sanitizeText(t.category),
      defaultRecipients: recipients && typeof recipients === 'object'
        ? {
            to: Array.isArray(recipients.to) ? (recipients.to as string[]).map(String) : undefined,
            cc: Array.isArray(recipients.cc) ? (recipients.cc as string[]).map(String) : undefined,
            bcc: Array.isArray(recipients.bcc) ? (recipients.bcc as string[]).map(String) : undefined,
          }
        : undefined,
      identityId: typeof t.identityId === 'string' ? t.identityId : undefined,
      sender: parseTemplateSender(t.sender),
      isFavorite: Boolean(t.isFavorite),
      createdAt: typeof t.createdAt === 'string' ? t.createdAt : now,
      updatedAt: typeof t.updatedAt === 'string' ? t.updatedAt : now,
    });
  }
  return templates;
}

/** Structurally validates a `deletedTemplateIds` map from a synced blob. */
export function parseTemplateTombstones(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [id, deletedAt] of Object.entries(value as Record<string, unknown>)) {
    if (typeof deletedAt === 'string' && !Number.isNaN(Date.parse(deletedAt))) {
      out[id] = deletedAt;
    }
  }
  return out;
}

export function importTemplates(json: string): ImportResult {
  const errors: string[] = [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { templates: [], errors: ['invalid_json'] };
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return { templates: [], errors: ['invalid_format'] };
  }

  const data = parsed as Record<string, unknown>;

  if (data.type !== 'webmail-templates') {
    return { templates: [], errors: ['invalid_type'] };
  }

  if (data.version !== 1) {
    return { templates: [], errors: ['unsupported_version'] };
  }

  if (!Array.isArray(data.templates)) {
    return { templates: [], errors: ['invalid_templates'] };
  }

  const templates: EmailTemplate[] = [];
  for (const item of data.templates) {
    if (typeof item !== 'object' || item === null) {
      errors.push('invalid_template_entry');
      continue;
    }

    const t = item as Record<string, unknown>;
    if (typeof t.name !== 'string' || !t.name.trim()) {
      errors.push('missing_template_name');
      continue;
    }

    const recipients = t.defaultRecipients as Record<string, unknown> | undefined;

    templates.push({
      id: generateUUID(),
      name: sanitizeText(t.name),
      subject: sanitizeText(t.subject),
      body: t.isHTML ? sanitizeTemplateHtml(t.body) : sanitizeText(t.body),
      isHTML: Boolean(t.isHTML),
      category: sanitizeText(t.category),
      defaultRecipients: recipients && typeof recipients === 'object'
        ? {
            to: Array.isArray(recipients.to) ? (recipients.to as string[]).map(String) : undefined,
            cc: Array.isArray(recipients.cc) ? (recipients.cc as string[]).map(String) : undefined,
            bcc: Array.isArray(recipients.bcc) ? (recipients.bcc as string[]).map(String) : undefined,
          }
        : undefined,
      identityId: typeof t.identityId === 'string' ? t.identityId : undefined,
      sender: parseTemplateSender(t.sender),
      isFavorite: Boolean(t.isFavorite),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }

  return { templates, errors };
}
