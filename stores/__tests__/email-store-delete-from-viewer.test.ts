import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import { useAuthStore } from '../auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// #1958: with the Unread filter on, opening a message marks it read and the
// list drops it while the reader still shows it. Delete in the reader then
// did nothing: the store only looked for the message among the list rows.

function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
  return {
    id: 'inbox',
    name: 'Inbox',
    sortOrder: 0,
    totalEmails: 2,
    unreadEmails: 1,
    totalThreads: 2,
    unreadThreads: 1,
    myRights: {
      mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true,
      maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
    },
    isSubscribed: true,
    isShared: false,
    ...overrides,
  } as Mailbox;
}

const makeEmail = (id: string, keywords: Record<string, boolean> = { $seen: true }): Email =>
  ({ id, threadId: `t-${id}`, subject: id, receivedAt: new Date().toISOString(), keywords, mailboxIds: { inbox: true } }) as unknown as Email;

describe('Delete in the reader after the list dropped the message (#1958)', () => {
  let client: IJMAPClient & { moveToTrash: ReturnType<typeof vi.fn>; deleteEmail: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    client = {
      moveToTrash: vi.fn().mockResolvedValue(undefined),
      deleteEmail: vi.fn().mockResolvedValue(undefined),
    } as never;
    useAuthStore.setState({
      activeAccountId: 'account-a',
      getClientForAccount: (id: string) => (id === 'account-a' ? client : undefined) as never,
    } as never);
    useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);
    useEmailStore.setState({
      isUnifiedView: false,
      unifiedRole: null,
      crossView: null,
      viewingAccountId: null,
      selectedMailbox: 'inbox',
      mailboxes: [
        makeMailbox({ id: 'inbox', role: 'inbox' }),
        makeMailbox({ id: 'trash', name: 'Trash', role: 'trash', totalEmails: 0, totalThreads: 0, unreadEmails: 0, unreadThreads: 0 }),
      ],
      accountMailboxes: {},
      // e1 is open and read, so the Unread filter no longer lists it.
      emails: [makeEmail('e2', {})],
      selectedEmail: makeEmail('e1'),
    } as never);
  });

  it('moves the open message to Trash and closes it', async () => {
    await expect(useEmailStore.getState().deleteEmail(client, 'e1')).resolves.toBe(true);

    expect(client.moveToTrash).toHaveBeenCalledWith('e1', 'trash', undefined, false);
    const state = useEmailStore.getState();
    expect(state.selectedEmail).toBeNull();
    expect(state.emails.map((e) => e.id)).toEqual(['e2']);
    expect(state.mailboxes.find((m) => m.id === 'trash')?.totalEmails).toBe(1);
  });

  it('destroys the open message when deleting permanently', async () => {
    // A listed message is destroyed by where it is or by this setting, not by a caller's flag.
    useSettingsStore.setState({ deleteAction: 'permanent' } as never);
    await expect(useEmailStore.getState().deleteEmail(client, 'e1', true)).resolves.toBe(true);

    expect(client.deleteEmail).toHaveBeenCalledWith('e1', undefined);
    expect(useEmailStore.getState().selectedEmail).toBeNull();
  });

  it('still sends nothing for a message that is neither listed nor open', async () => {
    await expect(useEmailStore.getState().deleteEmail(client, 'missing')).resolves.toBe(false);
    expect(client.moveToTrash).not.toHaveBeenCalled();
    expect(client.deleteEmail).not.toHaveBeenCalled();
  });
});
