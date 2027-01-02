"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuietState } from "@/hooks/use-quiet-state";
import type { Attachment as DecodedAttachment } from "postal-mime";
import type { Attachment, Email } from "@/lib/jmap/types";
import { renderHooks } from "@/lib/plugin-hooks";
import { holdsPgpEncryptedPart, isEncryptedMessage, isEncryptedWrapper } from "@/lib/attachment-visibility";
import { dataUrlToBytes } from "@/lib/decoded-attachment";
import { debug } from "@/lib/debug";
import { afterPaint } from "@/lib/plugin-sandbox/frame-start-queue";

export interface PluginRenderedBody {
  /** HTML a crypto plugin (PGP, S/MIME) rendered for the message, unsanitized. */
  html: string | null;
  /** Plain text the plugin rendered, when it gave no HTML. */
  text: string | null;
  /** The decrypted parts, in postal-mime's shape: inline images by contentId, the rest as attachments. */
  attachments: DecodedAttachment[];
  /**
   * The plugin opened a message encrypted as a whole: `attachments` are all it
   * has, also when there are none, and the server's parts only its packaging.
   */
  opened: boolean;
  /** `html` comes from an encrypted part: the pictures it refers to are among `attachments`. */
  decryptedHtml: boolean;
  /** The plugin can't vouch for this body: external content stays off, whatever the settings allow. */
  blockExternal: boolean;
}

const NO_ATTACHMENTS: DecodedAttachment[] = [];
const EMPTY: PluginRenderedBody = { html: null, text: null, attachments: NO_ATTACHMENTS, opened: false, decryptedHtml: false, blockExternal: false };

interface PluginAnswer {
  html?: string;
  text?: string;
  attachments?: Array<{ name?: string; type?: string; size?: number; dataUrl?: string; cid?: string }>;
  handledBy?: string;
  verification?: { decryptionSuccess?: boolean | null; isSigned?: boolean | null; isEncrypted?: boolean | null } | null;
  blockExternalContent?: boolean;
}

/**
 * Whether the plugin says it decrypted the message, or read an opaquely signed
 * one. Neither `handledBy` nor a body says so: a request to unlock the key and
 * a translation come with both, and with an empty attachment list.
 */
function openedByPlugin(email: Email, answer: PluginAnswer): boolean {
  if (!isEncryptedWrapper(email)) return false;
  const { decryptionSuccess, isSigned, isEncrypted } = answer.verification ?? {};
  return decryptionSuccess === true || (isSigned === true && isEncrypted !== true && decryptionSuccess !== false);
}

/** Whether the plugin's HTML comes from an encrypted part, by its own word or by what the message holds. */
function htmlFromEncryptedPart(email: Email, answer: PluginAnswer): boolean {
  if (!answer.html) return false;
  const { decryptionSuccess, isEncrypted } = answer.verification ?? {};
  return decryptionSuccess === true || isEncrypted === true || holdsPgpEncryptedPart(email);
}

/**
 * The server's parts the body on screen may take its cid: pictures from: the
 * message's own, also for a body a plugin rewrote or translated, and none for
 * an encrypted message, whose pictures are inside.
 */
export function bodyPictureParts(email: Email | null | undefined, body: PluginRenderedBody): Attachment[] | undefined {
  return !email || body.decryptedHtml || isEncryptedMessage(email) ? undefined : email.attachments;
}

/**
 * What onRenderEmailBody gets to see, for its effect's dependencies. A render can be a
 * key operation (a smart card's PIN dialog, and two cancels in a row lock the key), so
 * it runs once per message, not per object: mark-read replaces the object and changes
 * only keywords. The list row and then the full message do differ here: a row has no
 * headers or body structure, which is what a plugin recognises its mail by. A plugin
 * that wants to render again for another reason has api.ui.rerenderEmail.
 */
export function pluginRenderKey(email: Email | null | undefined): string | null {
  if (!email) return null;
  const contentType = email.headers?.['content-type'] ?? email.headers?.['Content-Type'] ?? '';
  const bodyLengths = Object.values(email.bodyValues ?? {}).map((part) => part.value?.length ?? 0);
  return JSON.stringify([
    email.sourceClientAccountId ?? '',
    email.id,
    email.blobId ?? '',
    contentType,
    email.bodyStructure ? 1 : 0,
    email.bodyValues ? bodyLengths : null,
    email.attachments?.length ?? null,
  ]);
}

