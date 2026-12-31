import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { clearAllHooks } from '@/lib/plugin-hooks';

// "Not spam" and the Undo of a report bring a message back to where it was.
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
const makeClient = (account: string) => new Proxy({}, { get: (_t, name: string) => {
  if (name === 'then') return undefined;
  if (name === 'getAccountId') return () => account;
  if (name === 'getUsername') return () => `${account}@example.org`;
  if (name === 'getServerUrl') return () => `https://${account}.example`;
  if (/^(keeps|has|is|supports|get(Session|SharedAccounts|MaxDelayedSend|AccountCapability))/.test(name)) return () => (name === 'getSharedAccounts' ? [] : false);
  return async (...args: unknown[]) => {
    calls.push([`${account}.${name}`, args]);
    if (name === 'getAllMailboxesWithState') return { mailboxes: folders, states: {} };
    if (name === 'getEmails') return { emails: [mail('m1', account), mail('m2', account)], hasMore: false, total: 2 };
    return undefined;
  };
} }) as never;
let client: never;
let other: never;
const store = () => useEmailStore.getState();

beforeEach(() => {
  calls = []; folders = [...own, ...team];
  client = makeClient('own'); other = makeClient('else');
  clearAllHooks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useAuthStore.setState({
    client, activeAccountId: 'me', isAuthenticated: true,
    getClientForAccount: ((id: string) => ({ me: client, other }[id])) as never,
    getAllConnectedClients: (() => new Map([['me', client], ['other', other]])) as never,
  } as never);
  useEmailStore.setState({
    ...useEmailStore.getInitialState(), mailboxes: folders, accountMailboxes: { other: own.map((m) => ({ ...m, accountId: 'else' })) },
    selectedMailbox: 'team:a', emails: [mail('m1', 'team'), mail('m2', 'team')], selectedEmail: mail('m1', 'team'),
    fetchTagCounts: vi.fn(), fetchAccountMailboxes: vi.fn(),
  } as never, true);
});
afterEach(() => { vi.restoreAllMocks(); clearAllHooks(); });

