import { isInlineImage, isReportPart, normalizeCid } from "@/lib/attachment-visibility";
import { unnamedAttachmentName } from "@/lib/attachment-name";

export type ComposerAttachment = {
  /**
   * Which file this is, while the composer is open: new for every file the
   * user adds, kept when a save or a copy re-points its blobId. A file put
   * in the place of another with the same name, type and size is another
   * one. Absent on parts a draft or forward started with.
   */
  key?: string;
  file?: File;
  // The desktop app's Edit: which session's file this is. See useComposerEdits.
  editSessionId?: string;
  // Login whose server holds `blobId`, set for parts of the original message
  // on a forward - the message may go out through another account, which
  // cannot resolve them. See rehomeForeignBlobs.
  sourceAccountId?: string;
  // JMAP owner of a forwarded part within that login.
  sourceJmapAccountId?: string;
  // From a message marked as phishing: stays out of the desktop app's Edit.
  editBlocked?: boolean;
  name: string;
  type: string;
  size: number;
  blobId?: string;
  uploading?: boolean;
  /**
   * Transferred share of the upload, 0-100. Set while `uploading` when the
   * transport reports byte progress: the stock path via the JMAP client's
   * `onProgress`, a plugin offload via the staged-file-id registry
   * (`lib/upload-progress.ts`). Absent when nothing has reported yet, in
   * which case the chip falls back to its indeterminate bar.
   */
  progress?: number;
  error?: boolean;
  /** The server won't take it: a plugin may still put it somewhere else and leave a link. */
  tooLarge?: 'file' | 'total';
  abortController?: AbortController;
  // Carried through for parts hydrated from an existing draft so inline
  // (cid-referenced) parts survive a save/send round-trip intact.
  cid?: string;
  disposition?: 'attachment' | 'inline';
  // blobId points at a MIME part of the current server draft rather than a
  // stable upload blob. Part blobs die with the draft version that owns them,
  // so these must be re-resolved against the new version after every save -
  // otherwise the next save references dead blobs and fails (#849).
  fromDraftPart?: boolean;
};

/** An attachment as a draft's state records it: a blob on the server, no local file. */
export type DraftAttachmentRef = {
  blobId: string;
  name?: string;
  type?: string;
  size: number;
  cid?: string;
  disposition?: string;
  sourceAccountId?: string;
  sourceJmapAccountId?: string;
  editBlocked?: boolean;
};

/**
 * The attachments of a re-opened draft (or a compose tab restored from saved
 * state), from their blobId references. They are all treated as draft-part
 * blobs and re-resolved after the first save - part blobs die with the draft
 * version that owns them. Inline (cid) parts are kept, cid and all, rather
 * than filtered: dropping them would strip the parts the body's cid: refs
 * point at on the next save (#849).
 */
export function attachmentsFromDraft(list: DraftAttachmentRef[]): ComposerAttachment[] {
  return list
    .filter(att => !!att.blobId)
    .map(att => ({
      name: att.name || unnamedAttachmentName(att.type),
      type: att.type || 'application/octet-stream',
      size: att.size,
      blobId: att.blobId,
      ...(att.cid ? { cid: att.cid } : {}),
      ...(att.disposition === 'inline' ? { disposition: 'inline' as const } : {}),
      // A forward stashed before its first save still holds the original
      // account's blobs: keep the tag so they are copied before saving.
      ...(att.sourceAccountId ? { sourceAccountId: att.sourceAccountId } : {}),
      ...(att.sourceJmapAccountId ? { sourceJmapAccountId: att.sourceJmapAccountId } : {}),
      ...(att.editBlocked ? { editBlocked: true } : {}),
      fromDraftPart: true,
    }));
}

/**
 * The files among a message's parts, as a forward or a reply with attachments
 * takes them over. Images the quote embeds (`embeddedCids`) stay out, and so
 * does an inline image the original's own body refers to (`originalCids`, null
 * while that body isn't known), such as a logo a plain-text quote has no place
 * for. An inline image the original never uses goes along: the reader lists it
 * as well (isEmbeddedInBody). A part's cid may still carry angle brackets while `embeddedCids`
 * (parsed from the body) never does. The cid test covers parts the
 * type/disposition test misses - Foxmail embeds inline images as octet-stream
 * with no inline disposition (#543). A bounce's delivery status or a
 * receipt's disposition is no file anyone attached; the reader does not list
 * it, so it stays behind.
 */
