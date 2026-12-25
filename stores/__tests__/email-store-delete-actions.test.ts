import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '@/lib/jmap/client';
import { emailKeyFor, threadKeyFor } from '@/lib/thread-utils';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { deleteMessages } from '@/lib/delete-messages';
import { useToastStore } from '@/stores/toast-store';
import { createTranslator } from 'use-intl/core';
import { loadCatalog } from '@/i18n/catalog';
import { RequestTimeoutError } from '@/lib/jmap/core/errors';
import { clearAllStores } from '@/lib/account-state-manager';
import { useMessageListTabsStore } from '@/stores/message-list-tabs-store';
import { IncompleteDeleteError } from '@/lib/jmap/delete-error';
import { restoreTarget } from '@/lib/trash-origin';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { makeClientDouble, type ClientDouble } from '@/lib/__tests__/helpers/client-double';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import { invalidateUnifiedMailboxes } from '@/stores/email/account-clients';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { UnifiedAccountClient } from '@/lib/unified-mailbox';

// Delete, empty, spam and Not spam in the email store: where each message goes and what the list and counters show after.

/** Every block starts from fresh stores, hooks and caches, as a test file of its own would. */
function freshStores() {
  vi.useRealTimers();
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  useMessageListTabsStore.setState(useMessageListTabsStore.getInitialState(), true);
  clearAllHooks();
  forgetFolderLists();
  invalidateUnifiedMailboxes();
  localStorage.clear();
}

