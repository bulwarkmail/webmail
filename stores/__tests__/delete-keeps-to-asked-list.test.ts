import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { mailOrigin, markOrigin } from '@/lib/mail-origin';
import { bumpStoreEpoch } from '@/lib/store-epoch';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { placesAsShown } from '@/lib/__tests__/helpers/places';
import { currentLeaveView, foreverDelete } from '@/stores/email/deletes';
import { beginEmailListRequest } from '@/stores/email/list-requests';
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
    batchDeleteEmails: vi.fn().mockResolvedValue(undefined), getEmailPlaces: vi.fn(placesAsShown), batchMoveEmails: vi.fn().mockResolvedValue(undefined),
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
    await useEmailStore.getState().batchDelete(client as never, new Set(['a', 'b', 'c']), foreverDelete([useEmailStore.getState().emails[0]]));
    expect(client.batchDeleteEmails.mock.calls).toEqual([[['a'], undefined]]);
    expect(client.removeEmailsFromMailbox.mock.calls).toEqual([[['b'], 'trash', undefined]]);
    expect(client.batchMoveEmails.mock.calls).toEqual([[['c'], 'trash', undefined, false]]);
  });

  it('takes a message read outside the list out of the folder it was asked in', async () => {
    const email = message('a', 'trash', 'inbox');
    useEmailStore.setState({ selectedMailbox: 'trash', emails: [email] });
    const view = currentLeaveView(useEmailStore.getState);
    open('inbox', [email]);
    await useEmailStore.getState().deleteEmail(client as never, 'a', false, 'a', { clientAccountId: 'carol', email }, view);
    expect(client.removeEmailsFromMailbox.mock.calls).toEqual([[['a'], 'trash', undefined]]);
    expect(client.moveToTrash).not.toHaveBeenCalled();
    // It is still in the folder shown.
    expect(useEmailStore.getState().emails).toHaveLength(1);
  });

  const shown = () => {
    const { emails, selectedEmail, selectedEmailKeys, isLoading } = useEmailStore.getState();
    return [emails.map((e) => e.id), selectedEmail?.id, [...selectedEmailKeys], isLoading];
  };
  /** Another list is shown: one row open, one ticked, more on the way. */
  const openOther = (id: string) => {
    const rows = ['a', 'b', 'c'].map((row) => message(row, 'inbox'));
    open(id, rows);
    beginEmailListRequest(useEmailStore.getState);
    useEmailStore.setState({ selectedEmail: rows[1], selectedEmailKeys: new Set(['c']), isLoading: true });
  };

  it('leaves a list opened meanwhile as it is', async () => {
    useEmailStore.setState({
      selectedMailbox: 'trash', emails: [message('a', 'trash'), message('b', 'trash', 'inbox'), message('c', 'work')], selectedEmailKeys: new Set(['a', 'b', 'c']),
    });
    client.batchDeleteEmails.mockImplementation(async () => openOther('team:inbox'));
    await useEmailStore.getState().batchDelete(client as never, undefined, foreverDelete([useEmailStore.getState().emails[0]]));
    expect(client.batchMoveEmails).toHaveBeenCalledTimes(1);
    expect(shown()).toEqual([['a', 'b', 'c'], 'b', ['c'], true]);
  });

  it.each([
    ['moved to the Trash', 'work', 'batchMoveEmails'],
    ['taken out of the Trash', 'trash', 'removeEmailsFromMailbox'],
  ] as const)('of messages %s that fails says why to its caller, and not in what is on screen by then', async (_what, from, method) => {
    const row = from === 'trash' ? message('a', 'trash', 'inbox') : message('a', 'work');
    const failAfter = async (then: () => void) => {
      useEmailStore.setState({ selectedMailbox: from, emails: [row], error: null });
      client[method].mockImplementationOnce(async () => { then(); throw new Error('refused'); });
      const report = foreverDelete([]);
      expect(await useEmailStore.getState().batchDelete(client as never, new Set(['a']), report)).toBe(false);
      return [report.failure === undefined ? null : 'told', useEmailStore.getState().error];
    };
    expect(await failAfter(() => { openOther('team:inbox'); useEmailStore.setState({ error: 'its own' }); })).toEqual(['told', 'its own']);
    // The next login's screen has nothing to do with it.
    expect(await failAfter(() => { bumpStoreEpoch(); useEmailStore.setState({ error: 'its own' }); })).toEqual([null, 'its own']);
  });

  it('leaves it as it is after one message, too', async () => {
    useEmailStore.setState({ selectedMailbox: 'inbox', emails: [message('a', 'inbox')] });
    client.moveToTrash.mockImplementation(async () => openOther('team:inbox'));
    await useEmailStore.getState().deleteEmail(client as never, 'a', false, 'a');
    expect(shown()).toEqual([['a', 'b', 'c'], 'b', ['c'], true]);
  });

  it('of one message that stays in another folder counts in the login it was asked in', async () => {
    const dave = [folder('inbox', 'inbox', { totalEmails: 5 }), folder('trash', 'trash', { totalEmails: 5 })];
    useEmailStore.setState({ viewingAccountId: 'dave', accountMailboxes: { dave }, selectedMailbox: 'trash', emails: [message('a', 'trash', 'inbox')] });
    useAuthStore.setState({ getClientForAccount: (() => client) as never });
    client.removeEmailsFromMailbox.mockImplementation(async () => useEmailStore.getState().selectAccountMailbox(null, 'trash'));
    const before = useEmailStore.getState().mailboxes;
    await useEmailStore.getState().deleteEmail(client as never, 'a', false, 'a');
    expect(useEmailStore.getState().accountMailboxes.dave.map((m) => m.totalEmails)).toEqual([5, 4]);
    expect(useEmailStore.getState().mailboxes).toEqual(before);
  });

  it('counts in the login it was asked in, and Restore finds the folder there', async () => {
    const dave = [folder('inbox', 'inbox', { totalEmails: 5 }), folder('trash', 'trash', { totalEmails: 5 }), folder('work', undefined, { totalEmails: 5 })];
    const read = (...of: Parameters<typeof message>) => markOrigin(message(...of), mailOrigin('https://dave.example', 'own', 'own'));
    useEmailStore.setState({ viewingAccountId: 'dave', accountMailboxes: { dave }, selectedMailbox: 'trash', emails: [read('a', 'trash'), read('b', 'trash', 'inbox'), read('c', 'work')] });
    const his = { ...client, getServerUrl: vi.fn(() => 'https://dave.example'), getMailboxes: vi.fn().mockResolvedValue(dave) };
    client.getServerUrl = vi.fn(() => 'https://carol.example');
    useAuthStore.setState({ getClientForAccount: ((id: string) => (id === 'dave' ? his : client)) as never, getAllConnectedClients: (() => new Map([['carol', client], ['dave', his]])) as never });
    client.batchDeleteEmails.mockImplementation(async () => useEmailStore.getState().selectAccountMailbox(null, 'trash'));
    const before = useEmailStore.getState().mailboxes;
    await useEmailStore.getState().batchDelete(client as never, new Set(['a', 'b', 'c']), foreverDelete([useEmailStore.getState().emails[0]]));
    const counts = Object.fromEntries(useEmailStore.getState().accountMailboxes.dave.map((m) => [m.id, m.totalEmails]));
    // b left the Trash and c came in; the destroyed one's count is the server's.
    expect(counts).toMatchObject({ work: 4, trash: 5 });
    expect(useEmailStore.getState().mailboxes.map((m) => m.totalEmails)).toEqual(before.map((m) => m.totalEmails));
    expect(JSON.stringify(Object.values({ ...localStorage }))).toContain('dave');
  });
});
