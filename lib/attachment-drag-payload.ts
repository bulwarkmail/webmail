/**
 * The token an attachment carries when it is dragged to another Bulwark
 * window. Chromium does not hand a `File` made in `dragstart` to the page
 * that receives the drop (crbug 40853586), but it does carry custom drag
 * data. The token names a blob both windows can reach, so the receiving
 * composer can attach it without transferring the bytes again.
 */
export const ATTACHMENT_DRAG_MIME = "application/x-bulwark-attachment";

export interface AttachmentDragPayload {
  /** JMAP blob id of the attachment, in `sourceJmapAccountId`. */
  blobId: string;
  name: string;
  type: string;
  size: number;
  /** Login that reaches the blob (the sending window's client). */
  sourceAccountId?: string;
  /** JMAP account that owns the blob, when it is a shared or delegated one. */
  sourceJmapAccountId?: string;
}

const BLOB_ID = /^[A-Za-z0-9_-]{1,255}$/;

/** Parse and check a token from another window. Anything malformed is ignored. */
export function parseAttachmentDragPayload(raw: string | null | undefined): AttachmentDragPayload | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const value = parsed as Record<string, unknown>;
  if (typeof value.blobId !== "string" || !BLOB_ID.test(value.blobId)) return null;
  if (typeof value.name !== "string" || value.name.length === 0 || value.name.length > 1024) return null;
  if (typeof value.type !== "string" || value.type.length === 0 || value.type.length > 255) return null;
  if (typeof value.size !== "number" || !Number.isFinite(value.size) || value.size < 0) return null;
  const sourceAccountId = typeof value.sourceAccountId === "string"
    && value.sourceAccountId.length > 0 && value.sourceAccountId.length <= 255
    ? value.sourceAccountId : undefined;
  const sourceJmapAccountId = typeof value.sourceJmapAccountId === "string"
    && value.sourceJmapAccountId.length > 0 && value.sourceJmapAccountId.length <= 255
    ? value.sourceJmapAccountId : undefined;
  if (value.sourceAccountId !== undefined && sourceAccountId === undefined) return null;
  if (value.sourceJmapAccountId !== undefined && sourceJmapAccountId === undefined) return null;
  return {
    blobId: value.blobId,
    name: value.name,
    type: value.type,
    size: Math.floor(value.size),
    ...(sourceAccountId ? { sourceAccountId } : {}),
    ...(sourceJmapAccountId ? { sourceJmapAccountId } : {}),
  };
}

/** Whether a drag carries an attachment token, without reading its protected data. */
export function hasAttachmentDrag(types: readonly string[] | undefined): boolean {
  return !!types?.includes(ATTACHMENT_DRAG_MIME);
}

/** Read the token at drop time. During dragover the browser keeps it empty. */
export function attachmentDragPayloadFromDataTransfer(
  transfer: DataTransfer | null | undefined,
): AttachmentDragPayload | null {
  if (!transfer || !hasAttachmentDrag(Array.from(transfer.types ?? []))) return null;
  return parseAttachmentDragPayload(transfer.getData(ATTACHMENT_DRAG_MIME));
}
