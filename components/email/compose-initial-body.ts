import { sanitizeEmailHtml } from "@/lib/email-sanitization";
import { withoutAppOriginResources } from "@/lib/email-external-resources";
import { textToHtmlLines } from "@/lib/html-escape";
import { htmlToPlainText } from "@/lib/html-to-text";
import { extractUserAuthoredText, rewriteCidImagesForEditor } from "@/lib/email-composer-utils";
import { appendPlainTextSignature, getPlainTextSignature, plainTextBodyHasSignature } from "@/lib/signature-utils";
import { wantsSignatureSeparator } from "@/lib/signature-delimiter";
import type { QuoteHeader } from "@/lib/plugin-types";
import { buildEmbeddedSignatureHtml, type SignatureIdentityLike } from "@/components/email/compose-format";
import { buildQuotedHtmlBlock } from "@/components/email/quoted-html";
import { markForwardHeader, markReplyQuoteHeader } from "@/components/email/reply-quote-collapse";
import { containsEmbeddedSignature } from "@/components/email/signature-markers";

/** The signature a new body starts with, and where it goes. */
export interface InitialSignature {
  identity: SignatureIdentityLike;
  /** The "-- " separator setting. */
  separator: boolean;
  /**
   * A new message carries the signature in its body (#329), so it is
   * editable and removable there.
   */
  inNewMail: boolean;
  /** A reply or forward carries it above the quote ("above quote" setting). */
  aboveQuote: boolean;
}

/**
 * What a composer starts with when the host hands it no body: the text
 * handed in, the signature, and for a reply or forward the quote header and
 * the quoted original. Plain text in plain-text mode, else the editor's HTML.
 */
export function buildInitialBody({
  mode,
  plainTextMode,
  draftText,
  replyTo,
  quoteHeader,
  quoteRemoteAllowed,
  signature,
}: {
  mode: 'compose' | 'reply' | 'replyAll' | 'forward';
  plainTextMode: boolean;
  draftText?: string;
  replyTo?: { body?: string; htmlBody?: string };
  /** Null for a new message, or a reply to a message with no body. */
  quoteHeader: QuoteHeader | null;
  /** Whether the quoted original may show its remote images in the editor; asked for an HTML original only. */
  quoteRemoteAllowed: () => boolean;
  signature: InitialSignature;
}): string {
  const { identity, separator } = signature;
  if (plainTextMode) {
    const prefix = draftText || "";
    // Compose mode: ignore any leftover replyTo (e.g. a selected mail in the
    // viewer) and embed the signature directly into the body so it's
    // editable. Fixes #329 (A,B).
    if (mode === 'compose') {
      if (!signature.inNewMail) return prefix;
      const sep = wantsSignatureSeparator(separator, identity) ? '\n\n-- \n' : '\n\n';
      return `${prefix}${sep}${getPlainTextSignature(identity)}`;
    }
    if (!replyTo || !quoteHeader) return prefix;

    const originalText = replyTo.body || (replyTo.htmlBody ? htmlToPlainText(replyTo.htmlBody) : '');
    const quotedText = originalText.split('\n').map(line => `> ${line}`).join('\n');

    // When "above quote" is configured, splice signature between the user's
    // drafting area and the quoted content so it reads naturally as a
    // closing for the reply body. Send-time append is skipped then.
    const plainSep = wantsSignatureSeparator(separator, identity) ? '\n\n-- \n' : '\n\n';
    const signatureBlock = signature.aboveQuote
      ? `${plainSep}${getPlainTextSignature(identity)}`
      : '';

    const quoted = mode === 'forward' ? originalText : quotedText;
    return `${prefix}${signatureBlock}\n\n${quoteHeader.text}\n${quoted}`;
  }

  const prefix = draftText ? `<p>${textToHtmlLines(draftText)}</p>` : "";
  // Compose mode: ignore any leftover replyTo and embed the signature
  // directly into the body so the user can edit/delete it. The leading
  // empty paragraph gives the cursor a place to land above the signature.
  if (mode === 'compose') {
    if (!signature.inNewMail) return prefix;
    const composePrefix = prefix || '<p></p>';
    const embedded = buildEmbeddedSignatureHtml(identity, { embed: true, separator });
    return `${composePrefix}${embedded}`;
  }
  if (!replyTo || !quoteHeader) return prefix;

  // Like a new mail, an empty line above the signature gives the cursor a
  // place for the reply. Without it the reply started on the "-- " line (#1503).
  const signatureBlock = buildEmbeddedSignatureHtml(identity, { embed: signature.aboveQuote, separator });
  const head = `${prefix || (signatureBlock ? '<p></p>' : '')}${signatureBlock}`;

  // A reply's attribution folds with the quote (data-reply-quote-start); a
  // forward's header only gets a marker (data-forward-header) so whoever
  // reads the sent message can tell where the forwarded part starts.
  const replyHeader = (html: string) => mode === 'reply' || mode === 'replyAll'
    ? markReplyQuoteHeader(html)
    : mode === 'forward' ? markForwardHeader(html) : html;

  // The original embedded verbatim as a QuotedHtml island (schema-free) so
  // its layout - nested tables, MJML - survives the editor round-trip.
  // Sanitize first to strip scripts/styles/head; the cid rewrite runs after
  // so its data-cid markers aren't dropped by the sanitizer's
  // ALLOW_DATA_ATTR:false.
  if (replyTo.htmlBody) {
    // The editor renders in the app document. Remove app-host resources
    // before rewriting cid: parts or parking the sender's remote images.
    const original = withoutAppOriginResources(sanitizeEmailHtml(replyTo.htmlBody));
    const island = buildQuotedHtmlBlock(
      rewriteCidImagesForEditor(original),
      { remoteAllowed: quoteRemoteAllowed(), showQuoteBorder: quoteHeader.wrapInBlockquote !== false },
    );
    return `${head}<br>${replyHeader(quoteHeader.html)}${island}`;
  }
  const escaped = replyTo.body ? textToHtmlLines(replyTo.body) : '';
  const bodyHtml = quoteHeader.wrapInBlockquote !== false
    ? `<blockquote style="margin:0 0 0 0.8ex;border-left:2px solid #ccc;padding-left:1ex">${escaped}</blockquote>`
    : escaped;
  return `${head}<br>${replyHeader(quoteHeader.html)}${bodyHtml}`;
}

