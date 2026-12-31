"use client";

import { discardWithUndo } from "@/lib/compose/draft-close-toast";
import { emailKeyFor, conversationInList, tagChanges } from "@/lib/thread-utils";
import { actionKeyFor } from "@/lib/mail-origin";
import { debug } from "@/lib/debug";
import { moveFoldersFor } from "@/stores/email/routing";
import { listedOrOpen, singleEmailMatcher } from "@/stores/email/row-patches";
import { type Email, type ThreadGroup, type Mailbox, type UnifiedMailboxRole } from "@/lib/jmap/types";
import { type IJMAPClient } from "@/lib/jmap/client-interface";
import { type EmailBlobContext, type EmailActionSource } from "@/stores/email/types";
import { type DraftSource } from "@/lib/draft-source";
import { type useTranslations } from "next-intl";
import { lazyComponent } from "@/lib/lazy-component";
import { MailConversationSkeleton } from "@/components/boot-skeleton/mail-skeleton";
import type { StoreGet } from "@/stores/email/types";
import type { ReplyAnswer } from "@/lib/outgoing/composer-send-options";

// A phone's conversation only opens on request: it stays out of the first
// script, and is warmed with the viewer once the first rows are on screen.
const ThreadConversationView = lazyComponent(
  () => import("@/components/email/thread-conversation-view").then((m) => m.ThreadConversationView),
  // The shape a linked conversation shows while it loads.
  <div className="flex flex-col h-full bg-background" aria-busy="true">
    <MailConversationSkeleton />
  </div>,
);

export interface PhoneConversationProps {
  activeAccountId: string | null;
  activeEmails: Email[];
  archiveActionEnabled: boolean;
  client: IJMAPClient | null;
  conversationBlobSource: EmailBlobContext | undefined;
  conversationEmails: Email[];
  conversationInJunk: boolean;
  /** Counts every open and close, so an Undo knows whether its conversation is still the open one. */
  conversationOpenSeqRef: React.RefObject<number>;
  conversationRole: string | undefined;
  conversationSpamApplicable: boolean;
  conversationThread: ThreadGroup;
  disableThreading: boolean;
  handleArchive: (emailToArchive?: Email | null, from?: { leave: () => void }) => Promise<void>;
  handleDelete: (emailToDelete?: Email | null, forGood?: boolean, from?: { leave: () => void }) => Promise<void>;
  handleDeleteConversation: (members: Email[], leave: () => void, reopen?: (() => void) | undefined) => Promise<void>;
  handleDeleteConversationMessage: (target: Email, source: EmailBlobContext, steps: { leave: () => unknown; restore: () => void }) => Promise<void>;
  handleMoveConversation: ((members: Email[], leave: () => void, reopen?: (() => void) | undefined) => void) | undefined;
  handleDiscardDraft: (draftId: string, draft?: { accountId?: string | undefined; localAccountId?: string | undefined; blobId?: string } | undefined) => Promise<void>;
  handleDownloadConversationAttachment: (blobId: string, name: string, type: string | undefined, source: EmailBlobContext) => Promise<boolean>;
  handleEditDraft: (email?: Email | undefined, source?: DraftSource | undefined, options?: { underMessage?: boolean | undefined; replyAllTo?: Email | undefined; answers?: ReplyAnswer; }) => Promise<void>;
  handleForward: (email?: Email | null) => Promise<void>;
  handleForwardAsAttachment: (email?: Email | null) => Promise<void>;
  handleMarkAsSpam: (emailToMark?: Email | null) => Promise<void>;
  handleSpamRow: (email: Email, conversation?: Email[]) => Promise<void>;
  handleUndoSpamRow: (email: Email, conversation?: Email[]) => Promise<void>;
  handleMobileBack: () => void;
  handleMoveToMailbox: (emailId: string, mailboxId: string, emailKey?: string | undefined, picked?: Email, stay?: boolean) => Promise<void>;
  handleReply: (draftText?: string | undefined, email?: Email | null) => Promise<void>;
  handleReplyAll: (draftText?: string | undefined, email?: Email | null) => Promise<void>;
  handleReplyWithAttachments: (all: boolean, email?: Email | null) => Promise<void>;
  handleSetTag: (emailId: string, tagId: string | null, emailKey?: string | undefined, conversation?: Email[] | undefined, picked?: Email) => Promise<void>;
  handleTogglePinned: (emailToPin: Email) => Promise<void>;
  handleUndoSpam: (emailToRestore?: Email | null) => Promise<void>;
  isLoadingConversation: boolean;
  isUnifiedView: boolean;
  mailboxes: Mailbox[];
  markAsRead: (client: IJMAPClient, emailId: string, read: boolean, emailKey?: string | undefined, source?: EmailActionSource | undefined) => Promise<boolean>;
  markReadWithUndo: (target: Email | Email[], read: boolean) => Promise<void>;
  /** Changes one message of the conversation on screen, in each place that holds it. */
  patchPhoneConversation: (target: Email, patch: (email: Email) => Email) => void;
  reportDraftOpenFailure: (error: unknown) => void;
  selectedMailbox: string;
  setConversationEmails: React.Dispatch<React.SetStateAction<Email[]>>;
  tComposeUx: ReturnType<typeof useTranslations<"compose_ux">>;
  toastUpdateFailure: (error: unknown) => void;
  toggleStarWithUndo: (email: Email, conversation?: Email[] | undefined) => Promise<void>;
  unifiedRole: UnifiedMailboxRole | null;
}

