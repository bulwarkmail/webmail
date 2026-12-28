"use client";

import { useLocale, useTranslations } from 'next-intl';
import { useEmailStoreApi } from '@/hooks/use-email-store-api';
import { useConnectionState } from '@/hooks/use-connection-state';
import { useAuthStore } from '@/stores/auth-store';
import { loginClient, resolveOwnerAccountTarget } from '@/stores/email/routing';
import { invalidateUnifiedMailboxes } from '@/stores/email/account-clients';
import { toast } from '@/stores/toast-store';
import { FiltersChangedError } from '@/lib/filters/account-filters';
import { currentStoreEpoch } from '@/lib/store-epoch';
import { isFullCatalogReady, waitForFullCatalog } from '@/i18n/catalog-ready';
import { emailHooks } from '@/lib/plugin-hooks';
import { mailboxSievePath } from '@/lib/filters/quick-rules';
import { scopedId } from '@/lib/jmap/scoped-ids';
import { jmapIdOf } from '@/lib/unified-mailbox';
import { toastWithUndo, undoLabels } from '@/lib/email-action-toast';
import { confirmUndone } from '@/lib/undo-deck';
import { accountSupportsSieve } from '@/lib/filters/quick-rule-target';
import { folderDelivery } from '@/lib/filters/folder-delivery';
import { assertRemovable, assertSameTree, destroyFolders, folderTree, trashIds } from '@/lib/folder-trash';
import type { Mailbox } from '@/lib/jmap/types';
import type { MailAsk } from '@/components/email/mail-ask';

function availableName(name: string, trash: Mailbox, folders: Mailbox[]) {
  const taken = new Set(folders.filter(m => m.parentId === trash.id).map(m => m.name));
  let next = name;
  for (let n = 2; taken.has(next); n++) next = `${name} (${n})`;
  return next;
}

