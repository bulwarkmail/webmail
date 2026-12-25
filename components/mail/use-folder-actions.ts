"use client";

import { useShallow } from "zustand/react/shallow";
import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { Mailbox, UnifiedMailboxRole } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { unifiedEmptySummary, type UnifiedAccountClient } from "@/lib/unified-mailbox";
import { isFilterEmpty } from "@/lib/jmap/search-utils";
import { localizeMailboxName } from "@/lib/mailbox-label";
import { emptyFolderPrompt } from "@/lib/empty-folder-text";
import { isFullCatalogReady, waitForFullCatalog } from "@/i18n/catalog-ready";
import { currentStoreEpoch } from "@/lib/store-epoch";
import { jmapErrorType } from "@/lib/jmap/core/errors";
import type { ConfirmFn } from "@/lib/mail-removal-confirm";
import { useEmailStore } from "@/stores/email-store";
import { emptyFolderMovesToTrash } from "@/stores/email/deletes";
import { invalidateUnifiedMailboxes } from "@/stores/email/account-clients";
import { openMailImport } from "@/stores/mail-transfer-store";
import { toast } from "@/stores/toast-store";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

type PromptFn = (options: { title: string; message?: string; placeholder?: string; defaultValue?: string; confirmText?: string }) => Promise<string | null>;

interface FolderActionsOptions {
  client: IJMAPClient | null;
  mailboxes: Mailbox[];
  selectedMailbox: string;
  confirmDialog: ConfirmFn;
  promptDialog: PromptFn;
  buildPopulatedUnifiedAccounts: () => Promise<UnifiedAccountClient[]>;
}

/**
 * What a folder's context menu does (the sidebar's, the list header's ⋮, the
 * phone header's menu): mark read, empty, create, rename, share, delete,
 * import into it and reload the folder list. Each says how it went in a toast.
 */
