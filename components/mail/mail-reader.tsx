"use client";

import { loadOnce } from "@/lib/load-once";
import type { DocumentPlaceEntry } from "@/hooks/use-document-places";
import { ErrorBoundary, EmailViewerErrorFallback } from "@/components/error";
import { StableEmailViewer } from "@/components/mail/stable-email-viewer";
import { resolveEmailBlobContext } from "@/stores/email/routing";
import { actionKeyFor } from "@/lib/mail-origin";
import { listedOrOpen, singleEmailMatcher } from "@/stores/email/row-patches";
import { keywordRestorePoints, recordQuietUndo, undoKeywordAction, type UndoLabels } from "@/lib/email-action-toast";
import { debug } from "@/lib/debug";
import { MvComposeInline } from "@/components/email/mv-compose-window";
import { type Email, type SendEmailResult, type Mailbox, type UnifiedMailboxRole } from "@/lib/jmap/types";
import { type IJMAPClient } from "@/lib/jmap/client-interface";
import { type EmailBlobContext, type EmailActionSource, type MoveUnavailableReason, type MoveFolders } from "@/stores/email/types";
import { type DraftSource } from "@/lib/draft-source";
import { type OpenEmailOutcome } from "@/lib/plugin-sandbox/open-email";
import { type useTranslations } from "next-intl";
import { useEffect, useState, type ComponentType } from "react";
import type { EmailViewerProps } from "@/components/email/email-viewer";
import { EmptyReaderSkeleton, MailMessageSkeleton } from "@/components/boot-skeleton/mail-skeleton";
import { cn } from "@/lib/cn";
import { toast } from "@/stores/toast-store";
import { loginClientOf } from "@/lib/login-client";
import { quickReplyDraftPlace } from "@/lib/outgoing/quick-reply-envelope";
import type { StoreGet } from "@/stores/email/types";
import { emailKeyFor } from "@/lib/thread-utils";
import type { ReplyAnswer } from "@/lib/outgoing/composer-send-options";

// The viewer (5k+ lines, postal-mime/dompurify) is not needed to paint the
// mail list, and only ever renders after client-side auth resolves: it stays
// out of the route's critical chunk. It is preloaded on idle once the list is
// up (useMailDataSync), and at once when the page opens on a message or
// conversation link (preloadEmailViewer), so an open doesn't wait on a chunk
// fetch.
let loadedViewer: ComponentType<EmailViewerProps> | null = null;

/** Starts loading the viewer's code. Safe to call any number of times. */
export const preloadEmailViewer = loadOnce(async () => {
  loadedViewer = (await import("@/components/email/email-viewer")).EmailViewer;
  return loadedViewer;
});

/**
 * The viewer, or while its code loads the shape it will have: the message
 * skeleton when a message is on its way or open, else the empty reading pane.
 * The pane never shows blank in between.
 */
function EmailViewer(props: EmailViewerProps) {
  const [Viewer, setViewer] = useState(() => loadedViewer);
  const [failure, setFailure] = useState<unknown>(null);
  useEffect(() => {
    if (Viewer) return;
    let live = true;
    preloadEmailViewer().then(
      (loaded) => { if (live) setViewer(() => loaded); },
      (error: unknown) => { if (live) setFailure(error ?? new Error("Failed to load the reader")); },
    );
    return () => { live = false; };
  }, [Viewer]);
  // To the error boundary around the reader, as a failed chunk did before.
  if (failure) throw failure;
  if (Viewer) return <Viewer {...props} />;
  return <EmailViewerPlaceholder {...props} />;
}

function EmailViewerPlaceholder({ isLoading, email, className }: EmailViewerProps) {
  // The viewer's own frame (its `shell`), so nothing moves when it takes over.
  return (
    <div className={cn("flex-1 flex flex-col h-full bg-background overflow-hidden relative", className)}>
      <div className="flex-1 min-h-0 flex flex-row overflow-hidden relative">
        {isLoading || email ? (
          <MailMessageSkeleton />
        ) : (
          // Nothing open: the empty pane as the page skeleton drew it. What it
          // says comes with the viewer, drawn once and in its final place.
          <EmptyReaderSkeleton />
        )}
      </div>
    </div>
  );
}

