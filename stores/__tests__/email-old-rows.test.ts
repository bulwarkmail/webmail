import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClientDouble, type ClientDouble } from '@/lib/__tests__/helpers/client-double';
import { restoreAccount, snapshotAccount } from '@/lib/account-state-manager';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import type { Email } from '@/lib/jmap/types';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { saveTagEdit } from '@/lib/rename-tag';
import type { UnifiedAccountClient } from '@/lib/unified-mailbox';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { hasOldRows } from '@/stores/email/list-requests';
import { useSettingsStore } from '@/stores/settings-store';
import { UNIFIED_MAILBOX_IDS } from '@/lib/jmap/types';
import { makeEmail, makeMailbox } from './helpers/mail-rows';

// Opening another folder leaves the rows of the one before in the list until
// its own are in. They can't be used by then, and whatever brings the list of
// the open folder makes it usable again: a list that stays locked is worse.

const rows = (folder: string, count = 3) => Array.from({ length: count }, (_, i) => makeEmail({
  id: `${folder}-${i}`, threadId: `t-${folder}-${i}`, receivedAt: new Date(Date.UTC(2026, 10, 28, 0, -i)).toISOString(), mailboxIds: { [folder]: true },
}));
const folders = [
  makeMailbox({ id: 'inbox', role: 'inbox', accountId: 'me' }),
  makeMailbox({ id: 'projects', name: 'Projects', accountId: 'me' }),
  makeMailbox({ id: 'trash', role: 'trash', accountId: 'me' }),
];

let client: ClientDouble;
let next: Email[];
const store = () => useEmailStore.getState();
const isLocked = () => {
  store().clearSelection();
  store().selectAllEmails();
  const ticked = store().selectedEmailKeys.size;
  expect(ticked).toBe(hasOldRows(store()) ? 0 : store().emails.length);
  return hasOldRows(store());
};
const page = async () => ({ emails: next.map((email) => ({ ...email })), hasMore: false, total: next.length, state: 's1' });
const accounts = () => [{ accountId: 'login', accountLabel: 'Me', client, mailboxes: folders, clientAccountId: 'login', jmapAccountId: 'me' }] as unknown as UnifiedAccountClient[];

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  forgetFolderLists();
  clearAllHooks();
  next = rows('projects');
  client = makeClientDouble({
    getMailboxes: async () => folders, getEmails: page, searchEmails: page, advancedSearchEmails: page, queryEmails: page,
  });
  useAuthStore.setState({
    isAuthenticated: true, client, activeAccountId: 'login',
    getClientForAccount: ((id: string) => (id === 'login' || id === 'other' ? client : undefined)) as never,
    getAllConnectedClients: (() => new Map([['login', client]])) as never,
  });
  useSettingsStore.setState({ emailsPerPage: 50 } as never);
  useEmailStore.setState({
    ...useEmailStore.getInitialState(), mailboxes: folders, selectedMailbox: 'inbox', emails: rows('inbox'), totalEmails: 3,
    fetchTagCounts: vi.fn(async () => {}), fetchMailboxes: vi.fn(async () => {}), fetchAccountMailboxes: vi.fn(async () => {}),
  } as never, true);
});

