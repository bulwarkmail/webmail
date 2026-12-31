"use client";

import { useCallback, useMemo } from "react";
import type { Attachment, Email } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { peekListAttachments, requestListAttachments, type LoadListAttachments } from "@/lib/list-attachments";
import { listAttachmentScope, rememberedListAttachment, rememberListAttachment } from "@/lib/list-attachment-memory";
import { realAttachments } from "@/components/email/attachment-chips";
import { isPhishingMarked } from "@/lib/phishing-links";
import type { DocumentPlaceEntry } from "@/hooks/use-document-places";
import { useOpenAttachment } from "./use-open-attachment";
import { resolveEmailBlobContext } from "@/stores/email/routing";
import type { EmailBlobContext } from "@/stores/email/types";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

interface MailAttachmentsOptions {
  client: IJMAPClient | null;
  selectedEmail: Email | null;
}

/**
 * Opening a message's attachments, from the reader, the phone conversation or
 * a list row: the built-in preview, the office editor (#1047) or a download,
 * as "Attachments open in" and the account's device policy say, each from
 * the login and account the message is in.
 */
export function useMailAttachments({ client, selectedEmail }: MailAttachmentsOptions) {
  const emailStore = useEmailStoreApi();
  const { openAttachment, previewAttachment, setPreviewAttachment, handlePreviewAttachmentDownload, getPreviewAttachmentContent } = useOpenAttachment();

  // Resolve from the originating message, including direct shared folders.
  const resolveBlobSource = useCallback((email: typeof selectedEmail) => {
    const { client: blobClient, accountId, clientAccountId } = resolveEmailBlobContext(emailStore.getState, email, client);
    return { blobClient, accountId, clientAccountId };
  }, [emailStore, client]);

  // Opening an attachment straight from a list row. Deliberately resolves
  // the blob source from that row's own email rather than the selected one:
  // in the unified inbox each row can belong to a different account, and
  // the selected message may be from another one entirely — or none.
  const handleOpenListAttachment = useCallback(async (email: Email, attachment: Attachment) => {
    const { blobClient, accountId, clientAccountId } = resolveBlobSource(email);
    if (!attachment.name) return;
    await openAttachment(
      { blobId: attachment.blobId, name: attachment.name, type: attachment.type, size: attachment.size, messageId: email.id },
      { client: blobClient, accountId, clientAccountId, policyAccount: email.sourceClientAccountId ?? null },
      { linksOff: isPhishingMarked(email) },
    );
  }, [resolveBlobSource, openAttachment]);

  // Where a list row's attachment parts are fetched from: the login and account the message
  // is in, as the viewer opens it. Asked when a row asks, so the loader stays the same one
  // and rows do not re-request on every folder count change; a new client's rows ask again.
  const loadListAttachments = useMemo<LoadListAttachments>(() => {
    const sourceOf = (email: Email) => {
      const { client: source, accountId, clientAccountId } = resolveEmailBlobContext(emailStore.getState, email, client);
      if (!source) return null;
      // What is remembered between visits (lib/list-attachment-memory.ts); null while the login is unknown.
      const memory = clientAccountId ? listAttachmentScope(clientAccountId, accountId ?? source.getAccountId()) : null;
      return { source, accountId, memory };
    };
    const load: LoadListAttachments = (email, onLoad) => {
      const target = sourceOf(email);
      if (!target) return () => {};
      const { memory } = target;
      return requestListAttachments(target.source, target.accountId, email.id, (attachments) => {
        // The next visit starts this row with the answer (see `remembered`).
        if (memory) rememberListAttachment(memory, email.id, realAttachments(attachments).length > 0);
        onLoad(attachments);
      });
    };
    load.peek = (email) => {
      const target = sourceOf(email);
      return target ? peekListAttachments(target.source, target.accountId, email.id) : undefined;
    };
    load.remembered = (email) => {
      const memory = sourceOf(email)?.memory;
      return memory ? rememberedListAttachment(memory, email.id) : undefined;
    };
    return load;
  }, [emailStore, client]);

  // The message an attachment is in: the one read, unless it is of another in its conversation.
  const messageOf = (blobId: string) => (selectedEmail?.attachments?.some((attachment) => attachment.blobId === blobId) ? selectedEmail.id : undefined);

  const handleDownloadAttachment = async (blobId: string, name: string, type?: string, forceDownload?: boolean, source?: EmailBlobContext, place?: DocumentPlaceEntry["options"]) => {
    const messageId = source?.message?.id ?? messageOf(blobId);
    return openAttachment({ blobId, name, type, messageId }, source ?? resolveEmailBlobContext(emailStore.getState, selectedEmail, client), {
      forceDownload, linksOff: source?.message?.reported ?? isPhishingMarked(selectedEmail), place,
    });
  };

  const handleDownloadConversationAttachment = (blobId: string, name: string, type: string | undefined, source: EmailBlobContext) =>
    handleDownloadAttachment(blobId, name, type, false, source);

  return {
    handleOpenListAttachment, loadListAttachments, handleDownloadAttachment, handleDownloadConversationAttachment,
    previewAttachment, setPreviewAttachment, handlePreviewAttachmentDownload, getPreviewAttachmentContent,
  };
}
