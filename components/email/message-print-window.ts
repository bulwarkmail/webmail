import { emailIframeCsp } from "@/lib/email-sanitization";
import { escapeHtml } from "@/lib/html-escape";
import { watermarkForPrint } from "@/lib/watermark";
import { activePrintTheme } from "@/lib/print/active-print-theme";
import { printPageMargin, printThemeVarsCss, readPrintThemeVars } from "@/lib/print/print-theme";
import { openPrintWindow, printPrintWindow } from "@/lib/desktop/print";
import type { MessagePrintFields } from "./message-print";
import { fitPrintedBody, PRINT_BODY_BOX, PRINT_SQUEEZE_ATTR, PRINT_SQUEEZED } from "./message-print-fit";

export interface MessagePrintWindowOptions {
  /** Remote content stays blocked: the window gets the reader's strict CSP. */
  externalBlocked: boolean;
  /** Remote pictures come through this server (#1021): the CSP allows only its folder. */
  remoteProxyBase?: string | null;
  /** Organisation > Devices > Watermark, for this message's account. */
  watermark?: string | null;
  /** A window opened in the click that asked (the list's row menu); else one is opened here. */
  openedWindow?: Window;
  title?: string;
  /** The reader's labels: From, To, Cc, Date, Attachments. */
  labels: { from: string; to: string; cc: string; date: string; attachments: string };
}

/**
 * Prints the reader's message or conversation in one window, with each
 * message's header, attachments and body in the order supplied.
 *
 * The theme's --print-* variables and the user's plugin print style (CSS
 * scoped to [data-print-theme], a letterhead) come along; with neither the
 * page is the one this action always printed.
 */
