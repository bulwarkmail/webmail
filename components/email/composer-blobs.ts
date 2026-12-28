import { parseHtmlSafely } from "@/lib/email-text";
import { INLINE_IMAGE_PLACEHOLDER } from "@/lib/email-composer-utils";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useAuthStore } from "@/stores/auth-store";
import type { ComposerAttachment } from "@/components/email/composer-attachments";
import { base64ToBytes } from '@/lib/base64url';

/**
 * An image in the body: dropped or pasted into this composer (`uploadedAt`
 * set, its blob expires), or a quoted original's inline part. The body holds
 * it as a data: URL tagged with its cid until the send.
 */
export type InlineImage = {
  cid: string;
  blobId: string;
  type: string;
  name: string;
  size: number;
  dataUrl: string;
  sourceAccountId?: string;
  sourceJmapAccountId?: string;
  uploadedAt?: number;
};

// Inline image uploads younger than this are sent as they are. RFC 8620 §6.1
// asks servers to keep an upload for an hour, but Stalwart's uploadTtl can be
// set much lower (a minute on the server in #1243).
const INLINE_UPLOAD_REFRESH_MS = 30 * 1000;

const EMBEDDED_IMAGE = /^data:(image\/(?:png|jpeg|gif|webp));base64,/i;

type BlobPart = { blobId: string; name: string; type: string; sourceAccountId?: string; sourceJmapAccountId?: string };

/**
 * The original message's blobs are scoped to its login and JMAP owner. This
 * copies them into the account the message goes out from (`target`, the
 * client of `login`; `targetAccountId` within it) before Email/set:
 * attachments part by part through `onCopied`, so a failure further on does
 * not copy one again on the retry, and the quoted inline images `inlineCids`
 * names, in place.
 */
export async function copyForeignBlobs({ target, login, targetAccountId, attachments, inlineImages, inlineCids, onCopied }: {
  target: IJMAPClient;
  login: string;
  targetAccountId?: string;
  attachments: ComposerAttachment[];
  inlineImages: InlineImage[];
  inlineCids?: ReadonlySet<string>;
  onCopied: (att: ComposerAttachment, copied: ComposerAttachment) => void;
}): Promise<void> {
  const isForeign = (owner?: string) => !!owner && owner !== login;
  const copyBlob = async (part: BlobPart) => {
    const source = isForeign(part.sourceAccountId)
      ? useAuthStore.getState().getClientForAccount(part.sourceAccountId!)
      : target;
    if (!source) throw new Error(`No connected client for account ${part.sourceAccountId}`);
    const owner = part.sourceJmapAccountId;
    const buffer = owner
      ? await source.fetchBlobArrayBuffer(part.blobId, part.name, part.type, owner)
      : await source.fetchBlobArrayBuffer(part.blobId, part.name, part.type);
    const file = new File([buffer], part.name, { type: part.type });
    const { blobId } = owner && targetAccountId
      ? await target.uploadBlob(file, targetAccountId)
      : await target.uploadBlob(file);
    return blobId;
  };

  for (const att of attachments) {
    if (!att.blobId || att.uploading) continue;
    const owner = att.sourceJmapAccountId;
    if (!isForeign(att.sourceAccountId) && (!owner || owner === targetAccountId)) continue;
    const blobId = await copyBlob({ ...att, blobId: att.blobId });
    onCopied(att, { ...att, blobId, sourceAccountId: login, sourceJmapAccountId: owner ? targetAccountId : undefined });
  }

  if (!inlineCids?.size) return;
  for (const entry of inlineImages) {
    if (!inlineCids.has(entry.cid)) continue;
    const owner = entry.sourceJmapAccountId;
    if (!isForeign(entry.sourceAccountId) && (!owner || owner === targetAccountId)) continue;
    entry.blobId = await copyBlob(entry);
    entry.sourceAccountId = login;
    entry.sourceJmapAccountId = owner ? targetAccountId : undefined;
  }
}