describe('delete by message folder', () => {
  beforeAll(freshStores);

  // A delete destroys a message only when the message is itself in Trash (or
  // in Junk with "Permanently delete spam" on). The list being Trash decided it
  // before: in Trash, with the search's Folder set to "All folders", a
  // conversation row held the Inbox, Sent and Trash copies, and Delete
  // destroyed them all with no Undo. Through the real store action and the
  // client's real requests.

  type Args = { server?: string; accountId: string; destroy?: string[]; update?: Record<string, { mailboxIds?: Record<string, boolean> }> };
  const SERVER = 'https://folders.example.invalid';

  const folder = (id: string, role: string | undefined): Mailbox => ({
    id, name: id, role, accountId: 'c', isShared: false,
    totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true },
  } as Mailbox);
  const FOLDERS = [folder('inbox', 'inbox'), folder('sent', 'sent'), folder('drafts', 'drafts'), folder('junk', 'junk'), folder('trash', 'trash'), folder('work', undefined)];
  const message = (id: string, where: string): Email => ({
    id, threadId: 't1', mailboxIds: { [where]: true }, keywords: { $seen: true },
    receivedAt: '2026-10-01T00:00:00Z', size: 1, hasAttachment: false,
  } as Email);

  // The group account's folders as its server names them (raw ids).
  const GROUP_RAW: Mailbox[] = [];
  let client: JMAPClient;
  let sets: Args[];
  // The server refuses every destroy.
  let refuseDestroy = false;

  function view(folderId: string, emails: Email[], search?: { query: string; mailboxId: string }) {
    useEmailStore.setState({
      selectedMailbox: folderId, emails, selectedEmailKeys: new Set(emails.map(emailKeyFor)),
      searchQuery: search?.query ?? '', searchMailboxId: search?.mailboxId ?? '', searchFilters: { ...DEFAULT_SEARCH_FILTERS },
    } as never);
  }
  const destroyed = () => sets.flatMap((s) => s.destroy ?? []).sort();
  const trashed = () => sets.flatMap((s) => Object.entries(s.update ?? {}).filter(([, patch]) => patch.mailboxIds?.trash).map(([id]) => id)).sort();

  beforeEach(() => {
    clearAllHooks();
    sets = [];
    refuseDestroy = false;
    client = JMAPClient.withBearer(SERVER, 'synthetic', 'me@example.invalid');
    Object.assign(client, { accountId: 'c', apiUrl: `${SERVER}/jmap` });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { methodCalls: [string, Args, string][] };
      const methodResponses = body.methodCalls.map(([method, args, tag]) => {
        if (method === 'Mailbox/get') return [method, { accountId: args.accountId, list: args.accountId === 'd' ? GROUP_RAW : useEmailStore.getState().mailboxes }, tag];
        if (method === 'Email/set') {
          sets.push({ ...args, server: new URL(url).origin });
          if (refuseDestroy && args.destroy) {
            return [method, { accountId: args.accountId, notDestroyed: Object.fromEntries(args.destroy.map((id) => [id, { type: 'forbidden', description: 'Not allowed' }])) }, tag];
          }
          return [method, {
            accountId: args.accountId, destroyed: args.destroy,
            updated: args.update && Object.fromEntries(Object.keys(args.update).map((id) => [id, null])),
          }, tag];
        }
        return [method, { accountId: args.accountId, list: [] }, tag];
      });
      return new Response(JSON.stringify({ methodResponses }), { status: 200 });
    }));
    useAuthStore.setState({ activeAccountId: 'me', client, getClientForAccount: () => client } as never);
    useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);
    useEmailStore.setState({
      isUnifiedView: false, unifiedRole: null, viewingAccountId: null, selectedKeyword: null, selectedEmail: null,
      mailboxes: FOLDERS, accountMailboxes: {}, threadEmailsCache: new Map(), error: null, isLoading: false,
      refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined), fetchMailboxes: vi.fn().mockResolvedValue(undefined),
    } as never);
  });
  afterEach(() => { clearAllHooks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  describe('a delete decides by where each message is', () => {
    it('in Trash, searching all folders: destroys the Trash copy and moves the others to Trash', async () => {
      view('trash', [message('in-inbox', 'inbox'), message('in-sent', 'sent'), message('in-trash', 'trash')], { query: 'plans', mailboxId: '' });
      await useEmailStore.getState().batchDelete(client);
      expect(destroyed()).toEqual(['in-trash']);
      expect(trashed()).toEqual(['in-inbox', 'in-sent']);
      expect(useEmailStore.getState().emails).toEqual([]);
    });

    it('destroys in Junk with "Permanently delete spam" on, and moves the rest to Trash', async () => {
      useSettingsStore.setState({ permanentlyDeleteJunk: true } as never);
      view('junk', [message('in-junk', 'junk'), message('in-inbox', 'inbox')]);
      await useEmailStore.getState().batchDelete(client);
      expect(destroyed()).toEqual(['in-junk']);
      expect(trashed()).toEqual(['in-inbox']);
    });

    it('moves Junk to Trash with the setting off', async () => {
      view('junk', [message('in-junk', 'junk'), message('in-inbox', 'inbox')]);
      await useEmailStore.getState().batchDelete(client);
      expect(destroyed()).toEqual([]);
      expect(trashed()).toEqual(['in-inbox', 'in-junk']);
    });

    it('destroys a set that is all in Trash', async () => {
      view('trash', [message('a', 'trash'), message('b', 'trash')]);
      await useEmailStore.getState().batchDelete(client);
      expect(destroyed()).toEqual(['a', 'b']);
      expect(trashed()).toEqual([]);
    });

    it('destroys nothing of a set with none in Trash, whatever the view', async () => {
      view('trash', [message('a', 'inbox'), message('b', 'work')]);
      await useEmailStore.getState().batchDelete(client);
      expect(destroyed()).toEqual([]);
      expect(trashed()).toEqual(['a', 'b']);
    });

    it('deletes named messages without the ticked rows, and leaves those ticked', async () => {
      const ticked = message('ticked', 'inbox');
      view('trash', [message('row-a', 'trash'), message('row-b', 'inbox'), ticked]);
      useEmailStore.setState({ selectedEmailKeys: new Set(['ticked']) });
      await useEmailStore.getState().batchDelete(client, new Set(['row-a', 'row-b']));
      expect(destroyed()).toEqual(['row-a']);
      expect(trashed()).toEqual(['row-b']);
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual(['ticked']);
    });

    it('the reader moves a message opened from a search in Trash to Trash, not destroys it', async () => {
      const opened = message('opened', 'inbox');
      view('trash', [opened], { query: 'plans', mailboxId: '' });
      useEmailStore.setState({ selectedEmail: opened, selectedEmailKeys: new Set() });
      // The caller's flag is the view's: the store decides by the message.
      await useEmailStore.getState().deleteEmail(client, 'opened', true, emailKeyFor(opened));
      expect(destroyed()).toEqual([]);
      expect(sets.some((s) => s.update?.opened?.mailboxIds?.trash)).toBe(true);
    });

    it('Shift+Delete destroys what is in the Inbox: one message, or the ticked ones after the question for all of them', async () => {
      view('inbox', [message('one', 'inbox'), message('b', 'inbox'), message('c', 'work')]);
      await useEmailStore.getState().deleteEmail(client, 'one', 'anywhere');
      useEmailStore.setState({ selectedEmailKeys: new Set(['b', 'c']) });
      const confirm = vi.fn().mockResolvedValue(false);
      const ask = () => deleteMessages(useEmailStore.getState, useEmailStore.setState, {
        client, confirm, t: (key) => key, tRemove: (key) => key, disableThreading: true, forGood: true, undo: {} as never,
      });
      await ask();
      expect(destroyed()).toEqual(['one']);
      confirm.mockResolvedValue(true);
      await ask();
      expect(confirm).toHaveBeenLastCalledWith(expect.objectContaining({ confirmText: 'reader_actions.delete_forever' }));
      expect(destroyed()).toEqual(['b', 'c', 'one']);
      expect(trashed()).toEqual([]);
    });

    it('never takes a shared account\'s Trash in the sidebar for the own account\'s', async () => {
      // A group's Trash shown among the own folders, whose server id is the
      // own "work" folder's.
      const groupTrash = { ...folder('d:work', 'trash'), accountId: 'd', isShared: true, originalId: 'work' } as Mailbox;
      useEmailStore.setState({ mailboxes: [...FOLDERS, groupTrash] } as never);
      view('work', [message('at-work', 'work')]);
      await useEmailStore.getState().batchDelete(client);
      expect(destroyed()).toEqual([]);
      expect(trashed()).toEqual(['at-work']);
    });
  });

  describe('a message in Trash or Junk and in another folder too', () => {
    const both = () => ({ ...message('both', 'trash'), mailboxIds: { trash: true, inbox: true } } as Email);
    const takenOut = () => sets.flatMap((s) => Object.entries(s.update ?? {}).filter(([, patch]) => (patch as Record<string, unknown>)['mailboxIds/trash'] === null).map(([id]) => id)).sort();

    it('deleted in Trash: leaves Trash and stays in the Inbox, never destroyed', async () => {
      view('trash', [both(), message('only', 'trash')]);
      await useEmailStore.getState().batchDelete(client);
      expect(destroyed()).toEqual(['only']);
      expect(takenOut()).toEqual(['both']);
      expect(trashed()).toEqual([]);
      expect(useEmailStore.getState().emails).toEqual([]);
    });

    it('deleted in the Inbox: moved to Trash as any other', async () => {
      view('inbox', [both()]);
      await useEmailStore.getState().batchDelete(client);
      expect(destroyed()).toEqual([]);
      expect(takenOut()).toEqual([]);
      expect(trashed()).toEqual(['both']);
    });

    it('the reader takes it out of the Trash on screen only', async () => {
      const opened = both();
      view('trash', [opened]);
      useEmailStore.setState({ selectedEmail: opened, selectedEmailKeys: new Set() });
      await useEmailStore.getState().deleteEmail(client, 'both', true, emailKeyFor(opened));
      expect(destroyed()).toEqual([]);
      expect(takenOut()).toEqual(['both']);
    });

    it('read outside the list (a conversation message, a Pro tab): taken out of Trash, not destroyed', async () => {
      view('trash', []);
      useEmailStore.setState({ selectedEmailKeys: new Set() });
      const outside = both();
      // Its caller browses Trash and asks for the destroy.
      await useEmailStore.getState().deleteEmail(client, 'both', true, undefined, { clientAccountId: 'me', accountId: undefined, email: outside });
      expect(destroyed()).toEqual([]);
      expect(takenOut()).toEqual(['both']);
    });

    it('read outside the list and only in Trash: destroyed', async () => {
      view('trash', []);
      useEmailStore.setState({ selectedEmailKeys: new Set() });
      await useEmailStore.getState().deleteEmail(client, 'gone', true, undefined, { clientAccountId: 'me', accountId: undefined, email: message('gone', 'trash') });
      expect(destroyed()).toEqual(['gone']);
    });

    // "All Trash" selects a folder id that names no folder: the Trash on screen
    // is each message's own. The message lost the Inbox and stayed in Trash.
    const unified = (role: 'trash' | 'junk', emails: Email[]) => {
      useEmailStore.setState({
        isUnifiedView: true, unifiedRole: role, selectedMailbox: `__unified_${role}__`, accountMailboxes: { 'me|c': FOLDERS },
        emails, selectedEmailKeys: new Set(emails.map(emailKeyFor)), searchQuery: '', searchMailboxId: '',
      } as never);
    };
    const stamped = (e: Email) => ({ ...e, sourceClientAccountId: 'me', sourceAccountId: 'c' } as Email);

    it('deleted in the unified Trash: leaves its own Trash and keeps the Inbox', async () => {
      unified('trash', [stamped(both())]);
      await useEmailStore.getState().batchDelete(client);
      expect(destroyed()).toEqual([]);
      expect(trashed()).toEqual([]);
      expect(takenOut()).toEqual(['both']);
    });

    it('deleted alone in the unified Trash: leaves its own Trash and keeps the Inbox', async () => {
      const row = stamped(both());
      unified('trash', [row]);
      useEmailStore.setState({ selectedEmailKeys: new Set() });
      await useEmailStore.getState().deleteEmail(client, 'both', false, emailKeyFor(row));
      expect(destroyed()).toEqual([]);
      expect(trashed()).toEqual([]);
      expect(takenOut()).toEqual(['both']);
    });

    it('deleted in the unified Junk with "Permanently delete spam": leaves its own Junk', async () => {
      useSettingsStore.setState({ permanentlyDeleteJunk: true } as never);
      unified('junk', [stamped({ ...message('spam', 'junk'), mailboxIds: { junk: true, inbox: true } } as Email)]);
      await useEmailStore.getState().batchDelete(client);
      expect(destroyed()).toEqual([]);
      expect(sets.some((s) => (s.update?.spam as Record<string, unknown> | undefined)?.['mailboxIds/junk'] === null)).toBe(true);
    });

    // Read in a tab opened from a search while another folder is browsed: the
    // first of its folders in the account's list used to decide.
    it.each([['Inbox first', ['inbox', 'trash']], ['Trash first', ['trash', 'inbox']]])(
      'read outside the list while a folder it is not in is browsed: moved to Trash (%s)', async (_name, order) => {
        const ordered = [...order.map((id) => FOLDERS.find((f) => f.id === id)!), ...FOLDERS.filter((f) => !order.includes(f.id))];
        useEmailStore.setState({ mailboxes: ordered } as never);
        view('work', []);
        useEmailStore.setState({ selectedEmailKeys: new Set() });
        await useEmailStore.getState().deleteEmail(client, 'both', true, undefined, { clientAccountId: 'me', accountId: undefined, email: both() });
        expect(destroyed()).toEqual([]);
        expect(takenOut()).toEqual([]);
        expect(trashed()).toEqual(['both']);
      },
    );
  });

  // The question is asked by where each message is then; the delete runs
  // after it. A message moved to Trash on another device while the question
  // ("It moves to the trash") was open was destroyed.
  describe('a question open while a message reaches Trash', () => {
    const intoTrash = () => useEmailStore.setState((state) => ({
      emails: state.emails.map((e) => ({ ...e, mailboxIds: { trash: true } })),
    }));

    it('the batch delete moves it as the question said, never destroys it', async () => {
      view('inbox', [message('moved-meanwhile', 'inbox')]);
      await deleteMessages(useEmailStore.getState, useEmailStore.setState, {
        client, disableThreading: true, undo: { undo: 'undo', undone: 'undone' } as never,
        t: ((key: string) => key) as never, tRemove: ((key: string) => key) as never,
        confirm: async () => { intoTrash(); return true; },
      });
      expect(destroyed()).toEqual([]);
    });

    it('the single delete moves it as the question said, never destroys it', async () => {
      const opened = message('moved-meanwhile', 'inbox');
      view('inbox', [opened]);
      intoTrash();
      // Its question said "moves to the trash" (forceDelete false).
      await useEmailStore.getState().deleteEmail(client, 'moved-meanwhile', false, emailKeyFor(opened));
      expect(destroyed()).toEqual([]);
    });

    it('destroys what the question said it would', async () => {
      view('trash', [message('in-trash', 'trash')]);
      await deleteMessages(useEmailStore.getState, useEmailStore.setState, {
        client, disableThreading: true, undo: { undo: 'undo', undone: 'undone' } as never,
        t: ((key: string) => key) as never, tRemove: ((key: string) => key) as never,
        confirm: async () => true,
      });
      expect(destroyed()).toEqual(['in-trash']);
    });
  });

  // Taken out of the Trash on screen, a message stays in its other folder: the
  // question and the toast said "moves to the trash" and "Moved to Trash".
  // The Trash's counters lost nothing until the next folder refresh.
  // Two logins on two servers that reuse ids (Stalwart's short ids): both
  // accounts are "c". With the second login browsed in the sidebar, "All Trash"
  // sent the first login's take-out to the second server.
  describe('two logins whose ids repeat', () => {
    const OTHER = 'https://other.example.invalid';
    let other: JMAPClient;
    beforeEach(() => {
      other = JMAPClient.withBearer(OTHER, 'synthetic', 'you@example.invalid');
      Object.assign(other, { accountId: 'c', apiUrl: `${OTHER}/jmap` });
      useAuthStore.setState({ getClientForAccount: (id: string) => (id === 'other' ? other : client) } as never);
    });
    const both = (id: string, login: string) => ({
      ...message(id, 'trash'), threadId: id, mailboxIds: { trash: true, inbox: true }, sourceClientAccountId: login, sourceAccountId: 'c',
    } as Email);
    const outBy = () => sets.flatMap((s) => Object.entries(s.update ?? {})
      .filter(([, patch]) => (patch as Record<string, unknown>)['mailboxIds/trash'] === null)
      .map(([id]) => `${s.server}:${id}`)).sort();

    it('in All Trash, sends each take-out to the message\'s own login, whatever login is browsed', async () => {
      const rows = [both('x', 'me'), both('y', 'other')];
      useEmailStore.setState({
        viewingAccountId: 'other', isUnifiedView: true, unifiedRole: 'trash', selectedMailbox: '__unified_trash__',
        accountMailboxes: { 'me|c': FOLDERS, 'other|c': FOLDERS, other: FOLDERS },
        emails: rows, selectedEmailKeys: new Set(rows.map(emailKeyFor)), searchQuery: '', searchMailboxId: '',
      } as never);
      await useEmailStore.getState().batchDelete(client);
      expect(outBy()).toEqual([`${SERVER}:x`, `${OTHER}:y`].sort());
      expect(destroyed()).toEqual([]);
    });

    it.each([['batch', false], ['single', true]])('browsing the second login\'s Trash, counts the message out of that login\'s Trash (%s)', async (_name, single) => {
      const counted = (total: number) => FOLDERS.map((f) => (f.id === 'trash' ? { ...f, totalEmails: total, unreadEmails: 0, totalThreads: total, unreadThreads: 0 } : f));
      const row = { ...message('z', 'trash'), threadId: 'z', mailboxIds: { trash: true, inbox: true } } as Email;
      useEmailStore.setState({
        viewingAccountId: 'other', selectedMailbox: 'trash', mailboxes: counted(5), accountMailboxes: { other: counted(5) },
        emails: [row], selectedEmailKeys: new Set([emailKeyFor(row)]), searchQuery: '', searchMailboxId: '',
      } as never);
      if (single) {
        useEmailStore.setState({ selectedEmailKeys: new Set() });
        await useEmailStore.getState().deleteEmail(client, 'z', false, emailKeyFor(row));
      } else {
        await useEmailStore.getState().batchDelete(client);
      }
      expect(outBy()).toEqual([`${OTHER}:z`]);
      const trashOf = (list: Mailbox[]) => list.find((f) => f.id === 'trash')!.totalEmails;
      expect(trashOf(useEmailStore.getState().accountMailboxes.other)).toBe(4);
      expect(trashOf(useEmailStore.getState().mailboxes)).toBe(5);
    });
  });

  describe('the counters after a message leaves the Trash', () => {
    const counted = () => FOLDERS.map((f) => (f.id === 'trash' ? { ...f, totalEmails: 5, unreadEmails: 1, totalThreads: 5, unreadThreads: 1 } : { ...f, totalEmails: 3, unreadEmails: 1, totalThreads: 3, unreadThreads: 1 }));
    const unread = (id: string) => ({ ...message(id, 'trash'), threadId: id, keywords: {}, mailboxIds: { trash: true, inbox: true } } as Email);
    const count = (id: string) => { const f = useEmailStore.getState().mailboxes.find((m) => m.id === id)!; return [f.totalEmails, f.unreadEmails]; };

    it('the batch takes it out of the Trash counts only', async () => {
      view('trash', [unread('a')]);
      useEmailStore.setState({ mailboxes: counted() } as never);
      await useEmailStore.getState().batchDelete(client);
      expect(count('trash')).toEqual([4, 0]);
      expect(count('inbox')).toEqual([3, 1]);
    });

    it('the single delete takes it out of the Trash counts only', async () => {
      const row = unread('a');
      view('trash', [row]);
      useEmailStore.setState({ mailboxes: counted(), selectedEmailKeys: new Set() } as never);
      await useEmailStore.getState().deleteEmail(client, 'a', false, emailKeyFor(row));
      expect(count('trash')).toEqual([4, 0]);
      expect(count('inbox')).toEqual([3, 1]);
    });
  });

  // With the real catalogs: a key the catalog gets wrong (a second
  // notifications.removed_from_folder further down won) draws as its path.
  describe.each(['en', 'de'])('what the question and the toast say about a message leaving the Trash (%s)', (locale) => {
    const both = (id: string) => ({ ...message(id, 'trash'), mailboxIds: { trash: true, inbox: true } } as Email);
    const run = async (emails: Email[], oneConversation = false, disableThreading = true) => {
      useToastStore.setState({ toasts: [] });
      useSettingsStore.setState({ confirmBulkDelete: true, confirmDelete: true } as never);
      view('trash', emails);
      const messages = await loadCatalog(locale);
      // As IntlProvider draws a key it can't format: its path.
      const make = (namespace?: string) => createTranslator({
        locale, messages, namespace: namespace as never, onError: () => {},
        getMessageFallback: ({ namespace: ns, key }) => (ns ? `${ns}.${key}` : key),
      }) as unknown as (key: string, values?: Record<string, unknown>) => string;
      const asked: { title: string; message: string; confirmText?: string }[] = [];
      await deleteMessages(useEmailStore.getState, useEmailStore.setState, {
        client, disableThreading, oneConversation, undo: { undo: 'undo', done: 'done', undone: 'undone', failed: 'failed' } as never, t: make() as never, tRemove: make('remove_questions') as never,
        confirm: async (question) => { asked.push(question as never); return true; },
      });
      return { asked, toasts: useToastStore.getState().toasts, expect: make() };
    };
    const isWords = (text: string | undefined) => !!text && !/\b(notifications|remove_questions|mail_p2_list)\./.test(text);

    it('says it leaves the Trash without calling the dialog "Delete", naming the Trash as the sidebar does (#2174)', async () => {
      const { asked, toasts, expect: t } = await run([both('a'), both('b')]);
      // The server names it "trash"; the sidebar shows the role's own name.
      const trash = t('sidebar.mailboxes.trash');
      expect(trash).not.toBe('trash');
      expect(asked[0].title).toBe(t('remove_questions.leave_title', { count: 2, folder: trash }));
      expect(asked[0].title).not.toBe(t('remove_questions.delete_confirm_title'));
      expect(asked[0].confirmText).toBe(t('remove_questions.remove', { count: 2 }));
      expect(asked[0].message).toBe(t('remove_questions.leave_line', { count: 2, folder: trash }));
      const title = t('notifications.left_folder', { count: 2, folder: trash });
      expect(isWords(title)).toBe(true);
      expect(title).toContain(trash);
      expect(toasts.map((toast) => toast.title)).toContain(title);
      expect(toasts.every((toast) => isWords(toast.title))).toBe(true);
    });

    it('says both cleanly when some move to the Trash and some leave it (#2174)', async () => {
      const { asked, toasts, expect: t } = await run([both('a'), message('c', 'inbox')]);
      const trash = t('sidebar.mailboxes.trash');
      expect(asked[0].message).toBe(t('remove_questions.delete_mixed_trash_leave', { trash: 1, leave: 1, folder: trash }));
      const toastTitle = t('notifications.deleted_mixed_trash_leave', { trash: 1, leave: 1, folder: trash });
      expect(isWords(toastTitle)).toBe(true);
      expect(toasts.map((toast) => toast.title)).toContain(toastTitle);
      expect(toasts.every((toast) => isWords(toast.title) && (toast.message === undefined || isWords(toast.message)))).toBe(true);
    });

    it('says all three parts cleanly for a mixed batch of destroyed, moved, and leaving messages (#2174)', async () => {
      const { asked, toasts, expect: t } = await run([message('gone', 'trash'), both('a'), message('c', 'inbox')]);
      const trash = t('sidebar.mailboxes.trash');
      expect(asked[0].message).toBe(t('remove_questions.delete_mixed_all', { forever: 1, trash: 1, leave: 1, folder: trash }));
      const toastTitle = t('notifications.deleted_mixed_all', { forever: 1, trash: 1, leave: 1, folder: trash });
      expect(isWords(toastTitle)).toBe(true);
      expect(toasts.map((toast) => toast.title)).toContain(toastTitle);
    });

    it('says both parts cleanly when some are destroyed and some leave Trash (#2174)', async () => {
      const { asked, toasts, expect: t } = await run([message('gone', 'trash'), both('a')]);
      const trash = t('sidebar.mailboxes.trash');
      expect(asked[0].message).toBe(t('remove_questions.delete_mixed_forever_leave', { forever: 1, leave: 1, folder: trash }));
      const toastTitle = t('notifications.deleted_mixed_forever_leave', { forever: 1, leave: 1, folder: trash });
      expect(isWords(toastTitle)).toBe(true);
      expect(toasts.map((toast) => toast.title)).toContain(toastTitle);
    });

    // A conversation row whose messages all leave the Trash uses a non-"Delete" title too (#2174).
    it('asks about a conversation whose messages all leave the Trash as that only, without "Delete" title (#2174)', async () => {
      const { asked, expect: t } = await run([{ ...both('a'), threadId: 'tc' } as Email, { ...both('b'), threadId: 'tc' } as Email], true);
      const trash = t('sidebar.mailboxes.trash');
      expect(asked[0].title).toBe(t('remove_questions.leave_title', { count: 1, folder: trash }));
      expect(asked[0].confirmText).toBe(t('remove_questions.remove', { count: 1 }));
      expect(asked[0].message).toBe(t('remove_questions.leave_line', { count: 2, folder: trash }));
      expect(asked[0].message).not.toContain(t('remove_questions.delete_conversation_message', { count: 1 }));
    });

    // Ticked rows in conversation mode: question and toast both count conversations (#2174).
    it('counts conversations in both the question and the toast for ticked conversation rows (#2174)', async () => {
      const { asked, toasts, expect: t } = await run([
        { ...message('a1', 'inbox'), threadId: 't1' } as Email,
        { ...message('a2', 'inbox'), threadId: 't1' } as Email,
        { ...message('b1', 'inbox'), threadId: 't2' } as Email,
      ], false, false);
      expect(asked[0].title).toBe(t('remove_questions.delete_conversations_title', { count: 2 }));
      expect(asked[0].message).toBe(t('remove_questions.delete_conversations_confirm_message', { count: 2 }));
      expect(toasts.map((toast) => toast.title)).toContain(t('mail_p2_list.conversations_to_trash', { count: 2 }));
    });
  });

  // #2174: leaving Trash from a Pro tab (message not listed in state.emails) updates folder counters immediately.
  it('updates folder counters immediately when a message leaves Trash via source (Pro tab) (#2174)', async () => {
    const trash: Mailbox = { ...FOLDERS.find((f) => f.id === 'trash')!, totalEmails: 5, unreadEmails: 2, totalThreads: 5, unreadThreads: 2 };
    const inbox: Mailbox = { ...FOLDERS.find((f) => f.id === 'inbox')!, totalEmails: 10, unreadEmails: 1, totalThreads: 10, unreadThreads: 1 };
    const proMessage = {
      ...message('pro-1', 'trash'),
      mailboxIds: { trash: true, inbox: true },
      keywords: {},
    } as Email;
    useAuthStore.setState({
      client,
      activeAccountId: 'login-1',
      getClientForAccount: (id: string) => (id === 'login-1' ? client : undefined),
    } as never);
    useEmailStore.setState({
      emails: [],
      mailboxes: [inbox, trash],
      accountMailboxes: {},
      viewingAccountId: null,
      selectedMailbox: 'trash',
      selectedEmailKeys: new Set(),
      isUnifiedView: false,
      unifiedRole: null,
      searchQuery: '',
      searchFilters: { ...DEFAULT_SEARCH_FILTERS },
      searchMailboxId: '',
    } as never);

    expect(await useEmailStore.getState().deleteEmail(client, 'pro-1', false, 'pro-1', {
      clientAccountId: 'login-1',
      email: proMessage,
    })).toBe(true);
    expect(sets.some((s) => (s.update?.['pro-1'] as Record<string, unknown> | undefined)?.['mailboxIds/trash'] === null)).toBe(true);
    const updatedTrash = useEmailStore.getState().mailboxes.find((m) => m.id === 'trash')!;
    const updatedInbox = useEmailStore.getState().mailboxes.find((m) => m.id === 'inbox')!;
    expect(updatedTrash.totalEmails).toBe(4);
    expect(updatedTrash.unreadEmails).toBe(1);
    expect(updatedInbox.totalEmails).toBe(10);
    expect(updatedInbox.unreadEmails).toBe(1);
  });

  describe('a delete that destroys some and moves others', () => {
    const mixed = () => [message('in-trash', 'trash'), message('in-inbox', 'inbox')];

    // #2177: a mixed batch asks onBeforeEmailDelete once with every id and
    // permanent=true when any will be destroyed, before mutating anything.
    it('asks onBeforeEmailDelete once with all ids and aborts before destroying on veto (#2177)', async () => {
      const seen: Array<{ emailIds: string[]; permanent: boolean }> = [];
      emailHooks.onBeforeEmailDelete.register('veto', (ev) => {
        seen.push(ev);
        return false;
      });
      view('trash', [
        message('only', 'trash'),
        { ...message('both', 'trash'), mailboxIds: { trash: true, inbox: true } } as Email,
        message('in-inbox', 'inbox'),
      ]);
      expect(await useEmailStore.getState().batchDelete(client)).toBe(false);
      expect(seen).toHaveLength(1);
      expect(seen[0].permanent).toBe(true);
      expect([...seen[0].emailIds].sort()).toEqual(['both', 'in-inbox', 'only']);
      expect(sets).toEqual([]);
      expect(useEmailStore.getState().emails.map((e) => e.id).sort()).toEqual(['both', 'in-inbox', 'only']);
    });

    it('calls onBeforeEmailDelete only once when allowed on a 3-way mixed batch (#2177)', async () => {
      const seen: Array<{ emailIds: string[]; permanent: boolean }> = [];
      emailHooks.onBeforeEmailDelete.register('allow', (ev) => {
        seen.push(ev);
        return true;
      });
      view('trash', [
        message('only', 'trash'),
        { ...message('both', 'trash'), mailboxIds: { trash: true, inbox: true } } as Email,
        message('in-inbox', 'inbox'),
      ]);
      expect(await useEmailStore.getState().batchDelete(client)).toBe(true);
      expect(seen).toHaveLength(1);
      expect(seen[0].permanent).toBe(true);
      expect([...seen[0].emailIds].sort()).toEqual(['both', 'in-inbox', 'only']);
      expect(destroyed()).toEqual(['only']);
      expect(trashed()).toEqual(['in-inbox']);
    });

    it('moves nothing when a plugin stops the destroy', async () => {
      emailHooks.onBeforeEmailDelete.register('veto', ({ permanent }) => !permanent);
      view('trash', mixed());
      expect(await useEmailStore.getState().batchDelete(client)).toBe(false);
      expect(sets).toEqual([]);
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['in-trash', 'in-inbox']);
    });

    it('moves nothing when the server refuses the destroy, and says why', async () => {
      refuseDestroy = true;
      view('trash', mixed());
      expect(await useEmailStore.getState().batchDelete(client)).toBe(false);
      expect(trashed()).toEqual([]);
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['in-trash', 'in-inbox']);
      expect(useEmailStore.getState().error).toBeTruthy();
    });
  });

  describe('for any mix of folders', () => {
    // A small seeded generator, so a failure names the same mix every run.
    function random(seed: number) {
      let state = seed;
      return () => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return state / 2147483648;
      };
    }
    const pick = <T,>(next: () => number, list: readonly T[]) => list[Math.floor(next() * list.length)];

    // A second account (a group's), reached through the same login, whose
    // folders' server ids repeat the own account's: its Inbox's raw id is
    // "trash". A message of it judged against the own account's Trash is never
    // destroyed.
    const groupFolder = (raw: string, role: string | undefined): Mailbox => ({
      ...folder(`d:${raw}`, role), accountId: 'd', isShared: true, originalId: raw,
    } as Mailbox);
    const GROUP = [groupFolder('trash', 'inbox'), groupFolder('inbox', 'sent'), groupFolder('djunk', 'junk'), groupFolder('dtrash', 'trash')];
    GROUP_RAW.splice(0, GROUP_RAW.length, ...GROUP.map((f) => ({ ...f, id: f.originalId!, originalId: undefined }) as Mailbox));
    const OWN_WHERE = ['inbox', 'sent', 'drafts', 'junk', 'trash', 'work'];
    const GROUP_WHERE = ['trash', 'inbox', 'djunk', 'dtrash'];
    // Without a Trash role: a folder only named like one.
    const NO_TRASH_ROLE = FOLDERS.map((f) => (f.role === 'trash' ? { ...f, name: 'Deleted Items', role: undefined } : f));

    /** What the rule says, worked out apart from the app's code. */
    function destroys(email: Email, ownFolders: Mailbox[], settings: { deleteAction: string; permanentlyDeleteJunk: boolean }): boolean {
      if (settings.deleteAction === 'permanent') return true;
      const own = email.sourceAccountId === 'd' ? GROUP : ownFolders;
      const raw = (f: Mailbox) => f.originalId ?? f.id;
      const destroying = new Set(own.filter((f) => f.role === 'trash' || (settings.permanentlyDeleteJunk && f.role === 'junk')).map(raw));
      const ids = Object.keys(email.mailboxIds);
      return ids.length > 0 && ids.every((id) => destroying.has(id));
    }

    it.each([
      ['own Trash by role', 3, FOLDERS],
      ['no Trash role', 5, NO_TRASH_ROLE],
    ] as const)('destroys exactly the messages whose every folder is their own account\'s Trash or Junk, and takes out or moves the rest (%s)', async (_name, seed, ownFolders) => {
      const next = random(seed);
      for (let round = 0; round < 80; round++) {
        sets = [];
        const settings = { deleteAction: pick(next, ['trash', 'trash-and-read', 'permanent']), permanentlyDeleteJunk: next() < 0.5 };
        useSettingsStore.setState(settings as never);
        const size = 1 + Math.floor(next() * 6);
        // The list: one of the own folders, or every account's Trash or Junk.
        const selected = pick(next, [...ownFolders.map((f) => f.id), '__unified_trash__', '__unified_junk__']);
        const unifiedView = selected === '__unified_trash__' ? 'trash' : selected === '__unified_junk__' ? 'junk' : null;
        useEmailStore.setState({ mailboxes: ownFolders, accountMailboxes: { 'me|d': GROUP, 'me|c': ownFolders } } as never);
        const emails = Array.from({ length: size }, (_, i) => {
          const group = next() < 0.4;
          const where = group ? GROUP_WHERE : OWN_WHERE;
          const count = 1 + Math.floor(next() * 3);
          const mailboxIds = Object.fromEntries(Array.from({ length: count }, () => [pick(next, where), true]));
          // Each its own conversation: the decision is per message, never the
          // conversation rule's (which keeps drafts out of a whole ticked row).
          return {
            ...message(`m${round}-${i}`, 'inbox'), threadId: `t${round}-${i}`, mailboxIds,
            ...(group ? { sourceClientAccountId: 'me', sourceAccountId: 'd' } : unifiedView ? { sourceClientAccountId: 'me', sourceAccountId: 'c' } : {}),
          } as Email;
        });
        if (unifiedView) {
          useEmailStore.setState({
            isUnifiedView: true, unifiedRole: unifiedView, selectedMailbox: selected,
            emails, selectedEmailKeys: new Set(emails.map(emailKeyFor)), searchQuery: '', searchMailboxId: '',
          } as never);
        } else {
          useEmailStore.setState({ isUnifiedView: false, unifiedRole: null } as never);
          view(selected, emails);
        }
        await useEmailStore.getState().batchDelete(client);
        // What happens to each: destroyed, taken out of the Trash or Junk on
        // screen (its own, in a unified view), or moved to its account's Trash.
        const raw = (f: Mailbox) => f.originalId ?? f.id;
        const expected = emails.map((e) => {
          const acc = e.sourceAccountId === 'd' ? 'd' : 'c';
          if (destroys(e, ownFolders, settings)) return `${acc}:${e.id}:destroyed`;
          const own = acc === 'd' ? GROUP : ownFolders;
          const ids = Object.keys(e.mailboxIds);
          const shown = unifiedView
            ? own.find((f) => f.role === unifiedView && e.mailboxIds[raw(f)])
            : acc === 'c' ? own.find((f) => f.id === selected && e.mailboxIds[raw(f)]) : undefined;
          if (settings.deleteAction !== 'permanent' && shown && ids.length > 1 && (shown.role === 'trash' || (shown.role === 'junk' && settings.permanentlyDeleteJunk))) return `${acc}:${e.id}:out:${raw(shown)}`;
          return `${acc}:${e.id}:trash`;
        }).sort();
        const got = sets.flatMap((s) => [
          ...(s.destroy ?? []).map((id) => `${s.accountId}:${id}:destroyed`),
          ...Object.entries(s.update ?? {}).flatMap(([id, patch]) => {
            const p = patch as Record<string, unknown>;
            const out = Object.keys(p).filter((k) => k.startsWith('mailboxIds/') && p[k] === null).map((k) => `${s.accountId}:${id}:out:${k.slice('mailboxIds/'.length)}`);
            const to = p.mailboxIds as Record<string, boolean> | undefined;
            return [...out, ...(to && (to.trash || to.dtrash) ? [`${s.accountId}:${id}:trash`] : [])];
          }),
        ]).sort();
        expect(got, `round ${round} ${selected} (${JSON.stringify(settings)}): ${JSON.stringify(emails.map((e) => [e.sourceAccountId ?? 'c', Object.keys(e.mailboxIds)]))}`).toEqual(expected);
      }
    });
  });
});