export function printMessageInWindow(fields: MessagePrintFields | readonly MessagePrintFields[], options: MessagePrintWindowOptions): void {
  const messages = 'subject' in fields ? [fields] : fields;
  if (!messages.length) return;
  const multipleMessages = messages.length > 1;
  const { labels, title = messages[0].subject } = options;
  const printWatermark = options.watermark ? watermarkForPrint(options.watermark) : null;
  const sections = messages.map((fields) => {
    const body = `<div class="header pr-header">
  <div class="subject pr-title">${escapeHtml(fields.subject)}</div>
  <div class="meta pr-message-meta">
    <div><strong>${escapeHtml(labels.from)}:</strong> ${escapeHtml(fields.sender)}</div>
    ${fields.to ? `<div><strong>${escapeHtml(labels.to)}:</strong> ${escapeHtml(fields.to)}</div>` : ''}
    ${fields.cc ? `<div><strong>${escapeHtml(labels.cc)}:</strong> ${escapeHtml(fields.cc)}</div>` : ''}
    ${fields.date ? `<div><strong>${escapeHtml(labels.date)}:</strong> ${escapeHtml(fields.date)}</div>` : ''}
    ${fields.attachments ? `<div data-print-attachments><strong>${escapeHtml(labels.attachments)}:</strong> ${escapeHtml(fields.attachments)}</div>` : ''}
  </div>
</div>${fields.invitation?.rows.length ? `
<div class="invitation pr-invitation" data-print-invitation>
  <div class="invitation-heading pr-invitation-heading">${escapeHtml(fields.invitation.heading)}</div>
  <div class="pr-message-meta">
    ${fields.invitation.rows.map(([label, value]) => `<div><strong>${escapeHtml(label)}:</strong> <span dir="auto">${escapeHtml(value)}</span></div>`).join('\n    ')}
  </div>
</div>` : ''}
<div class="body pr-message-body${fields.plain ? ' plain' : ''}">${fields.bodyHtml}</div>`;
    return multipleMessages ? `<section class="pr-message" dir="auto">${body}</section>` : body;
  }).join('\n');

  // What a theme and a plugin print style add; nothing when neither is set.
  const themeVars = readPrintThemeVars();
  const varsCss = printThemeVarsCss(themeVars);
  const printTheme = activePrintTheme();
  const pageMargin = printTheme?.pageMargin || printPageMargin(themeVars["--print-page-margin"]);
  const themeCss = [
    // A plugin style may set the variables in its own CSS (scoped to the body).
    varsCss || printTheme ? `${varsCss}
  body { font-family: var(--print-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif); color: var(--print-text-color, #000); }
  .header { border-bottom-color: var(--print-rule-color, #ccc); }
  .subject { font-family: var(--print-heading-font-family, var(--print-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif)); color: var(--print-heading-color, var(--print-text-color, #000)); }` : '',
    pageMargin ? `@page { margin: ${pageMargin}; }` : '',
    printTheme ? `.pr-letterhead-header, .pr-letterhead-footer { white-space: pre-line; font-size: 12px; color: #555; }
  .pr-letterhead-header { margin-bottom: 16px; }
  .pr-letterhead-footer { margin-top: 24px; padding-top: 8px; border-top: 1px solid #e2e2e2; }` : '',
    printTheme?.css ?? '',
  ].filter(Boolean).join('\n');

  // In the desktop app a hidden window, shown in the app's own print preview.
  const printWindow = options.openedWindow ?? openPrintWindow();
  if (!printWindow) return;
  // A link in the message that navigates the popup itself (no target, a
  // non-web scheme) would hand the sender's page an opener to redirect
  // the webmail tab with. We write the document through our own handle.
  printWindow.opener = null;

  // The popup is an about:blank document of the app, so it carries the
  // app's CSP (img-src https:), not the message iframe's strict one. Add
  // the iframe's policy while remote content is blocked; it narrows the
  // inherited one.
  printWindow.document.write(`<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${emailIframeCsp(options.externalBlocked, [], options.remoteProxyBase ?? null)}">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 40px; color: #000; }${multipleMessages ? `
  .pr-message + .pr-message { border-top: 1px solid var(--print-rule-color, #ccc); margin-top: 24px; padding-top: 24px; }
  .pr-message .header { break-inside: avoid; break-after: avoid; }` : ''}
  .header { border-bottom: 1px solid #ccc; padding-bottom: 16px; margin-bottom: 16px; }
  .subject { font-size: 20px; font-weight: bold; margin-bottom: 12px; }
  .meta { font-size: 13px; color: #555; line-height: 1.6; }
  .meta strong { color: #000; }
  .body { font-size: 14px; line-height: 1.6; ${PRINT_BODY_BOX} }
  .body pre { white-space: pre-wrap; }
  .body[${PRINT_SQUEEZE_ATTR}] * { ${PRINT_SQUEEZED} }
  /* Plain text keeps its line breaks, as in the reader. */
  .invitation { margin: 0 0 20px; padding: 10px 12px; border: 1px solid #bbb; border-radius: 6px; font-size: 13px; line-height: 1.6; break-inside: avoid; overflow-wrap: anywhere; }
  .invitation-heading { font-size: 11px; font-weight: 600; color: #555; }
  .body.plain { white-space: pre-wrap; word-break: break-word; }
  .body.plain summary { display: none !important; }
  /* Only force the cap on images that set no width of their own: an
     !important 100% also overrides a sender's inline max-width, and an
     image sized by max-width + max-height + width:100% then grows to
     the pane width while its max-height still clamps the height - the
     picture renders stretched. Matches the viewer's own image rule.
     height stays !important so a fixed inline height cannot squash it. */
  .body img:not([style*="max-width"]) { max-width: 100% !important; }
  .body img[style*="max-width"] { max-width: 100%; }
  .body img { height: auto !important; }
  @media print { body { margin: 20px; } }
</style>${themeCss ? `<style data-print-theme-css>\n  ${themeCss}\n</style>` : ''}${printWatermark ? printWatermark.style : ''}</head><body dir="auto"${printTheme ? ` data-print-theme="${escapeHtml(printTheme.key)}"` : ''}>
${printWatermark ? printWatermark.html : ''}
${printTheme?.header ? `<div class="pr-letterhead-header" data-print-letterhead="header">${escapeHtml(printTheme.header)}</div>` : ''}
${sections}
${printTheme?.footer ? `<div class="pr-letterhead-footer" data-print-letterhead="footer">${escapeHtml(printTheme.footer)}</div>` : ''}
</body></html>`);
  printWindow.document.close();
  printWindow.document.querySelectorAll<HTMLElement>(".pr-message-body").forEach((body) => fitPrintedBody(body));
  void printPrintWindow(printWindow, title);
}
