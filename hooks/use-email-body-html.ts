"use client";

import { useCallback, useMemo } from "react";
import { useTranslations } from "next-intl";
import type { Email } from "@/lib/jmap/types";
import { escapeHtmlText } from "@/lib/html-escape";
import { sanitizeEmailBodyForIframe } from "@/lib/email-sanitization";
import { TRANSPARENT_BLOCKED_PIXEL } from "@/lib/email-external-resources";
import { plainTextToSafeHtml } from "@/lib/email-text";
import { useAllPartsShown } from "@/lib/all-parts-shown";
import { hasUnsignedVersion, leavesTextOut } from "@/lib/body-parts";
import { getPlainTextBody, getRenderableHtmlBody, getShownText, joinedBody, joinTexts } from "@/lib/email-body-selection";
import { rewriteCidReferences } from "@/lib/attachment-visibility";
import { namesTag } from "@/lib/html-nesting";
import { collapsePlainTextQuotes, groupNativeReplyQuote } from "@/lib/quote-collapse";
import { htmlToReadableText } from "@/lib/html-to-readable-text";
import { turnOffLinks } from "@/lib/phishing-links";
import { useSettingsStore } from "@/stores/settings-store";

/** A message body ready for the frame (isHtml) or for the plain-text block. */
export interface EmailBodyHtml {
  html: string;
  isHtml: boolean;
  /** The sanitizer held back external content: the "blocked" banner has something to offer. */
  blockedContent?: boolean;
  /** The mail ships a <style> block (buildEmailFrameDocument's gutter rule). */
  hasStyleTag: boolean;
  /** The frame gets the strict CSP: external content stays blocked. */
  externalBlocked: boolean;
}

/** Bodies the browser decoded itself, each in place of the message's own when present. */
export interface DecodedBodies {
  /** A crypto plugin's body (usePluginRenderedBody). */
  pluginHtml?: string | null;
  pluginText?: string | null;
  /** A winmail.dat's body. */
  tnefHtml?: string | null;
  tnefText?: string | null;
  /** An attached message/rfc822 shown in place of an empty outer body. */
  embeddedHtml?: string | null;
  embeddedText?: string | null;
}

interface EmailBodyHtmlInput {
  email: Email | null | undefined;
  /** blob: URLs of the inline parts (useCidBlobUrls). */
  cidUrls: Record<string, string>;
  /** The user's policy blocks external resources for this message. */
  blockExternal: boolean;
  /**
   * The same for a winmail.dat's or an attached message's body, which no
   * sender's trust covers; the message's own decision by default.
   */
  decodedBlockExternal?: boolean;
  /** Allowed remote pictures load through this server (#1021). */
  proxyBase: string | null;
  decoded?: DecodedBodies;
  /** Show HTML mail as plain text. */
  plainView: boolean;
  /** Reported as phishing: its links are turned off. */
  phishing: boolean;
}

const NO_DECODED: DecodedBodies = {};

/**
 * The body of a message as the reader and a conversation message show it.
 * Every HTML body - the message's own, a crypto plugin's, a TNEF extraction,
 * an unwrapped message/rfc822 - goes through sanitizeEmailBodyForIframe with
 * the user's external-content policy (#797); plain text is escaped and its
 * trailing quote folds behind a toggle (#480).
 *
 * `body` is the decoded body, `shown` what goes on screen (plain view and
 * the phishing link block applied), `readableText` the body as plain text.
 * `partlySigned`: the message's own body is shown, and its signature leaves
 * out some of its text; `showAll` puts that in, until it is in.
 */
