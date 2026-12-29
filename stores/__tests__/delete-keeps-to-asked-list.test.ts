import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { currentLeaveView } from '@/stores/email/deletes';
import { useSettingsStore } from '@/stores/settings-store';

// A delete keeps to the messages and the folder its question named.

const folder = (id: string, role: string | undefined, over: Partial<Mailbox> = {}) =>
  ({ id, name: id, role, accountId: 'own', totalEmails: 1, unreadEmails: 0, ...over }) as unknown as Mailbox;
const folders = [
  folder('inbox', 'inbox'), folder('trash', 'trash'), folder('work', undefined),
  folder('team:inbox', 'inbox', { originalId: 'inbox', accountId: 'team', isShared: true }),
  folder('team:trash', 'trash', { originalId: 'trash', accountId: 'team', isShared: true }),
];
const message = (id: string, ...mailboxIds: string[]) =>
  ({ id, threadId: `t-${id}`, keywords: {}, mailboxIds: Object.fromEntries(mailboxIds.map((m) => [m, true])) }) as unknown as Email;
const open = (id: string, emails: Email[]) => {
  useEmailStore.getState().selectMailbox(id);
  useEmailStore.setState({ emails });
};

const authAtStart = useAuthStore.getState();
const mailAtStart = useEmailStore.getState();
let client: Record<string, ReturnType<typeof vi.fn>>;
beforeEach(() => {
  client = {
    getAccountId: vi.fn(() => 'own'), getMailboxes: vi.fn().mockResolvedValue(folders),
    batchDeleteEmails: vi.fn().mockResolvedValue(undefined), batchMoveEmails: vi.fn().mockResolvedValue(undefined),
    removeEmailsFromMailbox: vi.fn().mockResolvedValue(undefined), moveToTrash: vi.fn().mockResolvedValue(undefined),
  };
  useAuthStore.setState({ activeAccountId: 'carol', client: client as never, getClientForAccount: (id: string) => (id === 'carol' ? client : undefined) as never });
  useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);
  useEmailStore.setState({
    mailboxes: folders, accountMailboxes: {}, viewingAccountId: null, isUnifiedView: false, unifiedRole: null, crossView: null, selectedKeyword: null,
    searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', selectedEmail: null, selectedEmailKeys: new Set(),
    threadEmailsCache: new Map(), hasMoreEmails: false, error: null, refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined),
  } as never);
});
afterEach(() => { useAuthStore.setState(authAtStart, true); useEmailStore.setState(mailAtStart, true); });

describe('a delete', () => {
  it('keeps to the ticked messages until the last request', async () => {
    useEmailStore.setState({ selectedMailbox: 'trash', emails: [message('a', 'trash'), message('b', 'trash', 'inbox'), message('c', 'work')] });
    client.batchDeleteEmails.mockImplementation(async () => open('team:inbox', [message('b', 'inbox'), message('c', 'inbox')]));
    await useEmailStore.getState().batchDelete(client as never, new Set(['a', 'b', 'c']), new Set(['a']));
    expect(client.batchDeleteEmails.mock.calls).toEqual([[['a'], undefined]]);
    expect(client.removeEmailsFromMailbox.mock.calls).toEqual([[['b'], 'trash', undefined]]);
    expect(client.batchMoveEmails.mock.calls).toEqual([[['c'], 'trash', undefined, false]]);
  });

  it('takes a message read outside the list out of the folder it was asked in', async () => {
    const email = message('a', 'trash', 'inbox');
    useEmailStore.setState({ selectedMailbox: 'trash', emails: [email] });
    const view = currentLeaveView(useEmailStore.getState);
    open('work', []);
    await useEmailStore.getState().deleteEmail(client as never, 'a', false, 'a', { clientAccountId: 'carol', email }, view);
    expect(client.removeEmailsFromMailbox.mock.calls).toEqual([[['a'], 'trash', undefined]]);
    expect(client.moveToTrash).not.toHaveBeenCalled();
  });
});
