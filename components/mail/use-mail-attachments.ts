"use client";

import { useCallback, useMemo, useState } from "react";
import type { Attachment, Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { isFilterEmpty, type SearchFilters } from "@/lib/jmap/search-utils";
import { peekListAttachments, requestListAttachments, type LoadListAttachments } from "@/lib/list-attachments";
import { listAttachmentScope, rememberedListAttachment, rememberListAttachment } from "@/lib/list-attachment-memory";
import { realAttachments } from "@/components/email/attachment-chips";
import { isPhishingMarked } from "@/lib/phishing-links";
import { clientForLogin } from "@/lib/login-client";
import type { DocumentPlaceEntry } from "@/hooks/use-document-places";
import { useOpenAttachment } from "./use-open-attachment";
import { useAuthStore } from "@/stores/auth-store";
import { useAccountStore } from "@/stores/account-store";
import { resolveEmailBlobContext } from "@/stores/email/routing";
import { isSameRow, listedRowsAccount } from "@/stores/email/rows-account";
import type { EmailBlobContext } from "@/stores/email/types";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

interface MailAttachmentsOptions {
  client: IJMAPClient | null;
  activeAccountId: string | null;
  /** The rows the list shows. */
  emails: Email[];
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
  client, activeAccountId, emails, selectedEmail, viewingAccountId, viewMailboxes, selectedMailbox, searchQuery, searchFilters, searchMailboxId,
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

  // The login and account the rows on screen were read from, taken when other
  // rows come (as EmailList's rowsView). A click on another folder changes
  // the selection at once, while the old rows stay until the new ones come,
  // also when one of them is starred or read meanwhile; a switch to another
  // active login takes them away with it.
  const listNow = {
    emails, activeAccountId, login: viewingAccountId ?? activeAccountId,
    accountId: listedRowsAccount({
      mailboxes: viewMailboxes,
      selectedMailbox,
      searchActive: !!searchQuery || !isFilterEmpty(searchFilters),
      searchMailboxId,
    }),
  };
  const [listed, setListed] = useState(listNow);
  if (listed.emails !== emails || listed.activeAccountId !== activeAccountId) {
    const stayed = (row: Email | undefined) => listed.emails.some((before) => isSameRow(before, row));
    const sameRows = listed.activeAccountId === activeAccountId && (stayed(emails[0]) || stayed(emails.at(-1)));
    setListed(sameRows ? { ...listed, emails } : listNow);
  }
  const { login, accountId: listAccountId } = listed;
  // The logins that have a client. Rows can be there before theirs has one.
  const connected = useAccountStore((state) => state.accounts.filter((account) => account.isConnected).map((account) => account.id).join("\n"));
  const hasClient = !!client;

  // Where a list row's attachment parts are fetched from: the row's own
  // source stamps, else the login and account of the rows. The loader is
  // another one for another login or account, or once a login connects (rows
  // that got no answer ask again), and the same one for everything
  // else: message ids repeat between accounts, so a row that goes on with the
  // next list's message tells by it whose answer it holds.
  const loadListAttachments = useMemo<LoadListAttachments>(() => {
    const sourceOf = (email: Email) => {
      const rowLogin = email.sourceClientAccountId ?? login;
      const source = clientForLogin(rowLogin, useAuthStore.getState().client);
      if (!source) return null;
      const accountId = email.sourceAccountId ?? (email.sourceClientAccountId ? undefined : listAccountId);
      // What is remembered between visits (lib/list-attachment-memory.ts); null while the login is unknown.
      const memory = rowLogin ? listAttachmentScope(rowLogin, accountId ?? source.getAccountId()) : null;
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a login that connects makes a new one
  }, [login, listAccountId, connected, hasClient]);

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
