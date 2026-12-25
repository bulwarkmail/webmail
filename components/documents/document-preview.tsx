"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { FilePreviewModal } from "@/components/files/file-preview-modal";
import { isDownloadCancelled, withDownloadProgress } from "@/lib/attachments/download-progress";
import { nodeIdFor } from "@/lib/documents/resolve-document";
import type { OpenableDocument } from "@/lib/documents/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useAuthStore } from "@/stores/auth-store";
import { toast } from "@/stores/toast-store";

/** Where the bytes are now: a file's change with each save, an attachment's never. */
async function blobOf(client: IJMAPClient, doc: OpenableDocument): Promise<{ blobId: string; type?: string }> {
  if (doc.kind === "attachment") return { blobId: doc.id, type: doc.type };
  const [node] = await client.getFileNodes([nodeIdFor(client, doc)]);
  if (!node?.blobId) throw new Error("The file is gone");
  return { blobId: node.blobId, type: node.type };
}

/** A PDF or an image in a tab or window of its own, read through the login it was opened from. */
export function DocumentPreview({ doc, onClose }: { doc: OpenableDocument; onClose: () => void }) {
  const t = useTranslations();
  const { kind, id, login, owner, name, type } = doc;
  const client = useAuthStore((s) => s.getClientForAccount(login));
  const read = useCallback(async () => {
    if (!client) throw new Error("Its login is not connected");
    const blob = await blobOf(client, { kind, id, login, owner, name, type });
    const content = await client.fetchBlob(blob.blobId, name, blob.type, owner);
    return { blob: content, contentType: blob.type || content.type || "application/octet-stream" };
  }, [client, kind, id, login, owner, name, type]);
  const download = async () => {
    if (!client) return;
    try {
      const blob = await blobOf(client, doc);
      await withDownloadProgress(
        { title: t("email_viewer.downloading"), name, cancel: t("common.cancel") },
        (transfer) => client.downloadBlob(blob.blobId, name, blob.type, owner, transfer),
      );
    } catch (error) {
      if (isDownloadCancelled(error)) toast.info(t("files.download_canceled"));
      else toast.error(t("files.download_error"));
    }
  };
  return <FilePreviewModal name={name} onClose={onClose} onDownload={download} getFileContent={read} policyAccount={login} layer="pane" />;
}
