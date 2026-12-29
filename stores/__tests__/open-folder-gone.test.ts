import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { clearAllHooks } from '@/lib/plugin-hooks';

// Two accounts of one login with the same ids: its own and a team's.
const box = (id: string, role: string, team = false) => ({
  id: team ? `team:${id}` : id, originalId: id, name: role, role, isShared: team, accountId: team ? 'team' : 'own',
  sortOrder: 0, totalEmails: 2, unreadEmails: 0, totalThreads: 2, unreadThreads: 0, isSubscribed: true, myRights: {},
}) as unknown as Mailbox;
const own = [box('a', 'inbox'), box('j', 'junk'), box('p', 'projects')];
const team = [box('a', 'inbox', true), box('j', 'junk', true), box('p', 'projects', true)];
const mail = (id: string, who: string, folder = 'a') => ({
  id, threadId: `t${id}`, subject: `${who} ${id}`, receivedAt: '2026-11-11T10:00:00Z', keywords: {}, mailboxIds: { [folder]: true },
  from: [{ email: 's@example.org' }], to: [], size: 1, preview: '', hasAttachment: false,
}) as unknown as Email;

let folders: Mailbox[];
let calls: Array<[string, unknown[]]>;
let meanwhile: (() => void) | undefined;
const makeClient = (account: string, server = account) => new Proxy({}, { get: (_t, name: string) => {
  if (name === 'then') return undefined;
  if (name === 'getAccountId') return () => account;
  if (name === 'getUsername') return () => `${account}@example.org`;
  if (name === 'getServerUrl') return () => `https://${server}.example`;
  if (/^(keeps|has|is|supports|get(Session|SharedAccounts|MaxDelayedSend|AccountCapability))/.test(name)) return () => (name === 'getSharedAccounts' ? [] : false);
  return async (...args: unknown[]) => {
    calls.push([`${account}.${name}`, args]);
    if (name === 'getAllMailboxesWithState') return { mailboxes: folders, states: {} };
    if (name === 'getEmails') return { emails: [mail('m1', account), mail('m2', account)], hasMore: false, total: 2 };
    if (name === 'deleteMailbox') meanwhile?.();
    return undefined;
  };
} }) as never;
let client: never;
let other: never;
let owner: never;
const store = () => useEmailStore.getState();
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  calls = []; folders = [...own, ...team];
  meanwhile = undefined;
  client = makeClient('own'); other = makeClient('else'); owner = makeClient('team', 'own');
  clearAllHooks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useAuthStore.setState({
    client, activeAccountId: 'me', isAuthenticated: true,
    getClientForAccount: ((id: string) => ({ me: client, other, owner }[id])) as never,
    getAllConnectedClients: (() => new Map([['me', client], ['other', other], ['owner', owner]])) as never,
  } as never);
  useEmailStore.setState({
    ...useEmailStore.getInitialState(), mailboxes: folders, accountMailboxes: { other: own.map((m) => ({ ...m, accountId: 'else' })) },
    selectedMailbox: 'team:a', emails: [mail('m1', 'team'), mail('m2', 'team')], selectedEmail: mail('m1', 'team'),
    fetchTagCounts: vi.fn(), fetchAccountMailboxes: vi.fn(),
  } as never, true);
});
afterEach(() => { vi.restoreAllMocks(); clearAllHooks(); });

const showsInbox = () => {
  expect(store().selectedMailbox).toBe('a');
  expect(store().selectedEmail).toBeNull();
  expect(store().emails.map((e) => e.subject)).toEqual(['own m1', 'own m2']);
};

describe('the open folder goes away', () => {
  it('shows the inbox in its place, with no message open', async () => {
    folders = own;
    const refreshed = store().fetchMailboxes(client);
    await refreshed;
    expect(store().selectedEmail).toBeNull();
    expect(store().emails.filter((e) => e.subject?.startsWith('team'))).toEqual([]);
    await settled();
    showsInbox();
  });

  it('shows the own inbox also when the owner of a shared folder is signed in', async () => {
    useEmailStore.setState({ accountMailboxes: {} } as never);
    await store().deleteMailbox(client, 'team:a');
    await settled();
    showsInbox();
  });

  it('shows the inbox when the user deletes it', async () => {
    await store().deleteMailbox(client, 'team:a');
    expect(store().selectedEmail).toBeNull();
    expect(store().emails.filter((e) => e.subject?.startsWith('team'))).toEqual([]);
    await settled();
    showsInbox();
  });

  it('ends a search in it', async () => {
    useEmailStore.setState({ searchQuery: 'invoice', emails: [mail('m2', 'team')] } as never);
    folders = own;
    await store().fetchMailboxes(client);
    await settled();
    expect(store().searchQuery).toBe('');
    showsInbox();
  });

  it("leaves another login's folder alone that was opened meanwhile", async () => {
    store().selectMailbox('p');
    meanwhile = () => {
      store().selectAccountMailbox('other', 'p');
      useEmailStore.setState({ emails: [mail('m1', 'else', 'p')], selectedEmail: mail('m1', 'else', 'p') } as never);
    };
    await store().deleteMailbox(client, 'p');
    await settled();
    expect(store().mailboxes.some((m) => m.id === 'p')).toBe(false);
    expect(store().accountMailboxes.other.some((m) => m.id === 'p')).toBe(true);
    expect(store().selectedMailbox).toBe('p');
    expect(store().selectedEmail?.subject).toBe('else m1');
  });

  it('keeps the message open while the folder is still there', async () => {
    await store().fetchMailboxes(client);
    await store().deleteMailbox(client, 'j');
    expect(store().selectedMailbox).toBe('team:a');
    expect(store().selectedEmail?.subject).toBe('team m1');
    expect(store().emails).toHaveLength(2);
  });

  it('keeps the list of a tag', async () => {
    useEmailStore.setState({ selectedKeyword: '$label:x' } as never);
    folders = own;
    await store().fetchMailboxes(client);
    await settled();
    expect(store().selectedEmail?.subject).toBe('team m1');
    expect(store().emails).toHaveLength(2);
  });
});
