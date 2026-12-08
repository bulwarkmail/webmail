import { nodesToPlainText } from '@/lib/html-to-text';
import { cleanPreview } from '@/lib/utils';

const HTML_PREVIEW_PREFIX = /^(?:<!doctype\s+html\b|<!--|<(?:html|head|body|style|script|meta|title|table|tbody|thead|tfoot|tr|td|th|div|p|span|br|a|img|section|article|h[1-6]|ul|ol|li)(?=[\s/>]))/i;

export function cleanMailListPreview(value: string | null | undefined): string {
  const preview = cleanPreview(value);
  if (!HTML_PREVIEW_PREFIX.test(preview)) {
    return preview;
  }

  const template = document.createElement('template');
  template.innerHTML = preview;
  template.content.querySelectorAll('title').forEach((title) => title.remove());
  return cleanPreview(nodesToPlainText(template.content.childNodes, { includeLinkTargets: false }).replace(/\s+/g, ' '));
}
