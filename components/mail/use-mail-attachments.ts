"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { Attachment, Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { isFilterEmpty, type SearchFilters } from "@/lib/jmap/search-utils";
import { peekListAttachments, requestListAttachments, type ListAttachmentSource, type LoadListAttachments } from "@/lib/list-attachments";
import { listAttachmentScope, rememberedListAttachment, rememberListAttachment } from "@/lib/list-attachment-memory";
import { realAttachments } from "@/components/email/attachment-chips";
import { isFilePreviewable } from "@/lib/file-preview";
import { isPhishingMarked } from "@/lib/phishing-links";
import { canDownload } from "@/lib/device-policy";
import { clientForLogin } from "@/lib/login-client";
import { useWopiStatus, canWopiOpen } from "@/hooks/use-wopi-status";
import { useAuthStore } from "@/stores/auth-store";
import { useAccountStore } from "@/stores/account-store";
import { useSettingsStore } from "@/stores/settings-store";
import { resolveEmailBlobContext, resolveUnstampedEmailAccountId } from "@/stores/email/routing";
import type { EmailBlobContext } from "@/stores/email/types";
import { toast } from "@/stores/toast-store";
import { isDownloadCancelled, withDownloadProgress } from "@/lib/attachments/download-progress";

interface MailAttachmentsOptions {
  client: IJMAPClient | null;
  selectedEmail: Email | null;
  viewingAccountId: string | null;
  /** The folders of the login browsed (see viewMailboxes in the mail page). */
  viewMailboxes: Mailbox[];
  selectedMailbox: string;
  searchQuery: string;
  searchFilters: SearchFilters;
  searchMailboxId: string;
}

/**
 * Opening a message's attachments, from the reader, the phone conversation or
 * a list row: the built-in preview, the office editor (#1047) or a download,
 * as "Attachments open in" and the account's device policy say, each from
 * the login and account the message is in.
 */
