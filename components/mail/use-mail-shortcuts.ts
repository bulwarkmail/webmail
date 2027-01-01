"use client";

import { useShallow } from "zustand/react/shallow";
import { useMemo, useRef, useEffect } from "react";
import { useTranslations } from "next-intl";
import type { Email, Mailbox, ThreadGroup, UnifiedMailboxRole } from "@/lib/jmap/types";
import { UNIFIED_MAILBOX_IDS } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { isFilterEmpty, type SearchFilters } from "@/lib/jmap/search-utils";
import type { ContactSearchField } from "@/components/search/search-box";
import type { ContactSuggestion } from "@/lib/search-suggestions";
import type { OpenEmailOutcome } from "@/lib/plugin-sandbox/open-email";
import { confirmMailRemoval } from "@/lib/mail-removal-confirm";
import { confirmAt, favoritePlace, folderPlace, selectionPlace, type MailAsk } from "@/components/email/mail-ask";
import { findNextUnreadIndex } from "@/lib/next-unread-email";
import { emitThreadExpand } from "@/lib/plugin-thread-expand";
import { conversationInList, emailKeyFor, getEmailTagIds, threadKeyFor } from "@/lib/thread-utils";
import { runLayoutCommand } from "@/lib/layout-commands";
import { useAccountTags, useEmailTagScope } from "@/hooks/use-account-tags";
import { getMailboxPath } from "@/lib/mailbox-tree";
import { canExport, deviceSubjectOf } from "@/lib/device-policy";
import { guardOfflineMailChanges } from "@/lib/offline-key-guard";
import { useAppCommands } from "@/lib/app-commands";
import { useMailSearchRequests } from "@/lib/mail-search-request";
import { useDesktopCommands } from "@/lib/desktop/commands";
import { usePolicyStore } from "@/stores/policy-store";
import { refreshMailView } from "@/lib/manual-mail-refresh";
import { markSelectionReadWithUndo, runBatchEmailAction, setSelectionStarredWithUndo, setSelectionTagWithUndo, toastWithUndo, undoLabels, undoMoveAction } from "@/lib/email-action-toast";
import { batchToastTitle, nothingArchivedTitle, selectionRowCount } from "@/lib/selection-toast";
import { useKeyboardShortcuts, type GoToMailboxTarget, type KeyboardShortcutHandlers } from "@/hooks/use-keyboard-shortcuts";
import { useUndoShortcut } from "@/hooks/use-undo-shortcut";
import { useOpenEmailInWindow } from "@/hooks/use-popouts-available";
import { useIsFocusedProTab } from "@/hooks/use-pane-context";
import { useConnectionState } from "@/hooks/use-connection-state";
import { useSaveEmails } from "@/hooks/use-message-file-actions";
import { useMoveDialogStore } from "@/components/email/move-to-dialog";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import type { ActiveView } from "@/stores/ui-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useProTabStore } from "@/stores/pro-tab-store";
import { ArchiveMailboxNotFoundError } from "@/stores/email/archive";
import { moveFoldersFor } from "@/stores/email/routing";
import { pickedEmail } from "@/stores/email/slices/selection";
import { askedSelection, resolveSelectedEmails } from "@/stores/email/source-batches";
import { restoreBatchesFor, restoreBatchesForSelection } from "@/stores/email/restore-points";
import { ruleKeys, ruleSelection } from "@/stores/email/row-where";
import type { CrossAccountMoveReceipt } from "@/stores/email/types";
import { toast } from "@/stores/toast-store";
import type { ComposerRequestClose } from "@/components/email/email-composer";
import { useEmailStoreApi, useIsFolderTab } from "@/hooks/use-email-store-api";

const NO_EMAILS: Email[] = [];

/**
 * Scrolls the visible reading pane by one page (85% of viewport height) for
 * Space / Shift+Space (#2154). Skips hidden or inert panes kept mounted behind
 * another Pro tab or collapsed mobile view.
 */
export function scrollVisibleReaderPane(direction: 1 | -1, root: ParentNode = document): boolean {
  const panes = Array.from(root.querySelectorAll<HTMLElement>("[data-reader-scroll]"));
  const pane = panes.find((el) => !el.closest('[hidden], [inert], [aria-hidden="true"]'));
  if (!pane) return false;
  const page = Math.max(100, Math.round((pane.clientHeight || 400) * 0.85));
  const delta = page * direction;
  pane.scrollBy({ top: delta, behavior: "smooth" });
  return true;
}

/** Whether the reading pane shows the end of the message (its start with -1). True with nothing to scroll. */
export function readerPaneAtEnd(direction: 1 | -1, root: ParentNode = document): boolean {
  const pane = Array.from(root.querySelectorAll<HTMLElement>("[data-reader-scroll]")).find((el) => !el.closest('[hidden], [inert], [aria-hidden="true"]'));
  if (!pane) return true;
  return direction === 1 ? pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2 : pane.scrollTop <= 0;
}

/** Conversations unfolded at once by a key; each is a request of its own. */
const EXPAND_AT_ONCE = 4;

/** The page's handlers defined after these keys; each is that render's. */
interface LaterHandlers {
  handleEmailSelect: (email: Email, opts?: { cursor?: boolean }) => Promise<OpenEmailOutcome>;
  handleMobileBack: () => void;
  showSource: (email: Email) => void;
  leaveAfterUnread: (email: Email) => void;
  handleClearSearch: () => Promise<void>;
  handleCompose: () => Promise<void>;
  handleForward: (email?: Email | null) => Promise<void>;
  handleToggleStar: () => Promise<void>;
  handleArchive: (email?: Email | null, from?: { leave?: () => void }) => Promise<void>;
  /** `forGood`: destroyed instead of moved to the Trash (Shift+Delete). */
  handleDelete: (forGood?: boolean, email?: Email | null, from?: { leave?: () => void }) => Promise<void>;
  handleDeleteConversation?: (members: Email[], leave: () => void, reopen?: () => void, opts?: { forGood?: boolean }) => Promise<void>;
  handleCancelScheduledSend: (email: Email) => Promise<void>;
  handleMarkAsSpam: (email?: Email | null) => Promise<void>;
  handleUndoSpam: (email?: Email | null) => Promise<void>;
  goToStarred: () => void;
  handleMailboxSelect: (mailboxId: string) => Promise<void>;
  handleSelectContactSuggestion: (contact: ContactSuggestion, field: ContactSearchField) => Promise<void>;
  handleSearch: (query: string) => Promise<void>;
  markReadWithUndo: (target: Email | Email[], read: boolean) => Promise<void>;
  toastUpdateFailure: (error: unknown) => void;
  deleteSelectedRows: (forGood?: boolean) => Promise<boolean>;
  handleManualRefresh: () => Promise<void>;
  /** A conversation row's actions (see the rule in use-email-actions). */
  handleDeleteRow: (email: Email, conversation?: Email[], forGood?: boolean) => Promise<void>;
  handleArchiveRow: (email: Email, conversation?: Email[]) => Promise<void>;
  handleSpamRow: (email: Email, conversation?: Email[]) => Promise<void>;
  handleUndoSpamRow: (email: Email, conversation?: Email[]) => Promise<void>;
  handleMoveRow: (emailId: string, mailboxId: string, emailKey?: string, conversation?: Email[]) => Promise<void>;
  toggleStarWithUndo: (email: Email, conversation?: Email[]) => Promise<void>;
  markReadRow: (target: Email | Email[], read: boolean) => Promise<void>;
  setTagRow: (emailId: string, tagId: string | null, emailKey?: string, conversation?: Email[]) => Promise<void>;
  handleEditAsNew: (email: Email) => Promise<void>;
  handleMarkFolderRead: (mailboxId: string) => Promise<void>;
  handleDeleteFolder?: (mailboxId: string, at: string, login?: string) => Promise<void>;
  handleRenameFolder: (mailboxId: string, fromFolderList?: boolean, options?: { targetLoginId?: string; section?: 'unread' | 'recent' }) => Promise<void>;
}

