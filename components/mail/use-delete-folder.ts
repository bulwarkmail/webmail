"use client";

import { useLocale, useTranslations } from 'next-intl';
import { useEmailStoreApi } from '@/hooks/use-email-store-api';
import { useConnectionState } from '@/hooks/use-connection-state';
import { useAuthStore } from '@/stores/auth-store';
import { loginClient, resolveOwnerAccountTarget } from '@/stores/email/routing';
import { buildUnifiedAccountClients, unifiedScopeOptions, invalidateUnifiedMailboxes } from '@/stores/email/account-clients';
import { toast } from '@/stores/toast-store';
import { isFilterEmpty } from '@/lib/jmap/search-utils';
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
import { assertRemovable, assertSameTree, destroyFolders, FolderReceivedMail, FolderTreeChanged, folderTree, restoredIds, trashIds } from '@/lib/folder-trash';
import type { EmailStore } from '@/stores/email/types';
import type { Mailbox } from '@/lib/jmap/types';
import type { MailAsk } from '@/components/email/mail-ask';
import type { ComposerCloseOutcome } from '@/components/email/email-composer';

const runDirectly = (proceed: () => void | Promise<void>): Promise<ComposerCloseOutcome> =>
  Promise.resolve(proceed()).then(() => 'closed');

export function isPlainFolder(state: EmailStore) {
  return !state.selectedKeyword && !state.isUnifiedView && !state.searchQuery.trim() && isFilterEmpty(state.searchFilters);
}

function availableName(name: string, trash: Mailbox, folders: Mailbox[]) {
  const taken = new Set(folders.filter(m => m.parentId === trash.id).map(m => m.name));
  let next = name;
  for (let n = 2; taken.has(next); n++) next = `${name} (${n})`;
  return next;
}

function needsPermanentDelete(folder: Mailbox, trash: Mailbox | undefined, folders: readonly Mailbox[]) {
  return !trash || !trash.myRights.mayCreateChild || !folder.myRights.mayRename || trashIds(folders).has(folder.id);
}

