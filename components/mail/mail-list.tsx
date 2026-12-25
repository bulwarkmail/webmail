"use client";

import { ErrorBoundary, EmailListErrorFallback } from "@/components/error";
import { EmailList } from "@/components/email/email-list";
import { emailKeyFor } from "@/lib/thread-utils";
import { useProTabStore, type ProEmailTabData, type ProPaneId } from "@/stores/pro-tab-store";
import { listRowSource, type DraftSource } from "@/lib/draft-source";
import { resolveUnstampedEmailAccountId } from "@/stores/email/routing";
import { isFilterEmpty, type SearchFilters } from "@/lib/jmap/search-utils";
import { type Email, type ThreadGroup, type Attachment, type Mailbox } from "@/lib/jmap/types";
import { type IJMAPClient } from "@/lib/jmap/client-interface";
import { type OpenEmailOutcome } from "@/lib/plugin-sandbox/open-email";
import { type ContactSuggestion } from "@/lib/search-suggestions";
import { type ContactSearchField } from "@/components/search/search-box";
import { type LoadListAttachments } from "@/lib/list-attachments";
import { type ComposerMode } from "@/components/mail/use-composer-session";
import { type ComposerDraftData } from "@/components/email/email-composer";
import { type useTranslations } from "next-intl";
import type { StoreGet } from "@/stores/email/types";
import { emailStoreOf } from "@/stores/email/store-handle";
import { noteListOfTab } from "@/stores/email/tab-lists";

export interface MailListProps {
  activeAccountId: string | null;
  /** Loads the open list again after it failed to load. */
  onRetry: () => void;
  showSource: (email: Email) => void;
  /** A double click opened the row in a tab or a window of its own. */
  onOpenedElsewhere: (email: Email) => void;
  activeEmails: Email[];
  activeHasMore: boolean;
  activeIsLoading: boolean;
  archiveActionEnabled: boolean;
  cancelScheduledForEdit: (email: Email) => Promise<Email | null | undefined>;
  client: IJMAPClient | null;
  cursorOnly: boolean;
  emptyPaneBesideList: boolean;
  handleArchive: (email: Email, conversation?: Email[]) => Promise<void>;
  handleBatchForwardAsAttachment: () => Promise<void>;
  handleCancelScheduledSend: (email: Email) => Promise<void>;
  handleClearSearch: () => Promise<void>;
  handleCompose: (onOpen?: (() => void) | undefined) => Promise<void>;
  handleDelete: (email: Email, conversation?: Email[]) => Promise<void>;
  handleEditAsNew: (email: Email) => Promise<void>;
  handleEditDraft: (email?: Email | undefined, source?: DraftSource | undefined, options?: { underMessage?: boolean | undefined; replyAllTo?: Email | undefined; }) => Promise<void>;
  handleEmailPrefetch: (email: Email) => void;
  handleEmailSelect: (email: { id: string; } & Partial<Pick<Email, "sourceClientAccountId" | "sourceAccountId">>, opts?: { cursor?: boolean | undefined; } | undefined) => Promise<OpenEmailOutcome>;
  handleForward: (email?: Email | null) => Promise<void>;
  handleForwardAsAttachment: (email?: Email | null) => Promise<void>;
  handleMarkAsSpam: (email: Email, conversation?: Email[]) => Promise<void>;
  handleMoveToMailbox: (emailId: string, mailboxId: string, emailKey?: string | undefined, conversation?: Email[]) => Promise<void>;
  handleOpenConversation: (thread: ThreadGroup) => Promise<void>;
  /** The list's own menu, for the space below its rows. */
  spaceMenu?: (close: () => void) => React.ReactNode;
  handleOpenListAttachment: (email: Email, attachment: Attachment) => Promise<void>;
  handleReply: (draftText?: string | undefined, email?: Email | null) => Promise<void>;
  handleReplyAll: (draftText?: string | undefined, email?: Email | null) => Promise<void>;
  handleReplyWithAttachments: (all: boolean, email?: Email | null) => Promise<void>;
  handleSelectContactSuggestion: (contact: ContactSuggestion, field: ContactSearchField) => Promise<void>;
  handleSetTag: (emailId: string, tagId: string | null, emailKey?: string | undefined, conversation?: Email[] | undefined) => Promise<void>;
  handleTogglePinned: (email: Email, conversation?: Email[]) => Promise<void>;
  handleUndoSpam: (email: Email, conversation?: Email[]) => Promise<void>;
  initialMailLoadDone: boolean;
  isEmbedded: boolean;
  isLoadingScheduled: boolean;
  isScheduledView: boolean;
  loadListAttachments: LoadListAttachments;
  loadMoreScheduledEmails: (client: IJMAPClient) => Promise<void>;
  markReadWithUndo: (target: Email | Email[], read: boolean) => Promise<void>;
  mvShell: boolean;
  openEmailInWindow: ((email: Email) => void) | null;
  openInTabRef: React.RefObject<((email: Email, where: "front") => void) | null>;
  paneConversationView: boolean;
  proPaneId: ProPaneId | null;
  reportDraftOpenFailure: (error: unknown) => void;
  reportEditAsNewFailure: (error: unknown) => void;
  revealComposer: (mode?: ComposerMode | undefined) => void;
  searchFilters: SearchFilters;
  searchMailboxId: string;
  searchQuery: string;
  selectEmail: (email: Email | null) => void;
  /** The marked row's message: the one on its way to the reader, else the open one. */
  selectedEmail: Email | null;
  selectedMailbox: string;
  selectionPaneHost: HTMLDivElement | null;
  setComposerMode: React.Dispatch<React.SetStateAction<ComposerMode>>;
  setCursorOnly: (next: React.SetStateAction<boolean>) => void;
  setPendingDraft: React.Dispatch<React.SetStateAction<ComposerDraftData | null>>;
  setRescheduleTarget: React.Dispatch<React.SetStateAction<Email | null>>;
  t: ReturnType<typeof useTranslations>;
  toastUpdateFailure: (error: unknown) => void;
  toggleStarWithUndo: (email: Email, conversation?: Email[] | undefined) => Promise<void>;
  viewMailboxes: Mailbox[];
  viewingAccountId: string | null;
  windowDoubleClick: boolean;
}

