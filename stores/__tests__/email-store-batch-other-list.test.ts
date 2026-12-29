import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import { useAuthStore } from '../auth-store';
import { bumpStoreEpoch } from '@/lib/store-epoch';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import type { Email, Mailbox } from '@/lib/jmap/types';

// Several messages are on their way to Trash or another folder when another list opens.
// Ids are the same in every account, so its rows can carry the ids that just went.
const box = (id: string, role: string, shared = false): Mailbox => ({
  id: shared ? `team:${id}` : id, originalId: id, name: role, role, accountId: shared ? 'team' : 'own', isShared: shared,
  sortOrder: 0, totalEmails: 10, unreadEmails: 0, totalThreads: 10, unreadThreads: 0, isSubscribed: true,
} as unknown as Mailbox);
const boxes = [box('a', 'inbox'), box('b', 'trash'), box('c', 'archive'), box('a', 'inbox', true), box('b', 'trash', true)];
const rows = (word: string): Email[] => ['m1', 'm2', 'm3'].map((id) => ({
  id, threadId: `t-${id}`, subject: `${word} ${id}`, receivedAt: '2026-11-11T10:00:00Z', keywords: { $seen: true }, mailboxIds: { a: true },
} as unknown as Email));

const store = () => useEmailStore.getState();
const total = (id: string) => store().mailboxes.find((m) => m.id === id)?.totalEmails;
let arrived: () => void;
const batchMoveEmails = vi.fn((..._args: unknown[]) => new Promise<void>((resolve) => { arrived = resolve; }));
const client = {
  getAccountId: () => 'own', batchMoveEmails, getMailboxes: async () => boxes,
  getEmails: async () => ({ emails: store().emails, hasMore: false, total: 3 }),
} as never;

/** The shared Inbox opens, with a message ticked and one in the reader. */
function openTeam() {
  store().selectMailbox('team:a');
  const team = rows('team');
  useEmailStore.setState({ emails: team, selectedEmailKeys: new Set(['m1']), selectedEmail: team[1] });
}
const shown = () => [store().emails.map((e) => e.subject), [...store().selectedEmailKeys], store().selectedEmail?.subject];
const TEAM = [['team m1', 'team m2', 'team m3'], ['m1'], 'team m2'];

beforeEach(() => {
  clearAllHooks();
  batchMoveEmails.mockClear();
  useAuthStore.setState({ client, activeAccountId: 'me', getClientForAccount: () => client } as never);
  useEmailStore.setState({
    emails: rows('own'), mailboxes: boxes, accountMailboxes: {}, viewingAccountId: null, selectedMailbox: 'a', selectedKeyword: null,
    isUnifiedView: false, unifiedRole: null, crossView: null, searchQuery: '', threadEmailsCache: new Map(),
    selectedEmailKeys: new Set(['m1', 'm2']), selectedEmail: null, refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined),
  } as never);
});

describe.each([
  ['delete', 'b', () => store().batchDelete(client)],
  ['move', 'c', () => store().batchMoveToMailbox(client, 'c')],
] as const)('a %s of several', (_name, folder, act) => {
  it('takes them out of their list, and leaves mail that came in meanwhile', async () => {
    const done = act();
    await vi.waitFor(() => expect(batchMoveEmails).toHaveBeenCalled());
    useEmailStore.setState({ emails: [{ ...rows('own')[0], id: 'new', subject: 'own new' }, ...store().emails] });
    arrived();
    expect(await done).toBe(true);
    expect(store().emails.map((e) => e.subject)).toEqual(['own new', 'own m3']);
    expect(store().selectedEmailKeys.size).toBe(0);
  });

  it('leaves the rows, ticks and open message of a list opened meanwhile', async () => {
    const done = act();
    await vi.waitFor(() => expect(batchMoveEmails).toHaveBeenCalled());
    openTeam();
    arrived();
    expect(await done).toBe(true);
    expect(batchMoveEmails.mock.calls.map((args) => args.slice(0, 3))).toEqual([[['m1', 'm2'], folder, undefined]]);
    expect(shown()).toEqual(TEAM);
  });

  it('moves nothing once another list opened while a plugin was asking', async () => {
    let answer: (yes: boolean) => void = () => {};
    const asking = () => new Promise<boolean>((resolve) => { answer = resolve; });
    emailHooks.onBeforeEmailDelete.register('asks', asking);
    emailHooks.onBeforeEmailMove.register('asks', asking);
    const done = act();
    openTeam();
    answer(true);
    expect(await done).toBe(false);
    expect(batchMoveEmails).not.toHaveBeenCalled();
    expect(shown()).toEqual(TEAM);
  });
});

it('counts a delete of several in the folder it was in, unless another login is on screen', async () => {
  const run = async (meanwhile: () => void) => {
    const done = store().batchDelete(client);
    openTeam();
    meanwhile();
    arrived();
    await done;
  };
  await run(() => {});
  expect([total('a'), total('team:a')]).toEqual([8, 10]);

  useEmailStore.setState({ emails: rows('own'), mailboxes: boxes, selectedMailbox: 'a', selectedEmailKeys: new Set(['m1', 'm2']) });
  await run(bumpStoreEpoch);
  expect(total('a')).toBe(10);
});
