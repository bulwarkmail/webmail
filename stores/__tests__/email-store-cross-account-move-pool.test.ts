import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import { useAuthStore } from '../auth-store';
import { RequestSlots } from '@/lib/jmap/core/request-slots';

type Store = ReturnType<typeof useEmailStore.getState>;

// A move to a shared account is one Email/get, Email/copy and Email/set per
// message, each a request someone waits for (30 s, its wait included). Sent
// for every message at once, a selection of 1,000 at a limit of 4 left the
// tail waiting past its deadline: not sent, reported as not moved.

describe('moving 1,000 messages to another account', () => {
  const initial = { auth: useAuthStore.getState(), email: useEmailStore.getState() };
  let waiting = 0;
  let mostWaiting = 0;

  beforeEach(() => {
    vi.useFakeTimers();
    waiting = 0;
    mostWaiting = 0;
    const slots = new RequestSlots(() => 4);
    // One request on the server's side: 200 ms once it has its slot.
    const request = () => {
      waiting++;
      mostWaiting = Math.max(mostWaiting, waiting);
      return slots.run(() => {
        waiting--;
        return new Promise<void>((resolve) => setTimeout(resolve, 200));
      }, { timeoutMs: 30_000 }).catch((error: Error) => {
        waiting--;
        throw error;
      });
    };
    const client = {
      getAccountId: () => 'own',
      copyEmailAcrossAccounts: vi.fn(async (id: string) => {
        await request(); // Email/get of its keywords
        await request(); // Email/copy
        await request(); // Email/set destroying the original
        return `copy-${id}`;
      }),
    };
    useAuthStore.setState({ activeAccountId: 'login', getClientForAccount: () => client as never } as never);
    useEmailStore.setState({
      emails: [], selectedEmail: null, selectedEmailKeys: new Set(), selectedMailbox: 'inbox', viewingAccountId: null,
      mailboxes: [], accountMailboxes: {}, error: null,
      fetchMailboxes: vi.fn(async () => {}) as unknown as Store['fetchMailboxes'],
      fetchAccountMailboxes: vi.fn(async () => {}) as unknown as Store['fetchAccountMailboxes'],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    useAuthStore.setState(initial.auth);
    useEmailStore.setState(initial.email);
  });

  it('moves them all, a few at a time', async () => {
    const ids = Array.from({ length: 1000 }, (_, i) => `m${i}`);
    const receipts: unknown[] = [];
    const move = useEmailStore.getState().crossAccountMoveEmails(new Map([['login', ids]]), 'login', 'team-inbox', 'team', 'own', { receipts: receipts as never });
    const outcome = move.then(() => 'moved', (error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(400_000);
    expect(await outcome).toBe('moved');
    expect(receipts).toHaveLength(1000);
    // Never more requests waiting for a slot than transfers at a time.
    expect(mostWaiting).toBeLessThanOrEqual(4);
  });
});
