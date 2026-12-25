"use client";

import type { DocumentPlaceEntry } from "@/hooks/use-document-places";
import { ErrorBoundary, EmailViewerErrorFallback } from "@/components/error";
import { StableEmailViewer } from "@/components/mail/stable-email-viewer";
import { resolveEmailBlobContext } from "@/stores/email/routing";
import { emailKeyFor } from "@/lib/thread-utils";
import { keywordRestorePoints, recordQuietUndo, undoKeywordAction, type UndoLabels } from "@/lib/email-action-toast";
import { debug } from "@/lib/debug";
import { MvComposeInline } from "@/components/email/mv-compose-window";
import { type Email, type SendEmailResult, type Mailbox, type UnifiedMailboxRole } from "@/lib/jmap/types";
import { type IJMAPClient } from "@/lib/jmap/client-interface";
import { type EmailBlobContext, type EmailActionSource, type MoveUnavailableReason, type MoveFolders } from "@/stores/email/types";
import { type DraftSource } from "@/lib/draft-source";
import { type OpenEmailOutcome } from "@/lib/plugin-sandbox/open-email";
import { type ComposerMode } from "@/components/mail/use-composer-session";
import { type useTranslations } from "next-intl";
import { useEffect, useState, type ComponentType } from "react";
import type { EmailViewerProps } from "@/components/email/email-viewer";
import { EmptyReaderSkeleton, MailMessageSkeleton } from "@/components/boot-skeleton/mail-skeleton";
import { cn } from "@/lib/cn";
import type { StoreGet } from "@/stores/email/types";

// The viewer (5k+ lines, postal-mime/dompurify) is not needed to paint the
// mail list, and only ever renders after client-side auth resolves: it stays
// out of the route's critical chunk. It is preloaded on idle once the list is
// up (useMailDataSync), and at once when the page opens on a message or
// conversation link (preloadEmailViewer), so an open doesn't wait on a chunk
// fetch.
let loadedViewer: ComponentType<EmailViewerProps> | null = null;
let viewerImport: Promise<ComponentType<EmailViewerProps>> | null = null;