export interface MailReaderProps {
  activeAccountId: string | null;
  activeEmails: Email[];
  announceRescheduled: (result: SendEmailResult, delayedUntil: string) => void;
  archiveActionEnabled: boolean;
  cancelScheduledForEdit: (email: Email) => Promise<Email | null | undefined>;
  composeAgain: () => Promise<void>;
  client: IJMAPClient | null;
  composerNode: React.JSX.Element;
  currentMailboxName: string;
  cursorOnly: boolean;
  deepLinkPane: "thread" | "message" | null;
  discardReplyDraft: () => void;
  discardingDraftIds: ReadonlySet<string>;
  dockedReply: boolean;
  emptyPaneBesideList: boolean;
  fullscreenReading: boolean;
  handleArchive: (emailToArchive?: Email | null) => Promise<void>;
  handleCancelScheduledSend: (email: Email) => Promise<void>;
  handleCompose: (onOpen?: () => void) => Promise<void>;
  handleDelete: (emailToDelete?: Email | null) => Promise<void>;
  handleDeleteConversation: (members: Email[], leave: () => void, reopen?: (() => void) | undefined) => Promise<void>;
  deleteReaderConversationEmail: (email: Email, source: EmailBlobContext) => void;
  /** Move or a tag in one conversation message's ⋮: that message alone (#2703). */
  moveReaderConversationEmail: (email: Email, mailboxId: string, source: EmailBlobContext) => void;
  tagReaderConversationEmail: (email: Email, tagId: string, source: EmailBlobContext) => void;
  handleMoveConversation: ((members: Email[], leave: () => void, reopen?: (() => void) | undefined) => void) | undefined;
  handleDownloadAttachment: (blobId: string, name: string, type?: string | undefined, forceDownload?: boolean | undefined, source?: EmailBlobContext | undefined, place?: DocumentPlaceEntry["options"]) => Promise<boolean>;
  handleEditAsNew: (email: Email) => Promise<void>;
  handleEditDraft: (email?: Email | undefined, source?: DraftSource | undefined, options?: { underMessage?: boolean | undefined; replyAllTo?: Email | undefined; answers?: ReplyAnswer; }) => Promise<void>;
  handleEmailSelect: (email: { id: string; } & Partial<Pick<Email, "sourceClientAccountId" | "sourceAccountId">>, opts?: { cursor?: boolean | undefined; } | undefined) => Promise<OpenEmailOutcome>;
  handleForward: (email?: Email | null) => Promise<void>;
  handleForwardAsAttachment: (email?: Email | null) => Promise<void>;
  handleLoadConversationEmail: (target: Email) => Promise<Email | null>;
  handleMarkAsSpam: (emailToMark?: Email | null) => Promise<void>;
  handleSpamRow: (email: Email, conversation?: Email[]) => Promise<void>;
  handleUndoSpamRow: (email: Email, conversation?: Email[]) => Promise<void>;
  handleMarkConversationEmailRead: (target: Email) => Promise<void>;
  handleMobileBack: () => void;
  /** The message takes the list's place. */
  isFocusedMailLayout: boolean;
  handleMoveToMailbox: (emailId: string, mailboxId: string, emailKey?: string | undefined, picked?: Email, onUndone?: () => void) => Promise<boolean>;
  handleMvPopOut: () => void;
  handleNavigateNext: (() => Promise<OpenEmailOutcome> | undefined) | undefined;
  handleNavigatePrev: (() => Promise<OpenEmailOutcome> | undefined) | undefined;
  handleQuickReply: NonNullable<EmailViewerProps['onQuickReply']>;
  handleReply: (draftText?: string | undefined, email?: Email | null) => Promise<void>;
  handleReplyAll: (draftText?: string | undefined, email?: Email | null) => Promise<void>;
  handleReplyWithAttachments: (all: boolean, email?: Email | null) => Promise<void>;
  handleSaveQuickReplyDraft: (body: string, extra?: { identityId?: string; email?: Email; login?: string }) => Promise<string | void>;
  handleSetTag: (emailId: string, tagId: string | null, emailKey?: string | undefined, conversation?: Email[] | undefined, picked?: Email, onUndone?: () => void) => Promise<boolean>;
  handleTogglePinned: (emailToPin: Email) => Promise<void>;
  handleToggleStar: () => Promise<void>;
  handleUndoSpam: (emailToRestore?: Email | null) => Promise<void>;
  isLoadingEmail: boolean;
  isMobile: boolean;
  isScheduledView: boolean;
  isUnifiedView: boolean;
  leaveIfOpen: (email: Email) => void;
  leaveAfterUnread: (email: Email) => void;
  listQueryTotal: number;
  mailboxes: Mailbox[];
  markAsRead: (client: IJMAPClient, emailId: string, read: boolean, emailKey?: string | undefined, source?: EmailActionSource | undefined) => Promise<boolean>;
  moveUnavailableHint: (reason: MoveUnavailableReason | undefined) => string | undefined;
  mvConversation: Email[] | null;
  mvConversationLoading: string | null;
  mvInlineReply: boolean;
  mvShell: boolean;
  openEmailCanLeaveFolder: boolean;
  openEmailInWindow: ((email: Email) => void) | null;
  openFailure: { target: { id: string; } & Partial<Pick<Email, "sourceClientAccountId" | "sourceAccountId">>; offline: boolean; } | null;
  paneConversationView: boolean;
  readerConversationView: boolean;
  readerMove: MoveFolders;
  removeFromFolder: (emails: Email[]) => Promise<void>;
  reopenAfterUndo: (email: Email) => (() => void) | undefined;
  replyDraft: { emailKey: string; draft: Email; source: DraftSource; } | null;
  reportDraftOpenFailure: (error: unknown) => void;
  reportEditAsNewFailure: (error: unknown) => void;
  rescheduleScheduledEmail: (client: IJMAPClient, submissionId: string, emailId: string, identityId: string, delayedUntil: string, accountId?: string | undefined) => Promise<SendEmailResult>;
  selectedEmail: Email | null;
  selectedEmailIndex: number;
  selectedEmailKeys: Set<string>;
  selectedMailbox: string;
  selectedRowEmails: Email[];
  selectionTakesReader: boolean;
  setFullscreenReading: React.Dispatch<React.SetStateAction<boolean>>;
  setSelectionPaneHost: React.Dispatch<React.SetStateAction<HTMLDivElement | null>>;
  t: ReturnType<typeof useTranslations>;
  toastUpdateFailure: (error: unknown) => void;
  undo: UndoLabels;
  unifiedRole: UnifiedMailboxRole | null;
}