/**
 * The message list with what the page hands it: the rows, the selection, the
 * row actions and the reading pane's place.
 */
export function renderMailList(get: StoreGet, {
  activeAccountId, activeEmails, activeHasMore, activeIsLoading, archiveActionEnabled, cancelScheduledForEdit,
  client, cursorOnly, emptyPaneBesideList, handleArchive, handleBatchForwardAsAttachment,
  handleCancelScheduledSend, handleClearSearch, handleCompose, handleDelete, handleEditAsNew, handleEditDraft,
  handleEmailPrefetch, handleEmailSelect, handleForward, handleForwardAsAttachment, handleMarkAsSpam,
  handleMoveToMailbox, handleOpenConversation, handleOpenListAttachment, handleReply, handleReplyAll, handleReplyWithAttachments,
  handleSelectContactSuggestion, handleSetTag, handleTogglePinned, handleUndoSpam, initialMailLoadDone,
  isEmbedded, isLoadingScheduled, isScheduledView, loadListAttachments, loadMoreScheduledEmails,
  markReadWithUndo, mvShell, openEmailInWindow, openInTabRef, paneConversationView, proPaneId, reportDraftOpenFailure,
  reportEditAsNewFailure, revealComposer, searchFilters, searchMailboxId, searchQuery, selectEmail,
  selectedEmail, selectedMailbox, selectionPaneHost, setComposerMode, setCursorOnly, setPendingDraft,
  setRescheduleTarget, t, toastUpdateFailure, toggleStarWithUndo, viewMailboxes, viewingAccountId,
  windowDoubleClick, onRetry, spaceMenu, onOpenedElsewhere, showSource,
}: MailListProps) {
  // Tabs: a message in a tab of its own, or the tab it has already. A draft is written on
  // in the composer. "side" is the pane beside this list, made when there is only one.
  const openInTab = (email: Email, where: "background" | "front" | "side") => {
    if (email.keywords?.$draft) {
      void handleEditDraft(email).catch(reportDraftOpenFailure);
      return;
    }
    // The tab reads the row again through the login and account it was listed from.
    const accountId = resolveUnstampedEmailAccountId({
      mailboxes: viewMailboxes,
      selectedMailbox,
      searchActive: !!searchQuery || !isFilterEmpty(searchFilters),
      searchMailboxId,
    });
    const toTab = (row: Email): ProEmailTabData => {
      const source = listRowSource(row, { isScheduledView, viewingAccountId, activeAccountId, accountId });
      return {
        accountId: source.accountId ?? "",
        clientAccountId: source.localAccountId,
        emailId: row.id,
        mailboxId: selectedMailbox,
        title: row.subject?.trim() || t("email_composer.new_message"),
      };
    };
    const here = proPaneId ?? "main";
    const tabId = useProTabStore.getState().openEmailTab(toTab(email), { pane: where === "side" ? (here === "main" ? "split" : "main") : here, background: where === "background" });
    const view = emailStoreOf(get);
    if (view) noteListOfTab(tabId, view, paneConversationView, toTab);
  };
  openInTabRef.current = isEmbedded ? openInTab : null;
  return (
    <ErrorBoundary fallback={EmailListErrorFallback}>
      <EmailList
        spaceMenu={spaceMenu}
        onFindFromSender={(sender) => void handleSelectContactSuggestion(sender, 'from')}
        hideBatchToolbar={mvShell}
        selectionPaneHost={emptyPaneBesideList ? selectionPaneHost : null}
        emails={activeEmails}
        // Mountain View's cursor goes to the row ticked last, as Gmail's
        // does, so j / k go on from there (#1701). Not while a message
        // is open: ticking a row beside it doesn't close it.
        onRowTick={mvShell ? (email) => {
          const open = get().selectedEmail;
          if (open && (!cursorOnly || emailKeyFor(open) === emailKeyFor(email))) return;
          void handleEmailSelect(email, { cursor: true });
          setCursorOnly(true);
        } : undefined}
        selectedEmailKey={selectedEmail ? emailKeyFor(selectedEmail) : undefined}
        // Until the first page of the folder has arrived an empty list
        // is not an empty folder: it draws its skeleton rows, not "no
        // emails".
        isLoading={activeIsLoading || (!initialMailLoadDone && activeEmails.length === 0)}
        hasMore={activeHasMore}
        isLoadingMoreItems={isScheduledView ? isLoadingScheduled && activeEmails.length > 0 : undefined}
        isScheduledView={isScheduledView}
        onRetry={onRetry}
        onLoadMoreScheduled={() => client && loadMoreScheduledEmails(client)}
        onCancelScheduledForEdit={async (email) => {
          if (!client) return;
          // The context menu does not wait for this; report here.
          const restored = await cancelScheduledForEdit(email);
          if (restored === undefined) return;
          if (email.isSmimeScheduled) {
            setComposerMode('compose');
            setPendingDraft(null);
          } else if (restored) {
            // Restored through the active login's client, the one
            // Scheduled lists - not a login browsed before.
            await handleEditDraft(restored, { accountId: email.scheduledAccountId, localAccountId: activeAccountId ?? undefined }).catch(reportDraftOpenFailure);
            return;
          }
          revealComposer();
        }}
        onRescheduleScheduled={(email) => setRescheduleTarget(email)}
        onCancelScheduledSend={handleCancelScheduledSend}
        // A click (or Enter) on a draft opens it in the composer, as
        // Gmail and Outlook do (compose-p2-8). j/k still read it.
        // Mountain View and Scheduled keep their own ways.
        onEmailSelect={!mvShell && !isScheduledView && !isEmbedded ? (email) => {
          if (email.keywords?.$draft) void handleEditDraft(email).catch(reportDraftOpenFailure);
          else void handleEmailSelect(email);
        } : handleEmailSelect}
        onOpenSearchResult={handleEmailSelect}
        onViewSource={showSource}
        onEmailPrefetch={handleEmailPrefetch}
        onEmailDoubleClick={isEmbedded ? (email) => {
          openInTab(email, "front");
          onOpenedElsewhere(email);
        } : (windowDoubleClick ? (email) => {
          // A draft goes back in the composer, as it does from a single click.
          if (email.keywords?.$draft) void handleEditDraft(email).catch(reportDraftOpenFailure);
          else openEmailInWindow?.(email);
          onOpenedElsewhere(email);
        } : undefined)}
        onOpenInTab={isEmbedded ? openInTab : undefined}
        onOpenConversation={handleOpenConversation}
        conversationInReader={paneConversationView}
        // Context menu handlers
        // The row's message; the reply opens it itself (openReplyComposer).
        onReply={(email) => void handleReply(undefined, email)}
        onReplyAll={(email) => void handleReplyAll(undefined, email)}
        onForward={(email) => void handleForward(email)}
        onReplyWithAttachments={(email, all) => void handleReplyWithAttachments(all, email)}
        onForwardAsAttachment={(email) => {
          selectEmail(email);
          handleForwardAsAttachment(email);
        }}
        onBatchForwardAsAttachment={() => {
          void handleBatchForwardAsAttachment();
        }}
        onClearSearch={() => void handleClearSearch()}
        onCompose={() => {
          void handleCompose();
        }}
        onMarkAsRead={async (email, read, conversation) => {
          await markReadWithUndo(conversation ?? email, read).catch(toastUpdateFailure);
        }}
        onToggleStar={async (email, conversation) => {
          await toggleStarWithUndo(email, conversation).catch(toastUpdateFailure);
        }}
        onTogglePinned={async (email, conversation) => {
          await handleTogglePinned(email, conversation);
        }}
        onDelete={async (email, conversation) => {
          await handleDelete(email, conversation);
        }}
        onArchive={archiveActionEnabled ? async (email, conversation) => {
          await handleArchive(email, conversation);
        } : undefined}
        onSetTag={(emailId, color, emailKey, conversation) => {
          handleSetTag(emailId, color, emailKey, conversation);
        }}
        onMoveToMailbox={handleMoveToMailbox}
        onMarkAsSpam={async (email, conversation) => {
          await handleMarkAsSpam(email, conversation);
        }}
        onUndoSpam={async (email, conversation) => {
          await handleUndoSpam(email, conversation);
        }}
        onOpenAttachment={handleOpenListAttachment}
        loadAttachments={loadListAttachments}
        onEditDraft={(email) => {
          void handleEditDraft(email).catch(reportDraftOpenFailure);
        }}
        onEditAsNew={(email) => { void handleEditAsNew(email).catch(reportEditAsNewFailure); }}
        className="flex-1 min-h-0"
      />
    </ErrorBoundary>
  );
}
