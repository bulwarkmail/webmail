import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import type { Email } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// #1985: an unfolded conversation shows each message's star from the thread
// cache. Taking the star off a message left its copy there starred.

const mail = (id: string, flagged: boolean): Email => ({
  id, threadId: 't1', blobId: `blob-${id}`, mailboxIds: { inbox: true },
  keywords: { $seen: true, ...(flagged ? { $flagged: true } : {}) },
  from: [{ email: 'someone@example.com' }], to: [], subject: 'Lunch',
  receivedAt: `2026-12-0${id === 'older' ? 1 : 2}T10:00:00Z`, size: 1, preview: '', hasAttachment: false,
} as unknown as Email);

const client = {
  toggleStar: vi.fn().mockResolvedValue(undefined),
  getAccountId: () => 'acct',
} as unknown as IJMAPClient;

const initial = useEmailStore.getState();

beforeEach(() => {
  useEmailStore.setState(initial, true);
  const older = mail('older', true);
  const newer = mail('newer', false);
  useEmailStore.setState({
    emails: [newer, older],
    threadEmailsCache: new Map([['t1', [newer, older]]]),
  });
});

describe('toggleStar and an unfolded conversation', () => {
  it('takes the star off the cached copy too', async () => {
    expect(await useEmailStore.getState().toggleStar(client, 'older')).toBe(true);

    const cached = useEmailStore.getState().threadEmailsCache.get('t1')!;
    expect(cached.find((e) => e.id === 'older')!.keywords.$flagged).toBe(false);
    expect(cached.find((e) => e.id === 'newer')!.keywords.$flagged).toBeFalsy();
  });
});
