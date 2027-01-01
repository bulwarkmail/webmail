"use client";

import { FolderTreeChanged, trashChildren } from '@/lib/folder-trash';
import { isPlainFolder, useDeleteFolder } from './use-delete-folder';
import { useShallow } from "zustand/react/shallow";
import { useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { UNIFIED_MAILBOX_IDS, type Mailbox, type UnifiedMailboxRole } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { jmapIdOf, unifiedEmptySummary, type UnifiedAccountClient } from "@/lib/unified-mailbox";
import { localizeMailboxName } from "@/lib/mailbox-label";
import { emptyFolderPrompt, emptyTrashTreeMessage } from "@/lib/empty-folder-text";
import { isFullCatalogReady, waitForFullCatalog } from "@/i18n/catalog-ready";
import { currentStoreEpoch } from "@/lib/store-epoch";
import { jmapErrorType } from "@/lib/jmap/core/errors";
import { splitScopedId } from "@/lib/jmap/scoped-ids";
import { canDropFolderOnTarget, isTrashOrBelow, validateFolderMove } from "@/lib/folder-tree-dnd";
import { toastWithUndo, undoLabels } from "@/lib/email-action-toast";
import { confirmUndone } from "@/lib/undo-deck";
import { folderPlace, listPlace, type MailAsk } from "@/components/email/mail-ask";
import { folderNameTaken, folderNamingLabel, type FolderNaming, type FolderNamingRequest } from "@/components/layout/sidebar/folder-naming";
import { useStableHandlers } from "@/hooks/use-stable-handlers";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { emptyFolderMovesToTrash } from "@/stores/email/deletes";
import { loginClient, resolveActionClient } from "@/stores/email/routing";
import { invalidateUnifiedMailboxes } from "@/stores/email/account-clients";
import { openMailImport } from "@/stores/mail-transfer-store";
import { toast } from "@/stores/toast-store";
import type { MailboxMoveScope } from "@/stores/email/types";
import type { ComposerCloseOutcome } from "@/components/email/email-composer";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

interface FolderActionsOptions {
  client: IJMAPClient | null;
  mailboxes: Mailbox[];
  selectedMailbox: string;
  ask: MailAsk;
  /** Opens a folder of the active login, or a merged view, as a click in the folder list does. */
  openFolder: (mailboxId: string) => Promise<void>;
  /** On a phone the folder drawer closes over the list. */
  showListOnPhone: () => void;
  buildPopulatedUnifiedAccounts: () => Promise<UnifiedAccountClient[]>;
  /** Closes a non-floating composer before bringing up a folder for a destructive prompt. */
  beforeLeaveList?: (proceed: () => void | Promise<void>) => Promise<ComposerCloseOutcome>;
}

const runDirectly = (proceed: () => void | Promise<void>): Promise<ComposerCloseOutcome> =>
  Promise.resolve(proceed()).then(() => 'closed');

/**
 * What a folder's context menu does (the sidebar's, the list header's ⋮, the
 * phone header's menu): mark read, empty, create, rename, share, delete,
 * import into it and reload the folder list. Each says how it went in a toast.
 */
export function useFolderActions({
  client, mailboxes, selectedMailbox, ask, openFolder, showListOnPhone, buildPopulatedUnifiedAccounts,
  beforeLeaveList = runDirectly,
}: FolderActionsOptions) {
  const emailStore = useEmailStoreApi();
  const t = useTranslations();
  const tNotifications = useTranslations('notifications');
  const locale = useLocale();
  const {
    markMailboxAsRead, fetchMailboxes, fetchEmails, emptyMailbox, emptyUnifiedMailbox, createMailbox, renameMailbox,
    moveMailbox, refreshUnifiedCounts,
  } = useEmailStore(useShallow((state) => ({
    markMailboxAsRead: state.markMailboxAsRead, fetchMailboxes: state.fetchMailboxes, fetchEmails: state.fetchEmails,
    emptyMailbox: state.emptyMailbox, emptyUnifiedMailbox: state.emptyUnifiedMailbox,
    createMailbox: state.createMailbox, renameMailbox: state.renameMailbox, moveMailbox: state.moveMailbox,
    refreshUnifiedCounts: state.refreshUnifiedCounts,
  })));

  /** A folder by its id. In the folder list that is the active login's, whichever login's folder is open. */
  const folderOf = (mailboxId: string, fromFolderList: boolean) => {
    const state = emailStore.getState();
    const list = fromFolderList
      ? state.mailboxes
      : (state.viewingAccountId
        ? [...(state.accountMailboxes[state.viewingAccountId] ?? []), ...(state.accountSharedMailboxes[state.viewingAccountId] ?? [])]
        : state.mailboxes);
    return list.find((mb) => mb.id === mailboxId) ?? mailboxes.find((mb) => mb.id === mailboxId);
  };

  /** The mail on screen is another login's than the one the folder list belongs to. */
  const isOtherLoginShown = () => {
    const { viewingAccountId } = emailStore.getState();
    return !!viewingAccountId && viewingAccountId !== useAuthStore.getState().activeAccountId;
  };

  /**
   * Before a change from the folder list's menu, which is the active login's: with
   * another login's folder open, the store would look the id up in that login's folders,
   * where the same id is another folder.
   */
  const toActiveLogin = (mailboxId?: string) => {
    const { mailboxes: own } = emailStore.getState();
    if (!isOtherLoginShown()) return;
    const target = mailboxId ?? (own.find((mb) => mb.role === 'inbox' && !mb.isShared) ?? own[0])?.id;
    if (target) void openFolder(target).catch(() => {}); // the list says what went wrong
    else emailStore.getState().selectAccountMailbox(null, '');
  };

  const refreshLoginMailboxes = async (viewing: string | null, folderClient: IJMAPClient) => {
    if (viewing && viewing !== useAuthStore.getState().activeAccountId) {
      await emailStore.getState().fetchAccountMailboxes(folderClient, viewing);
    } else if (client) {
      await fetchMailboxes(client);
    }
  };

  const handleMarkFolderRead = async (mailboxId: string, options?: { ofActiveLogin?: boolean }) => {
    if (!client) return;
    const epoch = currentStoreEpoch();
    const ofActiveLogin = options?.ofActiveLogin === true;
    const viewing = ofActiveLogin ? null : emailStore.getState().viewingAccountId;
    try {
      const folderClient = viewing ? resolveActionClient(emailStore.getState, client, viewing) : client;
      const count = await markMailboxAsRead(client, mailboxId, ofActiveLogin ? { ofActiveLogin: true } : undefined);
      if (count === null) return; // a plugin stopped it and said why
      if (currentStoreEpoch() === epoch) {
        await refreshLoginMailboxes(viewing, folderClient);
        // The folder open now: another one may have been opened meanwhile.
        const { selectedMailbox: shown, viewingAccountId } = emailStore.getState();
        if (shown === mailboxId && viewingAccountId === viewing) await fetchEmails(client, mailboxId);
      }
      if (count > 0) {
        toast.success(t('mailbox_context_menu.toast_marked_read_count', { count }));
      } else {
        toast.success(t('mailbox_context_menu.toast_already_read'));
      }
    } catch {
      toast.error(t('mailbox_context_menu.toast_error_mark_read'));
    }
  };

  const handleMarkFolderTreeRead = async (mailboxId: string) => {
    if (!client) return;
    const epoch = currentStoreEpoch();
    // Only the folder list offers this: the active login's folders, also when another login's is opened meanwhile.
    const folders = emailStore.getState().mailboxes;
    const collectIds = (rootId: string): string[] => {
      const ids: string[] = [rootId];
      const stack = [rootId];
      while (stack.length > 0) {
        const current = stack.pop()!;
        for (const mb of folders) {
          if (mb.parentId === current) {
            ids.push(mb.id);
            stack.push(mb.id);
          }
        }
      }
      return ids;
    };

    try {
      const ids = collectIds(mailboxId);
      let total = 0;
      let stopped = false;
      for (const id of ids) {
        // Signed in elsewhere meanwhile: the ids name that login's folders now.
        if (currentStoreEpoch() !== epoch) throw new Error('Account switched');
        const count = await markMailboxAsRead(client, id, { ofActiveLogin: true });
        if (count === null) stopped = true;
        else total += count;
      }
      // Every folder a plugin stopped: it said why, nothing to report.
      if (stopped && total === 0) return;
      await fetchMailboxes(client);
      const { selectedMailbox: shown } = emailStore.getState();
      if (shown && ids.includes(shown) && !isOtherLoginShown()) await fetchEmails(client, shown);
      if (total > 0) {
        toast.success(t('mailbox_context_menu.toast_marked_read_count', { count: total }));
      } else {
        toast.success(t('mailbox_context_menu.toast_already_read'));
      }
    } catch {
      toast.error(t('mailbox_context_menu.toast_error_mark_read'));
    }
  };

  // `at`: the place of the folder list it was started from; else the line above the list asks.
  const handleMarkAllFoldersRead = async (at?: string, options?: { ofActiveLogin?: boolean }) => {
    if (!client) return;
    const epoch = currentStoreEpoch();
    const ofActiveLogin = options?.ofActiveLogin === true;
    const viewing = ofActiveLogin ? null : emailStore.getState().viewingAccountId;
    if (!isFullCatalogReady()) await waitForFullCatalog();
    if (currentStoreEpoch() !== epoch || (!ofActiveLogin && emailStore.getState().viewingAccountId !== viewing)) return;

    const confirmed = await ask.confirm({
      at: at ?? listPlace(emailStore.getState().selectedMailbox),
      title: t('mailbox_context_menu.mark_all_folders_read'),
      message: t('mailbox_context_menu.mark_all_confirm'),
      messageOnly: true,
      confirmText: t('context_menu.mark_read'),
      variant: "default",
    });
    if (!confirmed || currentStoreEpoch() !== epoch || (!ofActiveLogin && emailStore.getState().viewingAccountId !== viewing)) return;

    try {
      const folderClient = viewing ? resolveActionClient(emailStore.getState, client, viewing) : client;
      const total = await emailStore.getState().markAllMailboxesAsRead(client, ofActiveLogin ? { ofActiveLogin: true } : undefined);
      if (total === null) return; // a plugin stopped it and said why
      if (currentStoreEpoch() === epoch) {
        await refreshLoginMailboxes(viewing, folderClient);
        // The folder open now: from the folder list, only refresh its list if that login is shown.
        const { selectedMailbox: shown, viewingAccountId } = emailStore.getState();
        if (shown && viewingAccountId === viewing) await fetchEmails(client, shown);
      }
      if (total > 0) {
        toast.success(t('mailbox_context_menu.toast_marked_read_count', { count: total }));
      } else {
        toast.success(t('mailbox_context_menu.toast_already_read'));
      }
    } catch {
      toast.error(t('mailbox_context_menu.toast_error_mark_read'));
    }
  };

  /** Opens a folder, for the line above its list to ask. Whether it is on screen; the messages may still load. */
  const bringUp = (mailboxId: string, onScreen: boolean) => {
    if (onScreen) showListOnPhone();
    else void openFolder(mailboxId).catch(() => {}); // the list says what went wrong
    return emailStore.getState().selectedMailbox === mailboxId;
  };

  // `fromFolderList`: from the folder's menu there, which only the active login's folders have.
  const handleEmptyFolder = async (mailboxId: string, fromFolderList = false) => {
    if (!client) return;
    if (!fromFolderList && mailboxId === UNIFIED_MAILBOX_IDS.trash) return handleEmptyUnifiedMailbox('trash');
    if (!folderOf(mailboxId, fromFolderList)) return;
    const epoch = currentStoreEpoch();
    await beforeLeaveList(async () => {
      if (currentStoreEpoch() !== epoch) return;
      const liveClient = useAuthStore.getState().client ?? client;
      const mailbox = folderOf(mailboxId, fromFolderList);
      if (!liveClient || !mailbox) return;
      // "Empty Trash", with how many messages go (p2-14); any other folder
      // by its name too (#1785).
      // The other login's folder can have the same id, and another number of messages.
      const storeState = emailStore.getState();
      const onScreen = storeState.selectedMailbox === mailboxId && isPlainFolder(storeState) && !(fromFolderList && isOtherLoginShown());
      const folderName = localizeMailboxName(mailbox.role, mailbox.name, (k) => t(`sidebar.mailboxes.${k}`));
      const emptyCount = Math.max(
        mailbox.totalEmails ?? 0,
        onScreen ? storeState.totalEmails : 0,
        onScreen ? storeState.emails.length : 0,
      );
      const opened = !fromFolderList || bringUp(mailboxId, onScreen);
      const folders = fromFolderList
        ? storeState.mailboxes
        : (storeState.viewingAccountId
          ? [...(storeState.accountMailboxes[storeState.viewingAccountId] ?? []), ...(storeState.accountSharedMailboxes[storeState.viewingAccountId] ?? [])]
          : storeState.mailboxes);
      const children = trashChildren(mailbox, folders.length ? folders : mailboxes);
      const prompt = emptyFolderPrompt({ ...mailbox, totalEmails: emptyCount }, emptyFolderMovesToTrash(mailbox), folderName);
      if (!isFullCatalogReady()) await waitForFullCatalog();
      // Another folder was opened meanwhile: the question went with this one.
      if (currentStoreEpoch() !== epoch || (opened && emailStore.getState().selectedMailbox !== mailboxId)) return;
      const confirmed = await ask.confirm({
        at: listPlace(mailboxId),
        title: t(prompt.title, prompt.values),
        message: children.length
          ? emptyTrashTreeMessage(t, children.length, children.reduce((sum, m) => sum + m.totalEmails, emptyCount))
          : t(prompt.message, prompt.values),
        messageOnly: true,
        confirmText: t(prompt.confirm),
        variant: "destructive",
      });
      if (!confirmed || currentStoreEpoch() !== epoch) return;

      try {
        const emptied = mailbox.role === 'trash'
          ? await emptyMailbox(liveClient, mailboxId, children, emptyCount) : await emptyMailbox(liveClient, mailboxId);
        if (emptied && currentStoreEpoch() === epoch) toast.success(t('mailbox_context_menu.toast_emptied'));
      } catch (error) {
        if (currentStoreEpoch() === epoch) toast.error(t(error instanceof FolderTreeChanged ? 'mailbox_context_menu.tree_changed' : 'mailbox_context_menu.toast_error_empty'));
      }
    });
  };

  const handleEmptyUnifiedMailbox = async (role: UnifiedMailboxRole) => {
    const epoch = currentStoreEpoch();
    await beforeLeaveList(async () => {
      if (currentStoreEpoch() !== epoch) return;
      const viewId = UNIFIED_MAILBOX_IDS[role];
      const opened = bringUp(viewId, emailStore.getState().selectedMailbox === viewId);
      let accounts: UnifiedAccountClient[];
      try {
        accounts = await buildPopulatedUnifiedAccounts();
      } catch {
        toast.error(t('mailbox_context_menu.toast_error_empty_all'));
        return;
      }
      // The user's own logins, and the group and delegated accounts whose Trash
      // they may delete from: the question names those, and the ones it keeps (#1738).
      const { count, folders, shared, kept } = unifiedEmptySummary(accounts, role);
      if (!isFullCatalogReady()) await waitForFullCatalog();
      if (opened && emailStore.getState().selectedMailbox !== viewId) return;
      const names = (list: string[]) => new Intl.ListFormat(locale, { type: 'conjunction' }).format(list);
      const message = [
        folders ? emptyTrashTreeMessage(t, folders, count) : t('mailbox_context_menu.empty_all_confirm_message', { count }),
        shared.length > 0 ? t('mailbox_context_menu.empty_all_confirm_shared', { accounts: names(shared) }) : '',
        kept.length > 0 ? t('mailbox_context_menu.empty_all_confirm_kept', { accounts: names(kept) }) : '',
      ].filter(Boolean).join(' ');

      const confirmed = await ask.confirm({
        at: listPlace(viewId),
        title: t('mailbox_context_menu.empty_folder_all_accounts'),
        message,
        messageOnly: true,
        confirmText: t('mail_p2_folders.empty_folder_delete'),
        variant: "destructive",
      });
      if (!confirmed) return;

      try {
        const { errors, emptied } = await emptyUnifiedMailbox(accounts, role, true);
        if (errors.size > 0) {
          toast.error(t(emptied.length > 0
            ? 'mailbox_context_menu.toast_error_empty_all_partial'
            : 'mailbox_context_menu.toast_error_empty_all'));
        } else if (emptied.length > 0) {
          toast.success(t('mailbox_context_menu.toast_emptied_all'));
        }
        // The badge on All Trash comes from the cached folder lists, which
        // still hold the old totals. An account that failed may have lost part
        // of its Trash before the server refused the rest.
        if (emptied.length > 0 || errors.size > 0) {
          invalidateUnifiedMailboxes();
          void buildPopulatedUnifiedAccounts().then(refreshUnifiedCounts).catch(() => {});
        }
      } catch {
        toast.error(t('mailbox_context_menu.toast_error_empty_all'));
      }
    });
  };

  // New folder, new subfolder and rename: a field in the folder list, where the folder is or will be.
  // For the login it was started in: the same id is another folder in the next one.
  const activeAccountId = useAuthStore((state) => state.activeAccountId);
  const [naming, setNamingState] = useState<{ request: FolderNamingRequest; login: string | null; placed: { current: boolean } } | null>(null);
  const setNaming = (request: FolderNamingRequest) => setNamingState({ request, login: useAuthStore.getState().activeAccountId, placed: { current: false } });
  const handleCreateSubfolder = (parentId: string) => {
    if (!client) return;
    setNaming({ kind: 'create', parentId });
  };
  const handleCreateFolder = (accountId?: string) => {
    if (!client) return;
    setNaming({ kind: 'create', accountId });
  };
  const handleRenameFolder = (
    mailboxId: string,
    fromFolderList = false,
    options?: { targetLoginId?: string; section?: 'unread' | 'recent' },
  ) => {
    const { viewingAccountId } = emailStore.getState();
    // The open folder can be another login's.
    const targetLoginId = options?.targetLoginId ?? (!fromFolderList && isOtherLoginShown() ? viewingAccountId : null);
    if (targetLoginId && targetLoginId !== activeAccountId) {
      if (!loginClient(targetLoginId)) return;
      const state = emailStore.getState();
      const mailbox = (state.accountMailboxes[targetLoginId] ?? []).find((mb) => mb.id === mailboxId)
        ?? (state.accountSharedMailboxes[targetLoginId] ?? []).find((mb) => mb.id === mailboxId);
      if (!mailbox) return;
      setNaming({ kind: 'rename', mailboxId, name: mailbox.name, targetLoginId, section: options?.section });
      return;
    }
    const mailbox = folderOf(mailboxId, fromFolderList);
    if (!client || !mailbox) return;
    setNaming({ kind: 'rename', mailboxId, name: mailbox.name, ...(options?.section ? { targetLoginId: activeAccountId ?? undefined, section: options.section } : {}) });
  };
  const removeFolder = useDeleteFolder(ask, beforeLeaveList);
  const handleDeleteFolder = async (id: string, at = folderPlace(id), login?: string) => {
    const state = emailStore.getState();
    const folders = login && login !== useAuthStore.getState().activeAccountId
      ? [...(state.accountMailboxes[login] ?? []), ...(state.accountSharedMailboxes[login] ?? [])]
      : state.mailboxes;
    const source = folders.find(m => m.id === id);
    const other = login && login !== useAuthStore.getState().activeAccountId;
    if (!source || (other && source.isShared)) return;
    await removeFolder(source, other ? folderPlace(id, login) : at, login);
  };
  const handleMoveFolder = async (mailboxId: string, newParentId: string | null, fromFolderList = true): Promise<boolean> => {
    if (!client) return false;
    const folders = fromFolderList ? emailStore.getState().mailboxes : mailboxes;
    const source = folders.find((mb) => mb.id === mailboxId);
    if (source && folders.some(m => m.id === newParentId && m.role === 'trash')
      && canDropFolderOnTarget(source, newParentId, folders)) {
      return removeFolder(source, folderPlace(mailboxId));
    }
    const check = validateFolderMove(source, newParentId, folders);
    if (!check.ok) {
      if (check.reason === 'name-taken') toast.error(t('mailbox_context_menu.name_taken'));
      else if (check.reason !== 'same-parent') toast.error(t('settings.folders.move_error'));
      return false;
    }
    const previousParentId = source!.parentId ?? null;
    const loginId = useAuthStore.getState().activeAccountId;
    const ownerAccountId = source!.isShared ? source!.accountId : undefined;
    const jmapMailboxId = jmapIdOf(source!);
    const resolveParentJmapId = (parentStoreId: string | null): string | null | undefined => {
      if (parentStoreId === null) return null;
      const listed = folders.find((mb) => mb.id === parentStoreId);
      if (listed) return jmapIdOf(listed);
      const split = splitScopedId(parentStoreId);
      if (ownerAccountId) {
        if (split) return split.accountId === ownerAccountId && split.id ? split.id : undefined;
        return parentStoreId.length > 0 ? parentStoreId : undefined;
      }
      return !split && parentStoreId.length > 0 ? parentStoreId : undefined;
    };
    const nextParent = newParentId ? folders.find((mb) => mb.id === newParentId) : undefined;
    const nextParentJmapId = resolveParentJmapId(newParentId);
    if (nextParentJmapId === undefined) {
      toast.error(t('settings.folders.move_error'));
      return false;
    }
    const previousParentJmapId = resolveParentJmapId(previousParentId);
    const moveScope: MailboxMoveScope = {
      loginId,
      ownerAccountId,
      jmapMailboxId,
      jmapParentId: nextParentJmapId,
    };
    const undoScope: MailboxMoveScope | null = previousParentJmapId === undefined ? null : {
      loginId,
      ownerAccountId,
      jmapMailboxId,
      jmapParentId: previousParentJmapId,
      undo: { from: nextParentJmapId, wasInTrash: isTrashOrBelow(previousParentId, folders) },
    };
    try {
      await moveMailbox(client, mailboxId, newParentId, undefined, moveScope);
    } catch (err) {
      toast.error(jmapErrorType(err) === 'alreadyExists'
        ? t('mailbox_context_menu.name_taken')
        : t('settings.folders.move_error'));
      return false;
    }
    const target = nextParent ?? null;
    const destination = target
      ? localizeMailboxName(target.role, target.name, (k) => t(`sidebar.mailboxes.${k}`))
      : t('settings.folders.move_to_top_level');
    const undo = undoLabels(tNotifications);
    toastWithUndo(t('mail_list_extra.moved_to', { mailbox: destination }), {
      label: undo.undo,
      hint: undo.hint,
      keys: [`mailbox-parent:${loginId ?? ''}:${mailboxId}`],
      onClick: () => {
        void (async () => {
          if (!undoScope) {
            toast.error(undo.failed);
            return;
          }
          try {
            await emailStore.getState().moveMailbox(client, mailboxId, previousParentId, undefined, undoScope);
            confirmUndone(undo.done);
          } catch {
            toast.error(undo.failed);
          }
        })();
      },
    });
    return true;
  };
  const saveName = async (request: FolderNamingRequest, name: string): Promise<string | null> => {
    const rename = request.kind === 'rename';
    const otherLoginId = rename && request.targetLoginId && request.targetLoginId !== useAuthStore.getState().activeAccountId
      ? request.targetLoginId
      : undefined;
    const writeClient = otherLoginId ? loginClient(otherLoginId) : client;
    // Another login's folder can have been opened since the name was asked for.
    const ofActiveLogin = { ofActiveLogin: true };
    if (!writeClient) return t(rename ? 'mailbox_context_menu.toast_error_rename' : 'mailbox_context_menu.toast_error_create');
    try {
      const done = rename
        ? await renameMailbox(writeClient, request.mailboxId, name, otherLoginId ? { loginId: otherLoginId } : ofActiveLogin)
        : await createMailbox(writeClient, name, request.parentId, request.parentId ? undefined : request.accountId, ofActiveLogin);
      // false: a plugin stopped it and said why.
      if (done) toast.success(t(rename ? 'mailbox_context_menu.toast_folder_renamed' : 'mailbox_context_menu.toast_folder_created'));
      return null;
    } catch (err) {
      if (jmapErrorType(err) === 'alreadyExists') return t('mailbox_context_menu.name_taken');
      return t(rename ? 'mailbox_context_menu.toast_error_rename' : 'mailbox_context_menu.toast_error_create');
    }
  };
  const { save } = useStableHandlers({ save: saveName });
  // The names beside it are those of the login it is named for, whichever login's folder is open.
  const ownFolders = useEmailStore((state) => state.mailboxes);
  const folderNaming = useMemo<FolderNaming | null>(() => {
    if (!naming || naming.login !== activeAccountId) return null;
    const otherLoginId = naming.request.kind === 'rename' && naming.request.targetLoginId && naming.request.targetLoginId !== activeAccountId
      ? naming.request.targetLoginId
      : undefined;
    const state = otherLoginId ? emailStore.getState() : null;
    const targetMailboxes = otherLoginId && state
      ? [...(state.accountMailboxes[otherLoginId] ?? []), ...(state.accountSharedMailboxes[otherLoginId] ?? [])]
      : ownFolders;
    return {
      request: naming.request,
      onSave: (name) => save(naming.request, name),
      onClose: () => setNamingState((now) => (now === naming ? null : now)),
      label: folderNamingLabel(naming.request, targetMailboxes, t),
      placeholder: t('mailbox_context_menu.placeholder_folder_name'),
      validate: (name) => (folderNameTaken(name, naming.request, targetMailboxes) ? t('mailbox_context_menu.name_taken') : null),
      placed: naming.placed,
    };
  }, [naming, activeAccountId, emailStore, ownFolders, save, t]);

  // Folder sharing (mail:share): the dialog loads the folder's shareWith on
  // open, so only the id needs to be remembered here.
  const [sharing, setSharing] = useState<{ id: string; login: string | null } | null>(null);
  // Another login became the active one: the dialog is over, also once this one is active again.
  useEffect(() => setSharing(null), [activeAccountId]);
  const setSharingMailboxId = (id: string | null) => setSharing(id === null ? null : { id, login: useAuthStore.getState().activeAccountId });
  // Only the folder list offers it: the active login's folder, whichever login's is open.
  const sharingMailbox = useEmailStore((state) => (sharing && sharing.login === activeAccountId ? state.mailboxes.find(mb => mb.id === sharing.id) ?? null : null));
  const supportsMailboxSharing = !!client?.supportsMailboxSharing?.();
  const handleShareFolderFromContextMenu = (mailboxId: string) => {
    if (!client) return;
    setSharingMailboxId(mailboxId);
  };

  // The import dialog (lib/mail-import) picks the files and runs the import.
  const handleImportEmailFromContextMenu = (mailboxId: string) => {
    openMailImport({ mailboxId });
  };

  const handleRefreshMailboxes = async () => {
    if (!client) return;
    try {
      await fetchMailboxes(client);
      if (selectedMailbox) await fetchEmails(client, selectedMailbox);
    } catch {
      // silent
    }
  };

  return {
    handleMarkFolderRead, handleMarkFolderTreeRead, handleMarkAllFoldersRead, handleEmptyFolder,
    handleEmptyUnifiedMailbox, handleCreateSubfolder, handleCreateFolder, folderNaming,
    handleRenameFolder, handleMoveFolder, handleShareFolderFromContextMenu, handleDeleteFolder,
    handleImportEmailFromContextMenu, handleRefreshMailboxes,
    sharingMailbox, setSharingMailboxId, supportsMailboxSharing, toActiveLogin,
  };
}