describe('delete from viewer', () => {
  beforeAll(freshStores);

  // #1958: with the Unread filter on, opening a message marks it read and the
  // list drops it while the reader still shows it. Delete in the reader then
  // did nothing: the store only looked for the message among the list rows.

  function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
    return {
      id: 'inbox',
      name: 'Inbox',
      sortOrder: 0,
      totalEmails: 2,
      unreadEmails: 1,
      totalThreads: 2,
      unreadThreads: 1,
      myRights: {
        mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true,
        maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
      },
      isSubscribed: true,
      isShared: false,
      ...overrides,
    } as Mailbox;
  }

  const makeEmail = (id: string, keywords: Record<string, boolean> = { $seen: true }): Email =>
    ({ id, threadId: `t-${id}`, subject: id, receivedAt: new Date().toISOString(), keywords, mailboxIds: { inbox: true } }) as unknown as Email;

  describe('Delete in the reader after the list dropped the message (#1958)', () => {
    let client: IJMAPClient & { moveToTrash: ReturnType<typeof vi.fn>; deleteEmail: ReturnType<typeof vi.fn> };

    beforeEach(() => {
      client = {
        moveToTrash: vi.fn().mockResolvedValue(undefined),
        deleteEmail: vi.fn().mockResolvedValue(undefined),
      } as never;
      useAuthStore.setState({
        activeAccountId: 'account-a',
        getClientForAccount: (id: string) => (id === 'account-a' ? client : undefined) as never,
      } as never);
      useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);
      useEmailStore.setState({
        isUnifiedView: false,
        unifiedRole: null,
        crossView: null,
        viewingAccountId: null,
        selectedMailbox: 'inbox',
        mailboxes: [
          makeMailbox({ id: 'inbox', role: 'inbox' }),
          makeMailbox({ id: 'trash', name: 'Trash', role: 'trash', totalEmails: 0, totalThreads: 0, unreadEmails: 0, unreadThreads: 0 }),
        ],
        accountMailboxes: {},
        // e1 is open and read, so the Unread filter no longer lists it.
        emails: [makeEmail('e2', {})],
        selectedEmail: makeEmail('e1'),
      } as never);
    });

    it('moves the open message to Trash and closes it', async () => {
      await expect(useEmailStore.getState().deleteEmail(client, 'e1')).resolves.toBe(true);

      expect(client.moveToTrash).toHaveBeenCalledWith('e1', 'trash', undefined, false);
      const state = useEmailStore.getState();
      expect(state.selectedEmail).toBeNull();
      expect(state.emails.map((e) => e.id)).toEqual(['e2']);
      expect(state.mailboxes.find((m) => m.id === 'trash')?.totalEmails).toBe(1);
    });

    it('destroys the open message when deleting permanently', async () => {
      // A listed message is destroyed by where it is or by this setting, not by a caller's flag.
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      await expect(useEmailStore.getState().deleteEmail(client, 'e1', true)).resolves.toBe(true);

      expect(client.deleteEmail).toHaveBeenCalledWith('e1', undefined);
      expect(useEmailStore.getState().selectedEmail).toBeNull();
    });

    it('still sends nothing for a message that is neither listed nor open', async () => {
      await expect(useEmailStore.getState().deleteEmail(client, 'missing')).resolves.toBe(false);
      expect(client.moveToTrash).not.toHaveBeenCalled();
      expect(client.deleteEmail).not.toHaveBeenCalled();
    });
  });
});

