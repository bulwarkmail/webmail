import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { clearAllHooks } from '@/lib/plugin-hooks';

const box = (id: string, role: string, account = 'own') => ({
  id, originalId: id.split(':').at(-1), name: role, role, isShared: id.includes(':'), accountId: account,
  sortOrder: 0, totalEmails: 2, unreadEmails: 0, totalThreads: 2, unreadThreads: 0, isSubscribed: true, myRights: {},
}) as unknown as Mailbox;
const rest = [box('a', 'inbox'), box('j', 'junk')];
const all = [...rest, box('p', 'projects'), box('b:p', 'projects', 'b')];
const mail = (id: string, folder: string) => ({
  id, threadId: `t${id}`, subject: `${folder} ${id}`, receivedAt: '2026-11-11T10:00:00Z', keywords: {}, mailboxIds: { [folder]: true },
  from: [{ email: 'sam@example.org' }], to: [], size: 1, preview: '', hasAttachment: false,
}) as unknown as Email;

let folders: Mailbox[];
/** Runs while the server deletes a folder. */
let meanwhile: (() => void) | undefined;
/** A client whose folders hold two messages each. */
const makeClient = (account: string, label = '') => new Proxy({}, { get: (_target, name: string) => {
  if (name === 'then') return undefined;
  if (name === 'getAccountId') return () => account;
  if (name === 'getUsername') return () => 'me@example.org';
  if (name === 'getServerUrl') return () => 'https://mail.example';
  if (name === 'getSharedAccounts') return () => [];
  if (/^(keeps|has|is|supports|get(Session|MaxDelayedSend|AccountCapability))/.test(name)) return () => false;
  return async (folder: string) => {
    if (name === 'getAllMailboxesWithState') return { mailboxes: folders, states: {} };
    if (name === 'getEmails') return { emails: ['m1', 'm2'].map((id) => mail(id, `${label}${folder}`)), hasMore: false, total: 2 };
    if (name === 'deleteMailbox') meanwhile?.();
    return undefined;
  };
} }) as never;
let client: never;
const store = () => useEmailStore.getState();
const subjects = () => store().emails.map((email) => email.subject);
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
const open = (id: string) => {
  store().selectMailbox(id);
  useEmailStore.setState({ emails: [mail('m1', id), mail('m2', id)], selectedEmail: mail('m1', id) });
};

beforeEach(() => {
  folders = all; meanwhile = undefined;
  client = makeClient('own');
  const clients = new Map([['me', client], ['next', makeClient('next', 'next:')], ['b', makeClient('b', 'b:')]]);
  clearAllHooks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useAuthStore.setState({
    client, activeAccountId: 'me', isAuthenticated: true,
    getClientForAccount: ((id: string) => clients.get(id)) as never, getAllConnectedClients: (() => clients) as never,
  });
  useEmailStore.setState({
    ...useEmailStore.getInitialState(), mailboxes: all, accountMailboxes: { next: [...rest, box('p', 'projects')] },
    fetchTagCounts: vi.fn(), fetchAccountMailboxes: vi.fn(),
  } as never, true);
  open('p');
});
afterEach(() => { vi.restoreAllMocks(); clearAllHooks(); });

const showsInbox = async () => {
  expect(store().selectedEmail).toBeNull();
  expect(subjects()).not.toContain('p m1');
  await settled();
  expect(store().selectedMailbox).toBe('a');
  expect(store().selectedEmail).toBeNull();
  expect(subjects()).toEqual(['a m1', 'a m2']);
};

describe('the open folder goes away', () => {
  it('shows the inbox in its place, with no message open', async () => {
    folders = rest;
    await store().fetchMailboxes(client);
    await showsInbox();
  });

  it.each(['p', 'b:p'])('shows the inbox when the user deletes it, %s', async (id) => {
    open(id);
    await store().deleteMailbox(client, id);
    await showsInbox();
  });

  it('ends a search in it', async () => {
    useEmailStore.setState({ searchQuery: 'invoice' });
    folders = rest;
    await store().fetchMailboxes(client);
    expect(store().searchQuery).toBe('');
    await showsInbox();
  });

  it('leaves the folder alone that was opened meanwhile', async () => {
    meanwhile = () => {
      store().selectAccountMailbox('next', 'p');
      useEmailStore.setState({ emails: [mail('m3', 'p')], selectedEmail: mail('m3', 'p') });
    };
    await store().deleteMailbox(client, 'p');
    await settled();
    expect(store().mailboxes.some((folder) => folder.id === 'p')).toBe(false);
    expect(store().accountMailboxes.next.some((folder) => folder.id === 'p')).toBe(true);
    expect(store().selectedMailbox).toBe('p');
    expect(store().selectedEmail?.id).toBe('m3');
    expect(subjects()).toEqual(['p m3']);
  });

  it('keeps the message open while the folder is still there', async () => {
    await store().fetchMailboxes(client);
    await store().deleteMailbox(client, 'j');
    expect(store().selectedMailbox).toBe('p');
    expect(store().selectedEmail?.id).toBe('m1');
    expect(subjects()).toEqual(['p m1', 'p m2']);
  });

  it('keeps the list of a tag', async () => {
    useEmailStore.setState({ selectedKeyword: '$label:x' });
    folders = rest;
    await store().fetchMailboxes(client);
    await settled();
    expect(store().selectedEmail?.id).toBe('m1');
    expect(subjects()).toEqual(['p m1', 'p m2']);
  });
});
