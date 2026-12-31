"use client";

import { useCallback, useState } from "react";
import { useTranslations } from "next-intl";
import { useWopiStatus } from "@/hooks/use-wopi-status";
import { isDownloadCancelled, withDownloadProgress } from "@/lib/attachments/download-progress";
import { canDownload } from "@/lib/device-policy";
import { openOfficeAttachment, type OfficeAttachment } from "@/lib/documents/open-attachment";
import { openPreview, type OpenDocumentOptions } from "@/lib/documents/open-document";
import { isFilePreviewable } from "@/lib/file-preview";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useAuthStore } from "@/stores/auth-store";
import type { EmailBlobContext } from "@/stores/email/types";
import { useSettingsStore } from "@/stores/settings-store";
import { toast } from "@/stores/toast-store";

/** An attachment shown over the page or in the mail area. */
export interface PreviewedAttachment {
  blobId: string;
  name: string;
  type?: string;
  accountId?: string;
  client: IJMAPClient;
  /** The attachment of a message reported as phishing. */
  linksOff?: boolean;
  policyAccount?: string | null;
}

export interface AttachmentSource extends EmailBlobContext {
  /** The login whose device policy decides, where the message names none itself. */
  policyAccount?: string | null;
}

export interface OpenAttachmentOptions {
  forceDownload?: boolean;
  linksOff?: boolean;
  /** A menu entry that names a place, for a PDF, an image or a document. */
  place?: Pick<OpenDocumentOptions, "place" | "tab">;
}

/**
 * Whether the open preview is in the mail area, as "Open previews" says where the area is
 * wide enough. A file that is open stays where it is when the setting or the width changes.
 */
export function usePreviewInArea(open: boolean, fits = true): boolean {
  const wanted = useSettingsStore((state) => state.attachmentPreviewIn === "mail-area") && fits;
  const [inArea, setInArea] = useState(wanted);
  if (!open && inArea !== wanted) setInArea(wanted);
  return open && inArea;
}

/**
 * Opening a message's attachments, the same in the reader, a list row and a message tab:
 * the built-in preview, the document editor (#1047) or a download, as "Attachments open
 * in" and the account's device policy say, each from the login and account the message is in.
 */
export function useOpenAttachment() {
  const t = useTranslations();
  const wopiStatus = useWopiStatus(true);
  const [previewAttachment, setPreviewAttachment] = useState<PreviewedAttachment | null>(null);

  // With a progress toast and Cancel (lib/attachments/download-progress).
  const downloadAttachment = useCallback(async (client: IJMAPClient, { blobId, name, type }: OfficeAttachment, accountId?: string): Promise<boolean> => {
    try {
      await withDownloadProgress(
        { title: t("email_viewer.downloading"), name, cancel: t("common.cancel") },
        (transfer) => client.downloadBlob(blobId, name, type, accountId, transfer),
      );
      return true;
    } catch (error) {
      if (isDownloadCancelled(error)) {
        toast.info(t("files.download_canceled"));
        return false;
      }
      console.error("Failed to download attachment:", error);
      toast.error(t("files.download_error"));
      return false;
    }
  }, [t]);

  // In the click up to where it opens: a browser opens a window for nothing else.
  // Whether it was downloaded, and not shown.
  const openAttachment = useCallback(async (
    attachment: OfficeAttachment,
    { client, accountId, clientAccountId, policyAccount }: AttachmentSource,
    { forceDownload, linksOff, place }: OpenAttachmentOptions = {},
  ): Promise<boolean> => {
    if (!client) return false;
    const account = clientAccountId ?? policyAccount ?? null;
    // Without downloads, whatever can be previewed is, and nothing else opens.
    const previews = !!place || useSettingsStore.getState().mailAttachmentAction === "preview" || !canDownload(account ?? { client });
    if (!forceDownload && previews) {
      const options = { ...place, blockedText: t("documents.blocked_here") };
      if (isFilePreviewable(attachment.name, attachment.type)) {
        const login = clientAccountId ?? useAuthStore.getState().activeAccountId;
        const { blobId: id, ...rest } = attachment;
        // A tab or window reads from the message whether links are off; with no
        // message to read it from, a reported attachment stays over the page.
        if (login && !(linksOff && !rest.messageId) && openPreview({ kind: "attachment", id, login, owner: accountId || client.getAccountId(), ...rest }, options)) return false;
        setPreviewAttachment({ blobId: attachment.blobId, name: attachment.name, type: attachment.type, accountId, client, linksOff, policyAccount: account });
        return false;
      }
      // The editor has no way to turn a document's links off, so a reported one isn't opened in it.
      if (!linksOff && openOfficeAttachment(attachment, { status: wopiStatus, client, accountId, login: clientAccountId }, options)) return false;
    }
    return downloadAttachment(client, attachment, accountId);
  }, [wopiStatus, downloadAttachment, t]);

  const handlePreviewAttachmentDownload = useCallback(async () => {
    if (previewAttachment) await downloadAttachment(previewAttachment.client, previewAttachment, previewAttachment.accountId);
  }, [previewAttachment, downloadAttachment]);

  const getPreviewAttachmentContent = useCallback(async () => {
    if (!previewAttachment) throw new Error("No attachment selected");
    const { client, blobId, name, type, accountId } = previewAttachment;
    const blob = await client.fetchBlob(blobId, name, type, accountId);
    return { blob, contentType: type || blob.type || "application/octet-stream" };
  }, [previewAttachment]);

  return { openAttachment, previewAttachment, setPreviewAttachment, handlePreviewAttachmentDownload, getPreviewAttachmentContent };
}