export function useFolderActions({
  client, mailboxes, selectedMailbox, confirmDialog, promptDialog, buildPopulatedUnifiedAccounts,
}: FolderActionsOptions) {
  const emailStore = useEmailStoreApi();
  const t = useTranslations();
  const locale = useLocale();
  const {
    markMailboxAsRead, fetchMailboxes, fetchEmails, emptyMailbox, emptyUnifiedMailbox, createMailbox, renameMailbox,
    deleteMailbox, refreshUnifiedCounts,
  } = useEmailStore(useShallow((state) => ({
    markMailboxAsRead: state.markMailboxAsRead, fetchMailboxes: state.fetchMailboxes, fetchEmails: state.fetchEmails,
    emptyMailbox: state.emptyMailbox, emptyUnifiedMailbox: state.emptyUnifiedMailbox,
    createMailbox: state.createMailbox, renameMailbox: state.renameMailbox, deleteMailbox: state.deleteMailbox,
    refreshUnifiedCounts: state.refreshUnifiedCounts,
  })));

  const tCtxMenu = t;

  const handleMarkFolderRead = async (mailboxId: string) => {
    if (!client) return;
    try {
      const count = await markMailboxAsRead(client, mailboxId);
      if (count === null) return; // a plugin stopped it and said why
      await fetchMailboxes(client);
      if (selectedMailbox === mailboxId) await fetchEmails(client, mailboxId);
      if (count > 0) {
        toast.success(tCtxMenu('mailbox_context_menu.toast_marked_read_count', { count }));
      } else {
        toast.success(tCtxMenu('mailbox_context_menu.toast_already_read'));
      }
    } catch {
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_mark_read'));
    }
  };

  const handleMarkFolderTreeRead = async (mailboxId: string) => {
    if (!client) return;
    const collectIds = (rootId: string): string[] => {
      const ids: string[] = [rootId];
      const stack = [rootId];
      while (stack.length > 0) {
        const current = stack.pop()!;
        for (const mb of mailboxes) {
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
        const count = await markMailboxAsRead(client, id);
        if (count === null) stopped = true;
        else total += count;
      }
      // Every folder a plugin stopped: it said why, nothing to report.
      if (stopped && total === 0) return;
      await fetchMailboxes(client);
      if (selectedMailbox && ids.includes(selectedMailbox)) await fetchEmails(client, selectedMailbox);
      if (total > 0) {
        toast.success(tCtxMenu('mailbox_context_menu.toast_marked_read_count', { count: total }));
      } else {
        toast.success(tCtxMenu('mailbox_context_menu.toast_already_read'));
      }
    } catch {
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_mark_read'));
    }
  };

  const handleMarkAllFoldersRead = async () => {
    if (!client) return;
    if (!isFullCatalogReady()) await waitForFullCatalog();

    const confirmed = await confirmDialog({
      title: tCtxMenu('mailbox_context_menu.mark_all_confirm_title'),
      message: tCtxMenu('mailbox_context_menu.mark_all_confirm_message'),
      confirmText: tCtxMenu('mailbox_context_menu.mark_all_folders_read'),
      variant: "default",
    });
    if (!confirmed) return;

    try {
      const total = await emailStore.getState().markAllMailboxesAsRead(client);
      if (total === null) return; // a plugin stopped it and said why
      await fetchMailboxes(client);
      if (selectedMailbox) await fetchEmails(client, selectedMailbox);
      if (total > 0) {
        toast.success(tCtxMenu('mailbox_context_menu.toast_marked_read_count', { count: total }));
      } else {
        toast.success(tCtxMenu('mailbox_context_menu.toast_already_read'));
      }
    } catch {
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_mark_read'));
    }
  };

  const handleEmptyFolderFromContextMenu = async (mailboxId: string) => {
    if (!client) return;
    const mailbox = mailboxes.find(mb => mb.id === mailboxId);
    if (!mailbox) return;

    // "Empty Trash", with how many messages go (p2-14); any other folder
    // by its name too (#1785).
    const epoch = currentStoreEpoch();
    const folderName = localizeMailboxName(mailbox.role, mailbox.name, (k) => t(`sidebar.mailboxes.${k}`));
    const storeState = emailStore.getState();
    const inSamePlainFolder = mailboxId === selectedMailbox
      && !storeState.searchQuery.trim()
      && isFilterEmpty(storeState.searchFilters)
      && !storeState.isUnifiedView;
    const emptyCount = Math.max(
      mailbox.totalEmails ?? 0,
      inSamePlainFolder ? storeState.totalEmails : 0,
      inSamePlainFolder ? storeState.emails.length : 0,
    );
    const prompt = emptyFolderPrompt({ ...mailbox, totalEmails: emptyCount }, emptyFolderMovesToTrash(mailbox), folderName);
    if (!isFullCatalogReady()) await waitForFullCatalog();
    const confirmed = await confirmDialog({
      title: tCtxMenu(prompt.title),
      message: tCtxMenu(prompt.message, prompt.values),
      confirmText: tCtxMenu(prompt.confirm),
      variant: "destructive",
    });
    if (!confirmed || currentStoreEpoch() !== epoch) return;

    try {
      const emptied = await emptyMailbox(client, mailboxId);
      if (emptied && currentStoreEpoch() === epoch) toast.success(tCtxMenu('mailbox_context_menu.toast_emptied'));
    } catch {
      if (currentStoreEpoch() === epoch) toast.error(tCtxMenu('mailbox_context_menu.toast_error_empty'));
    }
  };

  const handleEmptyUnifiedMailboxFromContextMenu = async (role: UnifiedMailboxRole) => {
    let accounts: UnifiedAccountClient[];
    try {
      accounts = await buildPopulatedUnifiedAccounts();
    } catch {
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_empty_all'));
      return;
    }
    // The user's own logins, and the group and delegated accounts whose Trash
    // they may delete from: the dialog names those, and the ones it keeps (#1738).
    const { count, shared, kept } = unifiedEmptySummary(accounts, role);
    if (!isFullCatalogReady()) await waitForFullCatalog();
    const names = (list: string[]) => new Intl.ListFormat(locale, { type: 'conjunction' }).format(list);
    const message = [
      tCtxMenu('mailbox_context_menu.empty_all_confirm_message', { count }),
      shared.length > 0 ? tCtxMenu('mailbox_context_menu.empty_all_confirm_shared', { accounts: names(shared) }) : '',
      kept.length > 0 ? tCtxMenu('mailbox_context_menu.empty_all_confirm_kept', { accounts: names(kept) }) : '',
    ].filter(Boolean).join(' ');

    const confirmed = await confirmDialog({
      title: tCtxMenu('mailbox_context_menu.empty_all_confirm_title'),
      message,
      confirmText: tCtxMenu('mailbox_context_menu.empty_folder_all_accounts'),
      variant: "destructive",
    });
    if (!confirmed) return;

    try {
      const { errors, emptied } = await emptyUnifiedMailbox(accounts, role);
      if (errors.size > 0) {
        toast.error(tCtxMenu(emptied.length > 0
          ? 'mailbox_context_menu.toast_error_empty_all_partial'
          : 'mailbox_context_menu.toast_error_empty_all'));
      } else if (emptied.length > 0) {
        toast.success(tCtxMenu('mailbox_context_menu.toast_emptied_all'));
      }
      // The badge on All Trash comes from the cached folder lists, which
      // still hold the old totals. An account that failed may have lost part
      // of its Trash before the server refused the rest.
      if (emptied.length > 0 || errors.size > 0) {
        invalidateUnifiedMailboxes();
        void buildPopulatedUnifiedAccounts().then(refreshUnifiedCounts).catch(() => {});
      }
    } catch {
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_empty_all'));
    }
  };

  const handleCreateSubfolderFromContextMenu = async (parentId: string) => {
    if (!client) return;
    const name = await promptDialog({
      title: tCtxMenu('mail_list_extra.new_subfolder_title'),
      message: tCtxMenu('mailbox_context_menu.prompt_new_subfolder'),
      placeholder: tCtxMenu('mailbox_context_menu.placeholder_folder_name'),
      confirmText: tCtxMenu('mailbox_context_menu.create'),
    });
    if (!name) return;
    try {
      if (await createMailbox(client, name, parentId)) toast.success(tCtxMenu('mailbox_context_menu.toast_folder_created'));
    } catch {
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_create'));
    }
  };

  const handleCreateFolderFromContextMenu = async (accountId?: string) => {
    if (!client) return;
    const name = await promptDialog({
      title: tCtxMenu('mail_list_extra.new_folder_title'),
      message: tCtxMenu('mailbox_context_menu.prompt_new_folder'),
      placeholder: tCtxMenu('mailbox_context_menu.placeholder_folder_name'),
      confirmText: tCtxMenu('mailbox_context_menu.create'),
    });
    if (!name) return;
    try {
      if (await createMailbox(client, name, undefined, accountId)) toast.success(tCtxMenu('mailbox_context_menu.toast_folder_created'));
    } catch {
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_create'));
    }
  };

  const handleRenameFolderFromContextMenu = async (mailboxId: string) => {
    if (!client) return;
    const mailbox = mailboxes.find(mb => mb.id === mailboxId);
    if (!mailbox) return;
    const name = await promptDialog({
      title: tCtxMenu('mailbox_context_menu.rename'),
      message: tCtxMenu('mailbox_context_menu.prompt_rename'),
      placeholder: tCtxMenu('mailbox_context_menu.placeholder_folder_name'),
      defaultValue: mailbox.name,
      confirmText: tCtxMenu('mailbox_context_menu.rename_confirm'),
    });
    if (!name || name === mailbox.name) return;
    try {
      if (await renameMailbox(client, mailboxId, name)) toast.success(tCtxMenu('mailbox_context_menu.toast_folder_renamed'));
    } catch {
      toast.error(tCtxMenu('mailbox_context_menu.toast_error_rename'));
    }
  };

  // Folder sharing (mail:share): the dialog loads the folder's shareWith on
  // open, so only the id needs to be remembered here.
  const [sharingMailboxId, setSharingMailboxId] = useState<string | null>(null);
  const sharingMailbox = sharingMailboxId ? mailboxes.find(mb => mb.id === sharingMailboxId) ?? null : null;
  const supportsMailboxSharing = !!client?.supportsMailboxSharing?.();
  const handleShareFolderFromContextMenu = (mailboxId: string) => {
    if (!client) return;
    setSharingMailboxId(mailboxId);
  };

  const handleDeleteFolderFromContextMenu = async (mailboxId: string) => {
    if (!client) return;
    const mailbox = mailboxes.find(mb => mb.id === mailboxId);
    if (!mailbox) return;
    if (!isFullCatalogReady()) await waitForFullCatalog();

    const confirmed = await confirmDialog({
      title: tCtxMenu('mailbox_context_menu.delete_confirm_title'),
      message: tCtxMenu('mailbox_context_menu.delete_confirm_message', { name: mailbox.name }),
      confirmText: tCtxMenu('mailbox_context_menu.delete_folder'),
      variant: "destructive",
    });
    if (!confirmed) return;

    try {
      if (await deleteMailbox(client, mailboxId)) toast.success(tCtxMenu('mailbox_context_menu.toast_folder_deleted'));
    } catch (err: unknown) {
      const jmapType = jmapErrorType(err);
      if (jmapType === 'mailboxHasChild') {
        toast.error(tCtxMenu('mailbox_context_menu.toast_error_delete_has_children'));
      } else if (jmapType === 'mailboxHasEmail') {
        // The server refuses to drop a folder that still holds mail. Offer to
        // take the messages with it (onDestroyRemoveEmails) after a second,
        // explicit confirmation that names the count.
        const withContents = await confirmDialog({
          title: tCtxMenu('mailbox_context_menu.delete_with_contents_title'),
          message: tCtxMenu('mailbox_context_menu.delete_with_contents_message', { name: mailbox.name, count: mailbox.totalEmails }),
          confirmText: tCtxMenu('mailbox_context_menu.delete_with_contents_confirm'),
          variant: "destructive",
        });
        if (!withContents) return;
        try {
          if (await deleteMailbox(client, mailboxId, { removeEmails: true })) toast.success(tCtxMenu('mailbox_context_menu.toast_folder_deleted'));
        } catch {
          toast.error(tCtxMenu('mailbox_context_menu.toast_error_delete'));
        }
      } else {
        toast.error(tCtxMenu('mailbox_context_menu.toast_error_delete'));
      }
    }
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
    handleMarkFolderRead, handleMarkFolderTreeRead, handleMarkAllFoldersRead, handleEmptyFolderFromContextMenu,
    handleEmptyUnifiedMailboxFromContextMenu, handleCreateSubfolderFromContextMenu, handleCreateFolderFromContextMenu,
    handleRenameFolderFromContextMenu, handleShareFolderFromContextMenu, handleDeleteFolderFromContextMenu,
    handleImportEmailFromContextMenu, handleRefreshMailboxes,
    sharingMailbox, setSharingMailboxId, supportsMailboxSharing,
  };
}
