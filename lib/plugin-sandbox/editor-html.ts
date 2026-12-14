// Plain text as the rich editor's paragraphs. Its own module, so the plugin
// host API can turn text into HTML without loading the editor (ProseMirror).

import { escapeHtmlText } from '@/lib/html-escape';

/** Plain text a plugin sent, as editor HTML: one paragraph per line. */
export function textToEditorHtml(text: string): string {
  return text.replace(/\r\n?/g, '\n').split('\n').map((line) => `<p>${escapeHtmlText(line)}</p>`).join('');
}