/** One question and one Undo for the folder row, Settings, Delete and a drop on Trash. */
export function useDeleteFolder(
  ask: Pick<MailAsk, 'confirm'>,
  beforeLeaveList: (proceed: () => void | Promise<void>) => Promise<ComposerCloseOutcome> = runDirectly,
) {
  const store = useEmailStoreApi();
  const t = useTranslations();
  const locale = useLocale();
  const undo = undoLabels(useTranslations('notifications'));
  const { offline } = useConnectionState();

  return async function remove(folder: Mailbox, at: string, login = useAuthStore.getState().activeAccountId): Promise<boolean> {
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
      }
      if (login && (login !== active || store.getState().accountMailboxes[login])) {
        await store.getState().fetchAccountMailboxes(source, login);
      }
      const state = store.getState();
      const activeClient = useAuthStore.getState().client;
      if (activeClient && !isPlainFolder(state)) void state.refreshCurrentMailbox(activeClient);
      if (state.unifiedScope.length) {
        void buildUnifiedAccountClients(unifiedScopeOptions()).then(accounts => {
          if (currentStoreEpoch() !== epoch) return;
          return state.refreshUnifiedCounts(accounts);
        }).catch(() => toast.error(t('errors.sidebar_error')));
      }
    };
    const open = (id: string) => {
      const state = store.getState();
      state.selectMailbox(id);
      void state.fetchEmails(useAuthStore.getState().client ?? source, id);
    };
    let disabled = false;
    let failure = 'mailbox_context_menu.toast_error_delete';
    try {
      if (!isFullCatalogReady()) await waitForFullCatalog();
      const folders = await client.getMailboxes(accountId);
      const root = folders.find(m => m.id === id);
      const trash = folders.find(m => m.role === 'trash');
      if (!root || root.name !== folder.name) throw new Error('Folder changed');
      const tree = folderTree(root, folders).map(m => ({ ...m }));
      const permanent = needsPermanentDelete(root, trash, folders);
      assertRemovable(tree, permanent);
      const parentId = root.parentId ?? null;
      const originalPath = mailboxSievePath(folders, root.id);
      const name = root.name;
      const sieveId = accountId ?? client.getSieveAccountId();
      failure = 'settings.filters.fetch_error';
      const delivery = accountSupportsSieve(client, sieveId)
        ? await folderDelivery(client, sieveId, folders, tree) : null;
      const list = (items: string[]) => new Intl.ListFormat(locale).format(items);
      const names = (items: string[]) => ({
        ruleCount: items.length, rules: list(items.map(name => t('mailbox_context_menu.quoted', { name }))),
      });
      const count = tree.reduce((n, m) => n + m.totalEmails, 0);
      const contents = list([
        ...(tree.length > 1 ? [t('mailbox_context_menu.folder_count', { count: tree.length })] : []),
        t('mail_list.messages', { count }),
      ]);
      const message = [
        permanent ? t('mailbox_context_menu.delete_tree_forever', { name, contents })
          : delivery?.disabled.length
            ? t('mailbox_context_menu.trash_tree_rules', { name, contents, ...names(delivery.disabled) })
            : t('mailbox_context_menu.trash_tree', { name, contents }),
        permanent && delivery?.disabled.length && t('mailbox_context_menu.disable_rules', names(delivery.disabled)),
        delivery?.unchanged.length && t('mailbox_context_menu.readonly_rules', names(delivery.unchanged)),
        (!delivery || delivery.incomplete) && t('mailbox_context_menu.filters_unavailable'),
      ].filter(Boolean).join(' ');
      if (epoch !== currentStoreEpoch() || !connected()) return false;
      const confirmed = await ask.confirm({
        at, title: t('mailbox_context_menu.delete_folder'), message, messageOnly: true,
        confirmText: t(permanent ? 'mail_p2_folders.empty_folder_delete' : 'mail_p2_folders.empty_folder_move'),
        variant: 'destructive',
      });
      if (!confirmed || epoch !== currentStoreEpoch() || !connected()) return false;
      const beforeDelete = store.getState();
      const viewingNow = beforeDelete.viewingAccountId ?? useAuthStore.getState().activeAccountId;
      const affectsOpenFolder = login === viewingNow && isPlainFolder(beforeDelete)
        && tree.some(m => storeId(m.id) === beforeDelete.selectedMailbox);
      const openMsg = beforeDelete.selectedEmail;
      const affectsOpenEmail = !!openMsg && (openMsg.sourceClientAccountId ?? viewingNow) === login
        && (openMsg.sourceAccountId ?? source.getAccountId()) === (owner ?? source.getAccountId())
        && tree.some(m => openMsg.mailboxIds[m.id]);
      if (affectsOpenFolder || affectsOpenEmail) {
        const outcome = await beforeLeaveList(() => {});
        if (outcome !== 'closed' || epoch !== currentStoreEpoch() || !connected()) return false;
      }
      failure = 'mailbox_context_menu.toast_error_delete';
      if (emailHooks.onBeforeMailboxDelete.size && !await emailHooks.onBeforeMailboxDelete.intercept({ mailboxId: folder.id, name })) return false;

      const current = await client.getMailboxes(accountId);
      const target = current.find(m => m.id === id);
      const bin = current.find(m => m.role === 'trash');
      if (!target || bin?.id !== trash?.id || (target.parentId ?? null) !== parentId
        || originalPath !== mailboxSievePath(current, id)
        || permanent !== needsPermanentDelete(target, bin, current)) throw new FolderTreeChanged();
      const confirmedTree = folderTree(target, current);
      assertSameTree(tree, confirmedTree, permanent);
      assertRemovable(confirmedTree, permanent);
      const nextName = bin && !permanent ? availableName(name, bin, current) : name;
      if (epoch !== currentStoreEpoch() || !connected()) return false;
      failure = 'notifications.filters_save_failed';
      await delivery?.disable();
      disabled = !!delivery?.disabled.length;
      if (permanent || !bin) {
        failure = 'mailbox_context_menu.delete_incomplete';
        await destroyFolders(client, accountId, confirmedTree);
      } else {
        try {
          await client.updateMailbox(id, { parentId: bin.id, ...(nextName !== name && { name: nextName }) }, accountId);
        } catch (error) {
          // A lost response can mean the move succeeded, even without any filters.
          failure = 'mailbox_context_menu.move_unknown';
          const after = await client.getMailboxes(accountId);
          const actual = after.find(m => m.id === id);
          if (!actual) throw error;
          if (actual.parentId !== bin.id || actual.name !== nextName) {
            failure = 'settings.folders.move_error';
            if (disabled && !trashIds(after).has(id)) {
              await delivery?.restore(after);
              disabled = false;
            }
            throw error;
          }
        }
      }
      void emailHooks.onMailboxDelete.emit({ mailboxId: folder.id, name });
      const state = store.getState();
      const selected = state.selectedMailbox;
      const viewing = state.viewingAccountId ?? useAuthStore.getState().activeAccountId;
      const own = login === useAuthStore.getState().activeAccountId ? state.mailboxes : state.accountMailboxes[login ?? ''];
      const inboxId = own?.find(m => m.role === 'inbox' && !m.isShared)?.id;
      const selectedFolder = login === viewing && isPlainFolder(state) ? tree.find(m => storeId(m.id) === selected) : undefined;
      const reading = state.selectedEmail;
      if (selectedFolder && inboxId) open(inboxId);
      else if (reading && (reading.sourceClientAccountId ?? viewing) === login
        && (reading.sourceAccountId ?? source.getAccountId()) === (owner ?? source.getAccountId())
        && tree.some(m => reading.mailboxIds[m.id])) state.selectEmail(null);
      await refresh();
      if (permanent || !bin) {
        toast.success(t('mailbox_context_menu.toast_folder_deleted'));
        return true;
      }

      const restore = async () => {
        let restored = false;
        let returnTo: string | undefined;
        try {
          if (!connected()) throw new Error('Disconnected');
          const all = await client.getMailboxes(accountId);
          const moved = all.find(m => m.id === id);
          if (moved?.parentId !== bin.id || moved.name !== nextName || !all.some(m => m.id === bin.id && m.role === 'trash')
            || (parentId && (!all.some(m => m.id === parentId) || trashIds(all).has(parentId)))) throw new Error('Folder moved');
          // A child could now be in Trash on its own. Its rule must not follow it.
          const returning = { ...moved, parentId: parentId ?? undefined, name };
          restoredIds(tree, moved, all);
          if (mailboxSievePath([...all, returning], id) !== originalPath) throw new Error('Parent changed');
          // Check the server even after a lost reply. A rename may reassign child ids twice.
          try {
            await client.updateMailbox(id, { parentId, ...(nextName !== name && { name }) }, accountId);
          } catch {
            // The read below distinguishes a refused move from a lost reply.
          }
          const after = await client.getMailboxes(accountId);
          const back = after.find(m => m.id === id);
          if (!back || (back.parentId ?? null) !== parentId || back.name !== name || trashIds(after).has(id)) {
            throw new FolderTreeChanged();
          }
          restored = true;
          const changes = restoredIds(tree, back, after);
          if (selectedFolder) returnTo = storeId(changes.get(selectedFolder.id) ?? selectedFolder.id);
          await delivery?.restore(after, changes);
          confirmUndone(undo.done);
        } catch {
          toast.error(restored ? t('mailbox_context_menu.folder_restored') : undo.failed);
        } finally {
          await refresh();
          const now = store.getState();
          if (returnTo && inboxId && (now.viewingAccountId ?? useAuthStore.getState().activeAccountId) === login
            && now.selectedMailbox === inboxId && isPlainFolder(now)) {
            const targetId = returnTo;
            void beforeLeaveList(() => open(targetId));
          }
        }
      };
      const onClick = () => { void restore(); };
      delivery?.remember(onClick);
      toastWithUndo(t('mail_list_extra.moved_to', { mailbox: t('sidebar.mailboxes.trash') }), {
        label: undo.undo, hint: undo.hint, keys: [`mailbox-parent:${login ?? ''}:${folder.id}`],
        onClick,
      }, name);
      return true;
    } catch (error) {
      const newMail = error instanceof FolderReceivedMail;
      const reason = t(error instanceof FolderTreeChanged && !newMail ? 'mailbox_context_menu.tree_changed' : failure);
      const separator = reason.endsWith('。') ? '' : reason.endsWith('.') || locale === 'th' ? ' '
        : /^(ja|zh)/.test(locale) ? '。' : '. ';
      toast.error(disabled ? reason + separator + t('mailbox_context_menu.filters_off') : reason);
      await refresh();
      if (newMail && connected() && epoch === currentStoreEpoch()) return remove(folder, at, login);
      return false;
    }
  };
}