interface MailShortcutsOptions {
  activeEmails: Email[];
  activeView: ActiveView;
  archiveActionEnabled: boolean;
  client: IJMAPClient | null;
  composerRequestCloseRef: { current: ComposerRequestClose | null };
  conversationThread?: ThreadGroup | null;
  ask: MailAsk;
  /** A list where picking a row doesn't open it: Mountain View's, or one without a reading pane. */
  cursorList: boolean;
  cursorOnly: boolean;
  deepLinkPane: 'message' | 'thread' | null;
  disableThreading: boolean;
  interfaceLayout: string;
  isAuthenticated: boolean;
  isEmbedded: boolean;
  isMobile: boolean;
  isScheduledView: boolean;
  isUnifiedView: boolean;
  /** The reader is on screen in the list's place. */
  messageCoversList: boolean;
  /** This view takes the keys that work from any tab, and the palette's commands (useMailDuty). */
  onDuty: boolean;
  /** This view's element: its own search field, with several views on the page. */
  rootRef: React.RefObject<HTMLElement | null>;
  mailboxes: Mailbox[];
  /** The folders of the login on screen, for what the open folder is: ids repeat across logins. */
  viewMailboxes: Mailbox[];
  mvShell: boolean;
  openFailure: { target: { id: string } } | null;
  openMoveDialogFor: (email: Email) => void;
  paneConversationView: boolean;
  searchFilters: SearchFilters;
  searchQuery: string;
  selectedEmail: Email | null;
  selectedEmailKeys: Set<string>;
  selectedMailbox: string;
  selectedRowEmails: Email[];
  setActiveView?: (view: 'list' | 'viewer') => void;
  setCursorOnly: (cursorOnly: boolean) => void;
  setMobileSearchOpen: (open: boolean) => void;
  setOpenFailure: (failure: null) => void;
  setShowShortcutsModal: (show: boolean) => void;
  setSidebarOpen: (open: boolean) => void;
  showComposer: boolean;
  showCrossStarred: boolean;
  sidebarOpen: boolean;
  /** The message j and k open next (stepListEmail). */
  stepFrom: (direction: 1 | -1) => Email | null;
  unifiedRole: UnifiedMailboxRole | null;
  viewingAccountId: string | null;
  later: LaterHandlers;
}

/**
 * The mail page's keys, its commands in the command palette and the tour,
 * and the desktop app's menu bar: one set of handlers for all three, enabled
 * from what is on screen.
 */
