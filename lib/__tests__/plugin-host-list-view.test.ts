import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';
import type { IJMAPClient } from '../jmap/client-interface';
import type { Email, Mailbox } from '../jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { DEFAULT_SEARCH_FILTERS } from '../jmap/search-utils';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { PERM_PER_METHOD, dispatchApiCall } from '../plugin-sandbox/host-api';
import { resetPluginRateLimits } from '../plugin-sandbox/host-api-input';
import { snapshotHostFeatures } from '../plugin-sandbox/host-features';
import { withAssistantRuntime } from '../plugin-sandbox/assistant/runtime';
import { MAX_LIST_VIEWS_PER_MINUTE } from '../plugin-sandbox/assistant/l';
import { MAX_LIST_VIEW_ROWS, MAX_LIST_VIEW_SELECTION, type MailListView } from '../plugin-sandbox/assistant/l.types';

// api.email.getListView: the message list on screen, for the assistant.
// Its folder, the search or filter in effect, the first rows in the user's
// order and the ticked rows, from what the app has loaded.

const READER = {
  id: 'reader', name: 'Reader', version: '1.0.0', author: 'test', description: '',
  type: 'hook', permissions: ['email:read'], grantedPermissions: ['email:read'], entrypoint: 'index.js',
  enabled: true, status: 'running', settings: {},
} as InstalledPlugin;
const view = (plugin = READER) => dispatchApiCall(plugin, 'email.getListView', []) as Promise<MailListView>;

const MAILBOXES = [
  { id: 'inbox', name: 'Inbox', role: 'inbox' },
  { id: 'team:inbox', originalId: 'inbox', name: 'Team inbox', role: 'inbox', isShared: true, accountId: 'team' },
] as unknown as Mailbox[];
const row = (id: string, extra: Partial<Email> = {}) => ({
  id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: {}, from: [{ name: 'Ada', email: 'ada@example.org' }], to: [],
  subject: `Mail ${id}`, receivedAt: '2026-12-01T10:00:00Z', preview: 'Hello', hasAttachment: false, size: 10, ...extra,
} as unknown as Email);

const client = { getAccountId: () => 'me' } as unknown as IJMAPClient;
const other = { getAccountId: () => 'other' } as unknown as IJMAPClient;
const RESET = {
  emails: [] as Email[], mailboxes: MAILBOXES, selectedMailbox: 'inbox', selectedEmail: null, selectedEmailKeys: new Set<string>(), threadEmailsCache: new Map(),
  searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', selectedKeyword: null, isUnifiedView: false,
  totalEmails: 0, hasMoreEmails: false, viewingAccountId: null,
};

beforeEach(() => {
  resetPluginRateLimits();
  useAuthStore.setState({ client, getClientForAccount: (id: string) => (id === 'login2' ? other : null) } as never);
  useEmailStore.setState(RESET as never);
});

afterEach(() => {
  useAuthStore.setState({ client: null });
  useEmailStore.setState(RESET as never);
});

