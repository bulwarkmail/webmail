import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Mailbox } from '@/lib/jmap/types';
import { presetRights } from '@/lib/jmap/share-rights';
import { MailboxShareDialog } from '../mailbox-share-dialog';

// Sharing a team mailbox's Inbox: its notes folder, which no list shows, goes along.

afterEach(cleanup);

async function takeAway(mailbox: Partial<Mailbox>) {
  const client = {
    getAccountId: () => 'me',
    listPrincipals: vi.fn(async () => ({ principals: [], status: 'ok' as const })),
    getPrincipals: vi.fn(async () => []),
    hiddenMailboxIds: (accountId?: string) => (accountId === 'team' ? ['notes'] : []),
    getMailboxShareWith: vi.fn(async () => ({ guest: presetRights('mailbox', 'readWrite') })),
    setMailboxShare: vi.fn(async () => {}),
  };
  render(<MailboxShareDialog client={client as unknown as IJMAPClient} mailbox={mailbox as Mailbox} onClose={vi.fn()} />);
  fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'read' } });
  await waitFor(() => expect(client.setMailboxShare).toHaveBeenCalled());
  return client.setMailboxShare.mock.calls[0] as unknown[];
}

describe('the folder share dialog on a team mailbox', () => {
  const read = presetRights('mailbox', 'read');

  it('changes the notes folder with the Inbox', async () => {
    expect(await takeAway({ id: 'team:in', originalId: 'in', name: 'Inbox', role: 'inbox', isShared: true, accountId: 'team' }))
      .toEqual(['in', 'guest', read, 'team', ['notes']]);
  });

  it('leaves the notes alone for another folder, and for the own Inbox', async () => {
    expect(await takeAway({ id: 'team:p', originalId: 'p', name: 'Projects', isShared: true, accountId: 'team' }))
      .toEqual(['p', 'guest', read, 'team', []]);
    cleanup();
    expect(await takeAway({ id: 'in', name: 'Inbox', role: 'inbox', accountId: 'me' })).toEqual(['in', 'guest', read, undefined, []]);
  });
});