describe('permanent delete', () => {
  beforeAll(freshStores);

  const initial = useEmailStore.getState();
  const initialTabs = useMessageListTabsStore.getState();
  const row = (id: string, login = 'a', owner = 'c'): Email => ({ id, threadId: 't', sourceClientAccountId: login,
    sourceAccountId: owner, size: 100, hasAttachment: false, keywords: {}, mailboxIds: { inbox: true }, receivedAt: '2026-10-01T00:00:00Z' } as Email);
  const folder = (id = 'inbox', accountId = 'c'): Mailbox => ({ id, accountId, name: id, role: 'inbox',
    totalEmails: 10, unreadEmails: 10, totalThreads: 10, unreadThreads: 10 } as Mailbox);
  function makeClient(login: string, size = 500) {
    const client = JMAPClient.withBearer(`https://${login}.example.invalid`, `synthetic-${login}`, `${login}@example.invalid`);
    Object.assign(client, { accountId: 'c', apiUrl: `https://${login}.example.invalid/jmap`,
      capabilities: { 'urn:ietf:params:jmap:core': { maxObjectsInSet: size } } });
    return client;
  }
  function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve };
  }
  type Request = { login: string; accountId: string; destroy: string[] };
  let a: JMAPClient, b: JMAPClient, requests: Request[];
  let reply: (r: Request, index: number) => object | Promise<object>;
  let after = vi.fn<(...args: unknown[]) => void>();
  let refresh = vi.fn(async () => {});
  function select(rows: Email[], selected = rows) {
    useEmailStore.setState({ emails: rows, selectedEmailKeys: new Set(selected.map(emailKeyFor)), selectedEmail: selected.at(-1) ?? null });
  }
  const state = () => useEmailStore.getState();
  const no = { type: 'forbidden', description: 'Synthetic refusal' };
  beforeEach(() => {
    useMessageListTabsStore.setState(initialTabs, true);
    clearAllHooks(); a = makeClient('a', 2); b = makeClient('b'); requests = [];
    reply = r => ({ destroyed: r.destroy });
    after = vi.fn(); refresh = vi.fn(async () => {});
    emailHooks.onAfterEmailDelete.register('test', after);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const login = ['a', 'b'].find(id => url === `https://${id}.example.invalid/jmap`);
      if (!login) throw new Error(`Blocked unexpected URL: ${url}`);
      expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer synthetic-${login}`);
      const [[method, args]] = JSON.parse(String(init.body)).methodCalls;
      if (method === 'Mailbox/get') return new Response(JSON.stringify({ methodResponses: [[method, { list: [] }, '0']] }));
      expect(method).toBe('Email/set');
      const r = { login, ...args }; const index = requests.length; requests.push(r);
      const result = await reply(r, index);
      return new Response(JSON.stringify({ methodResponses: [['Email/set', result, '0']] }));
    }));
    useAuthStore.setState({ activeAccountId: 'a', client: a, getClientForAccount: (id: string) => id === 'a' ? a : id === 'b' ? b : undefined } as never);
    useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false });
    useEmailStore.setState(initial, true);
    useEmailStore.setState({ isUnifiedView: true, unifiedRole: 'inbox', selectedMailbox: '__unified_inbox__',
      mailboxes: [folder()], accountMailboxes: { b: [folder()] }, totalEmails: 10,
      refreshCurrentMailbox: refresh });
  });
  afterEach(() => { clearAllHooks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  describe('selected permanent-delete reconciliation', () => {
    it('keeps refused rows selected, reconciles confirmed IDs, and retries only the remainder', async () => {
      const ok = row('ok'), refused = row('no'); select([ok, refused]);
      reply = () => ({ destroyed: ['ok'], notDestroyed: { no } });
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      expect(await state().batchDelete(a)).toBe(false);
      expect(state().emails).toEqual([refused]); expect([...state().selectedEmailKeys]).toEqual([emailKeyFor(refused)]);
      expect(state().selectedEmail).toBe(refused); expect(state().error).toContain('Synthetic refusal');
      expect(state().totalEmails).toBe(9); expect(state().mailboxes[0].totalEmails).toBe(9);
      expect(after).toHaveBeenCalledWith({ emailIds: ['ok'], permanent: true });
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      reply = r => ({ destroyed: r.destroy }); await state().batchDelete(a);
      expect(requests.map(r => r.destroy)).toEqual([['ok', 'no'], ['no']]);
      expect(state().selectedEmailKeys.size).toBe(0); expect(state().selectedEmail).toBeNull();
    });

    it.each([{}, { destroyed: [] }])('retains everything when nothing is confirmed: %j', async result => {
      const selected = row('missing'); select([selected]); reply = () => result;
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      expect(await state().batchDelete(a)).toBe(false);
      expect(state().emails).toEqual([selected]); expect(state().selectedEmail).toBe(selected);
      expect(state().selectedEmailKeys.has(emailKeyFor(selected))).toBe(true);
      expect(after).not.toHaveBeenCalled(); expect(state().mailboxes[0].totalEmails).toBe(10);
    });

    it.each(['refusal', 'transport'])('keeps confirmed earlier chunks after %s', async kind => {
      const rows = ['p', 'q', 'r', 's', 'unsent'].map(id => row(id)); select(rows);
      reply = (r, i) => {
        if (!i) return { destroyed: r.destroy };
        if (kind === 'transport') throw new RequestTimeoutError(30_000);
        return { destroyed: ['s'], notDestroyed: { r: no } };
      };
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      expect(await state().batchDelete(a)).toBe(false);
      expect(state().emails.map(e => e.id)).toEqual(kind === 'transport' ? ['r', 's', 'unsent'] : ['r', 'unsent']);
      expect(requests).toHaveLength(2);
    });

    it('awaits a slower sibling, and keeps colliding failed IDs and unselected namesakes', async () => {
      const slow = deferred<object>(), started = deferred<void>();
      const ok = row('same', 'a'), refused = row('same', 'b'), namesake = row('other', 'a');
      select([ok, refused, namesake], [ok, refused]);
      reply = r => r.login === 'a' ? (started.resolve(), slow.promise) : { notDestroyed: { same: no } };
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      const pending = state().batchDelete(a); let settled = false; void pending.then(() => { settled = true; });
      await started.promise; await Promise.resolve(); expect(settled).toBe(false);
      slow.resolve({ destroyed: ['same'] }); expect(await pending).toBe(false);
      expect(state().emails).toEqual([refused, namesake]); expect([...state().selectedEmailKeys]).toEqual([emailKeyFor(refused)]);
      expect(requests).toEqual([{ login: 'a', accountId: 'c', destroy: ['same'] }, { login: 'b', accountId: 'c', destroy: ['same'] }]);
    });

    it('never sends an unselected same owner/email ID through another authenticated client', async () => {
      const namesake = row('same', 'a'), selected = row('same', 'b'); select([namesake, selected], [selected]);
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      expect(await state().batchDelete(a)).toBe(true); expect(state().emails).toEqual([namesake]);
      expect(requests).toEqual([{ login: 'b', accountId: 'c', destroy: ['same'] }]);
    });

    it('retains unavailable groups and never falls back to the active client', async () => {
      const unavailable = row('same', 'b'); select([unavailable]);
      useAuthStore.setState({ getClientForAccount: () => undefined } as never);
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      expect(await state().batchDelete(a)).toBe(false); expect(requests).toEqual([]);
      expect(state().emails).toEqual([unavailable]); expect(state().error).toMatch(/connected/i);
      expect(state().selectedEmailKeys.has(emailKeyFor(unavailable))).toBe(true);
    });

    it('does not fall back when a directly viewed login is unavailable', async () => {
      const selected = { ...row('x'), sourceAccountId: undefined, sourceClientAccountId: undefined };
      select([selected]); useEmailStore.setState({ viewingAccountId: 'gone', isUnifiedView: false });
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      expect(await state().batchDelete(a)).toBe(false); expect(requests).toEqual([]);
      expect(state().emails).toEqual([selected]);
    });

    it('prunes confirmed thread children, updates counts, and preserves an unrelated viewer', async () => {
      const parent = row('parent'), child = row('child'), key = threadKeyFor(parent); select([parent], [child]);
      useEmailStore.setState({ selectedEmail: parent, threadEmailsCache: new Map([[key, [parent, child]]]),
        expandedThreadIds: new Set([key]), threadEmailCounts: new Map([[key, 2]]) });
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      expect(await state().batchDelete(a)).toBe(true);
      expect(state().threadEmailsCache.get(key)).toEqual([parent]); expect(state().threadEmailCounts.get(key)).toBe(1);
      expect(state().selectedEmail).toBe(parent); expect(state().expandedThreadIds.has(key)).toBe(true);
      expect(state().totalEmails).toBe(10); // A child outside this query is not a removed query row.
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      await state().batchDelete(a); expect(requests).toHaveLength(1);
    });

    it('matches a stamped viewer to an unstamped row without clearing another owner namesake', async () => {
      const selected = { ...row('same'), sourceAccountId: undefined, sourceClientAccountId: undefined };
      select([selected]); useEmailStore.setState({ isUnifiedView: false, selectedMailbox: 'inbox', selectedEmail: row('same', 'b') });
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      await state().batchDelete(a); expect(state().selectedEmail).toEqual(row('same', 'b'));
      select([selected]); useEmailStore.setState({ selectedEmail: row('same', 'a') });
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      await state().batchDelete(a); expect(state().selectedEmail).toBeNull();
    });

    it('does not overwrite a new view when its request completes', async () => {
      select([row('old'), row('old-other')], [row('old')]); const gate = deferred<object>(), started = deferred<void>();
      reply = () => { started.resolve(); return gate.promise; };
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      const pending = state().batchDelete(a); await started.promise;
      state().selectMailbox('new-folder'); const fresh = row('fresh', 'b'); select([fresh]);
      gate.resolve({ destroyed: ['old'] }); await pending;
      expect(state().selectedMailbox).toBe('new-folder'); expect(state().emails).toEqual([fresh]);
      expect(state().selectedEmail).toBe(fresh); expect([...state().selectedEmailKeys]).toEqual([emailKeyFor(fresh)]);
      expect(refresh).not.toHaveBeenCalled();
    });

    it('rebases on same-view arrivals and preserves selections/viewers changed while pending', async () => {
      const old = row('old'), other = row('other'), arrived = row('arrived'); select([old, other], [old]);
      const gate = deferred<object>(), started = deferred<void>(); reply = () => { started.resolve(); return gate.promise; };
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      const pending = state().batchDelete(a); await started.promise;
      select([old, other, arrived], [other]); gate.resolve({ destroyed: ['old'] }); await pending;
      expect(state().emails).toEqual([other, arrived]); expect(state().selectedEmail).toBe(other);
      expect([...state().selectedEmailKeys]).toEqual([emailKeyFor(other)]);
    });

    it('uses the approved selection and captured routing after asynchronous approval', async () => {
      const old = row('approved'), other = row('other', 'b'); select([old, other], [old]);
      const gate = deferred<boolean>(), started = deferred<void>();
      const before = vi.fn(() => { started.resolve(); return gate.promise; }); emailHooks.onBeforeEmailDelete.register('delay', before);
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      const pending = state().batchDelete(a); await started.promise;
      select([old, other], [other]); gate.resolve(true); await pending;
      expect(before).toHaveBeenCalledWith({ emailIds: ['approved'], permanent: true });
      expect(requests).toEqual([{ login: 'a', accountId: 'c', destroy: ['approved'] }]);
      expect(state().emails).toEqual([other]); expect(state().selectedEmail).toBe(other);
    });

    it('never restores failed selections deliberately cleared while pending', async () => {
      select([row('ok'), row('no')]); const gate = deferred<object>(), started = deferred<void>();
      reply = () => { started.resolve(); return gate.promise; };
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      const pending = state().batchDelete(a); await started.promise; state().clearSelection();
      gate.resolve({ destroyed: ['ok'], notDestroyed: { no } }); await pending;
      expect(state().selectedEmailKeys.size).toBe(0); expect(state().emails.map(e => e.id)).toEqual(['no']);
    });

    it('preserves the incomplete-operation error through owner refresh', async () => {
      select([row('ok'), row('no')]); reply = () => ({ destroyed: ['ok'], notDestroyed: { no } });
      const folders = vi.spyOn(a, 'getMailboxes').mockImplementation(async () => { useEmailStore.setState({ error: null }); return [folder()]; });
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      expect(await state().batchDelete(a)).toBe(false);
      expect(folders).toHaveBeenCalledWith('c'); expect(state().error).toContain('Synthetic refusal');
    });

    it('preserves full-success and plugin-veto behavior', async () => {
      const selected = row('ok'); select([selected]); const veto = emailHooks.onBeforeEmailDelete.register('veto', () => false);
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      expect(await state().batchDelete(a)).toBe(false); expect(requests).toEqual([]);
      expect(state().emails).toEqual([selected]); expect(after).not.toHaveBeenCalled();
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      veto.dispose(); expect(await state().batchDelete(a)).toBe(true);
      expect(state().emails).toEqual([]); expect(state().error).toBeNull();
    });
  });

  describe('permanent-delete source snapshots and refreshes', () => {
    it('keeps a shared owner and viewing client pinned across navigation during plugin approval', async () => {
      const selected = { ...row('same'), sourceClientAccountId: undefined, sourceAccountId: undefined };
      select([selected]);
      useEmailStore.setState({ isUnifiedView: false, viewingAccountId: 'b', selectedMailbox: 'd:inbox',
        accountMailboxes: { b: [{ ...folder('d:inbox', 'd'), originalId: 'inbox', isShared: true }] } });
      const gate = deferred<boolean>(), started = deferred<void>();
      emailHooks.onBeforeEmailDelete.register('delay', () => { started.resolve(); return gate.promise; });
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      const pending = state().batchDelete(a); await started.promise;
      state().selectAccountMailbox('a', 'inbox'); const fresh = row('same', 'a'); select([fresh]);
      gate.resolve(true); expect(await pending).toBe(true);
      expect(requests).toEqual([{ login: 'b', accountId: 'd', destroy: ['same'] }]);
      expect(state().emails).toEqual([fresh]); expect(state().selectedEmail).toBe(fresh);
      expect([...state().selectedEmailKeys]).toEqual([emailKeyFor(fresh)]);
    });

    it('does not reuse a client disconnected during plugin approval', async () => {
      const selected = row('same', 'b'); select([selected]); const gate = deferred<boolean>(), started = deferred<void>();
      emailHooks.onBeforeEmailDelete.register('delay', () => { started.resolve(); return gate.promise; });
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      const pending = state().batchDelete(a); await started.promise;
      useAuthStore.setState({ getClientForAccount: () => undefined } as never); gate.resolve(true);
      expect(await pending).toBe(false); expect(requests).toEqual([]); expect(state().emails).toEqual([selected]);
    });

    it('refreshes only the confirmed delegated owner and keeps other authenticated caches intact', async () => {
      const selected = { ...row('ok', 'a', 'd'), mailboxIds: { 'd:inbox': true } }; select([selected]);
      const unrelated = [folder('unrelated', 'd')];
      useEmailStore.setState({ mailboxes: [folder(), { ...folder('d:inbox', 'd'), originalId: 'inbox', isShared: true }],
        accountMailboxes: { 'b|d': unrelated } });
      const fetchFolders = vi.spyOn(a, 'getMailboxes').mockResolvedValue([{ ...folder('inbox', 'd'), isShared: true, parentId: 'root' }]);
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      expect(await state().batchDelete(a)).toBe(true);
      expect(fetchFolders).toHaveBeenCalledWith('d');
      expect(state().mailboxes.map(f => f.id)).toEqual(['inbox', 'd:inbox']);
      expect(state().accountMailboxes['a|d'][0]).toMatchObject({ id: 'd:inbox', originalId: 'inbox', parentId: 'd:root' });
      expect(state().accountMailboxes['b|d']).toBe(unrelated);
    });

    it('refills a fully successful page without resurrecting confirmed IDs from a stale refresh', async () => {
      const selected = row('ok'), other = row('other'); select([selected]); useEmailStore.setState({ hasMoreEmails: true });
      refresh.mockImplementation(async () => { useEmailStore.setState({ emails: [selected, other], totalEmails: 2 }); });
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      expect(await state().batchDelete(a)).toBe(true); expect(refresh).toHaveBeenCalledTimes(1);
      expect(state().emails).toEqual([other]); expect(state().totalEmails).toBe(1);
    });
  });


  describe('new search and category navigation during deletion', () => {
    it.each(['search', 'filter', 'category'])('does not refill or end loading for a new %s view', async kind => {
      select([row('old')]); const gate = deferred<object>(), started = deferred<void>();
      reply = () => { started.resolve(); return gate.promise; };
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      const pending = state().batchDelete(a); await started.promise;
      if (kind === 'search') state().setSearchQuery('other');
      if (kind === 'filter') state().setSearchFilters({ from: 'other@example.invalid' });
      if (kind === 'category') useMessageListTabsStore.setState({ activeTabId: 'other' });
      const fresh = row('fresh'); select([fresh]); useEmailStore.setState({ hasMoreEmails: true, isLoading: true });
      gate.resolve({ destroyed: ['old'] }); await pending;
      expect(refresh).not.toHaveBeenCalled(); expect(state().isLoading).toBe(true);
      expect(state().emails).toEqual([fresh]); expect(state().selectedEmail).toBe(fresh);
      expect([...state().selectedEmailKeys]).toEqual([emailKeyFor(fresh)]);
    });
  });


  describe('late permanent-delete failures', () => {
    function visibleState() {
      const s = state();
      return { emails: s.emails, selectedEmailKeys: s.selectedEmailKeys, selectedEmail: s.selectedEmail,
        selectedMailbox: s.selectedMailbox, isLoading: s.isLoading, error: s.error };
    }
    function leaveOperation(kind: string) {
      if (kind === 'reset') clearAllStores();
      else {
        state().selectMailbox('new-folder');
        const fresh = row('fresh', 'b'); select([fresh]);
        useEmailStore.setState({ isLoading: true, error: 'New view failed to load more mail' });
      }
      return visibleState();
    }

    it.each(['navigation', 'reset'])('keeps %s state unchanged after the old delete rejects', async kind => {
      select([row('old')]); const gate = deferred<object>(), started = deferred<void>();
      reply = async () => { started.resolve(); await gate.promise; throw new Error('Old delete failed'); };
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      const pending = state().batchDelete(a); await started.promise;
      const expected = leaveOperation(kind);
      gate.resolve({}); expect(await pending).toBe(false);
      expect(visibleState()).toEqual(expected);
      expect(state().emails).toBe(expected.emails); expect(state().selectedEmailKeys).toBe(expected.selectedEmailKeys);
      expect(state().selectedEmail).toBe(expected.selectedEmail); expect(after).not.toHaveBeenCalled();
    });

    it.each(['navigation', 'reset'])('keeps %s state unchanged after an old owner refresh rejects', async kind => {
      select([row('confirmed')]); const gate = deferred<void>(), started = deferred<void>();
      const folders = vi.spyOn(a, 'getMailboxes').mockImplementation(async () => {
        started.resolve(); await gate.promise; throw new Error('Old owner refresh failed');
      });
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      const pending = state().batchDelete(a); await started.promise;
      // Server progress is already reconciled before the owner refresh finishes.
      expect(state().emails).toEqual([]); expect(state().totalEmails).toBe(9);
      expect(after).toHaveBeenCalledWith({ emailIds: ['confirmed'], permanent: true });
      const expected = leaveOperation(kind);
      gate.resolve(); expect(await pending).toBe(false);
      expect(folders).toHaveBeenCalledWith('c'); expect(visibleState()).toEqual(expected);
      expect(state().emails).toBe(expected.emails); expect(state().selectedEmailKeys).toBe(expected.selectedEmailKeys);
      expect(state().selectedEmail).toBe(expected.selectedEmail);
    });
  });
});

describe('bulk delete routing', () => {
  beforeAll(freshStores);

  type Login = 'a' | 'b';
  type Args = { accountId: string; destroy?: string[]; update?: Record<string, unknown> };
  type Request = { login: Login; authorization: string | null; method: string; args: Args };
  const server = (login: Login) => `https://${login}.example.invalid`;
  const email = (login: Login, id: string, owner = 'c'): Email => ({
    id, threadId: 'thread', sourceClientAccountId: login, sourceAccountId: owner,
    receivedAt: '2026-10-01T00:00:00Z', mailboxIds: { inbox: true }, keywords: {}, size: 100, hasAttachment: false,
  } as Email);
  const mailbox = (id: string, owner = 'c', shared = false): Mailbox => ({
    id, accountId: owner, name: 'Trash', role: 'trash', isShared: shared,
    totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true },
  } as Mailbox);
  const unstamped = (id: string): Email => ({
    ...email('a', id), sourceClientAccountId: undefined, sourceAccountId: undefined,
  });

  // Exercise the real JMAP serialization and authentication. No connection/session
  // request or keepalive is needed, and fetch is intercepted for every request.
  function client(login: Login): JMAPClient {
    const result = JMAPClient.withBearer(server(login), `synthetic-${login}`, `${login}@example.invalid`);
    Object.assign(result, { accountId: 'c', apiUrl: `${server(login)}/jmap` });
    return result;
  }

  describe('bulk Delete/Trash authenticated-client routing', () => {
    let a: JMAPClient;
    let b: JMAPClient;
    let requests: Request[];
    let folders: Record<Login, Record<string, Mailbox[]>>;

    // Each login's folders as the unified views cache them, under login and
    // owner (sourceMailboxesKey); the list under the bare owner id stays the
    // colliding one set up below.
    function select(list: Email[], selected = list) {
      const cached = Object.fromEntries((['a', 'b'] as const).flatMap(login =>
        Object.entries(folders[login]).map(([owner, list]) => [`${login}|${owner}`, list])));
      useEmailStore.setState(state => ({
        emails: list, selectedEmailKeys: new Set(selected.map(emailKeyFor)),
        accountMailboxes: { ...state.accountMailboxes, ...cached },
      }));
    }
    function writes() {
      return requests.filter(r => r.method === 'Email/set');
    }
    function expectWrite(login: Login, args: Args) {
      expect(writes().filter(r => r.login === login)).toEqual([{
        login, authorization: `Bearer synthetic-${login}`, method: 'Email/set', args,
      }]);
    }

    beforeEach(() => {
      clearAllHooks();
      a = client('a'); b = client('b'); requests = [];
      folders = { a: { c: [mailbox('trash-a')] }, b: { c: [mailbox('trash-b')] } };
      vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
        const login = (['a', 'b'] as const).find(id => url === `${server(id)}/jmap`);
        if (!login) throw new Error(`Unexpected synthetic request: ${url}`);
        const body = JSON.parse(String(init.body)) as { methodCalls: [string, Args, string][] };
        const methodResponses = body.methodCalls.map(([method, args, tag]) => {
          requests.push({ login, authorization: new Headers(init.headers).get('Authorization'), method, args });
          if (method === 'Mailbox/get') return [method, { accountId: args.accountId, list: folders[login][args.accountId] ?? [] }, tag];
          if (method === 'Email/set') return [method, {
            accountId: args.accountId, destroyed: args.destroy,
            updated: args.update && Object.fromEntries(Object.keys(args.update).map(id => [id, null])),
          }, tag];
          throw new Error(`Unexpected synthetic method: ${method}`);
        });
        return new Response(JSON.stringify({ methodResponses }), { status: 200 });
      }));
      useAuthStore.setState({
        activeAccountId: 'a', client: a,
        getClientForAccount: (id: string) => id === 'a' ? a : id === 'b' ? b : undefined,
      } as never);
      useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false });
      useEmailStore.setState({
        isUnifiedView: true, unifiedRole: 'inbox', selectedMailbox: '__unified_inbox__', viewingAccountId: null,
        selectedKeyword: null, searchQuery: '', emails: [], selectedEmail: null, selectedEmailKeys: new Set(),
        mailboxes: [mailbox('wrong-active-trash')],
        // This cache cannot distinguish the two servers' owner c. Never use it
        // as a stamped message's authoritative Trash destination.
        accountMailboxes: { c: [mailbox('wrong-cached-trash')] },
        threadEmailsCache: new Map(), unifiedScope: [], error: null, isLoading: false,
      });
    });
    afterEach(() => { clearAllHooks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it('destroys selected A/c:p and B/c:q through their own clients, leaving unselected A/c:q alone', async () => {
      const p = email('a', 'p'), unselected = email('a', 'q'), q = email('b', 'q');
      select([p, unselected, q], [p, q]);
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);
      expect(await useEmailStore.getState().batchDelete(a)).toBe(true);
      expectWrite('a', { accountId: 'c', destroy: ['p'] });
      expectWrite('b', { accountId: 'c', destroy: ['q'] });
      expect(useEmailStore.getState().emails).toEqual([unselected]);
      expect(useEmailStore.getState().selectedEmailKeys.size).toBe(0);
      expect(requests.filter(r => r.method === 'Mailbox/get').map(r => [r.login, r.args.accountId])).toEqual([['a', 'c'], ['b', 'c']]);
    });

    it.each([
      ['trash', {}],
      ['junk', { permanentlyDeleteJunk: true }],
    ] as const)('destroys in the unified %s, whose virtual id names no folder (#1738)', async (role, settings) => {
      useEmailStore.setState({ unifiedRole: role, selectedMailbox: `__unified_${role}__` });
      useSettingsStore.setState(settings);
      // The messages are in that folder of their own account: a delete
      // destroys by where each message is, not by the view.
      const junk = (id: string, owner = 'c', shared = false): Mailbox => ({ ...mailbox(id, owner, shared), name: 'Junk', role: 'junk' });
      folders.a.c = [mailbox('trash-a'), junk('junk-a')];
      folders.a.d = [mailbox('group-trash', 'd', true), junk('group-junk', 'd', true)];
      const own = { ...email('a', 'p'), mailboxIds: { [`${role}-a`]: true } };
      const group = { ...email('a', 'q', 'd'), mailboxIds: { [`group-${role}`]: true } };
      select([own, group]);
      expect(await useEmailStore.getState().batchDelete(a)).toBe(true);
      expect(writes().map(r => r.args)).toEqual([
        { accountId: 'c', destroy: ['p'] },
        { accountId: 'd', destroy: ['q'] },
      ]);
    });

    it('still moves to Trash in the unified Junk without "permanently delete junk"', async () => {
      useEmailStore.setState({ unifiedRole: 'junk', selectedMailbox: '__unified_junk__' });
      select([email('a', 'p')]);
      expect(await useEmailStore.getState().batchDelete(a)).toBe(true);
      expectWrite('a', { accountId: 'c', update: { p: { mailboxIds: { 'trash-a': true } } } });
    });

    it('resolves each Trash in the same login and owner, despite a colliding folder cache', async () => {
      const p = email('a', 'p'), unselected = email('a', 'q'), q = email('b', 'q');
      select([p, unselected, q], [p, q]);
      expect(await useEmailStore.getState().batchDelete(a)).toBe(true);
      for (const login of ['a', 'b'] as const) {
        expectWrite(login, { accountId: 'c', update: { [login === 'a' ? 'p' : 'q']: { mailboxIds: { [`trash-${login}`]: true } } } });
      }
      expect(useEmailStore.getState().emails).toEqual([unselected]);
    });

    it.each([false, true])('keeps equal raw email and mailbox IDs on distinct clients (permanent=%s)', async permanent => {
      folders.a.c = [mailbox('trash')]; folders.b.c = [mailbox('trash')];
      select([email('a', 'same'), email('b', 'same')]);
      useSettingsStore.setState({ deleteAction: permanent ? 'permanent' : 'trash' } as never);
      expect(await useEmailStore.getState().batchDelete(a)).toBe(true);
      for (const login of ['a', 'b'] as const) expectWrite(login, permanent
        ? { accountId: 'c', destroy: ['same'] }
        : { accountId: 'c', update: { same: { mailboxIds: { trash: true } } } });
      expect(useEmailStore.getState().emails).toEqual([]);
    });

    it('keeps owners reached through one client separate and uses the delegated owner Trash', async () => {
      folders.a.d = [mailbox('delegated-trash', 'd', true)];
      select([email('a', 'p'), email('a', 'q', 'd')]);
      expect(await useEmailStore.getState().batchDelete(a)).toBe(true);
      expect(writes().map(r => [r.login, r.authorization, r.args])).toEqual([
        ['a', 'Bearer synthetic-a', { accountId: 'c', update: { p: { mailboxIds: { 'trash-a': true } } } }],
        ['a', 'Bearer synthetic-a', { accountId: 'd', update: { q: { mailboxIds: { 'delegated-trash': true } } } }],
      ]);
    });

    it.each([false, true])('preserves unstamped primary-folder requests (permanent=%s)', async permanent => {
      useEmailStore.setState({ isUnifiedView: false, selectedMailbox: 'inbox', mailboxes: [mailbox('primary-trash')] });
      select([unstamped('p')]);
      useSettingsStore.setState({ deleteAction: permanent ? 'permanent' : 'trash' } as never);
      expect(await useEmailStore.getState().batchDelete(a)).toBe(true);
      expectWrite('a', permanent ? { accountId: 'c', destroy: ['p'] }
        : { accountId: 'c', update: { p: { mailboxIds: { 'primary-trash': true } } } });
      expect(requests).toHaveLength(permanent ? 2 : 1);
    });

    it.each([false, true])('preserves direct shared-folder routing through the viewing client (permanent=%s)', async permanent => {
      const trash = { ...mailbox('d:trash', 'd', true), originalId: 'trash' };
      useEmailStore.setState({ isUnifiedView: false, selectedMailbox: 'd:inbox', viewingAccountId: 'b',
        accountMailboxes: { b: [{ ...trash, id: 'd:inbox', role: 'inbox' }, trash], d: [mailbox('wrong-owner-cache', 'd', true)] },
      });
      select([unstamped('p')]);
      useSettingsStore.setState({ deleteAction: permanent ? 'permanent' : 'trash' } as never);
      expect(await useEmailStore.getState().batchDelete(a)).toBe(true);
      expectWrite('b', permanent ? { accountId: 'd', destroy: ['p'] }
        : { accountId: 'd', update: { p: { mailboxIds: { trash: true } } } });
      expect(requests).toHaveLength(permanent ? 2 : 1);
    });

    it.each([false, true])('routes selected expanded-thread members with colliding IDs (permanent=%s)', async permanent => {
      const row = email('a', 'row'), memberA = email('a', 'same'), memberB = email('b', 'same');
      select([row], [memberA, memberB]);
      useEmailStore.setState({ threadEmailsCache: new Map([[threadKeyFor(memberA), [row, memberA]], [threadKeyFor(memberB), [memberB]]]) });
      useSettingsStore.setState({ deleteAction: permanent ? 'permanent' : 'trash' } as never);
      expect(await useEmailStore.getState().batchDelete(a)).toBe(true);
      expect(writes()).toHaveLength(2);
      for (const login of ['a', 'b'] as const) expectWrite(login, permanent
        ? { accountId: 'c', destroy: ['same'] }
        : { accountId: 'c', update: { same: { mailboxIds: { [`trash-${login}`]: true } } } });
      expect(useEmailStore.getState().emails).toEqual([row]);
    });

    it.each([false, true])('does not merge an unavailable stamped source into a connected source with the same owner (permanent=%s)', async permanent => {
      useAuthStore.setState({ getClientForAccount: (id: string) => id === 'a' ? a : undefined } as never);
      select([email('a', 'p'), email('b', 'q')]);
      useSettingsStore.setState({ deleteAction: permanent ? 'permanent' : 'trash' } as never);
      await useEmailStore.getState().batchDelete(a);
      expectWrite('a', permanent ? { accountId: 'c', destroy: ['p'] }
        : { accountId: 'c', update: { p: { mailboxIds: { 'trash-a': true } } } });
      expect(requests.every(r => r.login === 'a')).toBe(true);
    });

    it('does not use another client’s cached Trash when the source owner has no Trash', async () => {
      folders.b.c = [];
      const q = email('b', 'q'); select([q]);
      expect(await useEmailStore.getState().batchDelete(a)).toBe(false);
      expect(writes()).toEqual([]);
      expect(useEmailStore.getState().emails).toEqual([q]);
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual([emailKeyFor(q)]);
    });
  });
});