/** One question and one Undo for the folder row, Settings, Delete and a drop on Trash. */
export function useDeleteFolder(ask: Pick<MailAsk, 'confirm'>) {
  const store = useEmailStoreApi();
  const t = useTranslations();
  const locale = useLocale();
  const undo = undoLabels(useTranslations('notifications'));
  const { offline } = useConnectionState();

  return async (folder: Mailbox, at: string, login = useAuthStore.getState().activeAccountId): Promise<boolean> => {
    const epoch = currentStoreEpoch();
    const auth = useAuthStore.getState();
    const source = login ? loginClient(login) : auth.client;
    if (!source || offline) {
      toast.error(t('mail_p2_desk.action_offline'));
      return false;
    }
    const owner = folder.isShared ? folder.accountId : undefined;
    if (folder.role || (folder.isShared && !owner)) return false;
    const { client, accountId } = resolveOwnerAccountTarget(source, owner);
    const id = jmapIdOf(folder);
    const storeId = (raw: string) => owner ? scopedId(owner, raw) : raw;
    const connected = () => (login ? loginClient(login) : useAuthStore.getState().client) === source
      && resolveOwnerAccountTarget(source, owner).client === client;
    const refresh = async () => {
      invalidateUnifiedMailboxes();
      if (!connected()) return;
      const active = useAuthStore.getState().activeAccountId;
      if (login === active) {
        await store.getState().fetchMailboxes(source);
        const state = store.getState();
        void state.fetchTagCounts(source);
        if (state.selectedKeyword || state.crossView) void state.refreshCurrentMailbox(source);
      }
      if (login && (login !== active || store.getState().accountMailboxes[login])) {
        await store.getState().fetchAccountMailboxes(source, login);
      }
    };
    let failure = 'mailbox_context_menu.toast_error_delete';
    try {
      if (!isFullCatalogReady()) await waitForFullCatalog();
      const folders = await client.getMailboxes(accountId);
      const root = folders.find(m => m.id === id);
      const trash = folders.find(m => m.role === 'trash');
      if (!root || root.name !== folder.name) throw new Error('Folder changed');
      if (!trash) {
        toast.error(t('notifications.trash_not_found'));
        return false;
      }
      const tree = folderTree(root, folders).map(m => ({ ...m }));
      const permanent = trashIds(folders).has(id);
      assertRemovable(tree, permanent);
      if (!permanent && (!root.myRights.mayRename || !trash.myRights.mayCreateChild)) {
        toast.error(t('settings.folders.move_error'));
        return false;
      }
      const parentId = root.parentId ?? null;
      const originalPath = mailboxSievePath(folders, root.id);
      const name = root.name;
      const sieveId = accountId ?? client.getSieveAccountId();
      failure = 'settings.filters.fetch_error';
      const delivery = accountSupportsSieve(client, sieveId)
        ? await folderDelivery(client, sieveId, folders, tree) : null;
      const list = (items: string[]) => new Intl.ListFormat(locale).format(items);
      const names = (items: string[]) => list(items.map(item => '“' + item + '”'));
      const count = tree.reduce((n, m) => n + m.totalEmails, 0);
      const contents = list([
        ...(tree.length > 1 ? [t('delegates.summary.mail_some', { count: tree.length })] : []),
        t('mail_list.messages', { count }),
      ]);
      const message = [
        permanent ? t('mailbox_context_menu.delete_tree_forever', { name, contents })
          : delivery?.disabled.length
            ? t('mailbox_context_menu.trash_tree_rules', { name, contents, rules: names(delivery.disabled) })
            : t('mailbox_context_menu.trash_tree', { name, contents }),
        permanent && delivery?.disabled.length && t('mailbox_context_menu.disable_rules', { rules: names(delivery.disabled) }),
        delivery?.unchanged.length && t('mailbox_context_menu.readonly_rules', { rules: names(delivery.unchanged) }),
        !delivery && t('mailbox_context_menu.filters_unavailable'),
      ].filter(Boolean).join(' ');
      if (epoch !== currentStoreEpoch() || !connected()) return false;
      const confirmed = await ask.confirm({
        at, title: t('mailbox_context_menu.delete_folder'), message, messageOnly: true,
        confirmText: t(permanent ? 'mail_p2_folders.empty_folder_delete' : 'mail_p2_folders.empty_folder_move'),
        variant: 'destructive',
      });
      if (!confirmed || epoch !== currentStoreEpoch() || !connected()) return false;
      failure = 'mailbox_context_menu.toast_error_delete';
      if (emailHooks.onBeforeMailboxDelete.size && !await emailHooks.onBeforeMailboxDelete.intercept({ mailboxId: folder.id, name })) return false;

      const current = await client.getMailboxes(accountId);
      const target = current.find(m => m.id === id);
      const bin = current.find(m => m.role === 'trash');
      if (!target || bin?.id !== trash.id || (target.parentId ?? null) !== parentId
        || originalPath !== mailboxSievePath(current, id)
        || permanent !== trashIds(current).has(id)) throw new Error('Folder moved');
      const confirmedTree = folderTree(target, current);
      assertSameTree(tree, confirmedTree);
      assertRemovable(confirmedTree, permanent);
      if (!permanent && (!target.myRights.mayRename || !bin.myRights.mayCreateChild)) throw new Error('Rights changed');
      const nextName = availableName(name, bin, current);
      if (epoch !== currentStoreEpoch() || !connected()) return false;
      failure = 'notifications.filters_save_failed';
      await delivery?.disable();
      failure = permanent ? 'mailbox_context_menu.toast_error_delete' : 'settings.folders.move_error';
      try {
        if (permanent) await destroyFolders(client, accountId, confirmedTree);
        else await client.updateMailbox(id, { parentId: bin.id, ...(nextName !== name && { name: nextName }) }, accountId);
      } catch (error) {
        // A lost response can mean the move succeeded. Never re-enable delivery into Trash.
        if (permanent || !delivery?.disabled.length) throw error;
        failure = 'notifications.rule_undo_conflict';
        const after = await client.getMailboxes(accountId);
        const actual = after.find(m => m.id === id);
        if (!actual) throw error;
        if (actual.parentId !== bin.id || actual.name !== nextName) {
          const inTrash = trashIds(after);
          if (tree.some(m => inTrash.has(m.id))) throw error;
          await delivery.restore();
          failure = 'settings.folders.move_error';
          throw error;
        }
      }
      void emailHooks.onMailboxDelete.emit({ mailboxId: folder.id, name });
      const state = store.getState();
      const selected = state.selectedMailbox;
      const viewing = state.viewingAccountId ?? useAuthStore.getState().activeAccountId;
      const own = login === useAuthStore.getState().activeAccountId ? state.mailboxes : state.accountMailboxes[login ?? ''];
      const inboxId = own?.find(m => m.role === 'inbox' && !m.isShared)?.id;
      const leave = login === viewing && tree.some(m => storeId(m.id) === selected) && !state.selectedKeyword && !state.isUnifiedView;
      if (leave && inboxId) state.selectMailbox(inboxId);
      await refresh();
      if (permanent) {
        toast.success(t('mailbox_context_menu.toast_folder_deleted'));
        return true;
      }

      const restore = async () => {
        let restored = false;
        try {
          if (!connected()) throw new Error('Disconnected');
          const all = await client.getMailboxes(accountId);
          const moved = all.find(m => m.id === id);
          if (moved?.parentId !== bin.id || moved.name !== nextName || !all.some(m => m.id === bin.id && m.role === 'trash')
            || (parentId && (!all.some(m => m.id === parentId) || trashIds(all).has(parentId)))) throw new Error('Folder moved');
          // A child could now be in Trash on its own. Its rule must not follow it.
          const returning = { ...moved, parentId: parentId ?? undefined, name };
          const restoredTree = folderTree(returning, all);
          assertSameTree(tree, restoredTree, false);
          if (mailboxSievePath([...all, returning], id) !== originalPath) throw new Error('Parent changed');
          await client.updateMailbox(id, { parentId, ...(nextName !== name && { name }) }, accountId);
          restored = true;
          await delivery?.restore();
          confirmUndone(undo.done);
        } catch {
          toast.error(restored ? t('notifications.rule_undo_conflict') : undo.failed);
        } finally {
          await refresh();
          const now = store.getState();
          if (restored && leave && inboxId && (now.viewingAccountId ?? useAuthStore.getState().activeAccountId) === login
            && now.selectedMailbox === inboxId && !now.selectedKeyword && !now.isUnifiedView) now.selectMailbox(selected);
        }
      };
      toastWithUndo(t('mail_list_extra.moved_to', { mailbox: t('sidebar.mailboxes.trash') }), {
        label: undo.undo, hint: undo.hint, keys: [`mailbox-parent:${login ?? ''}:${folder.id}`],
        onClick: () => { void restore(); },
      }, name);
      return true;
    } catch (error) {
      toast.error(t(error instanceof FiltersChangedError ? 'offlineConflicts.changed_delete' : failure));
      await refresh();
      return false;
    }
  };
}
