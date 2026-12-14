/**
 * Escaping text for HTML. Kept free of DOMPurify and the DOM, so code that
 * only builds markup from text doesn't pull the sanitizer into its bundle.
 */

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Text made safe anywhere in HTML, attribute values included: `& < > " '` escaped. */
export function escapeHtml(str: string): string {
  return str.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

/** Text made safe as element content: `&`, `<` and `>` escaped, quotes kept as they are. */
export function escapeHtmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Plain text as element content with its line breaks kept, each one a `<br>`. */
export function textToHtmlLines(text: string): string {
  return escapeHtmlText(text).replace(/\n/g, '<br>');
}