describe('empty folder', () => {
  beforeAll(freshStores);

  // "Empty folder" on an ordinary folder used to destroy every email in it. It
  // now moves them to the trash like any other delete; only Trash and Junk (and
  // users who chose permanent deletion) still destroy.

  function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
    return {
      id: 'inbox',
      name: 'Inbox',
      sortOrder: 0,
      totalEmails: 0,
      unreadEmails: 0,
      totalThreads: 0,
      unreadThreads: 0,
      myRights: {
        mayReadItems: true,
        mayAddItems: true,
        mayRemoveItems: true,
        maySetSeen: true,
        maySetKeywords: true,
        mayCreateChild: true,
        mayRename: true,
        mayDelete: true,
        maySubmit: true,
      },
      isSubscribed: true,
      isShared: false,
      ...overrides,
    };
  }

  function makeClient() {
    return {
      emptyMailbox: vi.fn().mockResolvedValue(0),
      moveMailboxContents: vi.fn().mockResolvedValue(0),
    } as unknown as IJMAPClient;
  }

  const counts = (mailboxId: string) => {
    const mb = useEmailStore.getState().mailboxes.find(m => m.id === mailboxId)!;
    return { total: mb.totalEmails, unread: mb.unreadEmails };
  };

  describe('emptyMailbox', () => {
    let client: IJMAPClient;

    beforeEach(() => {
      client = makeClient();
      useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);
      useEmailStore.setState({
        isUnifiedView: false,
        unifiedRole: null,
        viewingAccountId: null,
        selectedMailbox: 'news',
        selectedEmail: null,
        emails: [],
        mailboxes: [
          makeMailbox({ id: 'inbox', role: 'inbox' }),
          makeMailbox({ id: 'news', name: 'Newsletters', totalEmails: 12, unreadEmails: 5, totalThreads: 10, unreadThreads: 4 }),
          makeMailbox({ id: 'trash', name: 'Deleted Items', role: 'trash', totalEmails: 3, unreadEmails: 1, totalThreads: 3, unreadThreads: 1 }),
          makeMailbox({ id: 'junk', name: 'Junk', role: 'junk', totalEmails: 4 }),
          makeMailbox({ id: 'owner-x:x-lists', originalId: 'x-lists', name: 'Lists', isShared: true, accountId: 'owner-x', totalEmails: 2 }),
          makeMailbox({ id: 'owner-x:x-trash', originalId: 'x-trash', name: 'Trash', role: 'trash', isShared: true, accountId: 'owner-x' }),
        ],
      });
    });

    it('moves an ordinary folder into the trash instead of destroying it', async () => {
      await useEmailStore.getState().emptyMailbox(client, 'news');

      expect(client.moveMailboxContents).toHaveBeenCalledWith('news', 'trash', undefined, false);
      expect(client.emptyMailbox).not.toHaveBeenCalled();
      expect(counts('news')).toEqual({ total: 0, unread: 0 });
      expect(counts('trash')).toEqual({ total: 15, unread: 6 });
    });

    it('marks the mail read on the way when the user deletes with "trash and read"', async () => {
      useSettingsStore.setState({ deleteAction: 'trash-and-read' } as never);

      await useEmailStore.getState().emptyMailbox(client, 'news');

      expect(client.moveMailboxContents).toHaveBeenCalledWith('news', 'trash', undefined, true);
      expect(counts('trash')).toEqual({ total: 15, unread: 1 });
    });

    it('moves a shared folder into the owner account trash', async () => {
      await useEmailStore.getState().emptyMailbox(client, 'owner-x:x-lists');

      expect(client.moveMailboxContents).toHaveBeenCalledWith('x-lists', 'x-trash', 'owner-x', false);
    });

    it.each(['trash', 'junk'])('still permanently empties %s', async (mailboxId) => {
      await useEmailStore.getState().emptyMailbox(client, mailboxId);

      expect(client.emptyMailbox).toHaveBeenCalledWith(mailboxId, undefined);
      expect(client.moveMailboxContents).not.toHaveBeenCalled();
    });

    it('refreshes shared Trash counts after navigating to another folder in the same account', async () => {
      const auth = useAuthStore.getState();
      const trash = makeMailbox({
        id: 'owner-x:x-trash', originalId: 'x-trash', role: 'trash', isShared: true, accountId: 'owner-x',
        totalEmails: 3, unreadEmails: 2, totalThreads: 3, unreadThreads: 2,
      });
      const opened = makeMailbox({ id: 'owner-x:x-lists', originalId: 'x-lists', isShared: true, accountId: 'owner-x' });
      const reader: Email = {
        id: 'opened-message', threadId: 'opened-thread', mailboxIds: { [opened.id]: true }, keywords: {},
        receivedAt: '2026-11-18T08:00:00Z', size: 1, hasAttachment: false,
      };
      const rows = [reader];
      const authoritativeCounts = { totalEmails: 1, unreadEmails: 1, totalThreads: 1, unreadThreads: 1 };
      const getMailboxes = vi.fn().mockResolvedValue([{ ...trash, id: 'x-trash', ...authoritativeCounts }]);
      const destroy = Promise.withResolvers<number>();
      const partial = new IncompleteDeleteError({
        destroyedIds: ['destroyed-message'], notDestroyed: { 'refused-message': { type: 'forbidden' } },
        unknownIds: [], unattemptedIds: [],
      }, new Error('Trash refused one message'));
      Object.assign(client, { getMailboxes });
      vi.mocked(client.emptyMailbox).mockReturnValueOnce(destroy.promise);

      useAuthStore.setState({ client, activeAccountId: 'a' });
      useEmailStore.setState({ selectedMailbox: trash.id, mailboxes: [trash, opened] });
      const completion = useEmailStore.getState().emptyMailbox(client, trash.id);
      try {
        expect(client.emptyMailbox).toHaveBeenCalledExactlyOnceWith('x-trash', 'owner-x');
        useEmailStore.getState().selectMailbox(opened.id);
        useEmailStore.setState({ emails: rows, selectedEmail: reader });

        const rejected = expect(completion).rejects.toBe(partial);
        destroy.reject(partial);
        await rejected;

        const state = useEmailStore.getState();
        expect(state.selectedMailbox).toBe(opened.id);
        expect(state.emails).toBe(rows);
        expect(state.selectedEmail).toBe(reader);
        expect(state.mailboxes).toEqual([{ ...trash, ...authoritativeCounts }, opened]);
        expect(getMailboxes).toHaveBeenCalledExactlyOnceWith('owner-x');
      } finally {
        destroy.resolve(0);
        useAuthStore.setState(auth, true);
      }
    });

    it('keeps the new account’s list load intact when a partial Empty Trash finishes', async () => {
      const auth = useAuthStore.getState();
      const counters = Promise.withResolvers<Mailbox[]>();
      const countersStarted = Promise.withResolvers<void>();
      const page = Promise.withResolvers<Awaited<ReturnType<IJMAPClient['getEmails']>>>();
      const getMailboxes = vi.fn(() => {
        countersStarted.resolve();
        return counters.promise;
      });
      const getEmails = vi.fn(() => page.promise);
      const clientB = { getEmails } as unknown as IJMAPClient;
      const row = (id: string): Email => ({
        id, threadId: id, mailboxIds: { trash: true }, subject: id, keywords: {},
        receivedAt: '2026-11-18T08:00:00Z', size: 1, hasAttachment: false,
      });
      const deleted = row('a-deleted');
      const refused = row('a-refused');
      const bRow = row('b-message');
      const trashA = makeMailbox({ id: 'trash', role: 'trash', accountId: 'a', totalEmails: 2, unreadEmails: 2 });
      const trashB = makeMailbox({
        id: 'trash', role: 'trash', accountId: 'b', totalEmails: 8, unreadEmails: 3, totalThreads: 7, unreadThreads: 2,
      });
      const partial = new IncompleteDeleteError({
        destroyedIds: [deleted.id], notDestroyed: { [refused.id]: { type: 'forbidden' } },
        unknownIds: [], unattemptedIds: [],
      }, new Error('A refused one message'));

      Object.assign(client, { getMailboxes });
      vi.mocked(client.emptyMailbox).mockRejectedValueOnce(partial);
      useAuthStore.setState({ client, activeAccountId: 'a' });
      useEmailStore.setState({ selectedMailbox: 'trash', mailboxes: [trashA], emails: [deleted, refused], selectedEmail: refused });
      const completing = useEmailStore.getState().emptyMailbox(client, 'trash').catch((error: unknown) => error);
      let loadingB: Promise<void> | undefined;
      try {
        await countersStarted.promise;
        expect(getMailboxes).toHaveBeenCalledExactlyOnceWith(undefined);
        expect(useEmailStore.getState().emails).toEqual([refused]);

        clearAllStores();
        useAuthStore.setState({ client: clientB, activeAccountId: 'b' });
        useEmailStore.setState({ selectedMailbox: 'trash', mailboxes: [trashB], emails: [bRow], selectedEmail: bRow });
        loadingB = useEmailStore.getState().fetchEmails(clientB, 'trash');
        expect(getEmails).toHaveBeenCalledTimes(1);
        expect(useEmailStore.getState().isLoading).toBe(true);

        counters.resolve([{ ...trashA, totalEmails: 1, unreadEmails: 1 }]);
        expect(await completing).toBe(partial);
        expect(useEmailStore.getState()).toMatchObject({
          isLoading: true, error: null, emails: [bRow], selectedEmail: bRow, mailboxes: [trashB],
        });
      } finally {
        counters.resolve([]);
        page.resolve({ emails: [bRow], total: 1, hasMore: false, threadCounts: {} });
        await loadingB;
        useAuthStore.setState(auth, true);
      }
    });

    // #1785: a folder of your own emptied into the trash, partly.
    it('drops the moved rows and refreshes both counts when the server refuses some', async () => {
      const row = (id: string): Email => ({
        id, threadId: `t-${id}`, mailboxIds: { news: true }, keywords: {},
        receivedAt: '2026-11-18T08:00:00Z', size: 1, hasAttachment: false,
      });
      const moved = row('moved');
      const refused = row('refused');
      const partial = new IncompleteDeleteError({
        destroyedIds: ['moved'], notDestroyed: { refused: { type: 'forbidden' } }, unknownIds: [], unattemptedIds: [],
      }, new Error('one refused'));
      const fresh = [
        { ...makeMailbox({ id: 'news' }), totalEmails: 1, unreadEmails: 1, totalThreads: 1, unreadThreads: 1 },
        { ...makeMailbox({ id: 'trash', role: 'trash' }), totalEmails: 14, unreadEmails: 5, totalThreads: 14, unreadThreads: 5 },
      ];
      const getMailboxes = vi.fn().mockResolvedValue(fresh);
      Object.assign(client, { getMailboxes });
      vi.mocked(client.moveMailboxContents).mockRejectedValueOnce(partial);
      const auth = useAuthStore.getState();
      useAuthStore.setState({ client, activeAccountId: 'a' });
      useEmailStore.setState({ emails: [moved, refused], selectedEmail: moved, totalEmails: 2 });
      try {
        await expect(useEmailStore.getState().emptyMailbox(client, 'news')).rejects.toBe(partial);

        const state = useEmailStore.getState();
        expect(state.emails.map(e => e.id)).toEqual(['refused']);
        expect(state.selectedEmail).toBeNull();
        expect(counts('news')).toEqual({ total: 1, unread: 1 });
        expect(counts('trash')).toEqual({ total: 14, unread: 5 });
      } finally {
        useAuthStore.setState(auth, true);
      }
    });

    it('destroys when the user chose permanent deletion', async () => {
      useSettingsStore.setState({ deleteAction: 'permanent' } as never);

      await useEmailStore.getState().emptyMailbox(client, 'news');

      expect(client.emptyMailbox).toHaveBeenCalledWith('news', undefined);
      expect(client.moveMailboxContents).not.toHaveBeenCalled();
    });

    it('refuses rather than destroying when the account has no trash', async () => {
      useEmailStore.setState({
        mailboxes: useEmailStore.getState().mailboxes.filter(mb => mb.id !== 'trash'),
      });

      await expect(useEmailStore.getState().emptyMailbox(client, 'news')).rejects.toThrow(/Trash/);
      expect(client.emptyMailbox).not.toHaveBeenCalled();
      expect(client.moveMailboxContents).not.toHaveBeenCalled();
      expect(counts('news')).toEqual({ total: 12, unread: 5 });
    });
  });
});

