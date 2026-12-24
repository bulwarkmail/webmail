"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Folder, Loader2, Paperclip, RefreshCw, Star } from "@/components/icons";
import { TeamRowBadges } from "@/components/team-mailboxes/team-row-badges";
import { cn } from "@/lib/cn";
import { displayText } from "@/lib/bidi";
import { flagColorOf, flagStarClass } from "@/lib/flag-colors";
import { formatDate } from "@/lib/date-format";
import { cleanMailListPreview } from "@/lib/mail-list-preview";
import { emailListDate } from "@/lib/email-date";
import { shownSender } from "@/lib/sender-name";
import { localizeMailboxName } from "@/lib/mailbox-label";
import { EmailViewer } from "@/components/email/email-viewer";
import { ProEmailView } from "@/components/pro/pro-email-tab-body";
import { RetentionNotice } from "@/components/email/retention-notice";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { bulkDeleteIsPermanent, findTrashMailbox, TrashMailboxNotFoundError } from "@/stores/email/deletes";
import { captureListedMove } from "@/stores/email/moves";
import { emailRestorePoint } from "@/stores/email/restore-points";
import { ensureArchiveMailbox, findArchiveMailbox } from "@/stores/email/archive";
import { type EmailRestoreBatch } from "@/stores/email/types";
import { getMessageListOrderFor, useSettingsStore } from "@/stores/settings-store";
import { useProTabStore, type ProFolderTabData } from "@/stores/pro-tab-store";
import { useTabLogin } from "@/components/pro/pro-tab-login";
import { useDeviceDetection } from "@/hooks/use-media-query";
import { useIsTabInFront, usePaneId } from "@/hooks/use-pane-context";
import type { Email, Mailbox } from "@/lib/jmap/types";
import { toast } from "@/stores/toast-store";
import { toastWithUndo, undoLabels, undoMoveAction } from "@/lib/email-action-toast";
import { emailKeyFor } from "@/lib/thread-utils";
import { rememberTrashOrigins } from "@/lib/trash-origin";
import { emailHooks } from "@/lib/plugin-hooks";
import { noteDraftsDeleted } from "@/lib/compose/deleted-drafts";
import { scheduleAutoMarkAsRead } from "@/lib/mark-as-read-delay";
import { announceMessageFlags, onMessageFlags, sameFlags } from "@/lib/pro-message-flags";
import { isArchiveActionEnabled } from "@/lib/archive-gate";
import { archiveInboxTarget } from "@/lib/archive-inbox";
import { allowEmailMove, emitEmailMove } from "@/lib/plugin-mail-hooks";
import { confirmMailRemoval } from "@/lib/mail-removal-confirm";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

interface RowReadIntent {
  email: Email;
  confirmedThroughFetch: number;
}

interface ProFolderTabBodyProps {
  tabId: string;
  data: ProFolderTabData;
}

/**
 * A mailbox opened in its own Pro tab (sidebar folder dragged onto the tab
 * strip). Self-sufficient like `ProEmailTabBody`: it queries its folder
 * directly through the owning account's JMAP client instead of touching the
 * email-store's single global list, so it never fights the Mail tab (or
 * another folder tab) over `selectedMailbox`.
 *
 * Wide panes render list + reading pane; a phone-narrow pane renders just the
 * list and opens messages as dedicated email tabs.
 */