/**
 * Crypto-plugin body takeover (S/MIME, PGP, ...). A privileged crypto plugin
 * can fetch the raw message via api.jmap.fetchBlob, decrypt or verify it, and
 * return a replaced body through the onRenderEmailBody hook; the host stays
 * crypto-agnostic and the plugin shows its status in its email-banner slot.
 * Used by the reader and by every unfolded conversation message, so a
 * message a plugin decrypts in the one also shows decrypted in the other
 * (#902). Re-runs when a plugin calls api.ui.rerenderEmail, e.g. after the
 * user unlocked a key, and not when only the object changes (see
 * pluginRenderKey). A body belongs to the message it was rendered for:
 * another message shows none until its own render is back, and neither does
 * the same one opened again. While it stays open its body stays until the
 * new answer.
 */
export function usePluginRenderedBody(email: Email | null | undefined): PluginRenderedBody {
  const key = pluginRenderKey(email);
  // A new object each time a message opens, also one that was open before.
  const opening = useMemo(() => ({ key }), [key]);
  const [result, setResult] = useQuietState<{ opening: object; body: PluginRenderedBody } | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    const bump = () => setNonce((n) => n + 1);
    window.addEventListener('plugin:rerender-email', bump);
    return () => window.removeEventListener('plugin:rerender-email', bump);
  }, []);

  useEffect(() => {
    if (!email || opening.key === null) {
      setResult(null);
      return;
    }
    // No plugin renders bodies: nothing to ask, and no async round through the
    // hook whose only outcome would be resetting state already reset.
    if (renderHooks.onRenderEmailBody.size === 0) {
      setResult(null);
      return;
    }
    let cancelled = false;
    const done = (body: PluginRenderedBody) => setResult({ opening, body });

    // Asked once the host's own rendering of the body has been drawn: the
    // question carries the whole body to each plugin, and the reader shows
    // the host's body until an answer replaces it anyway.
    const cancelAsk = afterPaint(() => void (async () => {
      try {
        const rawContentType = email.headers?.['content-type'] || email.headers?.['Content-Type'];
        const contentType = Array.isArray(rawContentType) ? rawContentType[0] : rawContentType;
        const result = await renderHooks.onRenderEmailBody.transform(
          { html: '', text: '', attachments: [] as unknown[] },
          {
            id: email.id,
            contentType,
            bodyStructure: email.bodyStructure,
            bodyValues: email.bodyValues,
            attachments: email.attachments,
            blobId: email.blobId,
            from: email.from,
          },
        ) as PluginAnswer;
        if (cancelled) return;
        if (!result || !result.handledBy) {
          done(EMPTY);
          return;
        }
        // The plugin's attachment shape, normalised into the postal-mime shape
        // the download and inline-image code already understands.
        const attachments = (Array.isArray(result.attachments) ? result.attachments : []).map((a) => ({
          filename: a.name ?? null,
          mimeType: a.type || 'application/octet-stream',
          contentId: a.cid,
          content: (a.dataUrl ? dataUrlToBytes(a.dataUrl) : null) ?? new Uint8Array(0),
        } as unknown as DecodedAttachment));
        done({
          html: typeof result.html === 'string' && result.html ? result.html : null,
          text: typeof result.text === 'string' && result.text ? result.text : null,
          attachments: attachments.length > 0 ? attachments : NO_ATTACHMENTS,
          opened: openedByPlugin(email, result),
          decryptedHtml: htmlFromEncryptedPart(email, result),
          blockExternal: result.blockExternalContent === true,
        });
      } catch (err) {
        if (cancelled) return;
        debug.error('onRenderEmailBody hook failed:', err);
        done(EMPTY);
      }
    })());

    return () => { cancelled = true; cancelAsk(); };
    // The latest message is read inside; see pluginRenderKey for what should run this again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opening, nonce, setResult]);

  return result && result.opening === opening ? result.body : EMPTY;
}