/** Starts loading the viewer's code. Safe to call any number of times. */
export function preloadEmailViewer(): Promise<ComponentType<EmailViewerProps>> {
  viewerImport ??= import("@/components/email/email-viewer").then(
    (m) => {
      loadedViewer = m.EmailViewer;
      return m.EmailViewer;
    },
    (error: unknown) => {
      // A failed chunk fetch is tried again on the next call.
      viewerImport = null;
      throw error;
    },
  );
  return viewerImport;
}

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
  handleMoveConversation: ((members: Email[], leave: () => void, reopen?: (() => void) | undefined) => void) | undefined;
  handleDownloadAttachment: (blobId: string, name: string, type?: string | undefined, forceDownload?: boolean | undefined, source?: EmailBlobContext | undefined, place?: DocumentPlaceEntry["options"]) => Promise<void>;
  handleEditAsNew: (email: Email) => Promise<void>;
  handleEditDraft: (email?: Email | undefined, source?: DraftSource | undefined, options?: { underMessage?: boolean | undefined; replyAllTo?: Email | undefined; }) => Promise<void>;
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
  handleMoveToMailbox: (emailId: string, mailboxId: string, emailKey?: string | undefined) => Promise<void>;
  handleMvPopOut: () => void;
  handleNavigateNext: (() => Promise<OpenEmailOutcome> | undefined) | undefined;
  handleNavigatePrev: (() => Promise<OpenEmailOutcome> | undefined) | undefined;
  handleQuickReply: (body: string, extra?: { composerId?: string; identityId?: string; quickReplyKey?: string }) => Promise<boolean>;
  handleReply: (draftText?: string | undefined, email?: Email | null) => Promise<void>;
  handleReplyAll: (draftText?: string | undefined, email?: Email | null) => Promise<void>;
  handleReplyWithAttachments: (all: boolean, email?: Email | null) => Promise<void>;
  handleSaveQuickReplyDraft: (body: string, extra?: { identityId?: string; email?: Email; login?: string }) => Promise<string | void>;
  handleSetTag: (emailId: string, tagId: string | null, emailKey?: string | undefined, conversation?: Email[] | undefined) => Promise<void>;
  handleTogglePinned: (emailToPin: Email) => Promise<void>;
  handleToggleStar: () => Promise<void>;
  handleUndoSpam: (emailToRestore?: Email | null) => Promise<void>;
  isLoadingEmail: boolean;
  isMobile: boolean;
  isScheduledView: boolean;
  isUnifiedView: boolean;
  leaveIfOpen: (email: Email) => void;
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
  replyDraft: { emailId: string; draft: Email; source: DraftSource; } | null;
  reportDraftOpenFailure: (error: unknown) => void;
  reportEditAsNewFailure: (error: unknown) => void;
  rescheduleScheduledEmail: (client: IJMAPClient, submissionId: string, emailId: string, identityId: string, delayedUntil: string, accountId?: string | undefined) => Promise<SendEmailResult>;
  returnsToList: () => boolean;
  selectedEmail: Email | null;
  selectedEmailIndex: number;
  selectedEmailKeys: Set<string>;
  selectedMailbox: string;
  selectedRowEmails: Email[];
  selectionTakesReader: boolean;
  setComposerMode: React.Dispatch<React.SetStateAction<ComposerMode>>;
  setFullscreenReading: React.Dispatch<React.SetStateAction<boolean>>;
  setSelectionPaneHost: React.Dispatch<React.SetStateAction<HTMLDivElement | null>>;
  setShowComposer: React.Dispatch<React.SetStateAction<boolean>>;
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
  activeAccountId, activeEmails, announceRescheduled, archiveActionEnabled, cancelScheduledForEdit, client,
  composerNode, currentMailboxName, cursorOnly, deepLinkPane, discardReplyDraft, discardingDraftIds,
  dockedReply, emptyPaneBesideList, fullscreenReading, isFocusedMailLayout, handleArchive, handleCancelScheduledSend, handleCompose, handleDelete,
  handleDeleteConversation, deleteReaderConversationEmail, handleMoveConversation, handleDownloadAttachment, handleEditAsNew, handleEditDraft, handleEmailSelect,
  handleForward, handleForwardAsAttachment, handleLoadConversationEmail, handleMarkAsSpam,
  handleSpamRow, handleUndoSpamRow,
  handleMarkConversationEmailRead, handleMobileBack, handleMoveToMailbox, handleMvPopOut, handleNavigateNext,
  handleNavigatePrev, handleQuickReply, handleReply, handleReplyAll, handleReplyWithAttachments, handleSaveQuickReplyDraft, handleSetTag,
  handleTogglePinned, handleToggleStar, handleUndoSpam, isLoadingEmail, isMobile, isScheduledView,
  isUnifiedView, leaveIfOpen, listQueryTotal, mailboxes, markAsRead, moveUnavailableHint, mvConversation,
  mvConversationLoading, mvInlineReply, mvShell, openEmailCanLeaveFolder, openEmailInWindow, openFailure,
  paneConversationView, readerConversationView, readerMove, removeFromFolder, reopenAfterUndo, replyDraft,
  reportDraftOpenFailure, reportEditAsNewFailure, rescheduleScheduledEmail, returnsToList, selectedEmail,
  selectedEmailIndex, selectedEmailKeys, selectedMailbox, selectedRowEmails, selectionTakesReader,
  setComposerMode, setFullscreenReading, setSelectionPaneHost, setShowComposer, t, toastUpdateFailure, undo,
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
        onSetTag={handleSetTag}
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
            const emailKey = selectedEmail?.id === emailId ? emailKeyFor(selectedEmail) : undefined;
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
            const nowRead = !!get().emails
              .find((e) => (emailKey ? emailKeyFor(e) === emailKey : e.id === emailId))?.keywords?.$seen;
            if (nowRead !== read) return; // a plugin stopped it
            if (!opts?.automatic) {
              recordQuietUndo(
                t(read ? 'notifications.email_marked_read' : 'notifications.email_marked_unread'),
                undoKeywordAction(get, client, points, undo),
              );
            }
            // Marking the open message unread returns to the list
            // (Gmail-style, gated on returnToListAfterAction). Staying
            // in the reading pane would just re-mark it read on view.
            if (!read && returnsToList()) {
              handleMobileBack();
            }
          }
        }}
        onDownloadAttachment={handleDownloadAttachment}
        attachmentPlaces
        onQuickReply={handleQuickReply}
        onSaveQuickReplyDraft={handleSaveQuickReplyDraft}
        onOpenQuickReplyDraft={(draftId, login) => void handleEditDraft({ id: draftId } as Email, { localAccountId: login }).catch(reportDraftOpenFailure)}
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
        mvInlineComposer={mvInlineReply ? <MvComposeInline onPopOut={handleMvPopOut}>{composerNode}</MvComposeInline> : undefined}
        replyComposerOpen={dockedReply}
        replyDraft={replyDraft && selectedEmail && replyDraft.emailId === selectedEmail.id && !discardingDraftIds.has(replyDraft.draft.id) ? {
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
            setComposerMode('compose');
            setShowComposer(true);
            return;
          }
          // Restored through the active login's client (see the list's Cancel and edit).
          if (restored) await handleEditDraft(restored, { accountId: selectedEmail.scheduledAccountId, localAccountId: activeAccountId ?? undefined }).catch(reportDraftOpenFailure);
        }}
        onCancelScheduledSend={() => { if (selectedEmail) void handleCancelScheduledSend(selectedEmail); }}
        onRescheduleScheduled={async (delayedUntil) => {
          if (client && selectedEmail?.emailSubmissionId && selectedEmail.scheduledIdentityId) {
            const result = await rescheduleScheduledEmail(client, selectedEmail.emailSubmissionId, selectedEmail.id, selectedEmail.scheduledIdentityId, delayedUntil, selectedEmail.scheduledAccountId);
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
          if (selectedEmail) await handleMoveToMailbox(selectedEmail.id, mailboxId, emailKeyFor(selectedEmail));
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
