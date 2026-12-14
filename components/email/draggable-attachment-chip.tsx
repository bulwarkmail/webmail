"use client";

import { useMemo, type DragEvent, type ReactNode } from "react";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { EffectiveAttachment } from "@/hooks/use-effective-attachments";
import { useAttachmentDrag, type AttachmentDragSource } from "@/hooks/use-attachment-drag";
import { getAttachmentContentBytes } from "@/lib/decoded-attachment";
import { inertBlobType } from "@/lib/file-preview";

interface DraggableAttachmentChipProps {
  attachment: EffectiveAttachment;
  client: IJMAPClient | null;
  /** Owner accountId for the blob when it lives in a delegated/shared account. */
  accountId?: string;
  /** Login that reaches the blob, for a drop in another Bulwark window. */
  sourceAccountId?: string;
  /** JMAP account that owns the blob, for the same drop. */
  sourceJmapAccountId?: string;
  enabled: boolean;
  downloadName?: string;
  children: (dragProps: {
    draggable: boolean;
    onPointerEnter: () => void;
    onDragStart: (e: DragEvent<HTMLDivElement>) => void;
    onDragEnd: (e: DragEvent<HTMLDivElement>) => void;
    onCopyAsFile?: () => Promise<boolean>;
  }) => ReactNode;
}

/** An attachment chip that can be dragged out of the reader as a file. */
export function DraggableAttachmentChip({ attachment, client, accountId, sourceAccountId, sourceJmapAccountId, enabled, downloadName, children }: DraggableAttachmentChipProps) {
  const canCarryBlob = !!attachment.blobId && !attachment.decryptedAttachment && !attachment.tnefData;
  const source = useMemo<AttachmentDragSource>(() => ({
    name: downloadName || attachment.name || 'download',
    type: attachment.type || 'application/octet-stream',
    ...(canCarryBlob ? {
      blobId: attachment.blobId,
      size: attachment.size,
      ...(sourceAccountId ? { sourceAccountId } : {}),
      ...(sourceJmapAccountId ? { sourceJmapAccountId } : {}),
    } : {}),
    // A decrypted attachment doesn't go through the app's temporary folder or the clipboard: it
    // stays with the browser's drag, which only writes it where the user drops it.
    ...(attachment.decryptedAttachment ? {} : {
      getBlob: async () => {
        if (attachment.blobId && client) {
          return client.fetchBlob(attachment.blobId, downloadName || attachment.name || undefined, attachment.type, accountId).catch(() => null);
        }
        const bytes = attachment.tnefData;
        if (!bytes || bytes.byteLength === 0) return null;
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        return new Blob([buffer], { type: inertBlobType(attachment.type) });
      },
    }),
    getBlobUrl: async () => {
      if (attachment.blobId && client) {
        try {
          return await client.fetchBlobAsObjectUrl(attachment.blobId, downloadName || attachment.name || undefined, attachment.type, accountId);
        } catch {
          return null;
        }
      }
      if (attachment.tnefData) {
        const bytes = attachment.tnefData;
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        return URL.createObjectURL(new Blob([buffer], { type: inertBlobType(attachment.type) }));
      }
      if (attachment.decryptedAttachment) {
        const bytes = getAttachmentContentBytes(attachment.decryptedAttachment);
        if (!bytes || bytes.byteLength === 0) return null;
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        return URL.createObjectURL(new Blob([buffer], { type: inertBlobType(attachment.type) }));
      }
      return null;
    },
  }), [attachment, client, accountId, sourceAccountId, sourceJmapAccountId, canCarryBlob, downloadName]);
  const drag = useAttachmentDrag(source, enabled);
  return <>{children(drag)}</>;
}