export function useMailShortcuts({
    activeEmails, activeView, archiveActionEnabled, client, composerRequestCloseRef, conversationThread = null, ask,
    cursorList, cursorOnly, deepLinkPane, disableThreading, interfaceLayout, isAuthenticated, isEmbedded,
    isMobile, isScheduledView, isUnifiedView, messageCoversList, onDuty, rootRef, mailboxes, viewMailboxes, mvShell, openFailure,
    openMoveDialogFor, paneConversationView, searchFilters, searchQuery, selectedEmail, selectedEmailKeys,
    selectedMailbox, selectedRowEmails, setCursorOnly, setMobileSearchOpen, setOpenFailure,
    setShowShortcutsModal, setSidebarOpen, showComposer, showCrossStarred, sidebarOpen, stepFrom,
    unifiedRole, viewingAccountId,
  later,
}: MailShortcutsOptions) {
  const emailStore = useEmailStoreApi();
  const t = useTranslations();
  const tNotifications = useTranslations('notifications');
  const undo = undoLabels(tNotifications);
  const thunderbirdKeys = useSettingsStore((s) => s.keySet === 'thunderbird');
  const tRemove = useTranslations('remove_questions');
  const tP2Desk = useTranslations('mail_p2_desk');
  const {
    batchArchive, batchMarkAsSpam, batchUndoSpam, clearSelection, selectAllEmails, selectEmail, toggleEmailSelection,
  } = useEmailStore(useShallow((state) => ({
    batchArchive: state.batchArchive, batchMarkAsSpam: state.batchMarkAsSpam, batchUndoSpam: state.batchUndoSpam,
    clearSelection: state.clearSelection, selectAllEmails: state.selectAllEmails, selectEmail: state.selectEmail,
    toggleEmailSelection: state.toggleEmailSelection,
  })));
  const {
    handleEmailSelect, handleMobileBack, showSource, leaveAfterUnread, handleClearSearch, handleCompose,
    handleForward, handleToggleStar, handleArchive, handleDelete, handleDeleteConversation,
    handleCancelScheduledSend, handleMarkAsSpam, handleUndoSpam, goToStarred,
    handleMailboxSelect, handleSelectContactSuggestion, handleSearch, markReadWithUndo,
    toastUpdateFailure, deleteSelectedRows, handleManualRefresh,
    handleDeleteRow, handleArchiveRow, handleSpamRow, handleUndoSpamRow, handleMoveRow, toggleStarWithUndo, markReadRow,
    setTagRow, handleEditAsNew, handleMarkFolderRead, handleRenameFolder, handleDeleteFolder,
  } = later;
  // Keyboard actions target only what is visible on screen. Where the reader
  // takes the list's place (a phone, the focused layout, Mountain View, full
  // screen), that is the message in it, as its toolbar does; the rows ticked
  // behind it stay ticked and count again back in the list (#1231).
  const shortcutsTargetSelection = selectedEmailKeys.size > 0 && !messageCoversList;
  const phoneConversation = isMobile && activeView === 'viewer' ? conversationThread : null;
  const phoneListOnly = isMobile && activeView === 'list';
  const visibleEmail = phoneConversation ? phoneConversation.latestEmail : (phoneListOnly ? null : selectedEmail);
  const visibleRowEmails = phoneConversation
    ? (disableThreading ? [phoneConversation.latestEmail] : conversationInList(phoneConversation.latestEmail, activeEmails))
    : (phoneListOnly ? [] : selectedRowEmails);
  // A Mountain View cursor on a row that isn't open is that row: its keys
  // act on the messages the row holds, as its buttons do. An open message
  // is the reader's, and its keys act on that message.
  const cursorRow = !phoneConversation && cursorOnly && visibleEmail && !disableThreading && !isScheduledView
    ? conversationInList(visibleEmail, activeEmails)
    : null;

  // The shortcuts are memoised on a few values; Reply reads state that comes
  // later, such as the reply draft found for the open message (#2022). They
  // call the handlers of the latest render, as the reader's buttons do.
  /** Opens a message in a Pro tab; set by the message list (mail-list.tsx), which knows where a row is from. */
  const openInTabRef = useRef<((email: Email, where: "front") => void) | null>(null);
  const replyHandlersRef = useRef<{ reply: (email?: Email | null) => void; replyAll: (email?: Email | null) => void; editDraft: (email?: Email) => void }>({ reply: () => {}, replyAll: () => {}, editDraft: () => {} });
  // Without a reading pane the arrows of Thunderbird's keys move along the rows and open
  // none. From an open message they go on to the next one, as every other key set does.
  const keysMoveCursor = mvShell || (cursorList && thunderbirdKeys && (cursorOnly || !selectedEmail));
  /** Where going on starts: the row on its way to the reader, else the open message. */
  const picked = () => pickedEmail({ opening: emailStore.getState().opening, selectedEmail });
  const keyboardHandlers = useMemo(() => ({
    onNextEmail: () => {
      const next = stepFrom(1);
      if (next) {
        void handleEmailSelect(next, { cursor: keysMoveCursor });
        if (keysMoveCursor) setCursorOnly(true);
      }
    },
    onPreviousEmail: () => {
      const previous = stepFrom(-1);
      if (previous) {
        void handleEmailSelect(previous, { cursor: keysMoveCursor });
        if (keysMoveCursor) setCursorOnly(true);
      }
    },
    // `n`: open the next unread message below the current one, in the order
    // the list has loaded. Only the loaded rows count; say so when none is
    // left instead of wrapping to the top. (#514)
    onNextUnread: () => {
      const nextIndex = findNextUnreadIndex(activeEmails, picked()?.id);
      if (nextIndex === -1) {
        toast.info(t('shortcuts.navigation.no_more_unread'));
        return;
      }
      void handleEmailSelect(activeEmails[nextIndex]);
    },
    onPageMessage: (direction: 1 | -1) => {
      if (!visibleEmail || cursorOnly) return;
      scrollVisibleReaderPane(direction);
    },
    onOpenEmail: () => {
      // In Pro the reading pane has it already: Enter opens it in a tab, as a double click does.
      if (isEmbedded) {
        if (visibleEmail) openInTabRef.current?.(visibleEmail, "front");
        return;
      }
      // Outside Mountain View the email is already open by virtue of being
      // selected; under it this is the step that promotes cursor to open.
      setCursorOnly(false);
    },
    onCloseEmail: () => {
      // On a phone, Escape while reading a conversation or message uses the
      // same Back cleanup as the toolbar arrow so nothing stale stays open.
      // So does the notice of a message that didn't open, where it covers the list.
      if ((isMobile && activeView === 'viewer') || (openFailure && messageCoversList)) {
        handleMobileBack();
        return;
      }
      // Escape with nothing open or ticked leaves a search (mail-p3-3).
      const { selectedEmailKeys: ticked } = emailStore.getState();
      const onlyMarked = cursorOnly && !mvShell;
      if ((!visibleEmail || onlyMarked) && ticked.size === 0 && (searchQuery || !isFilterEmpty(searchFilters))) {
        void handleClearSearch();
        return;
      }
      if (cursorList && !mvShell && !cursorOnly) {
        handleMobileBack();
        return;
      }
      setCursorOnly(false);
      selectEmail(null);
      if (isMobile) {
        handleMobileBack();
      }
    },
    // An open draft shows Edit in place of Reply, Reply all and Forward:
    // r does what Edit does and the other keys do nothing (#2080).
    onReply: () => {
      if (isScheduledView || !visibleEmail) return;
      if (visibleEmail.keywords?.$draft) replyHandlersRef.current.editDraft(phoneConversation ? visibleEmail : undefined);
      else replyHandlersRef.current.reply(phoneConversation ? visibleEmail : undefined);
    },
    onReplyAll: () => {
      if (isScheduledView || visibleEmail?.keywords?.$draft) return;
      if (visibleEmail) replyHandlersRef.current.replyAll(phoneConversation ? visibleEmail : undefined);
    },
    onForward: () => {
      if (isScheduledView || visibleEmail?.keywords?.$draft) return;
      if (visibleEmail) handleForward(phoneConversation ? visibleEmail : undefined);
    },
    onToggleStar: () => {
      if (isScheduledView) return;
      if (phoneConversation) void toggleStarWithUndo(phoneConversation.latestEmail).catch(toastUpdateFailure);
      else if (visibleEmail && cursorRow) void toggleStarWithUndo(visibleEmail, cursorRow).catch(toastUpdateFailure);
      else if (visibleEmail) handleToggleStar();
    },
    onArchive: archiveActionEnabled ? async () => {
      if (isScheduledView) return;
      if (phoneConversation) {
        await handleArchive(phoneConversation.latestEmail, { leave: handleMobileBack });
        return;
      }
      if (shortcutsTargetSelection && client) {
        const ticked = emailStore.getState().selectedEmailKeys;
        const keys = ruleKeys(emailStore.getState, client, 'archive') ?? ticked;
        if (keys.size === 0) {
          toast.info(nothingArchivedTitle(t, resolveSelectedEmails(emailStore.getState()), ticked.size));
          return;
        }
        const asked = askedSelection(emailStore.getState, keys);
        if (!(await confirmMailRemoval('archive', keys.size, confirmAt(ask.confirm, selectionPlace(ticked)), tRemove))) return;
        const now = asked();
        if (!now) {
          toast.error(t('deep_link.message_not_found'));
          return;
        }
        // Counted as the selection bar counts: conversations (mail-18).
        const rows = selectionRowCount(now.messages, now.keys.size, disableThreading);
        const restore = restoreBatchesFor(emailStore.getState, now.messages, client);
        await runBatchEmailAction(emailStore.getState, emailStore.setState, () => batchArchive(client, undefined, now.keys), {
          success: batchToastTitle(t, 'archive', rows, disableThreading),
          undo: undoMoveAction(emailStore.getState, client, restore, undo),
          error: t('notifications.error_archiving'),
          describeError: (error) => error instanceof ArchiveMailboxNotFoundError
            ? t('email_viewer.archive_mailbox_not_found')
            : undefined,
        });
      } else if (visibleEmail && cursorRow) {
        await handleArchiveRow(visibleEmail, cursorRow);
      } else if (visibleEmail) {
        handleArchive();
      }
    } : undefined,
    onDelete: async (forGood = false) => {
      // Delete on a scheduled message cancels the send, back into Drafts.
      if (isScheduledView) {
        if (visibleEmail) await handleCancelScheduledSend(visibleEmail);
        return;
      }
      if (phoneConversation) {
        const target = phoneConversation.latestEmail;
        const members = disableThreading ? [] : conversationInList(target, activeEmails);
        if (members.length > 1 && handleDeleteConversation) {
          await handleDeleteConversation(members, handleMobileBack, undefined, forGood ? { forGood: true } : undefined);
        } else {
          await handleDelete(forGood, target, { leave: handleMobileBack });
        }
        return;
      }
      if (shortcutsTargetSelection && client) {
        await deleteSelectedRows(forGood);
      } else if (visibleEmail && cursorRow) {
        await handleDeleteRow(visibleEmail, cursorRow, forGood);
      } else if (visibleEmail) {
        handleDelete(forGood);
      }
    },
    /** `stay` true keeps the message open: a toggle key's second press turns it back. */
    onMarkAsUnread: async (stay?: unknown) => {
      if (isScheduledView) return;
      if (!client) return;
      if (phoneConversation) {
        const target = phoneConversation.latestEmail;
        await markReadWithUndo(target, false).then(() => { if (stay !== true) handleMobileBack(); }, toastUpdateFailure);
        return;
      }
      if (shortcutsTargetSelection) {
        await markSelectionReadWithUndo(emailStore.getState, emailStore.setState, client, false, {
          success: t('notifications.emails_marked_unread', { count: selectedEmailKeys.size }),
          error: t('notifications.error_updating'),
          labels: undo,
        });
      } else if (visibleEmail) {
        const open = visibleEmail;
        await (cursorRow ? markReadRow(cursorRow, false) : markReadWithUndo(visibleRowEmails, false)).then(() => { if (stay !== true) leaveAfterUnread(open); }, toastUpdateFailure);
      }
    },
    onMarkAsRead: async () => {
      if (isScheduledView) return;
      if (!client) return;
      if (phoneConversation) {
        await markReadWithUndo(phoneConversation.latestEmail, true).catch(toastUpdateFailure);
        return;
      }
      if (shortcutsTargetSelection) {
        await markSelectionReadWithUndo(emailStore.getState, emailStore.setState, client, true, {
          success: t('notifications.emails_marked_read', { count: selectedEmailKeys.size }),
          error: t('notifications.error_updating'),
          labels: undo,
        });
      } else if (visibleEmail) {
        await (cursorRow ? markReadRow(cursorRow, true) : markReadWithUndo(visibleRowEmails, true)).catch(toastUpdateFailure);
      }
    },
    /** `spam` left out: whichever it isn't. True only marks as spam, false only takes it back. */
    onToggleSpam: async (spam?: boolean) => {
      if (isScheduledView) return;
      // An aggregate role view ("All Junk") selects a virtual folder: its
      // role decides, as for the list's batch actions.
      const currentRole = viewMailboxes.find(m => m.id === selectedMailbox)?.role
        ?? (isUnifiedView ? (unifiedRole ?? undefined) : undefined);
      // Marking your own outgoing mail as spam makes no sense - the toolbar
      // and menus hide the action in Sent/Drafts/Scheduled, so the shortcut
      // is a no-op there too.
      if (['sent', 'drafts', 'scheduled'].includes(currentRole || '')) return;
      const isInJunk = currentRole === 'junk';
      if (spam === isInJunk) return;
      if (phoneConversation) {
        const target = phoneConversation.latestEmail;
        const members = disableThreading ? [] : conversationInList(target, activeEmails);
        handleMobileBack();
        if (isInJunk) {
          if (members.length > 1) await handleUndoSpamRow(target, members);
          else await handleUndoSpam(target);
        } else {
          if (members.length > 1) await handleSpamRow(target, members);
          else await handleMarkAsSpam(target);
        }
        return;
      }
      if (shortcutsTargetSelection && client) {
        // The spam actions take bare ids of the viewed account: resolve the
        // selection keys through the loaded rows and thread members.
        // The ticks as the conversation rule lets Spam and Not spam take them.
        const messages = ruleSelection(emailStore.getState, client, isInJunk ? 'notSpam' : 'spam');
        if (messages.length === 0) {
          toast.info(t('notifications.spam_own_copies', { count: emailStore.getState().selectedEmailKeys.size }));
          return;
        }
        const ids = messages.map(e => e.id);
        const keys = new Set(messages.map(emailKeyFor));
        const restore = restoreBatchesFor(emailStore.getState, messages, client, undefined, { spam: true });
        try {
          if (isInJunk) {
            if (await batchUndoSpam(client, ids, keys)) toastWithUndo(t('email_viewer.spam.toast_not_spam_batch', { count: ids.length }), undoMoveAction(emailStore.getState, client, restore, undo));
          } else {
            if (await batchMarkAsSpam(client, ids, keys)) toastWithUndo(t('email_viewer.spam.toast_batch', { count: ids.length }), undoMoveAction(emailStore.getState, client, restore, undo));
          }
        } catch (error) {
          console.error("Failed to batch toggle spam:", error);
          toast.error(t(isInJunk ? 'email_viewer.spam.error_not_spam' : 'email_viewer.spam.error'));
        }
      } else if (visibleEmail && cursorRow) {
        if (isInJunk) await handleUndoSpamRow(visibleEmail, cursorRow);
        else await handleSpamRow(visibleEmail, cursorRow);
      } else if (visibleEmail) {
        if (visibleRowEmails.length > 1) {
          if (isInJunk) await handleUndoSpamRow(visibleEmail, visibleRowEmails);
          else await handleSpamRow(visibleEmail, visibleRowEmails);
        } else if (isInJunk) {
          handleUndoSpam();
        } else {
          handleMarkAsSpam();
        }
      }
    },
    onCompose: () => {
      void handleCompose();
    },
    onFocusSearch: () => {
      if (isScheduledView) return;
      const findSearchInput = () => (rootRef.current ?? document).querySelector<HTMLInputElement>('[data-search-input]');
      const focusSearch = () => {
        const searchInput = findSearchInput();
        if (searchInput) {
          searchInput.focus();
          searchInput.select();
        }
      };
      // The field can be in the list, which an open message has collapsed, and
      // that message has to close first. Mountain View's is in the top bar.
      if (findSearchInput()?.closest('[inert]')) {
        // A linked message still arriving holds the list collapsed: nothing to
        // go back to yet.
        if (deepLinkPane !== null) return;
        handleMobileBack();
        requestAnimationFrame(() => requestAnimationFrame(focusSearch));
      } else {
        focusSearch();
      }
    },
    onShowHelp: () => {
      setShowShortcutsModal(true);
    },
    onRefresh: async () => {
      if (client) await refreshMailView(emailStore.getState, client);
    },
    onDeleteFolder: (row: HTMLElement) => {
      const favorite = row.dataset.favoriteId;
      const id = favorite ?? row.dataset.mailboxId;
      const login = row.dataset.folderLogin;
      if (!id || (!login && row.closest('[data-other-login]'))) return;
      void handleDeleteFolder?.(id, favorite ? favoritePlace(id) : folderPlace(id), login);
    },
    onRenameFolder: () => {
      const active = document.activeElement instanceof Element ? document.activeElement : null;
      const focusedRow = active?.closest('[data-folder-nav]')
        ? active.closest<HTMLElement>('[data-mailbox-id], [data-favorite-id]')
        : null;
      if (focusedRow) {
        const sectionAttr = focusedRow.closest('[data-folder-section]')?.getAttribute('data-folder-section');
        const section = sectionAttr === 'unread' || sectionAttr === 'recent' ? sectionAttr : undefined;
        const rowLoginId = focusedRow.getAttribute('data-folder-login') ?? undefined;
        const focusedId = focusedRow.getAttribute('data-mailbox-id') ?? focusedRow.getAttribute('data-favorite-id');
        const activeLoginId = useAuthStore.getState().activeAccountId;
        if (section && rowLoginId && rowLoginId !== activeLoginId) {
          const state = emailStore.getState();
          const folder = focusedId
            ? (state.accountMailboxes[rowLoginId] ?? []).find((mb) => mb.id === focusedId)
              ?? (state.accountSharedMailboxes[rowLoginId] ?? []).find((mb) => mb.id === focusedId)
            : undefined;
          if (folder && !folder.role && folder.myRights?.mayRename !== false) {
            void handleRenameFolder(folder.id, true, { targetLoginId: rowLoginId, section });
          }
          return;
        }
        if (focusedRow.closest('[data-other-login]')) return;
        const folder = focusedId ? emailStore.getState().mailboxes.find((mb) => mb.id === focusedId) : undefined;
        // The folders the server gave a role keep their names, as in the folder's menu.
        if (folder && !folder.role && folder.myRights?.mayRename !== false) {
          void handleRenameFolder(folder.id, true, section ? { targetLoginId: activeLoginId ?? undefined, section } : undefined);
        }
        return;
      }
      const folder = viewMailboxes.find((mb) => mb.id === selectedMailbox);
      if (folder && !folder.role && folder.myRights?.mayRename !== false) void handleRenameFolder(folder.id);
    },
    onSelectAll: () => {
      if (isScheduledView) return;
      selectAllEmails();
    },
    // Escape, which also closes the open message: the first one goes back to the list as it was.
    onDeselectAll: () => {
      if (!messageCoversList) clearSelection();
    },
    // Shift + ↓/↑ (and Shift + j/k): grow or shrink the ticked range from the
    // open message without opening each row on the way. (#992)
    onExtendSelection: (direction: 1 | -1) => {
      if (isScheduledView) return;
      emailStore.getState().extendSelection(direction);
    },
    // `x` under Mountain View: put the focused conversation in or out of the
    // selection. Only reachable there, where `x` is handed over from thread
    // expansion.
    onToggleSelection: () => {
      if (isScheduledView || !visibleEmail) return;
      toggleEmailSelection(visibleEmail);
    },
    // Mountain View's `g` sequences. `g s` goes to the "All starred" view when
    // the user has one - a list you arrive at and leave, like the other `g`
    // destinations. Without it there is no starred destination here, and the
    // fallback is the advanced-search star toggle: it shows the same messages,
    // but as a search you then have to clear. All mail uses the folder the
    // account nominated in Layout settings, falling back to its Archive.
    onGoToMailbox: (target: GoToMailboxTarget) => {
      if (isScheduledView && target !== 'inbox') return;
      if (target === 'starred') {
        goToStarred();
        return;
      }
      const roleFor = { inbox: 'inbox', sent: 'sent', drafts: 'drafts' } as const;
      if (target === 'all') {
        const configured = viewingAccountId
          ? useSettingsStore.getState().allMailFolderIds[viewingAccountId]
          : undefined;
        const allMailId = (typeof configured === 'string' ? configured : undefined)
          ?? mailboxes.find((mb) => mb.role === 'archive')?.id;
        if (allMailId) void handleMailboxSelect(allMailId);
        return;
      }
      const mailbox = mailboxes.find((mb) => mb.role === roleFor[target]);
      if (mailbox) void handleMailboxSelect(mailbox.id);
    },
    // `x` in the help modal: expand/collapse the selected email's thread. Same
    // steps as EmailList.handleToggleThreadExpansion - expanding pulls the
    // thread's messages and marks them read (following markAsReadDelay),
    // collapsing only toggles. (#683)
    onToggleThreadExpansion: () => {
      // The reading pane shows the conversation; the list never unfolds it.
      if (isScheduledView || !client || paneConversationView) return;
      if (!visibleEmail?.threadId) return;
      const threadKey = threadKeyFor(visibleEmail);
      const store = emailStore.getState();
      const wasExpanded = store.expandedThreadIds.has(threadKey);
      store.toggleThreadExpansion(threadKey);
      const members = () => emailStore.getState().threadEmailsCache.get(threadKey)
        ?? activeEmails.filter((e) => e.threadId && threadKeyFor(e) === threadKey);
      if (!wasExpanded) {
        void store.fetchThreadEmails(client, threadKey).then(() => {
          emitThreadExpand(threadKey, members(), true);
          emailStore.getState().autoMarkExpandedThreadAsRead(client, threadKey);
        });
      } else {
        emitThreadExpand(threadKey, members(), false);
      }
    },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [activeEmails, activeView, conversationThread, selectedEmail, selectedRowEmails, visibleEmail, visibleRowEmails, client, selectedMailbox, isMobile, selectedEmailKeys, mailboxes, viewMailboxes, isScheduledView, mvShell, cursorOnly, cursorList, keysMoveCursor, showCrossStarred, isUnifiedView, unifiedRole, archiveActionEnabled, deepLinkPane, disableThreading, messageCoversList, shortcutsTargetSelection]);

  // Initialize keyboard shortcuts
  const openEmailInWindow = useOpenEmailInWindow();
  const singleKeyShortcuts = useSettingsStore((s) => s.singleKeyShortcuts);
  // Under Pro this page stays mounted behind other tabs. Its mail shortcuts
  // are only for when it is in front: e on the Calendar tab archived the mail
  // selected here, out of sight. The help opens from any tab, and so does a new
  // message, which touches nothing out of sight, except on the Calendar tab: its
  // c is New event.
  const isFocusedProTab = useIsFocusedProTab();
  const calendarTabInFront = useProTabStore((state) => {
    const id = state.focusedPaneId === 'split' ? state.activeSplitTabId : state.activeTabId;
    return state.tabs.find((tab) => tab.id === id)?.kind === 'calendar';
  });
  const mailKindInFront = useProTabStore((state) => {
    const id = state.focusedPaneId === 'split' ? state.activeSplitTabId : state.activeTabId;
    const kind = state.tabs.find((tab) => tab.id === id)?.kind;
    return kind === 'mail' || kind === 'email' || kind === 'folder' || kind === 'search' ? kind : null;
  });
  const mailShortcutsApply = !isEmbedded || isFocusedProTab;
  // A folder's own tab in front takes all of them itself.
  const isFolderTab = useIsFolderTab();
  const forWholePage = onDuty && (isFolderTab ? isFocusedProTab || mailKindInFront !== 'folder' : mailKindInFront !== 'folder');
  // Offline with no mail kept on this device, a key that changes mail can't
  // run: say so rather than do nothing (mail-p2-7).
  const connection = useConnectionState();
  const canChangeMailRef = useRef(connection.canChangeMail);
  canChangeMailRef.current = connection.canChangeMail;
  const tagTarget = shortcutsTargetSelection ? activeEmails.find((email) => selectedEmailKeys.has(emailKeyFor(email))) : visibleEmail;
  const tags = useAccountTags(useEmailTagScope(tagTarget)).definitions;
  /** What the keys act on: the ticked messages, the cursor's row, or what the open row holds. */
  const keyTargets = (): Email[] => shortcutsTargetSelection
    ? resolveSelectedEmails(emailStore.getState())
    : cursorRow ?? (visibleRowEmails.length > 0 ? visibleRowEmails : visibleEmail ? [visibleEmail] : []);
  const openUnread = (direction: 1 | -1, skip?: (email: Email) => boolean) => {
    const index = findNextUnreadIndex(activeEmails, picked()?.id, direction, skip);
    if (index === -1) toast.info(t(direction === 1 ? 'shortcuts.navigation.no_more_unread' : 'key_sets.no_unread_above'));
    else void handleEmailSelect(activeEmails[index]);
  };
  const tagSelection = async (tagIds: string[], add: boolean) => {
    if (!client) return;
    try {
      for (const tagId of tagIds) {
        await setSelectionTagWithUndo(emailStore.getState, client, tagId, add, {
          describe: (count) => tNotifications(add ? 'emails_tagged' : 'tag_removed_count', { count }),
          labels: undo,
        });
      }
    } catch (error) {
      toastUpdateFailure(error);
    }
  };
  // The reading pane shows the conversation; the list never unfolds it.
  const unfolds = !isScheduledView && !paneConversationView && !disableThreading;
  const collapseAll = () => {
    const state = emailStore.getState();
    const expanded = [...state.expandedThreadIds].map((key) => [key, state.threadEmailsCache.get(key) ?? []] as const);
    state.collapseAllThreads();
    for (const [key, emails] of expanded) emitThreadExpand(key, emails, false);
  };
  const expandAll = async () => {
    if (!client) return;
    const { threadEmailCounts, expandedThreadIds } = emailStore.getState();
    const listed = new Map<string, number>();
    for (const email of activeEmails) if (email.threadId) listed.set(threadKeyFor(email), (listed.get(threadKeyFor(email)) ?? 0) + 1);
    const keys = [...listed].filter(([key, count]) => !expandedThreadIds.has(key) && Math.max(count, threadEmailCounts.get(key) ?? 0) > 1).map(([key]) => key);
    // Opened by a key for all, not read: nothing is marked as read.
    for (const key of keys) emailStore.getState().toggleThreadExpansion(key);
    for (let i = 0; i < keys.length; i += EXPAND_AT_ONCE) {
      await Promise.all(keys.slice(i, i + EXPAND_AT_ONCE).map(async (key) => {
        const state = emailStore.getState();
        // Folded again, or another folder, meanwhile.
        if (!state.expandedThreadIds.has(key)) return;
        emitThreadExpand(key, await state.fetchThreadEmails(client, key), true);
      }));
    }
  };
  /** What only Thunderbird's keys run. */
  const thunderbirdHandlers: KeyboardShortcutHandlers = {
    onPreviousUnread: () => openUnread(-1),
    onNextUnreadConversation: () => {
      const from = picked();
      const here = from?.threadId ? threadKeyFor(from) : null;
      openUnread(1, (email) => here !== null && !!email.threadId && threadKeyFor(email) === here);
    },
    onPageOrUnread: (direction) => {
      if (visibleEmail && !cursorOnly && !readerPaneAtEnd(direction, rootRef.current ?? document)) scrollVisibleReaderPane(direction, rootRef.current ?? document);
      else openUnread(direction);
    },
    onEditAsNew: () => {
      if (isScheduledView || !visibleEmail) return;
      if (visibleEmail.keywords?.$draft) replyHandlersRef.current.editDraft(phoneConversation ? visibleEmail : undefined);
      else void handleEditAsNew(visibleEmail);
    },
    onSaveAs: () => saveSelectionFromMenu(),
    onViewSource: () => { if (visibleEmail) showSource(visibleEmail); },
    // A scheduled message is no mail to destroy: Delete there takes the send back.
    onDeleteForever: isScheduledView ? undefined : () => void keyboardHandlers.onDelete(true),
    onToggleRead: () => {
      const unread = keyTargets().some((email) => !email.keywords?.$seen);
      void (unread ? keyboardHandlers.onMarkAsRead() : keyboardHandlers.onMarkAsUnread(true));
    },
    onMarkConversationRead: () => {
      if (isScheduledView || !visibleEmail) return;
      void markReadRow(conversationInList(visibleEmail, activeEmails), true).catch(toastUpdateFailure);
    },
    onMarkFolderRead: () => {
      const folder = viewMailboxes.find((mb) => mb.id === selectedMailbox);
      if (folder && !isScheduledView) void handleMarkFolderRead(folder.id);
    },
    onMarkSpam: (spam) => void keyboardHandlers.onToggleSpam(spam),
    onTag: (place) => {
      if (isScheduledView) return;
      const tag = place === null ? null : tags[place - 1];
      if (tag === undefined) return;
      const targets = keyTargets();
      if (shortcutsTargetSelection) {
        // A tag all of them have comes off, any other goes onto all of them.
        const worn = targets.map((email) => getEmailTagIds(email.keywords));
        if (tag) void tagSelection([tag.id], !worn.every((ids) => ids.includes(tag.id)));
        else void tagSelection([...new Set(worn.flat())], false);
      } else if (visibleEmail) {
        void setTagRow(visibleEmail.id, tag?.id ?? null, emailKeyFor(visibleEmail), targets);
      }
    },
    onSearchFilters: () => {
      if (isScheduledView) return;
      if (!emailStore.getState().isAdvancedSearchOpen) emailStore.getState().toggleAdvancedSearch();
      requestAnimationFrame(() => requestAnimationFrame(() => {
        (rootRef.current ?? document).querySelector<HTMLElement>('[data-search-filter-panel] :is(input, select, button)')?.focus();
      }));
    },
    onSelectConversation: () => {
      if (isScheduledView || !visibleEmail) return;
      const ticked = emailStore.getState().selectedEmailKeys;
      for (const email of conversationInList(visibleEmail, activeEmails)) if (!ticked.has(emailKeyFor(email))) toggleEmailSelection(email);
    },
    onExpandAll: unfolds ? () => void expandAll() : undefined,
    onCollapseAll: unfolds ? collapseAll : undefined,
    onLayoutCommand: (command) => void runLayoutCommand(command),
  };
  const sayOffline = () => toast.info(tP2Desk('action_offline'));
  const shortcutHandlers = useMemo(
    () => guardOfflineMailChanges(keyboardHandlers, () => canChangeMailRef.current, sayOffline),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sayOffline's texts are stable per locale
    [keyboardHandlers],
  );
  // Another folder: the line about the message that didn't open goes.
  useEffect(() => setOpenFailure(null), [selectedMailbox, setOpenFailure]);
  useKeyboardShortcuts({
    enabled: isAuthenticated && !showComposer && mailShortcutsApply,
    singleKeyShortcuts,
    emails: activeEmails,
    // The message that didn't open is still what the keys are about.
    selectedEmailId: visibleEmail?.id ?? (phoneListOnly ? undefined : openFailure?.target.id),
    selectionCount: selectedEmailKeys.size,
    mountainViewKeys: mvShell,
    handlers: thunderbirdKeys ? { ...shortcutHandlers, ...guardOfflineMailChanges(thunderbirdHandlers, () => canChangeMailRef.current, sayOffline) } : shortcutHandlers,
  });
  const anyTabHandlers = useMemo(() => ({
    onShowHelp: keyboardHandlers.onShowHelp,
    ...(calendarTabInFront ? {} : { onCompose: keyboardHandlers.onCompose }),
  }), [keyboardHandlers, calendarTabInFront]);
  useKeyboardShortcuts({
    enabled: isAuthenticated && forWholePage && !showComposer && !mailShortcutsApply,
    singleKeyShortcuts,
    emails: NO_EMAILS,
    handlers: anyTabHandlers,
  });
  // Ctrl+Z / z: undo the last mail actions, newest first. In the Pro shell from any tab
  // that shows mail: the undo history is one for all of them.
  useUndoShortcut({ enabled: isAuthenticated && onDuty && !showComposer && (!isEmbedded || mailKindInFront !== null), signedIn: isAuthenticated });

  // Compose and search from the command palette (components/command-palette);
  // the tour closes the phone's folder drawer and reader to point at the list
  // and the tab bar.
  const answersHere = forWholePage || (isFolderTab && isFocusedProTab);
  useAppCommands({
    compose: keyboardHandlers.onCompose,
    search: () => {
      if (isMobile) setMobileSearchOpen(true);
      else keyboardHandlers.onFocusSearch?.();
    },
  }, isAuthenticated && answersHere && !!client);
  useAppCommands({
    'all-inboxes': () => handleMailboxSelect(UNIFIED_MAILBOX_IDS.inbox),
    // The account menu's open account, picked while "All accounts" is shown:
    // back to that account's own Inbox.
    'account-inbox': () => {
      const inbox = mailboxes.find((m) => m.role === 'inbox' && !m.isShared);
      if (inbox) handleMailboxSelect(inbox.id);
    },
    'show-list': () => {
      if (!isMobile) return;
      if (sidebarOpen) setSidebarOpen(false);
      if (!showComposer && (activeView !== "list" || selectedEmail)) handleMobileBack();
    },
    // The tour is over (finished or skipped at any step): close what it
    // opened, so Mail is back at its list. A composer with text asks first.
    'tour-end': () => {
      const backToList = () => {
        if (!isMobile) return;
        if (sidebarOpen) setSidebarOpen(false);
        handleMobileBack();
      };
      const requestClose = composerRequestCloseRef.current;
      if (showComposer && requestClose) requestClose(backToList);
      else backToList();
    },
  }, isAuthenticated && onDuty && !!client);
  // "Find emails from …" on an address in a message, and the desktop app's
  // "Search mail for …" on selected text.
  useMailSearchRequests((request) => {
    if ("from" in request) void handleSelectContactSuggestion({ name: "", email: request.from }, "from");
    else void handleSearch(request.text);
  }, isAuthenticated && answersHere && !!client);

  // The desktop app's menu bar: the same handlers as the keys, and what's enabled
  // from what's on screen (lib/desktop/commands.ts).
  const desktopTarget = !showComposer && (!!visibleEmail || shortcutsTargetSelection);
  // With several selected, a menu line acts on all of them or isn't offered: Reply to one
  // of seven, or Move for the open one only, would act on mail nobody picked.
  const desktopMulti = selectedEmailKeys.size > 1 && shortcutsTargetSelection;
  const desktopSingle = !showComposer && !!visibleEmail && !desktopMulti;
  // Message > Star on a selection does what the selection view's Star does: stars all of
  // them, or takes the star off when every one has it, and says which (desktop-p3-14).
  const tSelectionView = useTranslations('selectionView');
  const starSelection = desktopMulti ? resolveSelectedEmails(emailStore.getState()) : [];
  const selectionAllStarred = starSelection.length > 0 && starSelection.every((email) => !!email.keywords?.$flagged);
  const starSelectionFromMenu = () => {
    if (!client || isScheduledView) return;
    const starred = !selectionAllStarred;
    void setSelectionStarredWithUndo(emailStore.getState, emailStore.setState, client, starred, {
      success: tSelectionView(starred ? 'starred' : 'unstarred'),
      error: tNotifications('error_updating'),
      labels: undo,
    });
  };
  /** Message > Move to… on the selection, as the selection bar's Move does: one toast with the count. */
  const moveSelectionTo = async (mailboxId: string) => {
    if (!client) return;
    // Counted as the selection bar counts: conversations when it shows them (mail-p3-7).
    const rows = selectionRowCount(resolveSelectedEmails(emailStore.getState()), selectedEmailKeys.size, disableThreading);
    const restore = restoreBatchesForSelection(emailStore.getState, client);
    const receipts: CrossAccountMoveReceipt[] = [];
    // The folder is one of the selection's own login (moveFoldersFor).
    const offered = moveFoldersFor(emailStore.getState, resolveSelectedEmails(emailStore.getState()));
    const destination = offered.mailboxes.find((m) => m.id === mailboxId);
    await runBatchEmailAction(emailStore.getState, emailStore.setState, () => emailStore.getState().batchMoveToMailbox(client, mailboxId, undefined, receipts), {
      success: batchToastTitle(t, 'move', rows, disableThreading, destination ? getMailboxPath(destination, offered.mailboxes) : undefined),
      error: tNotifications('move_failed'),
      undo: undoMoveAction(emailStore.getState, client, restore, undo, receipts),
    });
  };
  const mailLayoutSetting = useSettingsStore((s) => s.mailLayout);
  // Mountain View draws its own layout. An admin who locks or hides the
  // layout keeps it as set, so View > Reading pane can't switch it either,
  // as the list menus do with sorting and grouping by date.
  const layoutByPolicy = usePolicyStore((s) => s.isSettingLocked('mailLayout') || s.isSettingHidden('mailLayout'));
  const layoutFixed = interfaceLayout === 'mountain-view' || layoutByPolicy;
  // File > Save as…: the message on screen, or every one selected, as .eml files. One
  // message is then archived or deleted as "After export" says, as its ⋮ menu's Save as does.
  const saveEmails = useSaveEmails();
  const saveSelection = !desktopTarget ? [] : shortcutsTargetSelection
    ? (desktopMulti ? starSelection : resolveSelectedEmails(emailStore.getState()))
    : visibleEmail ? [visibleEmail] : [];
  const canSaveSelection = saveSelection.length > 0 && saveSelection.every((email) => !!email.blobId && canExport(deviceSubjectOf(email, emailStore.getState)));
  const saveSelectionFromMenu = () => {
    if (!canSaveSelection) return;
    void saveEmails(saveSelection, saveSelection.length === 1 ? {
      onArchive: keyboardHandlers.onArchive ? () => void keyboardHandlers.onArchive?.() : undefined,
      onDelete: () => void keyboardHandlers.onDelete?.(),
      archiveEnabled: archiveActionEnabled,
    } : undefined);
  };
  // A shared folder you may only read from: nothing can leave it.
  const desktopMayRemove = viewMailboxes.find((m) => m.id === selectedMailbox)?.myRights?.mayRemoveItems !== false;
  useDesktopCommands({
    'file.newMessage': keyboardHandlers.onCompose,
    'file.saveAs': saveSelectionFromMenu,
    'edit.search': keyboardHandlers.onFocusSearch,
    'view.refresh': () => void handleManualRefresh(),
    'view.layout.split': () => useSettingsStore.getState().updateSetting('mailLayout', 'split'),
    'view.layout.horizontal': () => useSettingsStore.getState().updateSetting('mailLayout', 'horizontal'),
    'view.layout.focus': () => useSettingsStore.getState().updateSetting('mailLayout', 'focus'),
    'message.reply': keyboardHandlers.onReply,
    'message.replyAll': keyboardHandlers.onReplyAll,
    'message.forward': keyboardHandlers.onForward,
    'message.markRead': () => void keyboardHandlers.onMarkAsRead?.(),
    'message.markUnread': () => void keyboardHandlers.onMarkAsUnread?.(),
    'message.star': () => (desktopMulti ? starSelectionFromMenu() : void keyboardHandlers.onToggleStar?.()),
    'message.move': () => {
      if (shortcutsTargetSelection) {
        const state = emailStore.getState();
        const picked = resolveSelectedEmails({ emails: state.emails, threadEmailsCache: state.threadEmailsCache, selectedEmailKeys });
        if (picked.length > 0) useMoveDialogStore.getState().open({ emails: picked, onMove: (mailboxId) => void moveSelectionTo(mailboxId) });
      } else if (visibleEmail && cursorRow && cursorRow.length > 1) {
        const row = cursorRow;
        useMoveDialogStore.getState().open({ emails: row, onMove: (mailboxId) => void handleMoveRow(visibleEmail.id, mailboxId, undefined, row) });
      } else if (visibleEmail) {
        openMoveDialogFor(visibleEmail);
      }
    },
    'message.archive': keyboardHandlers.onArchive ? () => void keyboardHandlers.onArchive?.() : undefined,
    'message.spam': () => void keyboardHandlers.onToggleSpam?.(),
    'message.delete': () => void keyboardHandlers.onDelete?.(),
    'message.openWindow': () => { if (visibleEmail) openEmailInWindow?.(visibleEmail); },
    'go.inbox': () => keyboardHandlers.onGoToMailbox('inbox'),
    'go.sent': () => keyboardHandlers.onGoToMailbox('sent'),
    'go.drafts': () => keyboardHandlers.onGoToMailbox('drafts'),
    'go.nextMessage': keyboardHandlers.onNextEmail,
    'go.previousMessage': keyboardHandlers.onPreviousEmail,
    'go.nextUnread': keyboardHandlers.onNextUnread,
  }, {
    'view.refresh': true,
    'file.saveAs': canSaveSelection,
    // Ctrl+E in the composer belongs to its editor, not to search.
    'edit.search': !showComposer,
    'view.layout.split': { enabled: !layoutFixed, checked: mailLayoutSetting === 'split' },
    'view.layout.horizontal': { enabled: !layoutFixed, checked: mailLayoutSetting === 'horizontal' },
    'view.layout.focus': { enabled: !layoutFixed, checked: mailLayoutSetting === 'focus' },
    'message.reply': desktopSingle,
    'message.replyAll': desktopSingle,
    'message.forward': desktopSingle,
    'message.markRead': desktopTarget && !(visibleEmail && !shortcutsTargetSelection && visibleRowEmails.every((e) => e.keywords?.$seen)),
    'message.markUnread': desktopTarget && !(visibleEmail && !shortcutsTargetSelection && visibleRowEmails.every((e) => !e.keywords?.$seen)),
    // Checked: the shell says "Remove star".
    'message.star': desktopMulti
      ? { enabled: desktopTarget && !isScheduledView, checked: selectionAllStarred }
      : { enabled: desktopSingle, checked: desktopSingle && !!visibleEmail?.keywords?.$flagged },
    'message.move': desktopTarget && desktopMayRemove,
    'message.archive': desktopTarget && archiveActionEnabled && desktopMayRemove,
    'message.spam': desktopTarget && desktopMayRemove,
    'message.delete': desktopTarget && desktopMayRemove,
    'message.openWindow': desktopSingle && !!openEmailInWindow,
    'go.sent': true,
    'go.drafts': true,
    'go.nextMessage': !showComposer,
    'go.previousMessage': !showComposer,
    'go.nextUnread': !showComposer,
  }, isAuthenticated);

  return { replyHandlersRef, openInTabRef, openEmailInWindow };
}