describe('empty unified mailbox', () => {
  beforeAll(freshStores);

  /**
   * "All Trash" (the unified sidebar row) had no context menu at all, so there
   * was no way to empty trash across every connected account short of doing it
   * one account at a time. emptyUnifiedMailbox is the store action behind the
   * new "Empty trash (all accounts)" menu item: it must call emptyMailbox on
   * each account's OWN client with that account's own mailbox id (never the
   * active client, whose id namespace is meaningless for another account), and
   * keep going even if one account's request throws.
   */

  function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
    return {
      id: 'trash',
      name: 'Trash',
      role: 'trash',
      sortOrder: 0,
      totalEmails: 3,
      unreadEmails: 0,
      totalThreads: 3,
      unreadThreads: 0,
      myRights: {
        mayReadItems: true,
        mayAddItems: true,
        mayRemoveItems: true,
        maySetSeen: true,
        maySetKeywords: true,
        mayCreateChild: true,
        mayRename: true,
        mayDelete: true,
        maySubmit: true,
      },
      isSubscribed: true,
      isShared: false,
      ...overrides,
    };
  }

  function makeClient(emptyMailboxImpl: IJMAPClient['emptyMailbox']) {
    return { emptyMailbox: emptyMailboxImpl } as unknown as IJMAPClient;
  }

  describe('emptyUnifiedMailbox ("All Trash" empty-across-accounts)', () => {
    beforeEach(() => {
      useEmailStore.setState({
        isUnifiedView: false,
        unifiedRole: null,
        selectedMailbox: '',
        mailboxes: [],
        accountMailboxes: {},
      });
      useAuthStore.setState({ activeAccountId: 'account-a' } as never);
      clearAllHooks();
    });

    afterEach(() => clearAllHooks());

    it('empties every account’s trash through its own client and own mailbox id', async () => {
      const clientA = makeClient(vi.fn().mockResolvedValue(2));
      const clientB = makeClient(vi.fn().mockResolvedValue(5));

      const accounts: UnifiedAccountClient[] = [
        {
          accountId: 'account-a',
          accountLabel: 'A',
          client: clientA,
          mailboxes: [makeMailbox({ id: 'a-trash' })],
          clientAccountId: 'account-a',
          jmapAccountId: 'account-a',
        },
        {
          accountId: 'account-b',
          accountLabel: 'B',
          client: clientB,
          mailboxes: [makeMailbox({ id: 'b-trash' })],
          clientAccountId: 'account-b',
          jmapAccountId: 'account-b',
        },
      ];

      const { total, errors } = await useEmailStore.getState().emptyUnifiedMailbox(accounts, 'trash');

      expect(clientA.emptyMailbox).toHaveBeenCalledWith('a-trash', undefined);
      expect(clientB.emptyMailbox).toHaveBeenCalledWith('b-trash', undefined);
      expect(total).toBe(7);
      expect(errors.size).toBe(0);
    });

    // With "include group accounts" the unified scope also lists group and
    // delegated owners. Their Trash is emptied too where the user may delete
    // from it, through the login that reaches it, and kept where not (#1738).
    it('empties a group or delegated owner’s Trash the user may delete from, and keeps the rest', async () => {
      const client = makeClient(vi.fn().mockResolvedValue(1));
      const readOnly = { ...makeMailbox().myRights, mayRemoveItems: false };

      const accounts: UnifiedAccountClient[] = [
        {
          accountId: 'account-a',
          accountLabel: 'A',
          client,
          // A shared Trash in a login's own list is left to the owner's entry.
          mailboxes: [
            makeMailbox({ id: 'owner-x:x-trash', originalId: 'x-trash', isShared: true, accountId: 'owner-x' }),
            makeMailbox({ id: 'a-trash' }),
          ],
          clientAccountId: 'account-a',
          jmapAccountId: 'account-a',
        },
        {
          accountId: 'owner-x',
          accountLabel: 'Owner X',
          client,
          mailboxes: [makeMailbox({ id: 'owner-x:x-trash', originalId: 'x-trash', isShared: true, accountId: 'owner-x' })],
          clientAccountId: 'account-a',
          jmapAccountId: 'owner-x',
          isShared: true,
        },
        {
          accountId: 'owner-y',
          accountLabel: 'Owner Y',
          client,
          mailboxes: [makeMailbox({ id: 'owner-y:y-trash', originalId: 'y-trash', isShared: true, accountId: 'owner-y', myRights: readOnly })],
          clientAccountId: 'account-a',
          jmapAccountId: 'owner-y',
          isShared: true,
        },
      ];

      const { total, emptied } = await useEmailStore.getState().emptyUnifiedMailbox(accounts, 'trash');

      expect(vi.mocked(client.emptyMailbox).mock.calls).toEqual([['a-trash', undefined], ['x-trash', 'owner-x']]);
      expect(emptied).toEqual(['account-a', 'owner-x']);
      expect(total).toBe(2);
    });

    it('collects a per-account failure instead of aborting the whole batch', async () => {
      const clientA = makeClient(vi.fn().mockRejectedValue(new Error('boom')));
      const clientB = makeClient(vi.fn().mockResolvedValue(4));

      const accounts: UnifiedAccountClient[] = [
        {
          accountId: 'account-a',
          accountLabel: 'A',
          client: clientA,
          mailboxes: [makeMailbox({ id: 'a-trash' })],
          clientAccountId: 'account-a',
          jmapAccountId: 'account-a',
        },
        {
          accountId: 'account-b',
          accountLabel: 'B',
          client: clientB,
          mailboxes: [makeMailbox({ id: 'b-trash' })],
          clientAccountId: 'account-b',
          jmapAccountId: 'account-b',
        },
      ];

      const { total, errors } = await useEmailStore.getState().emptyUnifiedMailbox(accounts, 'trash');

      expect(total).toBe(4);
      expect(errors.get('account-a')).toBe('boom');
      expect(errors.has('account-b')).toBe(false);
    });

    it('skips an account with no mailbox for that role', async () => {
      const client = makeClient(vi.fn().mockResolvedValue(9));

      const accounts: UnifiedAccountClient[] = [
        {
          accountId: 'account-a',
          accountLabel: 'A',
          client,
          mailboxes: [makeMailbox({ id: 'a-inbox', role: 'inbox' })], // no trash
          clientAccountId: 'account-a',
          jmapAccountId: 'account-a',
        },
      ];

      const { total, errors } = await useEmailStore.getState().emptyUnifiedMailbox(accounts, 'trash');

      expect(client.emptyMailbox).not.toHaveBeenCalled();
      expect(total).toBe(0);
      expect(errors.size).toBe(0);
    });

    it('zeroes the live counters so the sidebar badge updates without a refetch', async () => {
      const clientA = makeClient(vi.fn().mockResolvedValue(2));
      const clientB = makeClient(vi.fn().mockResolvedValue(5));

      useEmailStore.setState({
        mailboxes: [makeMailbox({ id: 'a-trash', totalEmails: 2, unreadEmails: 1 })],
        accountMailboxes: {
          'account-b': [makeMailbox({ id: 'b-trash', totalEmails: 5, unreadEmails: 0 })],
        },
      });

      const accounts: UnifiedAccountClient[] = [
        {
          accountId: 'account-a',
          accountLabel: 'A',
          client: clientA,
          mailboxes: [makeMailbox({ id: 'a-trash', totalEmails: 2, unreadEmails: 1 })],
          clientAccountId: 'account-a', // matches active id -> lives in `mailboxes`
          jmapAccountId: 'account-a',
        },
        {
          accountId: 'account-b',
          accountLabel: 'B',
          client: clientB,
          mailboxes: [makeMailbox({ id: 'b-trash', totalEmails: 5, unreadEmails: 0 })],
          clientAccountId: 'account-b', // not active -> lives in accountMailboxes
          jmapAccountId: 'account-b',
        },
      ];

      await useEmailStore.getState().emptyUnifiedMailbox(accounts, 'trash');

      const s = useEmailStore.getState();
      expect(s.mailboxes[0].totalEmails).toBe(0);
      expect(s.mailboxes[0].unreadEmails).toBe(0);
      expect(s.accountMailboxes['account-b'][0].totalEmails).toBe(0);
    });

    it('clears the visible email list when currently viewing the unified role that was emptied', async () => {
      const client = makeClient(vi.fn().mockResolvedValue(1));
      const e1 = { id: 'e1', sourceClientAccountId: 'account-a', sourceAccountId: 'account-a' };
      useEmailStore.setState({
        isUnifiedView: true,
        unifiedRole: 'trash',
        emails: [e1 as never],
        selectedEmail: e1 as never,
        totalEmails: 1,
        hasMoreEmails: true,
      });

      const accounts: UnifiedAccountClient[] = [
        {
          accountId: 'account-a',
          accountLabel: 'A',
          client,
          mailboxes: [makeMailbox({ id: 'a-trash' })],
          clientAccountId: 'account-a',
          jmapAccountId: 'account-a',
        },
      ];

      await useEmailStore.getState().emptyUnifiedMailbox(accounts, 'trash');

      const s = useEmailStore.getState();
      expect(s.emails).toEqual([]);
      expect(s.selectedEmail).toBeNull();
      expect(s.hasMoreEmails).toBe(false);
    });

    it('keeps the messages of an account that failed in the open list', async () => {
      const clientA = makeClient(vi.fn().mockRejectedValue(new Error('boom')));
      const clientB = makeClient(vi.fn().mockResolvedValue(1));
      const fromA = { id: 'a1', sourceClientAccountId: 'account-a', sourceAccountId: 'account-a' };
      const fromB = { id: 'b1', sourceClientAccountId: 'account-b', sourceAccountId: 'account-b' };
      useEmailStore.setState({
        isUnifiedView: true,
        unifiedRole: 'trash',
        emails: [fromA, fromB] as never,
        selectedEmail: fromA as never,
        totalEmails: 3,
        hasMoreEmails: true,
      });

      const accounts: UnifiedAccountClient[] = [
        {
          accountId: 'account-a',
          accountLabel: 'A',
          client: clientA,
          mailboxes: [makeMailbox({ id: 'a-trash' })],
          clientAccountId: 'account-a',
          jmapAccountId: 'account-a',
        },
        {
          accountId: 'account-b',
          accountLabel: 'B',
          client: clientB,
          mailboxes: [makeMailbox({ id: 'b-trash' })],
          clientAccountId: 'account-b',
          jmapAccountId: 'account-b',
        },
      ];

      const { emptied } = await useEmailStore.getState().emptyUnifiedMailbox(accounts, 'trash');

      const s = useEmailStore.getState();
      expect(emptied).toEqual(['account-b']);
      expect(s.emails.map((e) => e.id)).toEqual(['a1']);
      expect(s.selectedEmail?.id).toBe('a1');
      expect(s.totalEmails).toBe(2);
      expect(s.hasMoreEmails).toBe(true);
    });

    it('takes out of the open list what a partly refused account did delete', async () => {
      const partial = new IncompleteDeleteError(
        { destroyedIds: ['a1'], notDestroyed: { a2: { type: 'forbidden' } }, unknownIds: [], unattemptedIds: [] },
        new Error('refused'),
      );
      const clientA = makeClient(vi.fn().mockRejectedValue(partial));
      const deleted = { id: 'a1', sourceClientAccountId: 'account-a', sourceAccountId: 'account-a' };
      const refused = { id: 'a2', sourceClientAccountId: 'account-a', sourceAccountId: 'account-a' };
      useEmailStore.setState({
        isUnifiedView: true,
        unifiedRole: 'trash',
        emails: [deleted, refused] as never,
        selectedEmail: deleted as never,
        totalEmails: 2,
        hasMoreEmails: false,
      });

      const accounts: UnifiedAccountClient[] = [{
        accountId: 'account-a',
        accountLabel: 'A',
        client: clientA,
        mailboxes: [makeMailbox({ id: 'a-trash' })],
        clientAccountId: 'account-a',
        jmapAccountId: 'account-a',
      }];

      const { emptied, errors } = await useEmailStore.getState().emptyUnifiedMailbox(accounts, 'trash');

      const s = useEmailStore.getState();
      expect(emptied).toEqual([]);
      expect(errors.has('account-a')).toBe(true);
      expect(s.emails.map((e) => e.id)).toEqual(['a2']);
      expect(s.selectedEmail).toBeNull();
      expect(s.totalEmails).toBe(1);
    });

    it('does not invent a folder list for a login that had none', async () => {
      const client = makeClient(vi.fn().mockResolvedValue(1));
      const accounts: UnifiedAccountClient[] = [
        {
          accountId: 'account-b',
          accountLabel: 'B',
          client,
          mailboxes: [makeMailbox({ id: 'b-trash' })],
          clientAccountId: 'account-b',
          jmapAccountId: 'account-b',
        },
      ];

      await useEmailStore.getState().emptyUnifiedMailbox(accounts, 'trash');

      expect('account-b' in useEmailStore.getState().accountMailboxes).toBe(false);
    });

    // Emptying one folder asks plugins first and tells them afterwards; the
    // all-accounts empty has to do the same for each account's Trash.
    it('asks plugins per account and skips an account whose Trash a plugin keeps', async () => {
      const clientA = makeClient(vi.fn().mockResolvedValue(2));
      const clientB = makeClient(vi.fn().mockResolvedValue(5));
      const before = vi.fn(({ mailboxId }: { mailboxId: string }) => mailboxId !== 'a-trash');
      const after = vi.fn();
      emailHooks.onBeforeMailboxEmpty.register('t', before);
      emailHooks.onMailboxEmpty.register('t', after);

      const accounts: UnifiedAccountClient[] = [
        {
          accountId: 'account-a',
          accountLabel: 'A',
          client: clientA,
          mailboxes: [makeMailbox({ id: 'a-trash', totalEmails: 2 })],
          clientAccountId: 'account-a',
          jmapAccountId: 'account-a',
        },
        {
          accountId: 'account-b',
          accountLabel: 'B',
          client: clientB,
          mailboxes: [makeMailbox({ id: 'b-trash', totalEmails: 5 })],
          clientAccountId: 'account-b',
          jmapAccountId: 'account-b',
        },
      ];

      const { total, errors } = await useEmailStore.getState().emptyUnifiedMailbox(accounts, 'trash');

      expect(before).toHaveBeenCalledWith({ mailboxId: 'a-trash', role: 'trash' });
      expect(before).toHaveBeenCalledWith({ mailboxId: 'b-trash', role: 'trash' });
      expect(clientA.emptyMailbox).not.toHaveBeenCalled();
      expect(clientB.emptyMailbox).toHaveBeenCalledWith('b-trash', undefined);
      expect(total).toBe(5);
      expect(errors.size).toBe(0);
      expect(after).toHaveBeenCalledTimes(1);
      expect(after).toHaveBeenCalledWith({ mailboxId: 'b-trash', role: 'trash', count: 5 });
    });
  });
});

