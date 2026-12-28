"use client";

import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import type { Attachment, Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { isFilterEmpty, type SearchFilters } from "@/lib/jmap/search-utils";
import { peekListAttachments, requestListAttachments, type ListAttachmentSource, type LoadListAttachments } from "@/lib/list-attachments";
import { listAttachmentScope, rememberedListAttachment, rememberListAttachment } from "@/lib/list-attachment-memory";
import { realAttachments } from "@/components/email/attachment-chips";
import { isPhishingMarked } from "@/lib/phishing-links";
import { clientForLogin } from "@/lib/login-client";
import type { DocumentPlaceEntry } from "@/hooks/use-document-places";
import { useOpenAttachment } from "./use-open-attachment";
import { useAuthStore } from "@/stores/auth-store";
import { resolveEmailBlobContext, resolveUnstampedEmailAccountId } from "@/stores/email/routing";
import type { EmailBlobContext } from "@/stores/email/types";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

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