export function ProFolderTabBody({ tabId, data }: ProFolderTabBodyProps) {
  const t = useTranslations();
  const tList = useTranslations('email_list');
  const tSidebar = useTranslations('sidebar');
  const tRemove = useTranslations('remove_questions');
  const tNotifications = useTranslations('notifications');
  const tRouting = useTranslations('account_routing');
  const { confirm, dialogProps } = useConfirmDialog();

  const activeClient = useAuthStore((s) => s.client);
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const getClientForAccount = useAuthStore((s) => s.getClientForAccount);
  const activeMailboxes = useEmailStore((s) => s.mailboxes);
  const accountMailboxes = useEmailStore((s) => s.accountMailboxes);
  const emailsPerPage = useSettingsStore((s) => s.emailsPerPage);
  const updateTabTitle = useProTabStore((s) => s.updateTabTitle);
  const paneId = usePaneId();
  // Pane-scoped: in a phone-narrow pane there is no room for a reading pane.
  const { isMobile } = useDeviceDetection();

  // The folder's login: the one the tab names. The folder is listed, read
  // and written through that login's client only, and a message of it is
  // read again, and a draft reopened from it saved over and removed, through
  // it: folder and message ids repeat across logins, so through another login
  // the tab would show another account's folder. It never follows the active
  // login. A tab that names none (kept from before tabs did) is the only
  // login's, or nobody's (useTabLogin). No login, or a login without a
  // client, shows nothing (see below); the lookup runs again whenever the
  // connected logins change.
  useAuthStore((s) => s.connectedAccountsRevision);
  const clientLogin = useTabLogin(tabId, data.accountId);
  // The client the login table holds for that login; for the active login
  // the auth store's own while the table has none.
  const client = clientLogin
    ? getClientForAccount(clientLogin) ?? (clientLogin === activeAccountId ? activeClient : null)
    : null;
  // That login's folder list now: the store's own while it is the active
  // login, else the list kept for it.
  const loginFolders = useCallback((state: { mailboxes: Mailbox[]; accountMailboxes: Record<string, Mailbox[]> }): Mailbox[] => {
    if (!clientLogin) return [];
    return clientLogin === useAuthStore.getState().activeAccountId ? state.mailboxes : state.accountMailboxes[clientLogin] ?? [];
  }, [clientLogin]);
  // Whether `client` is still that login's client, for a write: the login
  // table holds it, and for the active login the auth store agrees.
  const loginHoldsClient = useCallback(() => {
    if (!client || !clientLogin) return false;
    const auth = useAuthStore.getState();
    if (auth.getClientForAccount(clientLogin) !== client) return false;
    return clientLogin !== auth.activeAccountId || auth.client === client;
  }, [client, clientLogin]);
  const refreshLoginFolders = useCallback(async () => {
    if (!client || !clientLogin) return;
    const store = useEmailStore.getState();
    if (clientLogin === useAuthStore.getState().activeAccountId) await store.fetchMailboxes(client);
    else await store.fetchAccountMailboxes(client, clientLogin);
  }, [client, clientLogin]);

  // The folder's metadata, resolved from that login's mailbox list. Shared
  // folders are namespaced in the store, so JMAP calls need originalId + the
  // owner accountId (mirrors fetchEmails).
  const folderMailboxes = useMemo(
    () => (clientLogin === activeAccountId ? activeMailboxes : (clientLogin ? accountMailboxes[clientLogin] : undefined) ?? []),
    [clientLogin, activeAccountId, accountMailboxes, activeMailboxes],
  );
  const mailbox: Mailbox | undefined = folderMailboxes.find((m) => m.id === data.mailboxId);
  const jmapMailboxId = mailbox?.originalId || data.mailboxId;
  const jmapAccountId = mailbox?.isShared ? mailbox.accountId : undefined;
  const ordinaryTrash = useSettingsStore((s) => s.deleteAction !== 'permanent'
    && mailbox?.role !== 'trash' && !(mailbox?.role === 'junk' && s.permanentlyDeleteJunk));

  const [emails, setEmails] = useState<Email[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [selectedEmailId, setSelectedEmailId] = useState<string | null>(null);
  const fetchSeqRef = useRef(0);
  const cancelRowReadRef = useRef<(() => void) | null>(null);
  // Reads belong to this client/folder, even if another folder has the same ids.
  const rowReads = useMemo(() => ({
    active: false,
    pending: new Set<string>(),
    archiving: new Set<string>(),
    moving: new Set<string>(),
    trashing: new Set<string>(),
    selected: null as RowReadIntent | null,
    // A context change starts a fresh scope even though its values are not stored here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [client, clientLogin, data.mailboxId, jmapMailboxId, jmapAccountId]);

  useEffect(() => {
    rowReads.active = true;
    return () => {
      rowReads.active = false;
      cancelRowReadRef.current?.();
    };
  }, [rowReads]);

  const folderLabel = mailbox
    ? localizeMailboxName(mailbox.role, mailbox.name, (k) => tSidebar(`mailboxes.${k}`))
    : data.title;

  // Keep the tab title in sync with the folder's (possibly localized) name.
  useEffect(() => {
    if (folderLabel && folderLabel !== data.title) updateTabTitle(tabId, folderLabel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderLabel, tabId, updateTabTitle]);

  // The configured list order (#718) depends on the folder's role (Inbox-only
  // by default), and every page of the tab must ask for the same order.
  const mailboxRole = mailbox?.role;
  const loadPage = useCallback(async (position: number) => {
    if (!client) return;
    const seq = ++fetchSeqRef.current;
    if (position === 0) {
      setIsLoading(true);
    } else setIsLoadingMore(true);
    try {
      const result = await client.getEmails(jmapMailboxId, jmapAccountId, emailsPerPage, position, undefined, true, undefined, getMessageListOrderFor(mailboxRole));
      if (seq !== fetchSeqRef.current || !rowReads.active) return;
      if (position === 0) {
        // Refresh keeps the selected read intent and its original timer. Let
        // that intent follow the replacement row, including when the request
        // succeeded while this (possibly older, unread) response was in flight.
        // Later refreshes remain authoritative, e.g. after an explicit Unread.
        const selected = rowReads.selected;
        setEmails(result.emails.map((email) => {
          if (!selected || email.id !== selected.email.id) return email;
          const current = selected.confirmedThroughFetch >= seq
            ? { ...email, keywords: { ...email.keywords, $seen: true } }
            : email;
          selected.email = current;
          return current;
        }));
      } else setEmails((prev) => {
        const known = new Set(prev.map((e) => e.id));
        return [...prev, ...result.emails.filter((e) => !known.has(e.id))];
      });
      setTotal(result.total);
      setHasMore(result.hasMore);
    } catch (error) {
      // Keep what is on screen: a failed page is not an empty folder.
      console.error('Failed to load folder tab:', error);
    } finally {
      if (seq === fetchSeqRef.current) {
        if (position === 0) setIsLoading(false); else setIsLoadingMore(false);
      }
    }
  }, [client, jmapMailboxId, jmapAccountId, emailsPerPage, mailboxRole, rowReads]);

  useEffect(() => {
    cancelRowReadRef.current?.();
    rowReads.selected = null;
    setSelectedEmailId(null);
    void loadPage(0);
  }, [loadPage, rowReads]);

  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    if (!hasMore || isLoadingMore || isLoading) return;
    const el = e.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 200) {
      void loadPage(emails.length);
    }
  }, [hasMore, isLoadingMore, isLoading, loadPage, emails.length]);

  // The rows here follow a message starred, read or tagged in a tab that shows it (this
  // tab's own reader too), and say so when one is marked read from here.
  const rowAccount = jmapAccountId ?? client?.getAccountId?.();
  useEffect(() => onMessageFlags((flags, from) => {
    if (from === rowReads || flags.login !== clientLogin || flags.accountId !== rowAccount) return;
    setEmails((rows) => (rows.some((row) => row.id === flags.emailId && !sameFlags(row.keywords, flags.keywords))
      ? rows.map((row) => (row.id === flags.emailId ? { ...row, keywords: { ...flags.keywords } } : row))
      : rows));
  }), [clientLogin, rowAccount, rowReads]);

  const markRowAsRead = useCallback(async (intent: RowReadIntent) => {
    const email = intent.email;
    if (!client || email.keywords?.$seen || !rowReads.active || rowReads.pending.has(email.id)) return;
    // Deduplicate before awaiting plugins too. A refused attempt is released in
    // finally; only a later row selection retries it, never a render/effect.
    rowReads.pending.add(email.id);
    try {
      // This tab owns its rows, so it calls the client and plugin hooks directly.
      if (emailHooks.onBeforeEmailReadStateChange.size > 0
        && !(await emailHooks.onBeforeEmailReadStateChange.intercept({ emailIds: [email.id], read: true }))) {
        return;
      }
      // Selection/context/unmount may have cancelled while a plugin was waiting.
      if (!rowReads.active || rowReads.selected !== intent) return;
      await client.markAsRead(email.id, true, jmapAccountId);
      if (rowReads.active) {
        // Only this intent can receive success. Same-context Refresh may have
        // transferred it to a new row; a different selection owns its own copy.
        intent.confirmedThroughFetch = fetchSeqRef.current;
        const current = intent.email;
        const confirmed = { ...current, keywords: { ...current.keywords, $seen: true } };
        intent.email = confirmed;
        setEmails((prev) => prev.map((e) => e === current ? confirmed : e));
        if (clientLogin && rowAccount) announceMessageFlags({ login: clientLogin, accountId: rowAccount, emailId: email.id, keywords: { ...confirmed.keywords } }, rowReads);
      }
      void emailHooks.onEmailReadStateChange.emit({ emailIds: [email.id], read: true });
    } catch (err) {
      console.error('Mark as read failed:', err);
    } finally {
      rowReads.pending.delete(email.id);
    }
  }, [client, jmapAccountId, rowReads, clientLogin, rowAccount]);

  // Behind another tab the open row is not on screen: its delay stops, and starts
  // again when this tab is back in front.
  const tabInFront = useIsTabInFront();
  useEffect(() => {
    if (!tabInFront) return;
    const intent = rowReads.selected;
    if (intent && !intent.email.keywords?.$seen && !rowReads.pending.has(intent.email.id)) {
      cancelRowReadRef.current?.();
      cancelRowReadRef.current = scheduleAutoMarkAsRead(
        useSettingsStore.getState().markAsReadDelay,
        () => void markRowAsRead(intent),
      );
    }
    return () => {
      cancelRowReadRef.current?.();
      cancelRowReadRef.current = null;
    };
    // Coming to the front is what counts: a click on a row starts its own delay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabInFront]);

  const openAsEmailTab = useCallback((email: Email) => {
    useProTabStore.getState().openEmailTab(
      {
        accountId: jmapAccountId ?? '',
        clientAccountId: clientLogin,
        emailId: email.id,
        mailboxId: data.mailboxId,
        title: email.subject?.trim() || t('email_composer.new_message'),
      },
      { pane: paneId ?? 'main' },
    );
  }, [jmapAccountId, clientLogin, data.mailboxId, paneId, t]);

  // Opening a row marks it read on the user's markAsReadDelay, like the
  // reading pane does; a pending delayed mark is dropped when another row is
  // opened or the tab goes away.
  const handleRowClick = useCallback((email: Email) => {
    cancelRowReadRef.current?.();
    const intent = rowReads.selected?.email === email
      ? rowReads.selected
      : { email, confirmedThroughFetch: 0 };
    rowReads.selected = intent;
    cancelRowReadRef.current = scheduleAutoMarkAsRead(
      useSettingsStore.getState().markAsReadDelay,
      () => void markRowAsRead(intent),
    );
    if (isMobile) {
      // No room for a reading pane - promote to a dedicated email tab.
      openAsEmailTab(email);
      return;
    }
    setSelectedEmailId(email.id);
  }, [markRowAsRead, isMobile, openAsEmailTab, rowReads]);

  // The selected message left the folder (deleted / archived / moved /
  // reopened as a draft): drop its row and clear the reading pane.
  const handleViewerClose = useCallback(() => {
    setSelectedEmailId((current) => {
      if (current) setEmails((prev) => prev.filter((e) => e.id !== current));
      return null;
    });
  }, []);

  // Archive, Move and Delete of one message exclude each other while one is
  // on its way: the reader stays up until the server answers.
  const isFiling = useCallback((emailId: string) => rowReads.archiving.has(emailId)
    || rowReads.moving.has(emailId) || rowReads.trashing.has(emailId), [rowReads]);

  // The batches keep the reaching client and owner for the restore. Only the
  // global refresh after it follows the login that is active when Undo is
  // clicked: the folder's own client would write its folders into Mail's
  // list. The row comes back with a fresh first page.
  const offerUndo = useCallback((title: string, restore: EmailRestoreBatch[]) => {
    const labels = undoLabels((key, values) => t(`notifications.${key}`, values));
    const reload = () => { if (rowReads.active) void loadPage(0); };
    // The message and subject let the Undo deck show it and keep
    // undoing out of order apart from other messages' actions.
    const { subject, keys } = undoMoveAction(client, restore, labels) ?? {};
    toastWithUndo(title, {
      label: labels.undo,
      hint: labels.hint,
      subject,
      keys,
      onClick: () => undoMoveAction(useAuthStore.getState().client ?? client, restore, labels, undefined, reload)?.onClick(),
    });
  }, [client, rowReads, loadPage, t]);

  // The reader's copy can be older than the row's: the row is marked read on
  // its own, and Undo must not bring a read message back unread.
  const restorePoint = useCallback((email: Email, intent: RowReadIntent, accountId: string) => {
    const point = emailRestorePoint(email, accountId);
    return { ...point, seen: point.seen || !!intent.email.keywords?.$seen };
  }, []);

  // Delete's list action deliberately refuses unknown rows. This folder owns
  // an ordinary Trash attempt: its full reader message, reaching login and owner.
  const handleTrashEmail = useCallback(async (email: Email) => {
    const intent = rowReads.selected;
    if (!client || !mailbox || !intent || intent.email.id !== email.id || isFiling(email.id)) return;
    const accountId = jmapAccountId ?? client.getAccountId();
    const readFolders = () => loginFolders(useEmailStore.getState())
      .filter((m) => m.accountId ? m.accountId === accountId : !m.isShared && accountId === client.getAccountId());
    // The tab's own login still holds this client; which login Mail shows
    // does not matter.
    const isCurrent = () => rowReads.active && rowReads.selected === intent && loginHoldsClient();
    const eligible = () => {
      const source = readFolders().find((m) => m.id === mailbox.id);
      return !!source && useSettingsStore.getState().deleteAction !== 'permanent'
        && !bulkDeleteIsPermanent(source) && source.myRights?.mayRemoveItems !== false;
    };
    const trashFolder = () => findTrashMailbox(readFolders(), jmapAccountId ? { accountId } : {});
    if (!isCurrent() || !eligible() || trashFolder()?.myRights?.mayAddItems === false) return;
    rowReads.trashing.add(email.id);
    try {
      if (!(await confirmMailRemoval('delete', 1, confirm, tRemove)) || !isCurrent() || !eligible()) return;
      const event = { emailIds: [email.id], permanent: false };
      if (emailHooks.onBeforeEmailDelete.size > 0 && !(await emailHooks.onBeforeEmailDelete.intercept(event))) return;
      if (!isCurrent() || !eligible()) return;
      const folders = readFolders();
      const trash = trashFolder();
      if (!trash) throw new TrashMailboxNotFoundError();
      if (trash.myRights?.mayAddItems === false) return;
      const restore: EmailRestoreBatch[] = [{ client, accountId, points: [restorePoint(email, intent, accountId)], messages: { [email.id]: { key: emailKeyFor(email), subject: email.subject } } }];
      // "Move to Trash and mark as read" marks it in the same request.
      const alsoMarkRead = useSettingsStore.getState().deleteAction === 'trash-and-read'
        && !email.keywords?.$seen && !intent.email.keywords?.$seen;
      const completeListedTrash = captureListedMove(email.id, { client, clientAccountId: clientLogin, accountId }, trash.id, alsoMarkRead);
      rememberTrashOrigins([email], folders, clientLogin);
      await client.moveToTrash(email.id, trash.originalId || trash.id, accountId, alsoMarkRead);
      completeListedTrash();
      if (isCurrent()) {
        // Revoke a waiting before-read hook as well as its timer. A dispatched
        // read completes independently, just as it does after Archive.
        cancelRowReadRef.current?.();
        rowReads.selected = null;
        ++fetchSeqRef.current;
        setIsLoading(false);
        setIsLoadingMore(false);
        setEmails((prev) => prev.filter((e) => e.id !== email.id));
        setSelectedEmailId(null);
      }
      void emailHooks.onAfterEmailDelete.emit(event);
      noteDraftsDeleted({ ids: event.emailIds });
      offerUndo(t('mail_list_extra.moved_to_trash'), restore);
    } catch (error) {
      console.error('Delete failed:', error);
      if (isCurrent()) toast.error(tNotifications('error_deleting'));
    } finally {
      rowReads.trashing.delete(email.id);
    }
  }, [client, clientLogin, mailbox, jmapAccountId, rowReads, loginFolders, loginHoldsClient, confirm, tRemove, tNotifications, t, isFiling, offerUndo, restorePoint]);

  // The folder owns these rows. The list-based moveToMailbox deliberately
  // refuses a message absent from the global list, and may name another
  // login's colliding id there. Keep this Archive bound to the reader and
  // this folder's client/account, using the same move/archive plugin gates.
  const handleArchiveEmail = useCallback(async (email: Email) => {
    const intent = rowReads.selected;
    if (!client || !mailbox || !intent || intent.email.id !== email.id
      || isFiling(email.id) || !isArchiveActionEnabled()) return;
    const existing = findArchiveMailbox(folderMailboxes, mailbox.id, jmapAccountId);
    if (mailbox.myRights?.mayRemoveItems === false || existing?.myRights?.mayAddItems === false) return;
    const isCurrent = () => rowReads.active && rowReads.selected === intent && loginHoldsClient();
    const readFolders = () => loginFolders(useEmailStore.getState());
    rowReads.archiving.add(email.id);
    try {
      if (!(await confirmMailRemoval('archive', 1, confirm, tRemove)) || !isCurrent()) return;
      // Like Mail, make the Archive when the account has none yet (#578).
      const archive = existing ?? await ensureArchiveMailbox({
        client, mailboxes: folderMailboxes, selectedMailboxId: mailbox.id, accountId: jmapAccountId,
        refresh: async () => {
          await refreshLoginFolders();
          return readFolders();
        },
      });
      if (!archive || archive.myRights?.mayAddItems === false || !isCurrent()) return;
      const mode = useSettingsStore.getState().archiveMode;
      const accountId = jmapAccountId ?? client.getAccountId();
      const restore: EmailRestoreBatch[] = [{ client, accountId, points: [restorePoint(email, intent, accountId)], messages: { [email.id]: { key: emailKeyFor(email), subject: email.subject } } }];
      const move = { emailIds: [email.id], fromMailboxId: mailbox.id, toMailboxId: archive.id };
      // A just-made Archive isn't in the folder list this render saw.
      const hookMailboxes = [...folderMailboxes.filter((m) => m.id !== archive.id), archive];
      if (!(await allowEmailMove(move, hookMailboxes)) || !isCurrent() || !isArchiveActionEnabled()) return;
      // A year or month folder isn't known yet, so only the plain Archive's
      // counter is bumped here; the folder refresh below settles the rest.
      const completeListedArchive = captureListedMove(email.id, { client, clientAccountId: clientLogin, accountId }, mode === 'single' ? archive.id : '');
      if (mode === 'single') {
        await client.moveEmail(email.id, archive.originalId || archive.id, accountId);
      } else {
        // archiveMode files into year or year/month folders, made as needed.
        // batchArchiveEmails finds them by the server's ids, not the store's
        // namespaced ones (see archiveAggregateSelection).
        const serverFolders = readFolders().map((m) => (m.originalId && m.accountId ? {
          ...m, id: m.originalId,
          parentId: m.parentId?.startsWith(`${m.accountId}:`) ? m.parentId.slice(m.accountId.length + 1) : m.parentId,
        } : m));
        await client.batchArchiveEmails([{ id: email.id, receivedAt: email.receivedAt }], archive.originalId || archive.id, mode, serverFolders, accountId);
        void refreshLoginFolders();
      }
      completeListedArchive();
      if (isCurrent()) {
        // Revoke the intent as well as the timer: a before-read hook may
        // already be waiting. A read sent to the server is left alone.
        cancelRowReadRef.current?.();
        rowReads.selected = null;
        // An older in-flight Refresh must not reinsert the archived row.
        ++fetchSeqRef.current;
        setIsLoading(false);
        setIsLoadingMore(false);
        setEmails((prev) => prev.filter((e) => e.id !== email.id));
        setSelectedEmailId(null);
      }
      // A confirmed server change still has its hooks and Undo if the user
      // selected another row or folder while it was in flight.
      emitEmailMove(move, hookMailboxes);
      offerUndo(t('mail_list_extra.archived'), restore);
    } catch (error) {
      console.error('Archive failed:', error);
      // The row stays where it is; say why nothing happened.
      if (isCurrent()) toast.error(tNotifications('error_archiving'));
    } finally {
      rowReads.archiving.delete(email.id);
    }
  }, [client, clientLogin, mailbox, folderMailboxes, jmapAccountId, rowReads, loginFolders, loginHoldsClient, refreshLoginFolders, confirm, tRemove, tNotifications, t, isFiling, offerUndo, restorePoint]);

  // Only this login's folders in the message's owning JMAP account. The
  // reader's default mailbox list belongs to Mail, not necessarily this tab.
  const moveMailboxes = useMemo(() => folderMailboxes.filter((m) => jmapAccountId
    ? m.accountId === jmapAccountId
    : !m.isShared && (!m.accountId || m.accountId === client?.getAccountId())),
  [folderMailboxes, jmapAccountId, client]);

  const handleMoveEmail = useCallback(async (email: Email, destinationId: string) => {
    const intent = rowReads.selected;
    if (!client || !mailbox || !intent || intent.email.id !== email.id || isFiling(email.id)) return;
    const destination = moveMailboxes.find((m) => m.id === destinationId);
    if (!destination || destination.id === mailbox.id || !destination.myRights?.mayAddItems
      || mailbox.myRights?.mayRemoveItems === false) return;
    const isCurrent = () => rowReads.active && rowReads.selected === intent && loginHoldsClient();
    const canMove = () => {
      const boxes = loginFolders(useEmailStore.getState());
      return boxes.some((m) => m.id === mailbox.id && m.myRights?.mayRemoveItems !== false)
        && boxes.find((m) => m.id === destination.id)?.myRights?.mayAddItems === true;
    };
    rowReads.moving.add(email.id);
    try {
      const accountId = jmapAccountId ?? client.getAccountId();
      // Use the full reader's original memberships, not the folder's list row
      // or a global namesake. Shared memberships go back as server ids.
      const restore: EmailRestoreBatch[] = [{ client, accountId, points: [restorePoint(email, intent, accountId)], messages: { [email.id]: { key: emailKeyFor(email), subject: email.subject } } }];
      const move = { emailIds: [email.id], fromMailboxId: mailbox.id, toMailboxId: destination.id };
      if (!(await allowEmailMove(move, moveMailboxes)) || !isCurrent() || !canMove()) return;
      const completeListedMove = captureListedMove(email.id, { client, clientAccountId: clientLogin, accountId }, destination.id);
      await client.moveEmail(email.id, destination.originalId || destination.id, accountId);
      completeListedMove();
      if (isCurrent()) {
        // Cancel both the timer and a read waiting in its before hook. An
        // already-dispatched read keeps its own completion.
        cancelRowReadRef.current?.();
        rowReads.selected = null;
        ++fetchSeqRef.current;
        setIsLoading(false);
        setIsLoadingMore(false);
        setEmails((prev) => prev.filter((e) => e.id !== email.id));
        setSelectedEmailId(null);
      }
      emitEmailMove(move, moveMailboxes);
      offerUndo(t('notifications.email_moved'), restore);
    } catch (error) {
      console.error('Move failed:', error);
      if (isCurrent()) toast.error(tNotifications('move_failed'));
    } finally {
      rowReads.moving.delete(email.id);
    }
  }, [client, clientLogin, mailbox, moveMailboxes, jmapAccountId, rowReads, loginFolders, loginHoldsClient, tNotifications, t, isFiling, offerUndo, restorePoint]);

  // In Archive the filing action brings the message back to the Inbox
  // (mail-p3-4), from the keyboard and the Message menu too.
  const archiveInbox = archiveInboxTarget(moveMailboxes, mailbox?.id);
  const handleMoveToInbox = useCallback(
    (email: Email) => (archiveInbox ? handleMoveEmail(email, archiveInbox.id) : Promise.resolve()),
    [archiveInbox, handleMoveEmail],
  );

  // A tab that belongs to no login, or to one without a client, shows
  // nothing of its folder.
  if (!client) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-background p-6">
        <p className="text-center text-sm text-muted-foreground" data-tab-without-login={clientLogin ? undefined : ''}>
          {clientLogin ? tNotifications('not_connected') : tRouting('tab_names_no_account')}
        </p>
      </div>
    );
  }

  // Sent/Drafts show the recipient - the sender is always "me" there.
  const showRecipient = mailbox?.role === 'sent' || mailbox?.role === 'drafts';

  const list = (
    <div className={cn("flex h-full flex-col bg-background", isMobile ? "w-full" : "w-96 flex-shrink-0 border-e border-border")}>
      <div className="flex h-10 flex-shrink-0 items-center gap-2 border-b border-border px-3">
        <Folder className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate text-sm font-medium">{folderLabel}</span>
        {total > 0 && (
          <span className="text-xs tabular-nums text-muted-foreground">{total}</span>
        )}
        <button
          onClick={() => void loadPage(0)}
          className="ms-auto flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          title={t('common.refresh')}
          aria-label={t('common.refresh')}
        >
          <RefreshCw className={cn("h-3.5 w-3.5", isLoading && "animate-spin [animation-direction:reverse]")} />
        </button>
      </div>
      <RetentionNotice role={mailboxRole} accountId={clientLogin ?? null} />

      <div className="flex-1 overflow-y-auto" onScroll={handleScroll}>
        {isLoading && emails.length === 0 ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : emails.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-muted-foreground">
            {tList('no_emails')}
          </div>
        ) : (
          <>
            {emails.map((email) => {
              const isUnread = !email.keywords?.$seen;
              const isStarred = email.keywords?.$flagged === true;
              const counterpart = shownSender(showRecipient ? (email.to?.[0] ?? email.from?.[0]) : email.from?.[0]);
              const who = counterpart?.name || counterpart?.email || '';
              const preview = cleanMailListPreview(email.preview);
              return (
                <div
                  key={email.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => handleRowClick(email)}
                  onDoubleClick={() => openAsEmailTab(email)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleRowClick(email);
                    }
                  }}
                  className={cn(
                    "cursor-pointer border-b border-border/50 px-3 py-2 transition-colors",
                    email.id === selectedEmailId
                      ? "bg-accent text-accent-foreground"
                      : "hover:bg-muted/50",
                  )}
                >
                  <div className="flex items-center gap-2">
                    {isUnread && (
                      <span className="h-2 w-2 flex-shrink-0 rounded-full bg-primary" aria-hidden="true" />
                    )}
                    <span className={cn("min-w-0 flex-1 truncate text-sm", isUnread ? "font-semibold" : "text-foreground/90")}>
                      {who}
                    </span>
                    <span className="flex-shrink-0 text-xs text-muted-foreground">
                      {formatDate(emailListDate(email))}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5">
                    <span className={cn("min-w-0 flex-1 truncate text-sm", isUnread ? "font-medium" : "text-muted-foreground")}>
                      {displayText(email.subject) || '—'}
                    </span>
                    {jmapAccountId && <TeamRowBadges email={{ ...email, sourceClientAccountId: clientLogin ?? undefined, sourceAccountId: jmapAccountId }} />}
                    {email.hasAttachment && (
                      <Paperclip className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
                    )}
                    {isStarred && (
                      <Star className={cn("h-3.5 w-3.5 flex-shrink-0", flagStarClass(flagColorOf(email.keywords)))} aria-hidden="true" />
                    )}
                  </div>
                  {preview && (
                    <div className="mt-0.5 truncate text-xs text-muted-foreground">
                      {preview}
                    </div>
                  )}
                </div>
              );
            })}
            {isLoadingMore && (
              <div className="flex items-center justify-center gap-2 py-3 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {tList('loading_more')}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );

  if (isMobile) {
    return list;
  }

  return (
    <div className="flex h-full w-full bg-background">
      {list}
      <ConfirmDialog {...dialogProps} />
      {selectedEmailId ? (
        <ProEmailView
          key={selectedEmailId}
          emailId={selectedEmailId}
          client={client}
          clientAccountId={clientLogin}
          accountId={jmapAccountId}
          onClose={handleViewerClose}
          onMoveEmail={handleMoveEmail}
          moveMailboxes={moveMailboxes}
          onTrashEmail={ordinaryTrash ? handleTrashEmail : undefined}
          onArchiveEmail={archiveInbox ? handleMoveToInbox : handleArchiveEmail}
          className="min-w-0 flex-1"
        />
      ) : (
        <EmailViewer email={null} isLoading={false} className="min-w-0 flex-1" />
      )}
    </div>
  );
}
