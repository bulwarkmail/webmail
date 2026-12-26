import type { MessageSpacing } from '@/stores/settings-state';
import { DARK_PENDING_CLASS, emailColorScheme, emailDarkModeCss, resolveColorSchemeMedia } from './email-dark-mode';
import { HELD_LINK_CSS, holdFrameLinks } from './email-frame-links';
import { framePolicyStyle, restrictMediaControls } from './device-frame';
import { hasFullBleedCanvas } from './email-full-bleed';
import { namesTag } from './html-nesting';
import { protectOwnParts } from './own-body-parts';
import { htmlDirection } from './text-direction';

/**
 * The srcdoc document a sanitized message body renders in: its CSP and
 * referrer policy, the frame's own CSS, the dark-mode fallback colours and
 * the device policies' print and save blocks. The body is rendered inside
 * a sandboxed iframe so a malicious (or accidentally bypassed) mail cannot
 * inject styles, scripts or forms into the app; the CSP <meta> is defence in
 * depth in case the sanitizer ever emits a <script> through a parser quirk.
 */
export interface EmailFrameDocument {
  /** The sanitized body HTML (sanitizeEmailBodyForIframe). */
  html: string;
  /** Whether the mail ships a <style> block, read before sanitizing. */
  hasStyleTag: boolean;
  /** emailIframeCsp for this body: strict while external content is blocked. */
  csp: string;
  /** The body's language, for screen readers (mailLanguage). */
  lang: string | null;
  /** useMailReading's frameKey (in a comment, see frameKeyComment) and frameCss. */
  readingKey: string;
  readingCss: string;
  /** useMailReading's ownText: the user's font and colours for text the app itself puts into the frame. */
  ownText?: string;
  /** Our dark recolouring runs after load (applyEmailDarkMode); this keeps the body hidden until then. */
  recolorDark: boolean;
  /** The mail has its own `prefers-color-scheme: dark` styles. */
  ownDarkStyles: boolean;
  /** The app theme whose surface colour the recolouring paints on. */
  surfaceId: string | null;
  /** The gutter around the body (Settings > Reading); 'edge' when the frame sits on a card that has one. */
  spacing: MessageSpacing;
  noPrint: boolean;
  noDownloads: boolean;
}

/**
 * What makes the document new when the reading settings or, while it is
 * recoloured, the app theme change, so the frame is built again. A comment,
 * not attributes on the root: a mail's CSS can select those and, with remote
 * content allowed, tell the sender the app's theme and settings.
 */
export function frameKeyComment(readingKey: string, surfaceId: string | null): string {
  // Nothing that could end the comment: '>' and the rest written as %XX.
  const safe = (value: string) => value.replace(/[^A-Za-z0-9._/-]/g, (c) => encodeURIComponent(c));
  return `<!--reading ${safe(readingKey)}${surfaceId !== null ? ` surface ${safe(surfaceId)}` : ''}-->`;
}

