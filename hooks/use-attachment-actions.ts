"use client";

import { useCallback, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import type { Email } from "@/lib/jmap/types";
import { emailKeyFor } from "@/lib/thread-utils";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { EmailBlobContext } from "@/stores/email/types";
import type { AttachmentInfo, AttachmentPreview } from "@/lib/plugin-types";
import { attachmentDownloadFilename, attachmentsBundleFilename, DEFAULT_ATTACHMENT_TEMPLATE, renamedAttachmentFilename } from "@/lib/download-filename";
import { getAttachmentDisplayName } from "@/lib/attachment-name";
import { getAttachmentContentBytes } from "@/lib/decoded-attachment";
import { inertBlobType, isFilePreviewable, isMimeTypeSafeForInlinePreview } from "@/lib/file-preview";
import { openPreviewInNewWindow } from "@/lib/standalone-display";
import { downloadAllowed, saveBlobAs } from "@/lib/download-guard";
import { isDownloadCancelled } from "@/lib/attachments/download-progress";
import { createUniqueNamer, pickFolder, saveFilesToFolder, type FolderHandle } from "@/lib/attachments/save-to-folder";
import { emailHooks } from "@/lib/plugin-hooks";
import { useSettingsStore } from "@/stores/settings-store";
import { toast } from "@/stores/toast-store";
import type { EffectiveAttachment } from "@/hooks/use-effective-attachments";
import type { InAppBlob } from "@/components/email/in-app-blob-preview";

/** The name a saved copy of an attachment gets in a zip or a folder. */
function attachmentCopyName(attachment: EffectiveAttachment): string {
  if (attachment.renamed && attachment.name) return renamedAttachmentFilename(attachment.name);
  return getAttachmentDisplayName(attachment.name, attachment.type);
}

interface AttachmentActionsInput {
  email: Email | null | undefined;
  /** The attachments as the reader lists them, renamed ones under their new name. */
  attachments: EffectiveAttachment[];
  blobClient: IJMAPClient | null | undefined;
  blobAccountId: string | undefined;
  /** "No downloads" (device policy): whatever can be previewed is, and nothing else opens. */
  downloadsOff: boolean;
  /** The host's download or preview of a JMAP part; resolves to false when it did not download. */
  onDownloadAttachment?: (blobId: string, name: string, type?: string, forceDownload?: boolean, source?: EmailBlobContext) => void | Promise<boolean>;
  /** Shows a part held as a Blob in the app (useInAppBlobPreview). */
  showInApp: (blob: InAppBlob) => void;
}

/**
 * The reader's attachment actions: open (a preview or a download, as
 * Settings > Attachments and the device policy say), download, download all
 * as a zip and save all into a folder, each under the name the download
 * settings give it. Parts decoded in the browser (TNEF, decrypted, attached
 * messages) are saved from their bytes; the rest goes to the host.
 */
export function useAttachmentActions({ email, attachments, blobClient, blobAccountId, downloadsOff, onDownloadAttachment, showInApp }: AttachmentActionsInput) {
  const t = useTranslations('email_viewer');
  const tFiles = useTranslations('files');
  const tWindows = useTranslations('pwaWindows');
  const mailAttachmentAction = useSettingsStore((state) => state.mailAttachmentAction);
  const attachmentDownloadTemplate = useSettingsStore((state) => state.attachmentDownloadTemplate) || DEFAULT_ATTACHMENT_TEMPLATE;
  const filenameSpaceReplacement = useSettingsStore((state) => state.filenameSpaceReplacement);
  const filenameLowercase = useSettingsStore((state) => state.filenameLowercase);
  const filenameStripDiacritics = useSettingsStore((state) => state.filenameStripDiacritics);
  const filenameCollapseSeparators = useSettingsStore((state) => state.filenameCollapseSeparators);
  const attachmentFilenameOptions = useMemo(() => ({
    template: attachmentDownloadTemplate,
    spaceReplacement: filenameSpaceReplacement,
    lowercase: filenameLowercase,
    stripDiacritics: filenameStripDiacritics,
    collapseSeparators: filenameCollapseSeparators,
  }), [attachmentDownloadTemplate, filenameSpaceReplacement, filenameLowercase, filenameStripDiacritics, filenameCollapseSeparators]);
  // The reader stays mounted from message to message: a zip or folder save
  // in progress belongs to the message it was started on, and the next
  // message's buttons stay free.
  const shownKey = email ? emailKeyFor(email) : '';
  const [downloadingFor, setDownloadingFor] = useState<ReadonlySet<string>>(() => new Set());
  const isDownloadingAll = downloadingFor.has(shownKey);

  const resolveAttachmentName = useCallback(
    (attachment: EffectiveAttachment) => {
      // The user typed this name: no template, no transforms.
      if (attachment.renamed && attachment.name) return renamedAttachmentFilename(attachment.name);
      const fallback = attachment.name || 'download';
      if (!email) return fallback;
      return attachmentDownloadFilename(email, { name: attachment.name, type: attachment.type }, attachmentFilenameOptions) || fallback;
    },
    [email, attachmentFilenameOptions],
  );

  const handleEffectiveAttachmentOpen = useCallback(async (attachment: EffectiveAttachment) => {
    const isPreviewable = isFilePreviewable(attachment.name || undefined, attachment.type);
    // Blob URLs inherit our origin; script-bearing MIME types (text/html,
    // image/svg+xml, etc.) would execute as the webmail origin if opened
    // top-level. Force the download path for anything not on the inert allowlist.
    // With downloads turned off, a click previews whatever can be previewed.
    const opensPreview = isPreviewable
      && (mailAttachmentAction === 'preview' || downloadsOff)
      && isMimeTypeSafeForInlinePreview(attachment.type);

    const downloadName = resolveAttachmentName(attachment);

    const info: AttachmentInfo = {
      name: attachment.name || '',
      type: attachment.type,
      size: attachment.size,
      blobId: attachment.blobId,
      emailId: email?.id,
    };

    if (attachment.blobId && onDownloadAttachment) {
      const downloaded = await onDownloadAttachment(attachment.blobId, downloadName, attachment.type);
      if (downloaded !== false) emailHooks.onAttachmentDownload.emit(info);
      return;
    }

    // Handle TNEF-extracted attachments
    if (attachment.tnefData) {
      const buffer = attachment.tnefData.buffer.slice(
        attachment.tnefData.byteOffset,
        attachment.tnefData.byteOffset + attachment.tnefData.byteLength,
      ) as ArrayBuffer;
      // The MIME tag inside winmail.dat is free text: the Blob gets the
      // inline-safe list's own type or octet-stream, never the tag itself.
      const blob = new Blob([buffer], { type: inertBlobType(attachment.type) });

      if (opensPreview) {
        const objectUrl = URL.createObjectURL(blob);
        const transformed = await emailHooks.onAttachmentPreview.transform({ previewUrl: objectUrl } as AttachmentPreview, info);
        const previewUrl = transformed.previewUrl || objectUrl;
        if (!openPreviewInNewWindow(previewUrl, email, previewUrl === objectUrl ? blob : undefined)) {
          showInApp({ name: attachment.name || downloadName, downloadName, blob, contentType: blob.type });
        }
        setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
      } else if (downloadAllowed('attachment', email)) {
        emailHooks.onAttachmentDownload.emit(info);
        // A download gets an object URL of its own (lib/download-guard.ts).
        saveBlobAs(blob, downloadName, { kind: 'attachment', subject: email });
      }
      return;
    }

    if (!attachment.decryptedAttachment) {
      return;
    }

    const bytes = getAttachmentContentBytes(attachment.decryptedAttachment);
    if (!bytes || bytes.byteLength === 0) {
      return;
    }

    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    // A part of an attached or decrypted message: its type is the sender's text.
    const blob = new Blob([buffer], { type: inertBlobType(attachment.type) });

    if (opensPreview) {
      const objectUrl = URL.createObjectURL(blob);
      const transformed = await emailHooks.onAttachmentPreview.transform({ previewUrl: objectUrl } as AttachmentPreview, info);
      const previewUrl = transformed.previewUrl || objectUrl;
      if (!openPreviewInNewWindow(previewUrl, email, previewUrl === objectUrl ? blob : undefined)) {
        showInApp({ name: attachment.name || downloadName, downloadName, blob, contentType: blob.type });
      }
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    } else if (downloadAllowed('attachment', email)) {
      emailHooks.onAttachmentDownload.emit(info);
      saveBlobAs(blob, downloadName, { kind: 'attachment', subject: email });
    }
  }, [mailAttachmentAction, downloadsOff, onDownloadAttachment, email, resolveAttachmentName, showInApp]);

  const handleEffectiveAttachmentDownload = useCallback((attachment: EffectiveAttachment) => {
    if (!downloadAllowed('attachment', email)) return;
    const downloadName = resolveAttachmentName(attachment);
    const info: AttachmentInfo = {
      name: attachment.name || '',
      type: attachment.type,
      size: attachment.size,
      blobId: attachment.blobId,
      emailId: email?.id,
    };
    emailHooks.onAttachmentDownload.emit(info);
    if (attachment.blobId && onDownloadAttachment) {
      void onDownloadAttachment(attachment.blobId, downloadName, attachment.type, true);
      return;
    }

    if (attachment.tnefData) {
      const buffer = attachment.tnefData.buffer.slice(
        attachment.tnefData.byteOffset,
        attachment.tnefData.byteOffset + attachment.tnefData.byteLength,
      ) as ArrayBuffer;
      const blob = new Blob([buffer], { type: attachment.type || 'application/octet-stream' });
      saveBlobAs(blob, downloadName, { kind: 'attachment', subject: email });
      return;
    }

    if (!attachment.decryptedAttachment) return;
    const bytes = getAttachmentContentBytes(attachment.decryptedAttachment);
    if (!bytes || bytes.byteLength === 0) return;
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const blob = new Blob([buffer], { type: attachment.type || 'application/octet-stream' });
    saveBlobAs(blob, downloadName, { kind: 'attachment', subject: email });
  }, [onDownloadAttachment, email, resolveAttachmentName]);

  // An attachment's content for "download all" and "save all": fetched
  // through the JMAP client when it is blob-backed, the already decoded bytes
  // for S/MIME-decrypted and TNEF-extracted ones. Null when it has none.
  const readAttachmentContent = useCallback(async (attachment: EffectiveAttachment, name: string): Promise<Blob | Uint8Array<ArrayBuffer> | null> => {
    if (attachment.blobId && blobClient) {
      return blobClient.fetchBlob(attachment.blobId, attachment.name || name, attachment.type, blobAccountId);
    }
    if (attachment.tnefData) return attachment.tnefData as Uint8Array<ArrayBuffer>;
    if (attachment.decryptedAttachment) {
      const bytes = getAttachmentContentBytes(attachment.decryptedAttachment);
      if (bytes && bytes.byteLength > 0) return bytes as Uint8Array<ArrayBuffer>;
    }
    return null;
  }, [blobClient, blobAccountId]);

  // Bundle every attachment of this email into a single .zip and download it.
  // Individual failures are skipped so a single bad blob doesn't sink the
  // whole archive.
  const handleDownloadAllAttachments = useCallback(async () => {
    if (isDownloadingAll || attachments.length === 0) return;
    if (!downloadAllowed('attachment', email)) return;
    const key = shownKey;
    setDownloadingFor((now) => new Set(now).add(key));
    try {
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();
      // Zip entries must be unique.
      const uniqueName = createUniqueNamer();

      let added = 0;
      for (const attachment of attachments) {
        const entryName = uniqueName(attachmentCopyName(attachment));
        try {
          const content = await readAttachmentContent(attachment, entryName);
          if (content) {
            zip.file(entryName, content);
            added++;
          }
        } catch {
          // Skip individual failures; remaining attachments still bundle.
        }
      }

      if (added === 0) {
        toast.error(tFiles('download_error'));
        return;
      }

      const zipBlob = await zip.generateAsync({ type: 'blob', mimeType: 'application/zip' });
      // The policy may have changed while the attachments were fetched.
      if (!saveBlobAs(zipBlob, attachmentsBundleFilename(email), { kind: 'attachment', subject: email })) return;
      const omitted = attachments.length - added;
      if (omitted > 0) toast.warning(t('download_all_partial', { count: omitted }));
    } catch (error) {
      console.error('Failed to download attachments:', error);
      toast.error(tFiles('download_error'));
    } finally {
      setDownloadingFor((now) => {
        const next = new Set(now);
        next.delete(key);
        return next;
      });
    }
  }, [isDownloadingAll, attachments, readAttachmentContent, email, shownKey, t, tFiles]);

  // Save every attachment into a folder the user picks. These writes don't
  // pass saveBlobAs, so the device policy is asked here: before the picker,
  // and before each file. A browser that refuses the picker gets the zip.
  const handleSaveAllToFolder = useCallback(async () => {
    if (isDownloadingAll || attachments.length === 0) return;
    if (!downloadAllowed('attachment', email)) return;
    let folder: FolderHandle;
    try {
      folder = await pickFolder();
    } catch (error) {
      if (!isDownloadCancelled(error)) void handleDownloadAllAttachments();
      return;
    }
    const key = shownKey;
    setDownloadingFor((now) => new Set(now).add(key));
    try {
      const result = await saveFilesToFolder(
        folder,
        attachments.map((attachment) => {
          const name = attachmentCopyName(attachment);
          return { name, read: () => readAttachmentContent(attachment, name) };
        }),
        () => downloadAllowed('attachment', email),
      );
      if (result.saved === result.total) {
        toast.success(tWindows('saved_all', { count: result.saved, folder: result.folder }));
      } else if (result.saved > 0) {
        toast.warning(tWindows('saved_partial', { saved: result.saved, total: result.total, folder: result.folder }));
      } else if (result.stopped !== 'policy') {
        // The policy said why itself.
        toast.error(tWindows('save_failed', { folder: result.folder }));
      }
    } finally {
      setDownloadingFor((now) => {
        const next = new Set(now);
        next.delete(key);
        return next;
      });
    }
  }, [isDownloadingAll, attachments, readAttachmentContent, handleDownloadAllAttachments, email, shownKey, tWindows]);

  return {
    resolveName: resolveAttachmentName,
    open: handleEffectiveAttachmentOpen,
    download: handleEffectiveAttachmentDownload,
    downloadAll: handleDownloadAllAttachments,
    saveAllToFolder: handleSaveAllToFolder,
    downloadingAll: isDownloadingAll,
  };
}