/**
 * An uploaded blob is only kept for a while when nothing references it
 * (RFC 8620 §6.1). Attachments are re-pointed at the saved draft's parts
 * after each save, but images dropped into the body are saved as data: URLs
 * and only go out as parts at send time, so unless they were uploaded just
 * now they are uploaded again from the copy in memory (#1243).
 */
export async function refreshInlineUploads(target: IJMAPClient, inlineImages: InlineImage[], inlineCids: ReadonlySet<string>): Promise<void> {
  for (const entry of inlineImages) {
    if (!inlineCids.has(entry.cid) || !entry.uploadedAt || !entry.dataUrl) continue;
    if (Date.now() - entry.uploadedAt < INLINE_UPLOAD_REFRESH_MS) continue;
    const bytes = base64ToBytes(entry.dataUrl.slice(entry.dataUrl.indexOf(',') + 1));
    const { blobId } = await target.uploadBlob(new File([bytes], entry.name, { type: entry.type }));
    entry.blobId = blobId;
    entry.uploadedAt = Date.now();
  }
}

/**
 * Pictures the body embeds that this composer holds no blob for: those of a
 * re-opened draft, which was saved with their data: URLs, and those a block
 * drew itself (file-links.ts). Uploaded and added to `known`, so they go out
 * as inline parts: Gmail and Outlook show no data: URL.
 */
export async function adoptEmbeddedImages(target: IJMAPClient, html: string, known: InlineImage[]): Promise<void> {
  if (!html.includes('data-cid')) return;
  const missing = new Map<string, { dataUrl: string; name: string | null }>();
  parseHtmlSafely(html).querySelectorAll('img[data-cid]').forEach((img) => {
    const cid = img.getAttribute('data-cid')!;
    const src = img.getAttribute('src') ?? '';
    if (cid && src !== INLINE_IMAGE_PLACEHOLDER && EMBEDDED_IMAGE.test(src) && !known.some((entry) => entry.cid === cid)) {
      missing.set(cid, { dataUrl: src, name: img.getAttribute('data-inline-name') });
    }
  });
  await Promise.all(Array.from(missing, async ([cid, { dataUrl, name }]) => {
    const type = EMBEDDED_IMAGE.exec(dataUrl)![1].toLowerCase();
    const file = new File([base64ToBytes(dataUrl.slice(dataUrl.indexOf(',') + 1))], name || `image.${type.slice('image/'.length)}`, { type });
    const { blobId } = await target.uploadBlob(file);
    known.push({ cid, blobId, type, name: file.name, size: file.size, dataUrl, uploadedAt: Date.now() });
  }));
}

/**
 * The body as it is sent: data: URLs of the images in `known` (tagged with
 * data-cid) rewritten into cid: references, so recipient clients that strip
 * data URIs can still render them, and those images as inline parts.
 */
export function rewriteInlineImages(html: string, known: InlineImage[]): {
  html: string;
  attachments: Array<{ blobId: string; name: string; type: string; size: number; disposition: 'inline'; cid: string }>;
} {
  const doc = parseHtmlSafely(`<body>${html}</body>`);
  const used = new Map<string, InlineImage>();

  if (known.length > 0) {
    doc.querySelectorAll('img[data-cid]').forEach((img) => {
      const cid = img.getAttribute('data-cid');
      if (!cid) return;
      const entry = known.find((e) => e.cid === cid);
      if (!entry) return;
      img.setAttribute('src', `cid:${cid}`);
      img.removeAttribute('data-cid');
      img.removeAttribute('data-inline-name');
      used.set(cid, entry);
    });
  }

  // Recipient mail clients apply default <p> margins inside table cells,
  // inflating row height. Tiptap wraps cell text in <p>, so force margin:0
  // to match the composer's tight rows.
  doc.querySelectorAll('td > p, th > p').forEach((p) => {
    const existing = p.getAttribute('style') || '';
    p.setAttribute('style', `margin:0;${existing}`);
  });

  return {
    html: doc.body.innerHTML,
    attachments: Array.from(used.values()).map((e) => ({
      blobId: e.blobId,
      name: e.name,
      type: e.type,
      size: e.size,
      disposition: 'inline' as const,
      cid: e.cid,
    })),
  };
}