export function attachedFiles<T extends { type?: string | null; cid?: string | null; disposition?: string | null }>(
  parts: readonly T[],
  embeddedCids: ReadonlySet<string>,
  originalCids: ReadonlySet<string> | null = embeddedCids,
): T[] {
  return parts.filter((part) => !isReportPart(part.type) && !(part.cid && (
    embeddedCids.has(normalizeCid(part.cid)) ||
    (isInlineImage(part) && (!originalCids || originalCids.has(normalizeCid(part.cid))))
  )));
}

/**
 * The original's parts a forward, or a reply with attachments, starts with.
 * `embeddedCids` are the cids the quoted body renders as <img>; the send path
 * re-attaches those inline, so listing them here would duplicate them.
 * `originalCids` are those the original's own HTML refers to (attachedFiles).
 * `login` and `owner` say where the original's parts live (the login holding
 * it, the JMAP account owning it).
 */
export function attachmentsFromForward(
  parts: Array<{ blobId: string; name?: string; type: string; size: number; cid?: string; disposition?: string; sourceAccountId?: string }>,
  { embeddedCids, originalCids, login, owner, phishingMarked }: { embeddedCids: ReadonlySet<string>; originalCids?: ReadonlySet<string>; login?: string; owner?: string; phishingMarked: boolean },
): ComposerAttachment[] {
  return attachedFiles(parts, embeddedCids, originalCids)
    // A part without a name goes out under the one the reader showed
    // ("Email.eml" for the original message of a bounce).
    .map(att => ({
      name: att.name || unnamedAttachmentName(att.type),
      type: att.type || 'application/octet-stream',
      size: att.size,
      blobId: att.blobId,
      sourceAccountId: att.sourceAccountId ?? login,
      sourceJmapAccountId: !att.sourceAccountId || att.sourceAccountId === login
        ? owner
        : undefined,
      // From a message marked as phishing: stays out of the desktop app's Edit.
      ...(phishingMarked ? { editBlocked: true } : {}),
    }));
}

/**
 * Uploaded/hydrated attachments as a state snapshot records them, so a
 * remount (a Pro tab move, an unmount save) carries them across instead of
 * silently dropping them (#849). In-flight/failed uploads have no server
 * blob yet, so only their absence can be recorded.
 */
export function draftAttachmentRefs(list: ComposerAttachment[]): DraftAttachmentRef[] {
  return list
    .filter(att => att.blobId && !att.uploading && !att.error)
    .map(att => ({
      blobId: att.blobId!,
      name: att.name,
      type: att.type,
      size: att.size,
      ...(att.cid ? { cid: att.cid } : {}),
      ...(att.disposition ? { disposition: att.disposition } : {}),
      ...(att.sourceAccountId ? { sourceAccountId: att.sourceAccountId } : {}),
      ...(att.sourceJmapAccountId ? { sourceJmapAccountId: att.sourceJmapAccountId } : {}),
      ...(att.editBlocked ? { editBlocked: true } : {}),
    }));
}

/**
 * What tells one attachment from another when comparing two states of a
 * message. Not the blobId: every draft save re-points parts at the new
 * version, which would look like an edit each time.
 */
export function attachmentIdentity({ key, name, type, size, cid }: ComposerAttachment) {
  return { key: key ?? null, name, type, size, cid: cid ?? null };
}

/** Where an attachment's blob lives: the login, the JMAP owner within it, and the id. */
export function attachmentBlobKey({ sourceAccountId, sourceJmapAccountId, blobId }: ComposerAttachment): string {
  return JSON.stringify([sourceAccountId, sourceJmapAccountId, blobId]);
}

/**
 * Those of `items` that still fit in the server's limit per message
 * (maxSizeAttachmentsPerEmail) next to what is attached, in order; one that
 * doesn't fit is left out and the next ones are tried. All of them without
 * a limit (0). A file on its way elsewhere (tooLarge) takes no room.
 */
export function fitWithinTotal<T extends { size: number }>(
  items: T[],
  attached: readonly { size: number; tooLarge?: ComposerAttachment['tooLarge'] }[],
  maxTotal: number,
): T[] {
  if (maxTotal <= 0) return items;
  let total = attached.reduce((sum, att) => sum + (att.tooLarge ? 0 : att.size || 0), 0);
  return items.filter((item) => {
    if (total + item.size > maxTotal) return false;
    total += item.size;
    return true;
  });
}