/**
 * Whether the text has the signature's lines, one after the other, without
 * the markers that make it the composer's: a draft another program saved
 * keeps the closing as plain text. A second copy under it would go out
 * with the message; Signature in the bar can still put the marked one in.
 * Only in what the user wrote: the mail quoted or forwarded below is often
 * their own and ends with the same closing.
 */
function hasSignatureLines(
  provided: string, identity: SignatureIdentityLike, plainTextMode: boolean, forwardedSeparator: string | undefined,
): boolean {
  const lines = (value: string) => value.split('\n').map(line => line.trim()).filter(Boolean);
  const signature = lines(getPlainTextSignature(identity));
  if (!signature.length) return false;
  const body = lines(extractUserAuthoredText(provided, { plainTextMode, forwardedSeparator }));
  for (let start = 0; start + signature.length <= body.length; start++) {
    if (signature.every((line, i) => body[start + i] === line)) return true;
  }
  return false;
}

/**
 * A body handed in through `initialData` - a re-opened draft, a mailto:
 * link, a restored composer stash - with the signature a new message
 * carries. Such a body is mounted in `compose` mode like a new mail, but
 * unlike one it was never built by buildInitialBody, so nothing embedded the
 * signature. The send/draft/preview paths still treated every compose body
 * as carrying it, so such a body went out without any signature and without
 * a hint in the UI (#848): every "below quote" reply draft saved before
 * #823, drafts written by other clients, mailto bodies. Embedded here, the
 * assumption holds and the signature stays editable/removable in the editor
 * (#329). A body that already carries it (a #823 draft, the stash of a
 * compose in progress) is left alone.
 */
export function withSignatureEmbedded(
  provided: string,
  { plainTextMode, identity, separator, inNewMail, forwardedSeparator }: Omit<InitialSignature, 'aboveQuote'> & {
    plainTextMode: boolean;
    /** The line that starts a forwarded message, in the user's language. */
    forwardedSeparator?: string;
  },
): string {
  if (!inNewMail) return provided;
  if (plainTextMode) {
    if (plainTextBodyHasSignature(provided, identity)) return provided;
    if (hasSignatureLines(provided, identity, true, forwardedSeparator)) return provided;
    return appendPlainTextSignature(provided, identity, { separator });
  }
  if (containsEmbeddedSignature(provided)) return provided;
  if (hasSignatureLines(provided, identity, false, forwardedSeparator)) return provided;
  const embedded = buildEmbeddedSignatureHtml(identity, { embed: true, separator });
  return `${provided || '<p></p>'}${embedded}`;
}