/** A conversation opened on a phone, over the list. */
export function renderPhoneConversation(get: StoreGet, {
  activeAccountId, activeEmails, archiveActionEnabled, client, conversationBlobSource, conversationEmails,
  conversationInJunk, conversationOpenSeqRef, conversationRole, conversationSpamApplicable, conversationThread, disableThreading,
  handleArchive, handleDelete, handleDeleteConversation, handleDeleteConversationMessage, handleMoveConversation, handleDiscardDraft,
  handleDownloadConversationAttachment, handleEditDraft, handleForward, handleForwardAsAttachment,
  handleMarkAsSpam, handleSpamRow, handleUndoSpamRow, handleMobileBack, handleMoveToMailbox, handleReply, handleReplyAll, handleReplyWithAttachments, handleSetTag,
  handleTogglePinned, handleUndoSpam, isLoadingConversation, isUnifiedView, mailboxes, markAsRead,
  markReadWithUndo, patchPhoneConversation, reportDraftOpenFailure, selectedMailbox, setConversationEmails, tComposeUx,
  toastUpdateFailure, toggleStarWithUndo, unifiedRole,
}: PhoneConversationProps) {
  return (
    <ThreadConversationView
      thread={conversationThread}
      emails={conversationEmails}
      isLoading={isLoadingConversation}
      onBack={handleMobileBack}
      onReply={(email) => handleReply(undefined, email)}
      onReplyAll={(email) => handleReplyAll(undefined, email)}
      onForward={(email) => handleForward(email)}
      onEditDraft={(draft) => {
        void handleEditDraft(draft, {
          accountId: conversationBlobSource?.accountId,
          localAccountId: conversationBlobSource?.clientAccountId ?? activeAccountId ?? undefined,
        }).catch(reportDraftOpenFailure);
      }}
      onDiscardDraft={(draft) => {
        const openSeq = conversationOpenSeqRef.current;
        const place = conversationEmails.findIndex((e) => e.id === draft.id);
        setConversationEmails((prev) => prev.filter((e) => e.id !== draft.id));
        discardWithUndo(() => {
          void handleDiscardDraft(draft.id, {
            accountId: conversationBlobSource?.accountId ?? conversationBlobSource?.client?.getAccountId(),
            localAccountId: conversationBlobSource?.clientAccountId ?? activeAccountId ?? undefined,
            blobId: draft.blobId,
          });
        }, { discarded: tComposeUx('draft_discarded'), undo: tComposeUx('undo') }, () => {
          // Opened again since, it was read with the draft still in it.
          if (conversationOpenSeqRef.current !== openSeq) return;
          setConversationEmails((prev) => (
            prev.some((e) => e.id === draft.id) ? prev : [...prev.slice(0, place), draft, ...prev.slice(place)]
          ));
        });
      }}
      // Delete in a message's ⋮ (#2124): the rest of the conversation stays
      // open, unless that was its last message.
      // Move and Tag in a message's ⋮ (#2703): that message alone. The copy on
      // screen follows, so the rest of the conversation stays as it is.
      onMoveMessage={conversationBlobSource ? (email, mailboxId) => {
        void (async () => {
          const stays = conversationEmails.some((e) => e.id !== email.id && !e.keywords?.$draft);
          await handleMoveToMailbox(email.id, mailboxId, actionKeyFor(email), email, stays);
          const moved = listedOrOpen(get(), singleEmailMatcher(email.id, actionKeyFor(email)));
          // Still listed, and not in the folder it was sent to: the move did not happen.
          if (moved && !moved.mailboxIds?.[mailboxId]) return;
          // Not listed: it leaves the folder the conversation was opened from.
          const mailboxIds = moved?.mailboxIds ?? { ...Object.fromEntries(Object.entries(email.mailboxIds).filter(([id]) => id !== selectedMailbox)), [mailboxId]: true };
          patchPhoneConversation(email, (e) => ({ ...e, mailboxIds }));
        })();
      } : undefined}
      onSetMessageTag={(email, tagId) => {
        void (async () => {
          await handleSetTag(email.id, tagId, actionKeyFor(email), undefined, email);
          const tagged = listedOrOpen(get(), singleEmailMatcher(email.id, actionKeyFor(email)));
          patchPhoneConversation(email, (e) => ({ ...e, keywords: tagged?.keywords ?? { ...e.keywords, ...tagChanges(e.keywords ?? {}, tagId) } }));
        })();
      }}
      onDeleteMessage={conversationBlobSource ? (email) => {
        void handleDeleteConversationMessage(email, conversationBlobSource, {
          leave: () => {
            setConversationEmails((prev) => prev.filter((e) => e.id !== email.id));
            if (!conversationEmails.some((e) => e.id !== email.id && !e.keywords?.$draft)) handleMobileBack();
          },
          restore: () => setConversationEmails((prev) => (
            prev.length > 0 && prev[0].threadId === email.threadId && !prev.some((e) => e.id === email.id) ? [...prev, email] : prev
          )),
        });
      } : undefined}
      blobSource={conversationBlobSource}
      onDownloadAttachment={handleDownloadConversationAttachment}
      onMarkAsRead={async (emailId, read) => {
        // Only ever the mark-as-read on expanding a message: a refusal
        // (a read-only shared folder) just leaves it unread.
        // In the conversation's own login and account, whatever the
        // list shows: its older messages are not listed.
        const login = conversationBlobSource?.clientAccountId ?? activeAccountId;
        if (client && login) {
          const target = conversationEmails.find((e) => e.id === emailId);
          await markAsRead(client, emailId, read, target ? emailKeyFor(target) : undefined, {
            clientAccountId: login, accountId: conversationBlobSource?.accountId, email: target,
          }).catch((error) => {
            debug.warn('email', '[Mark as Read] Failed:', error);
          });
        }
      }}
      mailboxRole={mailboxes.find(m => m.id === selectedMailbox)?.role ?? (isUnifiedView ? (unifiedRole ?? undefined) : undefined)}
      // What the list row does with the conversation's newest
      // message. What takes it out of the folder goes back to the
      // list first, which then shows what is left.
      actions={(() => {
        const target = conversationThread.latestEmail;
        const leaving = (run: () => unknown) => () => { handleMobileBack(); void run(); };
        // The folders of the conversation's own login (moveFoldersFor).
        const offered = moveFoldersFor(get, [target]);
        // What its row in the list stands for (#1885).
        const members = disableThreading ? [] : conversationInList(target, activeEmails);
        return {
          mailboxes: offered.mailboxes,
          moveHeading: offered.owner,
          selectedMailbox,
          currentMailboxRole: conversationRole,
          // These may ask first, in the header: the list comes back once the user said yes.
          onArchive: archiveActionEnabled ? () => void handleArchive(target, { leave: handleMobileBack }) : undefined,
          onDelete: () => void handleDelete(target, false, { leave: handleMobileBack }),
          onDeleteConversation: members.length > 1 ? () => void handleDeleteConversation(members, handleMobileBack) : undefined,
          onMoveConversation: handleMoveConversation && !offered.unavailable && members.length > 1
            ? () => handleMoveConversation(members, handleMobileBack)
            : undefined,
          onMoveToMailbox: offered.unavailable
            ? undefined
            : (mailboxId: string) => leaving(() => handleMoveToMailbox(target.id, mailboxId, actionKeyFor(target), target))(),
          onReplyWithAttachments: (all: boolean) => void handleReplyWithAttachments(all, target),
          onForwardAsAttachment: () => void handleForwardAsAttachment(target),
          onMarkAsRead: client ? (read: boolean) => {
            const run = () => markReadWithUndo(target, read).catch(toastUpdateFailure);
            // Marked unread, the conversation is done with for now.
            if (read) void run(); else leaving(run)();
          } : undefined,
          onToggleStar: client ? () => void toggleStarWithUndo(target).catch(toastUpdateFailure) : undefined,
          onTogglePinned: () => void handleTogglePinned(target),
          onSetTag: (tagId: string | null) => void handleSetTag(target.id, tagId, actionKeyFor(target), undefined, target),
          onMarkAsSpam: conversationSpamApplicable && !conversationInJunk
            ? leaving(() => (members.length > 1 ? handleSpamRow(target, members) : handleMarkAsSpam(target)))
            : undefined,
          onUndoSpam: conversationInJunk
            ? leaving(() => (members.length > 1 ? handleUndoSpamRow(target, members) : handleUndoSpam(target)))
            : undefined,
        };
      })()}
    />
  );
}
