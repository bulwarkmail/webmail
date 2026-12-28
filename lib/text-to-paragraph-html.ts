import { escapeHtml } from '@/lib/html-escape';

/** Plain text as paragraphs, everything escaped: a blank line starts a new one, a single newline is a line break. */
export function plainTextToComposerBody(text: string): string {
  if (!text) return '';
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

/**
 * The same without blank lines around the text. Used where a text-only
 * out-of-office reply or signature opens in the editor.
 */
export function textToParagraphHtml(text: string): string {
  return plainTextToComposerBody(text.trim());
}

// A closing tag, a line break or a doctype: "Hi <you>" and "a < b" are text.
const HTML_SOURCE = /<\/(?:html|body|p|div|span|table|tr|td|ul|ol|li|h[1-6]|a|b|strong|i|em|u|font|center|blockquote)\s*>|<br\s*\/?>|<!doctype html/i;

/** Whether typed or pasted text is HTML source, meant to be shown as what it describes. */
export function isHtmlSource(text: string): boolean {
  return HTML_SOURCE.test(text);
}
