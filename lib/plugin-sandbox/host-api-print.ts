// Host side of api.ui.print: print a page a plugin made, such as an
// invoice drawn from its XML. A plugin frame can't print (its sandbox has
// no allow-modals, and the user would get the whole frame), so the host
// prints the page from a hidden frame of its own.
//
// The page is treated like a message body: sanitised as for the reader
// (styles allowed, no scripts, forms or frames), shown in a frame that
// may not run scripts, under the reader's strict CSP, so it loads nothing
// from the network. Images have to come as data: URLs.
//
// A PDF the plugin made (`{ pdf }` in place of `{ html }`, Bulwark 1.21 and
// later) opens in the app's file preview instead, which brings up its print
// dialog (host-api-file-viewer.ts).

import type { InstalledPlugin } from '../plugin-types';
import { emailIframeCsp, sanitizeEmailHtmlForIframe } from '../email-sanitization';
import { escapeHtml } from '../html-escape';
import { readObject, readString, assertWithinRate } from './host-api-input';
import { showPdfToPrint } from './host-api-file-viewer';
import { canPrintAnywhere, getStrictestDevices, watermarkAddress, watermarkText } from '../device-policy';
import { watermarkForPrint } from '../watermark';
import { displayName } from './plugin-display';
import { printHtmlDocument } from '../print-file';

const MAX_TITLE = 200;
const MAX_HTML = 2 * 1024 * 1024;
/** Print dialogs a plugin may open per minute. */
export const MAX_PRINTS_PER_MINUTE = 3;

/** The document the frame prints. Exported for tests. */
export function printDocument(title: string, html: string, dir: string, watermark?: string | null): string {
  const mark = watermark ? watermarkForPrint(watermark) : null;
  return `<!DOCTYPE html>
<html dir="${dir === 'rtl' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${emailIframeCsp(true)}">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #000; background: #fff; margin: 0; }
  img { max-width: 100%; height: auto; }
  @page { margin: 15mm; }
</style>${mark ? mark.style : ''}</head><body>${mark ? mark.html : ''}${sanitizeEmailHtmlForIframe(html)}</body></html>`;
}

/**
 * Open the browser's print dialog for `page.html`. Resolves to true once
 * the dialog was asked for (the user may still cancel it there).
 */
export async function doUiPrint(plugin: InstalledPlugin, input: unknown): Promise<boolean> {
  const method = 'ui.print';
  const page = readObject(input, method, 'page', ['title', 'html', 'pdf']);
  const title = page.title === undefined ? displayName(plugin) || plugin.id : readString(page.title, method, 'title', MAX_TITLE);
  // eslint-disable-next-line no-control-regex -- a title is one line
  if (/[\u0000-\u001f\u007f]/.test(title)) throw new Error(`${method}: title must be one line`);
  if ((page.html === undefined) === (page.pdf === undefined)) throw new Error(`${method}: page needs either html or pdf`);
  const html = page.html === undefined ? null : readString(page.html, method, 'html', MAX_HTML);
  // Organisation > Devices > No printing, in any signed-in account.
  if (!canPrintAnywhere()) throw new Error(`${method}: printing is turned off by the organisation`);
  assertWithinRate(method, method, plugin.id, MAX_PRINTS_PER_MINUTE, 'times a minute');
  // A PDF prints from the file preview, through the browser's PDF viewer.
  if (html === null) return showPdfToPrint(plugin, page, title);
  const watermark = getStrictestDevices().watermark ? watermarkText(watermarkAddress(null)) : null;

  const doc = printDocument(title, html, document.documentElement.dir, watermark);
  if (!(await printHtmlDocument(title, doc))) throw new Error(`${method}: the page could not be prepared`);
  return true;
}