describe('Not spam', () => {
  const undone = () => calls.filter(([name]) => name.endsWith('.undoSpam')).map(([name, args]) => [name, ...args.slice(0, 3)]);
  const open = (id: string, who: string, folder: string) => {
    store().selectMailbox(id);
    useEmailStore.setState({ emails: [mail('m1', who, folder)] } as never);
  };

  it('brings a message back to its inbox, whatever was marked before', async () => {
    open('p', 'own', 'p');
    await store().markAsSpam(client, 'm1', 'm1');
    open('team:j', 'team', 'j');
    await store().undoSpam(client, 'm1', 'm1');
    expect(undone()).toEqual([['own.undoSpam', 'm1', 'a', 'team']]);
  });

  it('brings a message back to the folder it was in', async () => {
    open('team:p', 'team', 'p');
    await store().markAsSpam(client, 'm1', 'm1');
    open('p', 'own', 'p');
    await store().markAsSpam(client, 'm1', 'm1');
    open('j', 'own', 'j');
    await store().undoSpam(client, 'm1', 'm1');
    open('team:j', 'team', 'j');
    await store().undoSpam(client, 'm1', 'm1');
    expect(undone()).toEqual([['own.undoSpam', 'm1', 'p', undefined], ['own.undoSpam', 'm1', 'p', 'team']]);
  });

  it('undoes a report where it was made', async () => {
    open('p', 'own', 'p');
    let record: string | undefined;
    await store().markAsSpam(client, 'm1', 'm1', { onRecord: (key) => { record = key; } });
    store().selectAccountMailbox('other', 'a');
    useEmailStore.setState({ emails: [mail('m1', 'else')] } as never);
    await store().undoSpam(client, 'm1', 'm1', { record });
    expect(undone()).toEqual([['own.undoSpam', 'm1', 'p', undefined]]);
  });

  const switchLogin = (folder: string) => {
    useAuthStore.setState({ client: other, activeAccountId: 'other' } as never);
    useEmailStore.setState({
      viewingAccountId: null, mailboxes: own.map((m) => ({ ...m, accountId: 'else' })), selectedMailbox: folder,
      emails: [mail('m1', 'else', folder)], selectedEmail: mail('m1', 'else', folder),
    } as never);
  };

  it('undoes a report where it was made, also later', async () => {
    open('p', 'own', 'p');
    let record: string | undefined;
    await store().markAsSpam(client, 'm1', 'm1', { onRecord: (key) => { record = key; } });
    switchLogin('a');
    await store().undoSpam(other, 'm1', 'm1', { record });
    expect(undone()).toEqual([['own.undoSpam', 'm1', 'p', undefined]]);
    expect(store().selectedEmail?.subject).toBe('else m1');
    expect(store().emails.map((e) => e.subject)).toContain('else m1');
  });

  it('brings a message back to its inbox after a switch', async () => {
    open('p', 'own', 'p');
    await store().markAsSpam(client, 'm1', 'm1');
    switchLogin('j');
    await store().undoSpam(other, 'm1', 'm1');
    expect(undone().map((call) => call.slice(0, 3))).toEqual([['else.undoSpam', 'm1', 'a']]);
  });

  it('undoes a report once', async () => {
    open('p', 'own', 'p');
    let record: string | undefined;
    await store().markAsSpam(client, 'm1', 'm1', { onRecord: (key) => { record = key; } });
    expect(await store().undoSpam(client, 'm1', 'm1', { record })).toBe(true);
    open('team:j', 'team', 'j');
    expect(await store().undoSpam(client, 'm1', 'm1', { record })).toBe(false);
    expect(undone()).toHaveLength(1);
  });

  it('undoes a report in the folder it was made in', async () => {
    store().selectAccountMailbox('other', 'p');
    useEmailStore.setState({ emails: [mail('m1', 'else', 'p')] } as never);
    let record: string | undefined;
    await store().markAsSpam(client, 'm1', 'm1', { onRecord: (key) => { record = key; } });
    store().selectAccountMailbox(null, 'a');
    useEmailStore.setState({ emails: [mail('m1', 'own')] } as never);
    await store().undoSpam(client, 'm1', 'm1', { record });
    expect(undone()).toEqual([['else.undoSpam', 'm1', 'p', undefined]]);
  });

  it('keeps stamped messages of different accounts apart even when emailKey is omitted', async () => {
    const ownStamped = { ...mail('m1', 'own', 'p'), sourceClientAccountId: 'me', sourceAccountId: 'own' } as Email;
    const teamStamped = { ...mail('m1', 'team', 'p'), sourceClientAccountId: 'me', sourceAccountId: 'team' } as Email;
    useEmailStore.setState({ isUnifiedView: true, unifiedRole: 'inbox', emails: [ownStamped], selectedEmail: ownStamped } as never);
    await store().markAsSpam(client, 'm1');
    useEmailStore.setState({ isUnifiedView: true, unifiedRole: 'inbox', emails: [teamStamped], selectedEmail: teamStamped } as never);
    await store().markAsSpam(client, 'm1');

    // Undoing from All Junk with full emailKey finds each message's own record.
    const ownJunk = { ...ownStamped, mailboxIds: { j: true } };
    const teamJunk = { ...teamStamped, mailboxIds: { j: true } };
    useEmailStore.setState({ isUnifiedView: true, unifiedRole: 'junk', emails: [ownJunk, teamJunk], selectedEmail: ownJunk } as never);
    await store().undoSpam(client, 'm1', 'me/own:m1');
    await store().undoSpam(client, 'm1', 'me/team:m1');
    expect(undone()).toEqual([['own.undoSpam', 'm1', 'p', 'own'], ['own.undoSpam', 'm1', 'p', 'team']]);
  });
});
