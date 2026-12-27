import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Mailbox } from '@/lib/jmap/types';
import { bumpStoreEpoch } from '@/lib/store-epoch';
import { emailHooks } from '@/lib/plugin-hooks';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';

// #2567: two folder changes shortly after each other were read side by side.
// When the answer to the first came last, its older count stayed on the badge.

const inbox = (unread: number): Mailbox => ({
  id: 'inbox', name: 'Inbox', role: 'inbox', sortOrder: 0, totalEmails: 10, unreadEmails: unread,
  totalThreads: 10, unreadThreads: unread, isSubscribed: true, accountId: 'acct',
}) as Mailbox;

const mailboxPush = (state: string) =>
  ({ '@type': 'StateChange', changed: { acct: { Mailbox: state } } }) as never;

/** A request whose answer the test gives. */
function answered<T>() {
  const answers: Array<(value: T) => void> = [];
  return { answers, ask: () => new Promise<T>((resolve) => { answers.push(resolve); }) };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('folder pushes', () => {
  const counts = answered<Mailbox[]>();
  const lists = answered<{ mailboxes: Mailbox[]; states: Record<string, string> }>();
  let client: IJMAPClient;
  let getMailboxChanges: ReturnType<typeof vi.fn>;
  let getAllMailboxesWithState: ReturnType<typeof vi.fn>;
  const push = (state: string) => useEmailStore.getState().handleStateChange(mailboxPush(state), client);
  const badge = () => useEmailStore.getState().mailboxes[0].unreadEmails;

  beforeEach(() => {
    counts.answers.length = 0;
    lists.answers.length = 0;
    // The server is at the newest state asked about: m1 leads to m2, m2 to m3.
    getMailboxChanges = vi.fn(async (since: string) => ({
      oldState: since, newState: `m${Number(since.slice(1)) + 1}`, hasMoreChanges: false,
      created: [], updated: ['inbox'], destroyed: [], updatedProperties: null,
    }));
    getAllMailboxesWithState = vi.fn(lists.ask);
    client = makeClientDouble({
      getAccountId: () => 'acct', getMailboxChanges, getMailboxesByIds: vi.fn(counts.ask), getAllMailboxesWithState,
    }) as unknown as IJMAPClient;
    useAuthStore.setState({ isAuthenticated: true, client, activeAccountId: 'login-a' });
    useEmailStore.setState({ mailboxes: [inbox(2)], mailboxSyncStates: { acct: 'm1' }, accountMailboxes: {}, viewingAccountId: null, selectedMailbox: 'inbox' });
  });

  afterEach(() => {
    useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null });
  });

  it('are followed one after another, each from the state the one before reached', async () => {
    const both = [push('m2'), push('m3')];
    await vi.waitFor(() => expect(counts.answers).toHaveLength(1));
    await settle();
    expect(getMailboxChanges.mock.calls).toEqual([['m1', 'acct']]);
    counts.answers[0]([inbox(3)]);
    await vi.waitFor(() => expect(counts.answers).toHaveLength(2));
    expect(getMailboxChanges.mock.calls[1]).toEqual(['m2', 'acct']);
    counts.answers[1]([inbox(4)]);
    await Promise.all(both);
    expect(badge()).toBe(4);
    expect(useEmailStore.getState().mailboxSyncStates).toEqual({ acct: 'm3' });
  });

  it('ask for the folders again when the change cannot be applied', async () => {
    getMailboxChanges.mockResolvedValue(null);
    const pushed = push('m2');
    await vi.waitFor(() => expect(lists.answers).toHaveLength(1));
    lists.answers[0]({ mailboxes: [inbox(6)], states: { acct: 'm2' } });
    await pushed;
    expect(badge()).toBe(6);
  });

  it('wait for the folders being read, whose counts may be from before the change', async () => {
    const reading = useEmailStore.getState().fetchMailboxes(client);
    const pushed = push('m3');
    await settle();
    expect(getMailboxChanges).not.toHaveBeenCalled();
    lists.answers[0]({ mailboxes: [inbox(3)], states: { acct: 'm2' } });
    await vi.waitFor(() => expect(counts.answers).toHaveLength(1));
    expect(getMailboxChanges).toHaveBeenCalledWith('m2', 'acct');
    counts.answers[0]([inbox(4)]);
    await Promise.all([reading, pushed]);
    expect(badge()).toBe(4);
  });

  it('do not put older counts over folders read after them', async () => {
    const pushed = push('m2');
    await vi.waitFor(() => expect(counts.answers).toHaveLength(1));
    const reading = useEmailStore.getState().fetchMailboxes(client);
    await settle();
    lists.answers[0]?.({ mailboxes: [inbox(5)], states: { acct: 'm3' } });
    await settle();
    counts.answers[0]([inbox(3)]);
    await pushed;
    await vi.waitFor(() => expect(lists.answers).toHaveLength(1));
    lists.answers[0]({ mailboxes: [inbox(5)], states: { acct: 'm3' } });
    await reading;
    expect(badge()).toBe(5);
    expect(useEmailStore.getState().mailboxSyncStates).toEqual({ acct: 'm3' });
  });

  it('go on after an answer that stalls, which then changes nothing any more', async () => {
    vi.useFakeTimers();
    try {
      const stalled = push('m2');
      await vi.advanceTimersByTimeAsync(0);
      const next = push('m3');
      await vi.advanceTimersByTimeAsync(9_000);
      expect(counts.answers).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(counts.answers).toHaveLength(2);
      counts.answers[1]([inbox(4)]);
      await next;
      expect(badge()).toBe(4);
      counts.answers[0]([inbox(3)]);
      await stalled;
      expect(badge()).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('end with the newest counts when several waited for one that stalls', async () => {
    vi.useFakeTimers();
    try {
      const all = [push('m2'), push('m3'), push('m4')];
      await vi.advanceTimersByTimeAsync(10_000);
      expect(counts.answers).toHaveLength(3);
      counts.answers[2]([inbox(5)]);
      await vi.advanceTimersByTimeAsync(0);
      counts.answers[1]([inbox(4)]);
      counts.answers[0]([inbox(3)]);
      await Promise.all(all);
      expect(badge()).toBe(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('go on after a full reading that stalls, which then changes nothing any more', async () => {
    vi.useFakeTimers();
    try {
      const stalled = useEmailStore.getState().fetchMailboxes(client);
      const pushed = push('m2');
      await vi.advanceTimersByTimeAsync(10_000);
      counts.answers[0]([inbox(4)]);
      await pushed;
      lists.answers[0]({ mailboxes: [inbox(2)], states: { acct: 'm1' } });
      await stalled;
      expect(badge()).toBe(4);
      expect(useEmailStore.getState().mailboxSyncStates).toEqual({ acct: 'm2' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('do not wait for a reading from before an account switch', async () => {
    void push('m2');
    await vi.waitFor(() => expect(counts.answers).toHaveLength(1));
    bumpStoreEpoch();
    useEmailStore.setState({ mailboxes: [inbox(7)], mailboxSyncStates: { acct: 'm5' } });
    const pushed = push('m6');
    await vi.waitFor(() => expect(counts.answers).toHaveLength(2));
    counts.answers[1]([inbox(8)]);
    await pushed;
    expect(badge()).toBe(8);
  });

  it('are waited for once by readings asked for meanwhile', async () => {
    const pushed = push('m2');
    await vi.waitFor(() => expect(counts.answers).toHaveLength(1));
    const readings = [1, 2, 3].map(() => useEmailStore.getState().fetchMailboxes(client));
    counts.answers[0]([inbox(3)]);
    await pushed;
    await vi.waitFor(() => expect(lists.answers).toHaveLength(1));
    lists.answers[0]({ mailboxes: [inbox(5)], states: { acct: 'm3' } });
    await settle();
    expect(getAllMailboxesWithState).toHaveBeenCalledTimes(1);
    await Promise.all(readings);
    expect(badge()).toBe(5);
  });

  it('do not wait for the plugins that hear of the one before', async () => {
    let heard = () => {};
    const plugin = emailHooks.onMailboxesRefresh.register('slow', () => new Promise<void>((resolve) => { heard = resolve; }));
    try {
      const first = push('m2');
      await vi.waitFor(() => expect(counts.answers).toHaveLength(1));
      counts.answers[0]([inbox(3)]);
      await vi.waitFor(() => expect(badge()).toBe(3));
      const second = push('m3');
      await vi.waitFor(() => expect(counts.answers).toHaveLength(2));
      heard();
      await first;
      counts.answers[1]([inbox(4)]);
      await vi.waitFor(() => expect(badge()).toBe(4));
      heard();
      await second;
    } finally {
      plugin.dispose();
    }
  });

  it('go on after one that failed', async () => {
    getMailboxChanges.mockRejectedValueOnce(new Error('Failed to fetch'));
    const both = [push('m2').catch(() => {}), push('m2')];
    await vi.waitFor(() => expect(counts.answers).toHaveLength(1));
    counts.answers[0]([inbox(3)]);
    await Promise.all(both);
    expect(badge()).toBe(3);
  });
});