/**
 * The reading pane's message: the reader with its actions, the selection's
 * pane, or the first-run tips.
 */
export function renderMailReader(get: StoreGet, {
  activeAccountId, activeEmails, announceRescheduled, archiveActionEnabled, cancelScheduledForEdit, composeAgain, client,
  composerNode, currentMailboxName, cursorOnly, deepLinkPane, discardReplyDraft, discardingDraftIds,
  dockedReply, emptyPaneBesideList, fullscreenReading, isFocusedMailLayout, handleArchive, handleCancelScheduledSend, handleCompose, handleDelete,
  handleDeleteConversation, deleteReaderConversationEmail, moveReaderConversationEmail, tagReaderConversationEmail,
  handleMoveConversation, handleDownloadAttachment, handleEditAsNew, handleEditDraft, handleEmailSelect,
  handleForward, handleForwardAsAttachment, handleLoadConversationEmail, handleMarkAsSpam,
  handleSpamRow, handleUndoSpamRow,
  handleMarkConversationEmailRead, handleMobileBack, handleMoveToMailbox, handleMvPopOut, handleNavigateNext,
  handleNavigatePrev, handleQuickReply, handleReply, handleReplyAll, handleReplyWithAttachments, handleSaveQuickReplyDraft, handleSetTag,
  handleTogglePinned, handleToggleStar, handleUndoSpam, isLoadingEmail, isMobile, isScheduledView,
  isUnifiedView, leaveAfterUnread, leaveIfOpen, listQueryTotal, mailboxes, markAsRead, moveUnavailableHint, mvConversation,
  mvConversationLoading, mvInlineReply, mvShell, openEmailCanLeaveFolder, openEmailInWindow, openFailure,
  paneConversationView, readerConversationView, readerMove, removeFromFolder, reopenAfterUndo, replyDraft,
  reportDraftOpenFailure, reportEditAsNewFailure, rescheduleScheduledEmail, selectedEmail,
  selectedEmailIndex, selectedEmailKeys, selectedMailbox, selectedRowEmails, selectionTakesReader,
  setFullscreenReading, setSelectionPaneHost, t, toastUpdateFailure, undo,
  unifiedRole,
}: MailReaderProps) {
  return (
    <ErrorBoundary fallback={EmailViewerErrorFallback}>
      <StableEmailViewer
        replyDocked={dockedReply}
        viewer={EmailViewer}
        // A row that is only marked was not opened: no read receipt, nothing of it is read.
        email={selectionTakesReader || cursorOnly ? null : selectedEmail}
        blobSource={resolveEmailBlobContext(get, selectedEmail, client)}
        // Not over a message on screen: that one stays as it is while another loads.
        isLoading={!selectionTakesReader && !selectedEmail?.bodyValues && (isLoadingEmail || deepLinkPane !== null)}
        loadingNext={isLoadingEmail}
        onReply={handleReply}
        onReplyAll={handleReplyAll}
        // Some of its buttons hand on their click event.
        onForward={() => handleForward()}
        onReplyWithAttachments={(all) => void handleReplyWithAttachments(all)}
        onForwardAsAttachment={handleForwardAsAttachment}
        onDelete={() => handleDelete()}
        onDeleteConversation={selectedEmail && selectedRowEmails.length > 1 ? () => {
          const open = selectedEmail;
          void handleDeleteConversation(selectedRowEmails, () => leaveIfOpen(open), reopenAfterUndo(open));
        } : undefined}
        onMoveConversation={handleMoveConversation && !readerMove.unavailable && selectedEmail && selectedRowEmails.length > 1 ? () => {
          const open = selectedEmail;
          handleMoveConversation(selectedRowEmails, () => leaveIfOpen(open), reopenAfterUndo(open));
        } : undefined}
        onArchive={archiveActionEnabled ? () => handleArchive() : undefined}
        onToggleStar={handleToggleStar}
        onTogglePinned={() => { if (selectedEmail) void handleTogglePinned(selectedEmail); }}
        onSetTag={(emailId, tagId) => {
          const shown = selectedEmail?.id === emailId ? selectedEmail : undefined;
          void handleSetTag(emailId, tagId, shown && actionKeyFor(shown), undefined, shown);
        }}
        onMarkAsSpam={() => {
          if (selectedEmail && selectedRowEmails.length > 1) void handleSpamRow(selectedEmail, selectedRowEmails);
          else void handleMarkAsSpam();
        }}
        onUndoSpam={() => {
          if (selectedEmail && selectedRowEmails.length > 1) void handleUndoSpamRow(selectedEmail, selectedRowEmails);
          else void handleUndoSpam();
        }}
        onMarkAsRead={async (emailId, read, opts) => {
          // The viewer stays mounted behind Mountain View's list and
          // counts the row under the cursor as opened. It isn't yet.
          if (opts?.automatic && cursorOnly) return;
          if (client) {
            const shown = selectedEmail?.id === emailId ? selectedEmail : null;
            const emailKey = shown ? actionKeyFor(shown) : undefined;
            // Asked for (not on opening): Ctrl+Z can put it back.
            const points = !opts?.automatic && selectedEmail?.id === emailId
              ? keywordRestorePoints(get, [selectedEmail], ['$seen'], { $seen: read })
              : [];
            try {
              await markAsRead(client, emailId, read, emailKey);
            } catch (error) {
              // Refused: the message stays as it was, and open.
              // Opening it is no request to report back on.
              if (opts?.automatic) debug.warn('email', '[Mark as Read] Failed:', error);
              else toastUpdateFailure(error);
              return;
            }
            const nowRead = !!listedOrOpen(get(), singleEmailMatcher(emailId, emailKey))?.keywords?.$seen;
            if (nowRead !== read) return; // a plugin stopped it
            if (!opts?.automatic) {
              recordQuietUndo(
                t(read ? 'notifications.email_marked_read' : 'notifications.email_marked_unread'),
                undoKeywordAction(get, client, points, undo),
              );
            }
            // Staying on a message marked unread would mark it read again on view.
            if (!read && shown) leaveAfterUnread(shown);
          }
        }}
        onDownloadAttachment={handleDownloadAttachment}
        attachmentPlaces
        onQuickReply={handleQuickReply}
        onSaveQuickReplyDraft={handleSaveQuickReplyDraft}
        onOpenQuickReplyDraft={(draftId, login, answers) => {
          const place = quickReplyDraftPlace(loginClientOf(login), draftId);
          if (place) void handleEditDraft({ id: draftId, blobId: place.blobId } as Email, { localAccountId: login, accountId: place.accountId }, { answers }).catch(reportDraftOpenFailure);
          else toast.info(t('email_viewer.quick_reply_copy_in_drafts'));
        }}
        onBack={handleMobileBack}
        onNavigateNext={handleNavigateNext}
        onNavigatePrev={handleNavigatePrev}
        mvPosition={mvShell && selectedEmailIndex >= 0 ? {
          index: selectedEmailIndex + 1,
          // A unified view has no folder count; its accounts' query totals stand in (#1471).
          total: Math.max(activeEmails.length, mailboxes.find((mb) => mb.id === selectedMailbox)?.totalEmails ?? (isUnifiedView ? listQueryTotal : 0)),
        } : undefined}
        mvFolderName={mvShell && !isScheduledView && !isUnifiedView ? currentMailboxName : undefined}
        mvConversation={readerConversationView ? mvConversation ?? undefined : undefined}
        conversationPane={paneConversationView}
        mvConversationPending={readerConversationView && !!selectedEmail && mvConversationLoading === selectedEmail.threadId}
        onLoadConversationEmail={readerConversationView ? (e) => void handleLoadConversationEmail(e) : undefined}
        onMarkConversationEmailRead={readerConversationView ? (e) => void handleMarkConversationEmailRead(e) : undefined}
        onReplyConversationEmail={readerConversationView ? async (e) => {
          // The reply quotes the message, so it needs the body.
          const full = e.bodyValues ? e : await handleLoadConversationEmail(e);
          await handleReply(undefined, full ?? e);
        } : undefined}
        onReplyAllConversationEmail={readerConversationView ? async (e) => {
          const full = e.bodyValues ? e : await handleLoadConversationEmail(e);
          await handleReplyAll(undefined, full ?? e);
        } : undefined}
        onForwardConversationEmail={readerConversationView ? async (e) => {
          const full = e.bodyValues ? e : await handleLoadConversationEmail(e);
          await handleForward(full ?? e);
        } : undefined}
        onDeleteConversationEmail={readerConversationView ? deleteReaderConversationEmail : undefined}
        onMoveConversationEmail={readerConversationView && !readerMove.unavailable ? moveReaderConversationEmail : undefined}
        onTagConversationEmail={readerConversationView ? tagReaderConversationEmail : undefined}
        mvInlineComposer={mvInlineReply ? <MvComposeInline onPopOut={handleMvPopOut}>{composerNode}</MvComposeInline> : undefined}
        replyComposerOpen={dockedReply}
        replyDraft={replyDraft && selectedEmail && replyDraft.emailKey === emailKeyFor(selectedEmail) && !discardingDraftIds.has(replyDraft.draft.id) ? {
          preview: replyDraft.draft.preview,
          onEdit: () => void handleEditDraft(replyDraft.draft, replyDraft.source, { underMessage: true }).catch(reportDraftOpenFailure),
          onDiscard: discardReplyDraft,
        } : null}
        onToggleFullscreen={!isMobile ? () => setFullscreenReading((v) => !v) : undefined}
        onOpenInWindow={!isMobile && openEmailInWindow && selectedEmail ? () => openEmailInWindow(selectedEmail) : undefined}
        isFullscreen={fullscreenReading}
        onEditDraft={() => void handleEditDraft().catch(reportDraftOpenFailure)}
        onCompose={() => void handleCompose()}
        onEditAsNew={selectedEmail ? () => { void handleEditAsNew(selectedEmail).catch(reportEditAsNewFailure); } : undefined}
        onCancelScheduledForEdit={async () => {
          if (!client || !selectedEmail) return;
          // The button does not wait for this; report here.
          const restored = await cancelScheduledForEdit(selectedEmail);
          if (restored === undefined) return;
          if (selectedEmail.isSmimeScheduled) {
            await composeAgain();
            return;
          }
          // Restored through the active login's client (see the list's Cancel and edit).
          if (restored) await handleEditDraft(restored, { accountId: selectedEmail.scheduledAccountId, localAccountId: activeAccountId ?? undefined }).catch(reportDraftOpenFailure);
          else reportDraftOpenFailure(new Error('The cancelled message could not be loaded'));
        }}
        onCancelScheduledSend={() => { if (selectedEmail) void handleCancelScheduledSend(selectedEmail); }}
        onRescheduleScheduled={async (delayedUntil) => {
          if (client && selectedEmail?.emailSubmissionId && selectedEmail.scheduledIdentityId) {
            if (selectedEmail.sourceAccountId && selectedEmail.scheduledAccountId && selectedEmail.sourceAccountId !== selectedEmail.scheduledAccountId) return;
            const result = await rescheduleScheduledEmail(client, selectedEmail.emailSubmissionId, selectedEmail.id, selectedEmail.scheduledIdentityId, delayedUntil, selectedEmail.scheduledAccountId ?? selectedEmail.sourceAccountId);
            announceRescheduled(result, delayedUntil);
          }
        }}
        emptyPane={emptyPaneBesideList && selectedEmailKeys.size > 0 && !isScheduledView && !mvShell
          ? { kind: 'selection', hostRef: setSelectionPaneHost }
          : openFailure && !isLoadingEmail
            ? { kind: 'failure', offline: openFailure.offline, onRetry: () => void handleEmailSelect(openFailure.target), onBack: isMobile || isFocusedMailLayout ? handleMobileBack : undefined }
            : null}
        welcomeFooter={emptyPaneBesideList}
        currentUserEmail={client?.getUsername()}
        currentUserName={client?.getUsername()?.split("@")[0]}
        currentMailboxRole={mailboxes.find(m => m.id === selectedMailbox)?.role ?? (isUnifiedView ? (unifiedRole ?? undefined) : undefined)}
        mailboxes={readerMove.mailboxes}
        selectedMailbox={selectedMailbox}
        onMoveToMailbox={readerMove.unavailable ? undefined : async (mailboxId) => {
          if (selectedEmail) await handleMoveToMailbox(selectedEmail.id, mailboxId, actionKeyFor(selectedEmail), selectedEmail);
        }}
        moveUnavailableHint={moveUnavailableHint(readerMove.unavailable)}
        moveHeading={readerMove.owner}
        onRemoveFromFolder={openEmailCanLeaveFolder ? () => {
          if (!selectedEmail) return;
          leaveIfOpen(selectedEmail);
          void removeFromFolder([selectedEmail]);
        } : undefined}
        className={isMobile ? "flex-1" : undefined}
      />
    </ErrorBoundary>
  );
}