describe('the list is usable again once it is in', () => {
  const open = (id: string) => () => store().selectMailbox(id);
  const failed = () => { for (const read of [client.getEmails, client.searchEmails, client.advancedSearchEmails]) read.mockRejectedValue(new Error('offline')); };

  it.each<[string, () => void, () => unknown]>([
    ['a folder', open('projects'), () => store().fetchEmails(client, 'projects')],
    ['a folder of another login', () => store().selectAccountMailbox('other', 'inbox'), () => store().fetchEmails(client, 'inbox')],
    ['a tag', () => store().selectKeyword('work'), () => store().fetchEmails(client)],
    ['the unified inbox', open(UNIFIED_MAILBOX_IDS.inbox), () => store().fetchUnifiedEmails(accounts(), 'inbox')],
    ['a view over all folders', open('__cross_all__'), () => store().fetchCrossView(accounts(), 'all')],
    ['a search', open('projects'), () => store().searchEmails(client, 'report')],
    ['a search with filters', open('projects'), () => { store().setSearchFilters({ from: 'sam' }); return store().advancedSearch(client); }],
    ['a refresh', open('projects'), () => store().refreshCurrentMailbox(client)],
    ['the inbox, as the folder just opened is deleted', open('projects'), async () => {
      await store().deleteMailbox(client, 'projects');
      await vi.waitFor(() => expect(store().emails).toHaveLength(3));
    }],
    ['a folder emptied before its list was in', open('projects'), async () => {
      await store().emptyMailbox(client, 'projects');
      expect(store().oldRows).toBe(false);
      await store().fetchEmails(client, 'projects');
    }],
  ])('%s', async (_what, leave, load) => {
    leave();
    expect(isLocked()).toBe(true);
    await load();
    expect(store().emails.map((email) => email.id)).toEqual(['projects-0', 'projects-1', 'projects-2']);
    expect(isLocked()).toBe(false);
  });

  it.each<[string, () => unknown]>([
    ['a folder', () => store().fetchEmails(client, 'projects')],
    ['a search', () => store().searchEmails(client, 'report')],
  ])('%s that can not be read, or is empty', async (_what, load) => {
    store().selectMailbox('projects');
    failed();
    await load();
    expect(store().emails).toEqual([]);
    expect(isLocked()).toBe(false);
    useEmailStore.setState({ emails: rows('projects') });
    expect(isLocked()).toBe(false);
  });

  it('a folder opened before', async () => {
    store().selectMailbox('projects');
    await store().fetchEmails(client, 'projects');
    store().selectMailbox('inbox');
    next = rows('inbox');
    await store().fetchEmails(client, 'inbox');
    store().selectMailbox('projects');
    expect(isLocked()).toBe(true);
    const read = store().fetchEmails(client, 'projects');
    expect(isLocked()).toBe(false);
    await read;
  });

  it('a refresh that brings the same message, and none of the many before it', async () => {
    const many = rows('inbox', 60);
    useEmailStore.setState({ emails: many, totalEmails: 60 });
    store().selectMailbox('projects');
    next = [many[0]];
    await store().refreshCurrentMailbox(client);
    expect(store().emails.map((email) => email.id)).toEqual(['inbox-0']);
    expect(isLocked()).toBe(false);
  });

  it('a login come back to, once its list was read again', async () => {
    store().selectMailbox('projects');
    snapshotAccount('login');
    restoreAccount('login');
    expect(isLocked()).toBe(true);
    await store().fetchEmails(client, 'projects', { background: true });
    expect(isLocked()).toBe(false);
  });
});

describe('the rows of the folder before stay locked', () => {
  beforeEach(() => { store().selectMailbox('projects'); });

  it('when all of them change', async () => {
    useEmailStore.setState({ emails: [rows('inbox')[0]] });
    await store().markAsRead(client, 'inbox-0', true, 'inbox-0');
    expect(store().emails[0].keywords.$seen).toBe(true);
    expect(isLocked()).toBe(true);
  });

  it('when a plugin draws them anew', async () => {
    emailHooks.onEmailsFetched.register('test', (emails: unknown) => (emails as Email[]).map((email) => ({ ...email })));
    const before = store().emails;
    window.dispatchEvent(new Event('plugin:rerender-fetched-emails'));
    await vi.waitFor(() => expect(store().emails).not.toBe(before));
    expect(isLocked()).toBe(true);
  });
});

describe('a list that is right is not locked', () => {
  it('by a click on its own folder', () => {
    store().selectMailbox('inbox');
    expect(isLocked()).toBe(false);
  });

  it('by renaming its tag', async () => {
    useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'red' }] } as never);
    store().selectKeyword('work');
    await store().fetchEmails(client);
    client.migrateKeyword.mockResolvedValue({ migrated: 3, refused: 0 });
    await saveTagEdit(client, 'work', { id: 'job', label: 'Job', color: 'red' } as never);
    expect(store().selectedKeyword).toBe('job');
    expect(isLocked()).toBe(false);
  });
});
