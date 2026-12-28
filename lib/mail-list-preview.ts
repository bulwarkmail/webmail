import { htmlToPlainText } from '@/lib/html-to-text';
import { cleanPreview, stripInvisibleLeading } from '@/lib/preview-text';
import { setBounded } from '@/lib/bounded-map';

const HTML_PREVIEW_PREFIX = /^(?:<!doctype\s+html\b|<!--|<(?:html|head|body|style|script|meta|title|table|tbody|thead|tfoot|tr|td|th|div|p|span|br|a|img|section|article|h[1-6]|ul|ol|li)(?=[\s/>]))/i;

// Rows and the list's size guess ask for the same previews on every render.
const PREVIEW_CACHE_SIZE = 500;
const htmlPreviews = new Map<string, string>();

/**
 * A message preview for a list row or a folded message. Some senders put
 * HTML into the text part, and the server's preview then starts with markup:
 * that is shown as its text (without the title, link targets or styles).
 */
export function cleanMailListPreview(value: string | null | undefined): string {
  const leading = stripInvisibleLeading(value ?? '');
  if (!HTML_PREVIEW_PREFIX.test(leading) || typeof DOMParser === 'undefined') {
    return cleanPreview(value);
  }
  const cached = htmlPreviews.get(leading);
  if (cached !== undefined) return cached;

  // DOMParser builds an inert document: no script runs, no image loads. The
  // title lands in its head, which htmlToPlainText leaves out.
  const text = cleanPreview(htmlToPlainText(leading, { includeLinkTargets: false }).replace(/\s+/g, ' '));
  setBounded(htmlPreviews, leading, text, PREVIEW_CACHE_SIZE);
  return text;
}