describe('trash origin', () => {
  beforeAll(freshStores);

  // "Restore" in Trash puts a message back where it was. JMAP doesn't keep that,
  // so the store notes it as it moves mail to Trash, one message or a selection.

  function makeMailbox(overrides: Partial<Mailbox>): Mailbox {
    return {
      id: 'inbox',
      name: 'Inbox',
      sortOrder: 0,
      totalEmails: 0,
      unreadEmails: 0,
      totalThreads: 0,
      unreadThreads: 0,
      isSubscribed: true,
      isShared: false,
      ...overrides,
    } as Mailbox;
  }

  function makeEmail(id: string, overrides: Partial<Email> = {}): Email {
    return {
      id,
      threadId: `t-${id}`,
      subject: id,
      receivedAt: '2026-01-01T00:00:00Z',
      keywords: { $seen: true },
      mailboxIds: { inbox: true },
      ...overrides,
    } as Email;
  }

  const mailboxes = [
    makeMailbox({ id: 'inbox', role: 'inbox' }),
    makeMailbox({ id: 'custom', name: 'Projects' }),
    makeMailbox({ id: 'archive', name: 'Archive', role: 'archive' }),
    makeMailbox({ id: 'archive-2026', name: '2026', parentId: 'archive' }),
    makeMailbox({ id: 'trash', name: 'Trash', role: 'trash' }),
    makeMailbox({ id: 'junk', name: 'Junk', role: 'junk' }),
  ];

  function makeClient(): IJMAPClient {
    return {
      getAccountId: () => 'me',
      moveToTrash: vi.fn().mockResolvedValue(undefined),
      deleteEmail: vi.fn().mockResolvedValue(undefined),
      batchDeleteEmails: vi.fn().mockResolvedValue(undefined),
      moveEmail: vi.fn().mockResolvedValue(undefined),
      batchMoveEmails: vi.fn().mockResolvedValue(undefined),
      batchArchiveEmails: vi.fn().mockResolvedValue(undefined),
      markAsRead: vi.fn().mockResolvedValue(undefined),
      batchMarkAsRead: vi.fn().mockResolvedValue(undefined),
      toggleStar: vi.fn().mockResolvedValue(undefined),
      batchUpdateKeywords: vi.fn().mockResolvedValue(undefined),
      setKeyword: vi.fn().mockResolvedValue(undefined),
      markAsSpam: vi.fn().mockResolvedValue(undefined),
      undoSpam: vi.fn().mockResolvedValue(undefined),
      getMailboxes: vi.fn().mockResolvedValue(mailboxes),
      getAllMailboxes: vi.fn().mockResolvedValue(mailboxes),
      getEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
      getMaxObjectsInGet: () => 500,
      getThreads: vi.fn().mockResolvedValue([]),
    } as unknown as IJMAPClient;
  }

  let client: IJMAPClient;

  function openFolder(folderId: string, emails: Email[]) {
    useEmailStore.setState({
      mailboxes,
      accountMailboxes: {},
      viewingAccountId: null,
      selectedMailbox: folderId,
      selectedKeyword: null,
      isUnifiedView: false,
      unifiedRole: null,
      crossView: null,
      searchQuery: '',
      searchMailboxId: folderId,
      emails,
      selectedEmail: null,
      selectedEmailKeys: new Set(),
      threadEmailsCache: new Map(),
      processingReadStatus: new Set(),
      error: null,
    });
  }

  beforeEach(() => {
    clearAllHooks();
    client = makeClient();
    useAuthStore.setState({
      activeAccountId: 'acct',
      getClientForAccount: () => client as never,
    } as never);
    useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false, archiveMode: 'single' } as never);
  });

  afterEach(() => { clearAllHooks(); localStorage.clear(); });

  describe('moving to Trash notes where the mail was', () => {
    it('one message', async () => {
      openFolder('custom', [makeEmail('e1', { mailboxIds: { custom: true } })]);
      expect(await useEmailStore.getState().deleteEmail(client, 'e1')).toBe(true);
      expect(restoreTarget(useEmailStore.getState, { id: 'e1', mailboxIds: { trash: true } }, mailboxes, 'trash')).toBe('custom');
    });

    it('a selection', async () => {
      const a = makeEmail('a', { mailboxIds: { custom: true } });
      const b = makeEmail('b', { mailboxIds: { custom: true } });
      openFolder('custom', [a, b]);
      useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(a), emailKeyFor(b)]) });
      await useEmailStore.getState().batchDelete(client);
      expect(restoreTarget(useEmailStore.getState, { id: 'b', mailboxIds: { trash: true } }, mailboxes, 'trash')).toBe('custom');
    });
  });
});

describe('spam from viewer', () => {
  beforeAll(freshStores);

  // #695: with the unread quick-filter active, the push refresh drops the
  // now-read message from `emails` while it is still open in the viewer. Marking
  // it as spam must still reach the server (via `selectedEmail`) - and when the
  // message is nowhere to be found, fail loudly instead of letting the caller
  // show a success toast.

  function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
    return {
      id: 'inbox',
      name: 'Inbox',
      sortOrder: 0,
      totalEmails: 1,
      unreadEmails: 0,
      totalThreads: 1,
      unreadThreads: 0,
      myRights: {
        mayReadItems: true,
        mayAddItems: true,
        mayRemoveItems: true,
        maySetSeen: true,
        maySetKeywords: true,
        mayCreateChild: true,
        mayRename: true,
        mayDelete: true,
        maySubmit: true,
      },
      isSubscribed: true,
      isShared: false,
      ...overrides,
    } as Mailbox;
  }

  function makeEmail(overrides: Partial<Email> = {}): Email {
    return {
      id: 'email-1',
      threadId: 'thread-1',
      subject: 'Hi',
      receivedAt: new Date().toISOString(),
      keywords: { $seen: true },
      mailboxIds: { inbox: true },
      ...overrides,
    } as Email;
  }

  describe('markAsSpam from the viewer after the list dropped the message (#695)', () => {
    let client: IJMAPClient;

    beforeEach(() => {
      client = {
        markAsSpam: vi.fn().mockResolvedValue(undefined),
      } as unknown as IJMAPClient;

      useAuthStore.setState({
        activeAccountId: 'account-a',
        getClientForAccount: (id: string) => (id === 'account-a' ? client : undefined) as never,
      } as never);
      useSettingsStore.setState({ deleteAction: 'trash' } as never);

      useEmailStore.setState({
        isUnifiedView: false,
        unifiedRole: null,
        viewingAccountId: null,
        selectedMailbox: 'inbox',
        mailboxes: [
          makeMailbox({ id: 'inbox', role: 'inbox' }),
          makeMailbox({ id: 'junk', name: 'Junk', role: 'junk', totalEmails: 0, totalThreads: 0 }),
        ],
        accountMailboxes: {},
        emails: [],
        selectedEmail: makeEmail({ id: 'e1' }),
        spamUndoCache: new Map(),
      });
    });

    it('falls back to selectedEmail when the list no longer holds the message', async () => {
      await useEmailStore.getState().markAsSpam(client, 'e1');

      expect(client.markAsSpam).toHaveBeenCalledWith('e1', undefined, false);
      expect(useEmailStore.getState().spamUndoCache.get('e1')).toMatchObject({
        emailId: 'e1',
        originalMailboxId: 'inbox',
      });
    });

    it('rejects when the message is neither listed nor selected', async () => {
      await expect(useEmailStore.getState().markAsSpam(client, 'missing')).rejects.toThrow(/not found/i);
      expect(client.markAsSpam).not.toHaveBeenCalled();
    });
  });
});