export function useEmailBodyHtml({ email: message, cidUrls, blockExternal, decodedBlockExternal = blockExternal, proxyBase, decoded = NO_DECODED, plainView, phishing }: EmailBodyHtmlInput) {
  const t = useTranslations('email_viewer');
  const tPhishing = useTranslations('phishing_report');
  // "Always collapse quoted text" (Settings > Reading).
  const alwaysCollapseQuotes = useSettingsStore((state) => state.alwaysCollapseQuotes);
  const { pluginHtml, pluginText, tnefHtml, tnefText, embeddedHtml, embeddedText } = decoded;
  const { all, showAll } = useAllPartsShown(message);
  // Another object once all parts are shown: everything below is worked out again.
  const email = useMemo(() => (message && all ? { ...message } : message), [message, all]);

  // The message's own body.
  const ownBody = useMemo<EmailBodyHtml>(() => {
    if (!email) return { html: "", isHtml: false, hasStyleTag: false, externalBlocked: false };

    if (email.bodyValues) {
      // Rich HTML, or just a plain-text wrapper the server dressed up as HTML?
      let htmlContent = getRenderableHtmlBody(email);

      if (htmlContent) {
        // Replace cid: references with authenticated blob URLs (fetched via useEffect)
        // This prevents browser auth dialogs that occur when loading raw JMAP download URLs
        if (email.attachments) {
          htmlContent = rewriteCidReferences(htmlContent, cidUrls, TRANSPARENT_BLOCKED_PIXEL);
        }

        // Sanitize (no dark mode color transforms - emails render true-to-life
        // in the iframe) and enforce the external-content policy.
        const { html: cleanHtml, blockedExternalContent } =
          sanitizeEmailBodyForIframe(groupNativeReplyQuote(htmlContent), blockExternal, proxyBase);

        return {
          html: cleanHtml,
          isHtml: true,
          // Drives the "blocked" banner. Part of the result, not state set
          // here: a reset effect on a new message ran after this and hid the
          // banner when the body was already loaded (#1639).
          blockedContent: blockedExternalContent,
          hasStyleTag: namesTag(htmlContent, 'style'),
          // Drives the strict iframe CSP: when we're in blocking mode the
          // iframe forbids external img/media/font fetches entirely, so any
          // vector the DOM walk above missed (e.g. <style>-tag url()) still
          // can't phone home. Cleared once the user allows / trusts.
          externalBlocked: blockExternal,
        };
      }

      // Use text content if available (either as fallback or when HTML is minimal)
      const textContent = getShownText(email);
      if (textContent !== null) {
        return {
          // Trailing ">"-quoted block collapses behind a <details> toggle (#480).
          html: joinTexts((joinedBody(email)?.texts ?? [textContent]).map((text) => collapsePlainTextQuotes(plainTextToSafeHtml(text), {
            show: t('show_quoted_text'),
            hide: t('hide_quoted_text'),
          }, { always: alwaysCollapseQuotes }))),
          isHtml: false,
          hasStyleTag: false,
          externalBlocked: false,
        };
      }
    }

    // If no body content is available, show the preview or a message
    if (email.preview) {
      const previewHtml = escapeHtmlText(email.preview);

      return {
        html: `<div style="color: var(--color-muted-foreground); font-style: italic;">${previewHtml}</div>`,
        isHtml: false,
        hasStyleTag: false,
        externalBlocked: false,
      };
    }

    return {
      html: `<p style="color: var(--color-muted-foreground); font-style: italic;">${t('no_body_content')}</p>`,
      isHtml: false,
      hasStyleTag: false,
      externalBlocked: false,
    };
    // Recompute when permission changes so the srcDoc rebuilds with the
    // unblocked content AND the permissive CSP. The strict blocking-mode CSP
    // can't be relaxed in place (a document's CSP is fixed at load), so the
    // "Load images" / "Trust sender" buttons intentionally trigger a fresh
    // srcDoc - `blockExternal` carries that change in.
  }, [email, blockExternal, proxyBase, cidUrls, t, alwaysCollapseQuotes]);

  // A decoded body in place of the message's own.
  const body = useMemo<EmailBodyHtml>(() => {
    const plainToHtml = (text: string) =>
      collapsePlainTextQuotes(plainTextToSafeHtml(text), {
        show: t('show_quoted_text'),
        hide: t('hide_quoted_text'),
      }, { always: alwaysCollapseQuotes });
    // Bodies that bypass `ownBody` (plugin-decrypted, TNEF, unwrapped
    // message/rfc822) are still email content the user never asked to trust, so
    // they get the same external-resource treatment - blocking walk, blocked
    // banner, and the strict iframe CSP via `externalBlocked` (#797).
    const renderHtml = (html: string, block = blockExternal) => {
      const { html: cleanHtml, blockedExternalContent } =
        sanitizeEmailBodyForIframe(groupNativeReplyQuote(html), block, proxyBase);
      return {
        html: cleanHtml,
        isHtml: true,
        blockedContent: blockedExternalContent,
        hasStyleTag: namesTag(html, 'style'),
        externalBlocked: block,
      };
    };
    const text = (value: string) => ({ html: plainToHtml(value), isHtml: false, hasStyleTag: false, externalBlocked: false });
    if (pluginHtml) return renderHtml(rewriteCidReferences(pluginHtml, cidUrls, TRANSPARENT_BLOCKED_PIXEL));
    if (pluginText) return text(pluginText);
    // TNEF (winmail.dat) extracted content
    if (tnefHtml) return renderHtml(tnefHtml, decodedBlockExternal);
    if (tnefText) return text(tnefText);
    // Embedded message/rfc822 unwrapped content
    if (embeddedHtml) return renderHtml(embeddedHtml, decodedBlockExternal);
    if (embeddedText) return text(embeddedText);
    return ownBody;
  }, [cidUrls, ownBody, blockExternal, decodedBlockExternal, proxyBase, pluginHtml, pluginText, tnefHtml, tnefText, embeddedHtml, embeddedText, t, alwaysCollapseQuotes]);

  // The decoded body as plain text: the message's own text part when the
  // body shown is the message's own, else the HTML converted (link targets
  // and image alt text kept).
  const readableText = useCallback(() => {
    const joined = body === ownBody && email ? joinedBody(email) : null;
    if (joined) return joinTexts(joined.readable);
    const text = body === ownBody && email ? getPlainTextBody(email, true) : null;
    return text?.trim() ? text : htmlToReadableText(body.html);
  }, [body, ownBody, email]);

  const shown = useMemo<EmailBodyHtml>(() => {
    const view = !plainView || !body.isHtml ? body : {
      html: joinTexts(((body === ownBody && email && joinedBody(email)?.readable) || [readableText()]).map((text) =>
        collapsePlainTextQuotes(plainTextToSafeHtml(text), { show: t('show_quoted_text'), hide: t('hide_quoted_text') }, { always: alwaysCollapseQuotes }))),
      isHtml: false,
      hasStyleTag: false,
      externalBlocked: false,
    };
    return phishing ? { ...view, html: turnOffLinks(view.html, { title: tPhishing('link_off'), note: tPhishing('link_off_note') }) } : view;
  }, [plainView, body, ownBody, email, readableText, t, phishing, tPhishing, alwaysCollapseQuotes]);

  const partlySigned = useMemo(() => {
    if (body !== ownBody || !email) return null;
    if (leavesTextOut(email)) return { showAll: all ? undefined : showAll };
    // Nothing to add to what is shown: the notice alone.
    return hasUnsignedVersion(email) ? { showAll: undefined } : null;
  }, [body, ownBody, email, all, showAll]);

  return { body, shown, readableText, partlySigned };
}
