import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: { date?: string }) => (values?.date ? `${key} [${values.date}]` : key),
}));

import { OwnResponseBanner } from '../own-response-banner';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Email, Identity } from '@/lib/jmap/types';
import { useIdentityStore } from '@/stores/identity-store';

const original = (keywords: Record<string, boolean>): Email => ({
  id: 'm1', threadId: 't1', mailboxIds: { inbox: true }, keywords, size: 100,
  receivedAt: '2026-11-03T08:00:00Z', messageId: ['budget@example.org'] as unknown as string,
  from: [{ name: 'Ana', email: 'ana@example.org' }], subject: 'Budget',
} as unknown as Email);

const ownReply = {
  id: 'r1', from: [{ name: 'Me', email: 'me@example.org' }], subject: 'Re: Budget',
  sentAt: '2026-11-04T14:30:00Z', receivedAt: '2026-11-04T14:30:02Z',
  inReplyTo: ['budget@example.org'], references: ['budget@example.org'], keywords: { $seen: true },
} as unknown as Email;

const sourceAnswering = (queryResponsesTo: IJMAPClient['queryResponsesTo']) => ({
  client: { queryResponsesTo } as unknown as IJMAPClient,
  accountId: 'acct',
});

beforeEach(() => {
  useIdentityStore.setState({ identities: [{ id: 'i1', email: 'me@example.org', name: 'Me' } as Identity] });
});

afterEach(() => {
  useIdentityStore.setState({ identities: [] });
});

describe('OwnResponseBanner', () => {
  it('says when the user replied, from their reply to the message', async () => {
    const query = vi.fn(async () => [ownReply]);
    render(<OwnResponseBanner email={original({ $answered: true })} blobSource={sourceAnswering(query)} />);

    expect(await screen.findByText(/^replied_on \[.*2026.*\]$/)).toBeTruthy();
    expect(query).toHaveBeenCalledWith('budget@example.org', 'acct');
  });

  it('says the user forwarded it without a date when no forward is found, next to the dated reply', async () => {
    render(<OwnResponseBanner email={original({ $answered: true, $forwarded: true })} blobSource={sourceAnswering(async () => [ownReply])} />);

    expect(await screen.findByText(/^replied_on/)).toBeTruthy();
    expect(screen.getByText('forwarded')).toBeTruthy();
  });

  it('still says the user replied when the lookup fails', async () => {
    render(<OwnResponseBanner email={original({ $answered: true })} blobSource={sourceAnswering(async () => { throw new Error('offline'); })} />);

    expect(await screen.findByText('replied')).toBeTruthy();
  });

  it('shows nothing and asks nothing for a message the user has not answered', async () => {
    const query = vi.fn(async () => [ownReply]);
    const { container } = render(<OwnResponseBanner email={original({ $seen: true })} blobSource={sourceAnswering(query)} />);

    await waitFor(() => expect(container.textContent).toBe(''));
    expect(query).not.toHaveBeenCalled();
  });
});