describe('batch spam', () => {
  beforeAll(freshStores);

  // Batch spam / not-spam must route each message through its own account, like
  // the single-message actions. The batch used the active client and the
  // selected folder's account for everything: in a unified "All Junk" view other
  // accounts' messages went to the wrong inbox, and with no folder selected
  // (tag/unified views) mark-as-spam returned early while the caller showed a
  // success toast.

  function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
    return {
      id: 'inbox',
      name: 'Inbox',
      sortOrder: 0,
      totalEmails: 0,
      unreadEmails: 0,
      totalThreads: 0,
      unreadThreads: 0,
      myRights: {
        mayReadItems: true,
        mayAddItems: true,
        mayRemoveItems: true,
        maySetSeen: true,
        maySetKeywords: true,
        mayCreateChild: true,
        mayRename: true,
        mayDelete: true,
        maySubmit: true,
      },
      isSubscribed: true,
      isShared: false,
      ...overrides,
    };
  }

  function makeEmail(overrides: Partial<Email> = {}): Email {
    return {
      id: 'email-1',
      threadId: 'thread-1',
      subject: 'Hi',
      receivedAt: new Date().toISOString(),
      keywords: { $seen: true },
      mailboxIds: {},
      ...overrides,
    } as Email;
  }

  function makeClient() {
    return {
      markAsSpam: vi.fn().mockResolvedValue(undefined),
      undoSpam: vi.fn().mockResolvedValue(undefined),
    } as unknown as IJMAPClient;
  }

  describe('batch spam actions route per account', () => {
    let clientA: IJMAPClient;
    let clientB: IJMAPClient;

    const emailA = makeEmail({ id: 'same-id', sourceClientAccountId: 'account-a', sourceAccountId: 'account-a', mailboxIds: { 'a-junk': true } });
    const emailB = makeEmail({ id: 'same-id', sourceClientAccountId: 'account-b', sourceAccountId: 'account-b', mailboxIds: { 'b-junk': true }, keywords: {} });
    const emailB2 = makeEmail({ id: 'b-2', sourceClientAccountId: 'account-b', sourceAccountId: 'account-b', mailboxIds: { 'b-junk': true } });

    beforeEach(() => {
      clientA = makeClient();
      clientB = makeClient();
      useAuthStore.setState({
        activeAccountId: 'account-a',
        getClientForAccount: (id: string) =>
          (id === 'account-a' ? clientA : id === 'account-b' ? clientB : undefined) as never,
      } as never);
      useSettingsStore.setState({ deleteAction: 'trash' } as never);

      const aMailboxes = [
        makeMailbox({ id: 'a-inbox', role: 'inbox', accountId: 'account-a' }),
        makeMailbox({ id: 'a-junk', name: 'Junk', role: 'junk', totalEmails: 1, accountId: 'account-a' }),
      ];
      useEmailStore.setState({
        isUnifiedView: true,
        unifiedRole: 'junk',
        viewingAccountId: null,
        selectedMailbox: '',
        selectedKeyword: null,
        mailboxes: aMailboxes,
        accountMailboxes: {
          'account-a': aMailboxes,
          'account-b': [
            makeMailbox({ id: 'b-inbox', role: 'inbox', accountId: 'account-b' }),
            makeMailbox({ id: 'b-junk', name: 'Junk', role: 'junk', totalEmails: 2, unreadEmails: 1, accountId: 'account-b' }),
          ],
        },
        emails: [emailA, emailB, emailB2],
        threadEmailsCache: new Map(),
        selectedEmail: null,
        selectedEmailKeys: new Set([emailKeyFor(emailA), emailKeyFor(emailB)]),
        spamUndoCache: new Map(),
      } as never);
    });

    it('sends not-spam for each message to its own account and inbox', async () => {
      await useEmailStore.getState().batchUndoSpam(clientA, ['same-id']);

      expect(clientA.undoSpam).toHaveBeenCalledTimes(1);
      expect(clientA.undoSpam).toHaveBeenCalledWith('same-id', 'a-inbox', 'account-a');
      expect(clientB.undoSpam).toHaveBeenCalledTimes(1);
      expect(clientB.undoSpam).toHaveBeenCalledWith('same-id', 'b-inbox', 'account-b');

      const state = useEmailStore.getState();
      // Only the selected messages leave the list, not an unselected one.
      expect(state.emails.map(e => emailKeyFor(e))).toEqual([emailKeyFor(emailB2)]);
      const bList = state.accountMailboxes['account-b'];
      expect(bList.find(m => m.id === 'b-junk')).toMatchObject({ totalEmails: 1, unreadEmails: 0 });
      expect(bList.find(m => m.id === 'b-inbox')).toMatchObject({ totalEmails: 1, unreadEmails: 1 });
    });

    it('marks as spam with no folder selected instead of returning early', async () => {
      useEmailStore.setState({ unifiedRole: 'inbox' } as never);

      await useEmailStore.getState().batchMarkAsSpam(clientA, ['same-id']);

      expect(clientA.markAsSpam).toHaveBeenCalledWith('same-id', 'account-a', false);
      expect(clientB.markAsSpam).toHaveBeenCalledWith('same-id', 'account-b', false);
    });

    it('throws when one account fails and keeps that message listed', async () => {
      (clientB.undoSpam as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('notUpdated'));

      await expect(useEmailStore.getState().batchUndoSpam(clientA, ['same-id'])).rejects.toThrow('notUpdated');

      const keys = useEmailStore.getState().emails.map(e => emailKeyFor(e));
      expect(keys).toEqual([emailKeyFor(emailB), emailKeyFor(emailB2)]);
    });

    it('throws when none of the ids are found', async () => {
      useEmailStore.setState({ selectedEmailKeys: new Set() } as never);
      await expect(useEmailStore.getState().batchMarkAsSpam(clientA, ['missing'])).rejects.toThrow(/not found/i);
      expect(clientA.markAsSpam).not.toHaveBeenCalled();
    });
  });

  describe('markAsSpam without a known source folder', () => {
    it('still moves the message instead of reporting success for nothing', async () => {
      const client = makeClient();
      useAuthStore.setState({
        activeAccountId: 'account-a',
        getClientForAccount: () => client as never,
      } as never);
      useSettingsStore.setState({ deleteAction: 'trash' } as never);
      useEmailStore.setState({
        isUnifiedView: false,
        unifiedRole: null,
        viewingAccountId: null,
        selectedKeyword: null,
        selectedMailbox: 'gone',
        mailboxes: [makeMailbox({ id: 'a-junk', role: 'junk' })],
        accountMailboxes: {},
        emails: [makeEmail({ id: 'e1' })],
        selectedEmail: null,
        spamUndoCache: new Map(),
      } as never);

      await useEmailStore.getState().markAsSpam(client, 'e1');

      expect(client.markAsSpam).toHaveBeenCalledWith('e1', undefined, false);
      expect(useEmailStore.getState().spamUndoCache.has('e1')).toBe(false);
    });
  });
});

describe('undo spam reload', () => {
  beforeAll(freshStores);

  // "Not spam" reloads the list on screen once the server answers. When the
  // user opened another folder meanwhile, that folder is the list on screen:
  // the folder the action started in must not take its place.

  function folder(id: string, role: string): Mailbox {
    return {
      id, name: id, role, sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
      myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true },
      isSubscribed: true, isShared: false,
    } as Mailbox;
  }

  function row(id: string, mailboxId: string): Email {
    return { id, threadId: `t-${id}`, subject: id, receivedAt: '2026-10-01T00:00:00Z', keywords: {}, mailboxIds: { [mailboxId]: true }, from: [], to: [], preview: '', size: 1, hasAttachment: false } as Email;
  }

  let client: ClientDouble;

  beforeEach(() => {
    client = makeClientDouble({
      getEmails: async (mailboxId?: string) => ({ emails: [row(`${mailboxId}-mail`, mailboxId ?? '')], hasMore: false, total: 1 }),
    });
    useAuthStore.setState({ activeAccountId: 'login-a', client } as never);
    useSettingsStore.setState({ emailsPerPage: 25 } as never);
    useEmailStore.setState({
      isUnifiedView: false, unifiedRole: null, crossView: null, viewingAccountId: null, selectedKeyword: null,
      isScheduledView: false, selectedMailbox: 'junk', searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
      emails: [row('x', 'junk')], mailboxes: [folder('inbox', 'inbox'), folder('junk', 'junk')],
      spamUndoCache: new Map(), selectedEmailKeys: new Set(), listOrder: [],
    });
  });

  describe('undoSpam after the user opened another folder', () => {
    it('leaves the folder opened meanwhile on screen', async () => {
      let answer!: () => void;
      client.undoSpam.mockImplementation(() => new Promise<void>((resolve) => { answer = resolve; }));
      const done = useEmailStore.getState().undoSpam(client, 'x');
      await vi.waitFor(() => expect(client.undoSpam).toHaveBeenCalled());

      // The user opens the Inbox while the server works.
      useEmailStore.setState({ selectedMailbox: 'inbox' });
      await useEmailStore.getState().fetchEmails(client, 'inbox');
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['inbox-mail']);

      answer();
      await done;

      const state = useEmailStore.getState();
      expect({ selected: state.selectedMailbox, rows: state.emails.map((e) => e.id) })
        .toEqual({ selected: 'inbox', rows: ['inbox-mail'] });
    });
  });

  describe('Delete during all-folders search (#2175)', () => {
    it('moves a message in both Trash and Inbox to Trash identically whether search started from Trash or Inbox', async () => {
      const dual: Email = {
        ...row('dual-1', 'inbox'),
        mailboxIds: { inbox: true, trash: true },
      };
      const mailboxes = [folder('inbox', 'inbox'), folder('trash', 'trash')];
      useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);

      for (const priorFolder of ['trash', 'inbox']) {
        client.moveToTrash.mockClear();
        client.removeEmailsFromMailbox.mockClear();
        useEmailStore.setState({
          isUnifiedView: false, unifiedRole: null, crossView: null, viewingAccountId: null, selectedKeyword: null,
          isScheduledView: false, selectedMailbox: priorFolder,
          searchQuery: 'invoice', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '*',
          emails: [dual], mailboxes, selectedEmailKeys: new Set(),
        });

        const ok = await useEmailStore.getState().deleteEmail(client, 'dual-1');
        expect(ok).toBe(true);
        expect(client.moveToTrash).toHaveBeenCalledTimes(1);
        expect(client.removeEmailsFromMailbox).not.toHaveBeenCalled();
      }
    });

    it('still leaves Trash when the search is explicitly scoped to Trash', async () => {
      const dual: Email = {
        ...row('dual-2', 'inbox'),
        mailboxIds: { inbox: true, trash: true },
      };
      const mailboxes = [folder('inbox', 'inbox'), folder('trash', 'trash')];
      useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);
      client.moveToTrash.mockClear();
      client.removeEmailsFromMailbox.mockClear();
      useEmailStore.setState({
        isUnifiedView: false, unifiedRole: null, crossView: null, viewingAccountId: null, selectedKeyword: null,
        isScheduledView: false, selectedMailbox: 'inbox',
        searchQuery: 'invoice', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: 'trash',
        emails: [dual], mailboxes, selectedEmailKeys: new Set(),
      });

      const ok = await useEmailStore.getState().deleteEmail(client, 'dual-2');
      expect(ok).toBe(true);
      expect(client.removeEmailsFromMailbox).toHaveBeenCalledWith(['dual-2'], 'trash', undefined);
      expect(client.moveToTrash).not.toHaveBeenCalled();
    });
  });

  describe('Delete leaving Trash across two accounts when second fails (#2173)', () => {
    it('removes first account rows, shows error for second, and offers Undo for the first', async () => {
      const acc1Trash = { ...folder('trash-1', 'trash'), accountId: 'a1', totalEmails: 3, unreadEmails: 1 } as Mailbox;
      const acc1Inbox = { ...folder('inbox-1', 'inbox'), accountId: 'a1', totalEmails: 2, unreadEmails: 1 } as Mailbox;
      const acc2Trash = { ...folder('trash-2', 'trash'), accountId: 'a2', totalEmails: 4, unreadEmails: 1 } as Mailbox;
      const acc2Inbox = { ...folder('inbox-2', 'inbox'), accountId: 'a2', totalEmails: 2, unreadEmails: 1 } as Mailbox;

      const client1 = makeClientDouble({
        getAccountId: () => 'a1',
        removeEmailsFromMailbox: vi.fn().mockResolvedValue(undefined),
        restoreEmails: vi.fn().mockResolvedValue(undefined),
      });
      const client2 = makeClientDouble({
        getAccountId: () => 'a2',
        removeEmailsFromMailbox: vi.fn().mockRejectedValue(new Error('Account 2 offline')),
        restoreEmails: vi.fn().mockResolvedValue(undefined),
      });

      const msg1: Email = {
        ...row('m1', 'trash-1'),
        mailboxIds: { 'trash-1': true, 'inbox-1': true },
        sourceClientAccountId: 'login-1',
        sourceAccountId: 'a1',
      };
      const msg2: Email = {
        ...row('m2', 'trash-2'),
        mailboxIds: { 'trash-2': true, 'inbox-2': true },
        sourceClientAccountId: 'login-2',
        sourceAccountId: 'a2',
      };

      useToastStore.setState({ toasts: [] });
      useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false, confirmBulkDelete: false, confirmDelete: false } as never);
      useAuthStore.setState({
        activeAccountId: 'login-1',
        client: client1,
        getClientForAccount: (id: string) => (id === 'login-1' ? client1 : id === 'login-2' ? client2 : undefined),
      } as never);
      useEmailStore.setState({
        isUnifiedView: true,
        unifiedRole: 'trash',
        selectedMailbox: '__unified_trash__',
        viewingAccountId: null,
        selectedKeyword: null,
        crossView: null,
        searchQuery: '',
        searchFilters: { ...DEFAULT_SEARCH_FILTERS },
        searchMailboxId: '',
        mailboxes: [acc1Inbox, acc1Trash],
        accountMailboxes: {
          'login-1': [acc1Inbox, acc1Trash],
          'login-1|a1': [acc1Inbox, acc1Trash],
          'login-2': [acc2Inbox, acc2Trash],
          'login-2|a2': [acc2Inbox, acc2Trash],
        },
        emails: [msg1, msg2],
        selectedEmailKeys: new Set([emailKeyFor(msg1), emailKeyFor(msg2)]),
      } as never);

      await deleteMessages(useEmailStore.getState, useEmailStore.setState, {
        client: client1,
        disableThreading: true,
        confirm: async () => true,
        t: (k, v) => (v ? `${k} ${JSON.stringify(v)}` : k),
        tRemove: (k) => k,
        undo: { undo: 'Undo', undone: 'Undone', failed: 'Undo failed' } as never,
      });

      // Account 1 row removed, Account 2 row remains in list to match server state
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['m2']);
      // Account 1 Trash counter decremented (active account lives in state.mailboxes); Account 2 Trash counter untouched
      expect(useEmailStore.getState().mailboxes.find((m) => m.id === 'trash-1')?.totalEmails).toBe(2);
      expect(useEmailStore.getState().accountMailboxes['login-2'].find((m) => m.id === 'trash-2')?.totalEmails).toBe(4);
      // Error toast shown for Account 2 WITH Undo action for Account 1
      const toasts = useToastStore.getState().toasts;
      expect(toasts).toHaveLength(1);
      expect(toasts[0].type).toBe('error');
      expect(toasts[0].title).toContain('notifications.some_not_deleted {"count":1}');
      expect(toasts[0].action?.label).toBe('Undo');
      // Undo restores only Account 1's row
      await toasts[0].action?.onClick();
      expect(client1.restoreEmails).toHaveBeenCalledTimes(1);
      expect(client1.restoreEmails).toHaveBeenCalledWith(
        [expect.objectContaining({ id: 'm1', mailboxIds: { 'trash-1': true, 'inbox-1': true } })],
        'a1',
      );
      expect(client2.restoreEmails).not.toHaveBeenCalled();
    });
  });
});
