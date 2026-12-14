"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Attachment as DecodedAttachment } from "postal-mime";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { Attachment } from "@/lib/jmap/types";
import { normalizeCid } from "@/lib/attachment-visibility";
import { inertBlobType, toInertBlob } from "@/lib/file-preview";
import { bytesToArrayBuffer, getAttachmentContentBytes } from "@/lib/decoded-attachment";
import type { CidPart } from "@/lib/cid-part-link";

export interface CidBlobUrls {
  /** blob: URL per Content-ID (without brackets), for rewriteCidReferences. */
  urls: Record<string, string>;
  /**
   * blob: URL -> the part behind it, so a click on a link the body points at
   * a part goes through the attachment preview/download gate (openCidPartLink)
   * instead of window.open() (GHSA-xvjh-v9c6-qcvc). The Map is never replaced: a frame's
   * click handler, bound once per document, can hold it.
   */
  parts: ReadonlyMap<string, CidPart>;
}

const NO_URLS: Record<string, string> = {};
const NO_DECODED: DecodedAttachment[] = [];

/**
 * Inline cid: images as blob: URLs, fetched with authentication: the raw
 * JMAP download URLs would make the browser ask for a password. When a
 * crypto plugin decrypted the message, its own inline parts stand in for
 * the message's.
 *
 * The URLs belong to one client, owner, message and part list: the previous
 * message's set is hidden during render, before the new fetch's effect runs,
 * so a message never shows another one's pictures.
 */
export function useCidBlobUrls(
  client: IJMAPClient | null | undefined,
  accountId: string | undefined,
  emailId: string | undefined,
  attachments: Attachment[] | undefined,
  decrypted: DecodedAttachment[] = NO_DECODED,
): CidBlobUrls {
  const request = useMemo(() => ({ client, accountId, emailId, attachments, decrypted }),
    [client, accountId, emailId, attachments, decrypted]);
  const [result, setResult] = useState<{ request: typeof request; urls: Record<string, string> } | null>(null);
  const partsRef = useRef(new Map<string, CidPart>());

  useEffect(() => {
    let cancelled = false;
    const objectUrls: string[] = [];
    const parts = partsRef.current;
    const done = (urls: Record<string, string>) => setResult({ request, urls });
    const revoke = () => {
      cancelled = true;
      objectUrls.forEach((url) => {
        URL.revokeObjectURL(url);
        parts.delete(url);
      });
    };

    const decryptedCidAttachments = request.decrypted.filter((att) => att.contentId);
    if (decryptedCidAttachments.length > 0) {
      const urls: Record<string, string> = {};
      decryptedCidAttachments.forEach((att) => {
        const bytes = getAttachmentContentBytes(att);
        if (!bytes) return;
        const cidValue = normalizeCid(att.contentId!);
        // Sender-typed part: never let a script-bearing MIME type reach a
        // blob: URL in our origin (GHSA-xvjh-v9c6-qcvc).
        const blob = new Blob([bytesToArrayBuffer(bytes)], { type: inertBlobType(att.mimeType) });
        const objectUrl = URL.createObjectURL(blob);
        urls[cidValue] = objectUrl;
        objectUrls.push(objectUrl);
        parts.set(objectUrl, { name: att.filename || cidValue, type: att.mimeType, blob });
      });
      done(urls);
      return revoke;
    }

    const { client: blobClient, accountId: owner } = request;
    const cidAttachments = (request.attachments ?? []).filter((att) => att.cid && att.blobId);
    // Nothing to fetch: no state to set either, a request without a result shows none.
    if (!blobClient || cidAttachments.length === 0) return;

    (async () => {
      const urls: Record<string, string> = {};
      // Stalwart counts downloads against maxConcurrentRequests: take half of
      // them, so the app's own requests keep the rest (#2071).
      const limit = blobClient.getMaxConcurrentRequests?.();
      const workers = typeof limit === 'number' && limit > 0 ? Math.max(1, Math.floor(limit / 2)) : 2;
      const pending = [...cidAttachments];
      const fetchOne = async (att: Attachment) => {
        const cidValue = normalizeCid(att.cid!);
        try {
          // The download URL echoes the sender-declared Content-Type back as
          // the Blob type; re-type anything that could execute as our origin
          // before it becomes a blob: URL (GHSA-xvjh-v9c6-qcvc).
          const blob = toInertBlob(await blobClient.fetchBlob(att.blobId, att.name || 'inline', att.type, owner));
          const objectUrl = URL.createObjectURL(blob);
          if (!cancelled) {
            urls[cidValue] = objectUrl;
            objectUrls.push(objectUrl);
            parts.set(objectUrl, { name: att.name || cidValue, type: att.type, blob });
          } else {
            URL.revokeObjectURL(objectUrl);
          }
        } catch (err) {
          // The image shows as the placeholder; say why, or the failure is invisible.
          console.warn(`Failed to fetch inline image cid:${cidValue}:`, err);
        }
      };
      await Promise.all(Array.from({ length: Math.min(workers, pending.length) }, async () => {
        for (let att = pending.shift(); att && !cancelled; att = pending.shift()) await fetchOne(att);
      }));
      if (!cancelled) done(urls);
    })();

    return revoke;
  }, [request]);

  const urls = result?.request === request ? result.urls : NO_URLS;
  return useMemo(() => ({ urls, parts: partsRef.current }), [urls]);
}
