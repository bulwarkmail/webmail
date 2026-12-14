import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import { pendingInitialData } from '@/stores/email/folder-list';
import { useSettingsStore } from '../settings-store';
import type { Mailbox } from '@/lib/jmap/types';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';

// login() starts loading the mail data (prefetchInitialData). The mail view's
// bootstrap asks pendingInitialData whether that load is running or has just
// finished, and joins or skips it instead of sending everything again.

const inbox = { id: 'inbox', name: 'Inbox', role: 'inbox', totalEmails: 0, unreadEmails: 0, sortOrder: 0, myRights: {} } as unknown as Mailbox;

function makeClient() {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const client = makeClientDouble({
    getAllMailboxes: vi.fn(async () => { await gate; return [inbox]; }),
    getQuota: vi.fn(async () => null),
    getEmails: vi.fn(async () => ({ emails: [], hasMore: false, total: 0, state: 's1' })),
    getTagCounts: vi.fn(async () => ({})),
    getAccountId: () => 'acc',
  });
  return { client, release };
}

describe('pendingInitialData', () => {
  beforeEach(() => {
    useSettingsStore.setState({ emailsPerPage: 50 });
    useEmailStore.setState({ mailboxes: [], emails: [], selectedMailbox: 'inbox', accountMailboxes: {} });
  });

  it('hands out the running load, then reports it done once', async () => {
    const { client, release } = makeClient();
    expect(pendingInitialData(client)).toBeUndefined();

    const loading = useEmailStore.getState().prefetchInitialData(client);
    expect(pendingInitialData(client)).toBeInstanceOf(Promise);

    release();
    await loading;
    expect(pendingInitialData(client)).toBe('done');
    // Only the bootstrap right after the login may skip its fetch.
    expect(pendingInitialData(client)).toBeUndefined();
  });

  it('hands a second call the running load instead of starting another', async () => {
    const { client, release } = makeClient();
    const first = useEmailStore.getState().prefetchInitialData(client);
    const running = pendingInitialData(client);
    const second = useEmailStore.getState().prefetchInitialData(client);
    expect(pendingInitialData(client)).toBe(running);
    release();
    await Promise.all([first, second]);
    expect(client.getAllMailboxes).toHaveBeenCalledTimes(1);
    expect(client.getEmails).toHaveBeenCalledTimes(1);
  });

  it('reports a load that found no folders as not done', async () => {
    const { client, release } = makeClient();
    client.getAllMailboxes.mockResolvedValue([]);
    release();
    await useEmailStore.getState().prefetchInitialData(client);
    expect(pendingInitialData(client)).toBeUndefined();
  });

  it('loads again when asked after the load finished', async () => {
    const { client, release } = makeClient();
    release();
    await useEmailStore.getState().prefetchInitialData(client);
    useEmailStore.setState({ mailboxes: [] });
    await useEmailStore.getState().prefetchInitialData(client);
    expect(client.getAllMailboxes).toHaveBeenCalledTimes(2);
  });

  it('starts a load of its own for another client', async () => {
    const one = makeClient();
    const two = makeClient();
    const first = useEmailStore.getState().prefetchInitialData(one.client);
    const second = useEmailStore.getState().prefetchInitialData(two.client);
    expect(pendingInitialData(two.client)).toBeInstanceOf(Promise);
    expect(pendingInitialData(two.client)).not.toBe(pendingInitialData(one.client));
    one.release();
    two.release();
    await Promise.all([first, second]);
    expect(one.client.getAllMailboxes).toHaveBeenCalledTimes(1);
    expect(two.client.getAllMailboxes).toHaveBeenCalledTimes(1);
  });
});