describe('api.email.getListView', () => {
  it('names the open folder and hands over its rows in the list\'s order, read or unread', async () => {
    useEmailStore.setState({ emails: [row('b'), row('a', { keywords: { $seen: true, $flagged: true } as never })], totalEmails: 3420, hasMoreEmails: true, selectedEmail: row('a') } as never);
    const out = await view();
    expect(out).toMatchObject({ view: 'folder', folder: { id: 'inbox', name: 'Inbox', role: 'inbox' }, search: null, total: 3420, hasMore: true, openEmailId: 'a', ownAccountId: 'me', selection: [], selectedTotal: 0 });
    expect(out.tag).toBeUndefined();
    expect(out.rows.map((r) => r.id)).toEqual(['b', 'a']);
    expect(out.rows[0]).toMatchObject({ accountId: 'me', subject: 'Mail b', from: [{ name: 'Ada', email: 'ada@example.org' }], receivedAt: '2026-12-01T10:00:00Z', keywords: [] });
    expect(out.rows[1].keywords).toEqual(['$seen', '$flagged']);
    // Summaries: no body.
    expect(out.rows[0]).not.toHaveProperty('text');
  });

  it('hands over at most 40 rows and still says how many the list has', async () => {
    useEmailStore.setState({ emails: Array.from({ length: 90 }, (_, i) => row(`e${i}`)), totalEmails: 0 } as never);
    const out = await view();
    expect(out.rows).toHaveLength(MAX_LIST_VIEW_ROWS);
    expect(out.rows[0].id).toBe('e0');
    // Never fewer than the app has loaded.
    expect(out.total).toBe(90);
  });

  it('says which search and filters are in effect', async () => {
    useEmailStore.setState({
      emails: [row('a')], searchQuery: ' invoice ', totalEmails: 12,
      searchFilters: { ...DEFAULT_SEARCH_FILTERS, from: 'ada', isUnread: true, hasAttachment: false, dateAfter: '2026-01-01', untagged: true, pluginFilter: { pluginId: 'p', label: 'Parcels', filter: {} } },
    } as never);
    const out = await view();
    expect(out.view).toBe('search');
    expect(out.search).toEqual({ text: 'invoice', from: 'ada', after: '2026-01-01', unread: true, hasAttachment: false, untagged: true, plugin: 'Parcels', allFolders: true });
    // A search inside the open folder keeps the folder.
    useEmailStore.setState({ searchMailboxId: 'inbox', searchFilters: { ...DEFAULT_SEARCH_FILTERS } } as never);
    expect((await view()).search).toEqual({ text: 'invoice', allFolders: false });
    expect((await view()).folder?.id).toBe('inbox');
  });

  it('names the tag of a tag view and the unified inbox, which have no folder', async () => {
    useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] } as never);
    useEmailStore.setState({ emails: [row('a')], selectedKeyword: 'work' } as never);
    expect(await view()).toMatchObject({ view: 'tag', folder: null, tag: { id: 'work', label: 'Work' } });
    useEmailStore.setState({ selectedKeyword: null, isUnifiedView: true } as never);
    expect(await view()).toMatchObject({ view: 'unified', folder: null, search: null });
  });

  it('names the account of a shared folder and of its rows', async () => {
    useEmailStore.setState({ emails: [row('s', { sourceAccountId: 'team' })], selectedMailbox: 'team:inbox' } as never);
    const out = await view();
    expect(out.folder).toEqual({ id: 'team:inbox', name: 'Team inbox', role: 'inbox', accountId: 'team' });
    expect(out.rows[0].accountId).toBe('team');
    expect(out.ownAccountId).toBe('me');
  });

  it('hands over the ticked rows, at most 50, and counts them all', async () => {
    const rows = Array.from({ length: 70 }, (_, i) => row(`e${i}`));
    useEmailStore.setState({ emails: rows, selectedEmailKeys: new Set(rows.map((r) => r.id)) } as never);
    const out = await view();
    expect(out.selection).toHaveLength(MAX_LIST_VIEW_SELECTION);
    expect(out.selectedTotal).toBe(70);
    expect(out.selection[0]).toMatchObject({ id: 'e0', subject: 'Mail e0' });
    useEmailStore.setState({ selectedEmailKeys: new Set(['e3']) } as never);
    expect((await view()).selection.map((r) => r.id)).toEqual(['e3']);
  });

  it('leaves out rows of another connected login, which this login can not read', async () => {
    const foreign = row('x', { sourceClientAccountId: 'login2', sourceAccountId: 'acc-2' });
    useEmailStore.setState({ emails: [row('a'), foreign], selectedEmailKeys: new Set(['a', 'login2/acc-2:x']), totalEmails: 2 } as never);
    const out = await view();
    expect(out.rows.map((r) => r.id)).toEqual(['a']);
    expect(out.selection.map((r) => r.id)).toEqual(['a']);
    expect(out.total).toBe(2);
    expect(out.selectedTotal).toBe(2);
  });

  it('asks the server for nothing', async () => {
    const spy = { getAccountId: vi.fn(() => 'me'), getEmails: vi.fn(), getMailboxes: vi.fn(), request: vi.fn() };
    useAuthStore.setState({ client: spy as unknown as IJMAPClient });
    useEmailStore.setState({ emails: [row('a')] } as never);
    await view();
    expect(spy.getEmails).not.toHaveBeenCalled();
    expect(spy.getMailboxes).not.toHaveBeenCalled();
    expect(spy.request).not.toHaveBeenCalled();
  });

  it('needs email:read and a session', async () => {
    expect(PERM_PER_METHOD['email.getListView']).toBe('email:read');
    const without = { ...READER, permissions: [], grantedPermissions: [] } as InstalledPlugin;
    await expect(view(without)).rejects.toThrow(/lacks permission "email:read"/);
    useAuthStore.setState({ client: null });
    await expect(view()).rejects.toThrow(/no active session/);
  });

  it('stops a plugin that reads it without end', async () => {
    for (let i = 0; i < MAX_LIST_VIEWS_PER_MINUTE; i += 1) await view();
    await expect(view()).rejects.toThrow(/too many reads/);
  });

  it('is announced in api.host.features and on the plugin api', async () => {
    expect(snapshotHostFeatures()).toMatchObject({ listView: true });
    const calls: unknown[][] = [];
    const api = withAssistantRuntime({ email: {} as Record<string, () => unknown> }, async (method, args) => { calls.push([method, args]); return null; });
    api.email.getListView();
    expect(calls).toEqual([['email.getListView', []]]);
  });
});