export function useMailAttachments({
  client, selectedEmail, viewingAccountId, viewMailboxes, selectedMailbox, searchQuery, searchFilters, searchMailboxId,
}: MailAttachmentsOptions) {
  const t = useTranslations();
  // linksOff: the attachment of a message reported as phishing.
  const [previewAttachment, setPreviewAttachment] = useState<{ blobId: string; name: string; type?: string; accountId?: string; client: IJMAPClient; linksOff?: boolean; policyAccount?: string | null } | null>(null);
  // Office attachments open read-only in the configured WOPI editor (#1047).
  const [officeAttachment, setOfficeAttachment] = useState<{ blobId: string; name: string; type?: string; size?: number; accountId: string; slot: number | null } | null>(null);
  const wopiStatus = useWopiStatus(true);

  // Resolve from the originating message, including direct shared folders.
  const resolveBlobSource = useCallback((email: typeof selectedEmail) => {
    const { client: blobClient, accountId, clientAccountId } = resolveEmailBlobContext(email, client);
    return { blobClient, accountId, clientAccountId };
  }, [client]);

  // Opens an attachment the built-in preview cannot render but the office
  // editor can (docx, odt, xlsx, ...). The launch route runs server-side with
  // one login's cookie, so it needs that login's slot and an explicit
  // accountId (the client's default one when the message is not delegated).
  const openOfficeAttachment = useCallback((
    blobClient: IJMAPClient,
    attachment: { blobId: string; name: string; type?: string; size?: number },
    accountId: string | undefined,
    clientAccountId: string | undefined,
  ): boolean => {
    if (isFilePreviewable(attachment.name, attachment.type) || !canWopiOpen(wopiStatus, attachment.name)) return false;
    const slot = clientAccountId
      ? (useAccountStore.getState().getAccountById(clientAccountId)?.cookieSlot ?? null)
      : null;
    setOfficeAttachment({ ...attachment, accountId: accountId || blobClient.getAccountId(), slot });
    return true;
  }, [wopiStatus]);

  // A download with a progress toast and Cancel (lib/attachments/download-progress).
  const downloadWithProgress = useCallback((blobClient: IJMAPClient, blobId: string, name: string, type?: string, accountId?: string) =>
    withDownloadProgress(
      { title: t("email_viewer.downloading"), name, cancel: t("common.cancel") },
      (transfer) => blobClient.downloadBlob(blobId, name, type, accountId, transfer),
    ), [t]);

  // Opening an attachment straight from a list row. Deliberately resolves
  // the blob source from that row's own email rather than the selected one:
  // in the unified inbox each row can belong to a different account, and
  // the selected message may be from another one entirely — or none.
  const handleOpenListAttachment = useCallback(async (email: Email, attachment: Attachment) => {
    const { blobClient, accountId, clientAccountId } = resolveBlobSource(email);
    const name = attachment.name;
    if (!blobClient || !name) return;
    try {
      const { mailAttachmentAction } = useSettingsStore.getState();
      // The row's own account decides (Organisation > Devices): without
      // downloads, whatever can be previewed is, and nothing else opens.
      const downloadsOff = !canDownload(clientAccountId ?? email);
      if ((mailAttachmentAction === 'preview' || downloadsOff) && isFilePreviewable(name, attachment.type)) {
        setPreviewAttachment({ blobId: attachment.blobId, name, type: attachment.type, accountId, client: blobClient, linksOff: isPhishingMarked(email), policyAccount: clientAccountId ?? email.sourceClientAccountId ?? null });
        return;
      }
      if ((mailAttachmentAction === 'preview' || downloadsOff) && openOfficeAttachment(
        blobClient, { blobId: attachment.blobId, name, type: attachment.type, size: attachment.size }, accountId, clientAccountId,
      )) return;
      await downloadWithProgress(blobClient, attachment.blobId, name, attachment.type, accountId);
    } catch (error) {
      if (isDownloadCancelled(error)) {
        toast.info(t("files.download_canceled"));
        return;
      }
      console.error("Failed to open attachment from the list:", error);
    }
  }, [resolveBlobSource, openOfficeAttachment, downloadWithProgress, t]);

  // Where a list row's attachment parts are fetched from: the same routing
  // the viewer uses to open that row (source stamps first, then the account
  // being browsed, then a shared folder's owner). Read through a ref so the
  // loader stays stable and rows do not re-request on every folder count
  // change. A layout effect, because the rows ask from their own (passive)
  // effects in the same commit.
  // `memory` names the login and account for what is remembered between
  // visits (lib/list-attachment-memory.ts); null while the login is unknown.
  const listRowSourceRef = useRef<(email: Email) => { source: ListAttachmentSource; accountId?: string; memory: string | null } | null>(() => null);
  useLayoutEffect(() => {
    const memoryScope = (loginId: string | null | undefined, source: IJMAPClient, accountId: string | undefined) =>
      loginId ? listAttachmentScope(loginId, accountId ?? source.getAccountId()) : null;
    listRowSourceRef.current = (email) => {
      const auth = useAuthStore.getState();
      if (email.sourceClientAccountId) {
        const source = auth.getClientForAccount(email.sourceClientAccountId);
        return source
          ? { source, accountId: email.sourceAccountId, memory: memoryScope(email.sourceClientAccountId, source, email.sourceAccountId) }
          : null;
      }
      // The login browsed, else the active one; none while it has no client.
      const source = clientForLogin(viewingAccountId, client);
      if (!source) return null;
      const accountId = email.sourceAccountId
        ?? resolveUnstampedEmailAccountId({
            mailboxes: viewMailboxes,
            selectedMailbox,
            searchActive: !!searchQuery || !isFilterEmpty(searchFilters),
            searchMailboxId,
          });
      return { source, accountId, memory: memoryScope(viewingAccountId ?? auth.activeAccountId, source, accountId) };
    };
  }, [client, viewingAccountId, viewMailboxes, selectedMailbox, searchQuery, searchFilters, searchMailboxId]);

  const loadListAttachments = useMemo<LoadListAttachments>(() => {
    const load: LoadListAttachments = (email, onLoad) => {
      const target = listRowSourceRef.current(email);
      if (!target) return () => {};
      const { memory } = target;
      return requestListAttachments(target.source, target.accountId, email.id, (attachments) => {
        // The next visit starts this row with the answer (see `remembered`).
        if (memory) rememberListAttachment(memory, email.id, realAttachments(attachments).length > 0);
        onLoad(attachments);
      });
    };
    load.peek = (email) => {
      const target = listRowSourceRef.current(email);
      return target ? peekListAttachments(target.source, target.accountId, email.id) : undefined;
    };
    load.remembered = (email) => {
      const memory = listRowSourceRef.current(email)?.memory;
      return memory ? rememberedListAttachment(memory, email.id) : undefined;
    };
    return load;
  }, []);

  const handleDownloadAttachment = async (blobId: string, name: string, type?: string, forceDownload?: boolean, source?: EmailBlobContext) => {
    const { client: blobClient, accountId, clientAccountId } = source ?? resolveEmailBlobContext(selectedEmail, client);
    if (!blobClient) return;

    try {
      const { mailAttachmentAction } = useSettingsStore.getState();
      // The message's own account decides (Organisation > Devices).
      const downloadsOff = !canDownload(clientAccountId ?? { client: blobClient });
      const previews = mailAttachmentAction === 'preview' || downloadsOff;

      if (!forceDownload && previews && isFilePreviewable(name, type)) {
        setPreviewAttachment({ blobId, name, type, accountId, client: blobClient, linksOff: isPhishingMarked(selectedEmail), policyAccount: clientAccountId ?? null });
        return;
      }
      if (!forceDownload && previews && openOfficeAttachment(
        blobClient, { blobId, name, type }, accountId, clientAccountId,
      )) return;

      await downloadWithProgress(blobClient, blobId, name, type, accountId);
    } catch (error) {
      if (isDownloadCancelled(error)) {
        toast.info(t("files.download_canceled"));
        return;
      }
      console.error("Failed to download attachment:", error);
      toast.error(t("files.download_error"));
    }
  };

  const handleDownloadConversationAttachment = (blobId: string, name: string, type: string | undefined, source: EmailBlobContext) =>
    handleDownloadAttachment(blobId, name, type, false, source);

  const handlePreviewAttachmentDownload = useCallback(async () => {
    const c = previewAttachment?.client;
    if (!c || !previewAttachment) return;

    try {
      await downloadWithProgress(c, previewAttachment.blobId, previewAttachment.name, previewAttachment.type, previewAttachment.accountId);
    } catch (error) {
      if (isDownloadCancelled(error)) {
        toast.info(t("files.download_canceled"));
        return;
      }
      console.error("Failed to download attachment:", error);
      toast.error(t("files.download_error"));
    }
  }, [previewAttachment, downloadWithProgress, t]);

  const getPreviewAttachmentContent = useCallback(async () => {
    const c = previewAttachment?.client;
    if (!c || !previewAttachment) {
      throw new Error('No attachment selected');
    }

    const blob = await c.fetchBlob(previewAttachment.blobId, previewAttachment.name, previewAttachment.type, previewAttachment.accountId);

    return {
      blob,
      contentType: previewAttachment.type || blob.type || 'application/octet-stream',
    };
  }, [previewAttachment]);

  return {
    handleOpenListAttachment, loadListAttachments, handleDownloadAttachment, handleDownloadConversationAttachment,
    previewAttachment, setPreviewAttachment, handlePreviewAttachmentDownload, getPreviewAttachmentContent,
    officeAttachment, setOfficeAttachment,
  };
}
