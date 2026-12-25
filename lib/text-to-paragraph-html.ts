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