/** A rule for the body that takes its padding off, as newsletters have it. */
const ZEROES_PADDING = /(?:^|[{},>\s])body\b[^{}<]{0,200}\{[^{}]{0,2000}?\bpadding\s*:\s*0(?![\d.])/i;

/** Word and Outlook HTML: MsoNormal paragraphs, Office namespaces. */
function isWordHtml(html: string): boolean {
  return /class=["']?(?:Mso|WordSection)|<o:p[\s>/]|urn:schemas-microsoft-com:office:office/i.test(html);
}

export function buildEmailFrameDocument(frame: EmailFrameDocument): string {
  const { recolorDark } = frame;
  // Bare HTML emails (no <style>) tend to be plain prose without their own
  // layout - give them the same padding as plain-text mails (.email-content-text).
  // Word/Outlook HTML emails ship a <style> block but put their gutter in
  // @page margins (print-only), so they need a fallback body padding too.
  const wordHtml = isWordHtml(frame.html);
  // "auto" spacing: only drop our gutter when the mail paints a full-bleed
  // background canvas (a width:100% element carrying a background colour) --
  // the one case where the gutter shows as a frame around the email's own
  // background. A <style> tag alone is too weak a signal: plenty of
  // transactional mails ship one for web fonts yet have no gutter of their
  // own, and zeroing the padding glues their content to the corner.
  // Only looked at when it decides anything (lib/email-full-bleed.ts).
  const autoDropsGutter =
    frame.spacing === 'auto' && frame.hasStyleTag && !wordHtml && hasFullBleedCanvas(frame.html);
  const dropGutter = frame.spacing === 'edge' || autoDropsGutter;
  const bodyPadding = dropGutter ? '0' : '1rem 1.25rem';
  const mobileBodyPaddingX = dropGutter ? '0' : '0.75rem';

  // Parts the app puts next to the mail's HTML stand on a page the mail can't
  // change. A mail that takes the page's padding off still has it off.
  const unpadded = ZEROES_PADDING.test(frame.html);
  const ownStyled = protectOwnParts(restrictMediaControls(frame.html, frame.noDownloads), {
    // A mail with a style sheet often sets the page's margins to nothing; the card brings its own.
    padding: frame.spacing === 'edge' ? '8px 0' : namesTag(frame.html, 'style') ? '16px 20px' : '0',
    gutter: unpadded ? undefined : { wide: bodyPadding, narrow: mobileBodyPaddingX },
    text: frame.ownText,
  });
  const html = ownStyled.html;

  // Dark mode rewrites the mail's colours after load (applyEmailDarkMode);
  // this only sets the fallback colours and keeps the body hidden until that
  // pass ran. A mail with its own dark styles gets them pinned to the app
  // theme rather than the OS.
  const darkModeCSS = recolorDark ? emailDarkModeCss() : '';
  const colorScheme = emailColorScheme(recolorDark, frame.ownDarkStyles);

  // Word emails rely on empty <p class=MsoNormal>&nbsp;</p> spacers for vertical
  // rhythm. With our default line-height: 1.6 these stack into oversized gaps;
  // tighten to match how Outlook/Gmail render the same source.
  const wordHtmlCSS = wordHtml ? `
      body { line-height: 1.15; }
      p.MsoNormal, li.MsoNormal, div.MsoNormal { margin: 0 0 6px; }
    ` : '';

  return `<!DOCTYPE html>
<html${frame.lang ? ` lang="${frame.lang}"` : ''} class="${recolorDark ? DARK_PENDING_CLASS : ''}" style="color-scheme: ${colorScheme};"><head><meta charset="utf-8">${frameKeyComment(frame.readingKey, recolorDark ? frame.surfaceId : null)}<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${frame.csp}">
<meta name="referrer" content="no-referrer">
<meta http-equiv="x-dns-prefetch-control" content="off">
${framePolicyStyle(frame.noPrint, frame.noDownloads)}${ownStyled.css}<style>
  /* Force content height: some emails set html/body { height: 100% }, which -
     combined with overflow:hidden and our scrollHeight-based auto-resize -
     collapses the measured height and clips everything below the fold. The
     height reset is repeated in a trailing <style> after the body content
     (see below): the email's own <style> is injected inside our <body> and so
     lands later in source order, where - at equal specificity and !important -
     it would otherwise win the cascade. */
  /* overflow-y stays hidden so our scrollHeight-based height measurement works,
     and the trailing <style> repeats it: a mail's own body { overflow-y: scroll }
     would otherwise put a second scrollbar inside the frame, next to the
     reader's. overflow-x is auto on the body so an intrinsically wide table (e.g. a
     20-column data table) can scroll horizontally instead of being crushed to
     fit - the latter wraps header text to one character per line, which reads
     as 90deg-rotated vertical headers (issue #409). On a phone that scroll is
     the wrong answer for ordinary fixed-width mail, so fitEmailBodyWidth()
     shrinks the whole body to the screen width after load and only content too
     wide to stay legible when scaled keeps scrolling. */
  html { overflow: hidden; height: auto !important; }
  /* Some emails put height:100% on a full-bleed wrapper table/div (not html/body),
     which - with body's overflow:hidden - clips the content to a sliver, and the
     scrollHeight-based auto-resize then locks the iframe short (a Box.co.il
     verification email rendered as a logo-only 150px strip). Neutralise the
     full-height trick on any element so the body grows to its content. */
  [style*="height:100%"], [style*="height: 100%"] { height: auto !important; }
  body { margin: 0; padding: ${bodyPadding}; overflow-x: auto; overflow-y: hidden; height: auto !important; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 0.875rem; line-height: 1.6; color: #1a1a1a; background: ${recolorDark ? 'transparent' : '#ffffff'}; word-wrap: break-word; overflow-wrap: break-word; }
  @media (max-width: 640px) { body { padding-left: ${mobileBodyPaddingX}; padding-right: ${mobileBodyPaddingX}; } }
  /* Only force the cap on images that set no width of their own: an
     !important 100% also overrides a sender's inline max-width, and an
     image sized by max-width + max-height + width:100% then grows to
     the pane width while its max-height still clamps the height - the
     picture renders stretched. Same reasoning as the table rule below (#790).
     height stays !important so a fixed inline height cannot squash it. */
  img:not([style*="max-width"]) { max-width: 100% !important; }
  img[style*="max-width"] { max-width: 100%; }
  img { height: auto !important; }
  a { color: #1a73e8; }
  /* Only force the cap on tables that set no width of their own: an
     !important 100% would also override a newsletter's inline
     max-width:600px and stretch it across the pane. (#790) */
  table:not([style*="max-width"]) { max-width: 100% !important; }
  table[style*="max-width"] { max-width: 100%; }
  table { table-layout: auto; overflow-wrap: break-word; }
  /* break-word (not anywhere): break only over-long single words, and keep each
     word's min-content width so columns are not collapsed to a single char. */
  td, th { overflow-wrap: break-word; }
  pre { white-space: pre-wrap; word-wrap: break-word; }
  ${wordHtmlCSS}
  ${darkModeCSS}
</style><style>${HELD_LINK_CSS}</style></head><body dir="${htmlDirection(html)}">${holdFrameLinks(resolveColorSchemeMedia(html, recolorDark))}<style>html,body{height:auto!important;min-height:0!important;max-height:none!important}body{overflow-y:hidden!important}</style>${frame.readingCss ? `<style>${frame.readingCss}</style>` : ''}</body></html>`;
}
