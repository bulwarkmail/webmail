import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { makeClientDouble, type ClientDouble } from '@/lib/__tests__/helpers/client-double';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { clearPluginListFilters, setListFilterActive, setPluginListFilters } from '@/lib/plugin-sandbox/list-filters';
import type { PopoutMovedNotice } from '@/lib/popout/channel';
import { emailKeyFor } from '@/lib/thread-utils';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useToastStore } from '@/stores/toast-store';

// After an action in any login, the list and the folders on screen are those of the login on screen.

const viewer = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock('@/components/email/email-viewer', () => ({ EmailViewer: (props: Record<string, unknown>) => { viewer.props = props; return null; } }));
vi.mock('@/components/error', () => ({
  ErrorBoundary: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
  EmailViewerErrorFallback: () => null,
}));
vi.mock('@/lib/mail-removal-confirm', () => ({ confirmMailRemoval: async () => true }));
vi.mock('@/components/email/mail-ask', async (importOriginal) => ({
  ...await importOriginal<object>(), ...(await import('./helpers/mail-ask')).mailAskAnswering(async () => true),
}));
const page = vi.hoisted(() => ({ isWindow: false, notices: [] as unknown[] }));
vi.mock('@/lib/popout/window-role', async (importOriginal) => ({ ...await importOriginal<object>(), isPopoutWindow: () => page.isWindow }));
vi.mock('@/lib/popout/channel', async (importOriginal) => ({
  ...await importOriginal<object>(), announceMovedToMainWindow: async (notice: unknown) => { page.notices.push(notice); return true; },
}));

const { ProEmailView } = await import('../pro-email-view');
const { takeOverMoved } = await import('@/lib/popout/moved-undo');

const ROLES = { inbox: 'inbox', trash: 'trash', archive: 'archive', junk: 'junk', work: undefined };
const foldersOf = (who: string) => Object.entries(ROLES).map(([id, role]) => ({
  id, originalId: id, name: `${who} ${id}`, role, isShared: false, accountId: 'acc', sortOrder: 0,
  totalEmails: 2, unreadEmails: 0, totalThreads: 2, unreadThreads: 0, isSubscribed: true, myRights: {},
}) as unknown as Mailbox);
const mail = (who: string, id: string, folder = 'inbox') => ({
  id, threadId: `t-${id}`, subject: who, receivedAt: '2026-12-01T10:00:00Z', keywords: { $seen: true }, mailboxIds: { [folder]: true },
  from: [{ email: 'sam@example.org' }], to: [{ email: 'me@example.org' }], attachments: [], size: 1, preview: '', hasAttachment: false,
  bodyValues: { 1: { value: 'Hi' } }, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }],
}) as unknown as Email;
/** A login with its folders and two messages in each. */
const clientOf = (who: string) => makeClientDouble({
  getAccountId: () => 'acc', getServerUrl: () => `https://${who}.example`,
  getEmails: async () => ({ emails: [mail(who, 'm1'), mail(who, `m-${who}`)], total: 2, hasMore: false, state: 's' }),
  getEmail: async (id: string) => mail(who, id),
  getMailboxes: async () => foldersOf(who), getAllMailboxes: async () => foldersOf(who), getAllMailboxesWithState: async () => ({ mailboxes: foldersOf(who), states: {} }),
  getEmailPlace: async () => ({ inbox: 'inbox' }), copyEmailAcrossAccounts: async () => 'copy', importRawEmail: async () => 'copy',
  fetchBlob: async () => new Blob(['mail']),
});

let clients: Record<'mine' | 'browsed' | 'theirs', ClientDouble>;
const state = () => useEmailStore.getState();
const settled = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });

beforeEach(() => {
  clearAllHooks();
  page.isWindow = false; page.notices = []; viewer.props = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // The first is the active one, and the second can be browsed in the sidebar.
  clients = { mine: clientOf('mine'), browsed: clientOf('browsed'), theirs: clientOf('theirs') };
  useAuthStore.setState({
    client: clients.mine, activeAccountId: 'mine', isAuthenticated: true, identities: [],
    getClientForAccount: ((login: string) => clients[login as 'mine']) as never,
    getAllConnectedClients: (() => new Map(Object.entries(clients))) as never,
  });
  useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false, confirmDelete: false, disableThreading: true } as never);
  useToastStore.setState({ toasts: [] });
  useEmailStore.setState({
    ...useEmailStore.getInitialState(), selectedMailbox: 'inbox', mailboxes: foldersOf('mine'), emails: [mail('mine', 'm1'), mail('mine', 'm-mine')],
    accountMailboxes: { browsed: foldersOf('browsed'), theirs: foldersOf('theirs') },
  }, true);
});
afterEach(() => { cleanup(); clearAllHooks(); clearPluginListFilters('triage'); vi.restoreAllMocks(); });

/** The rows and the folders on screen are `who`'s, and Delete is for the message of the row. */
const shows = async (who: 'mine' | 'browsed') => {
  await settled();
  expect(state().emails.map((email) => email.subject)).toEqual([who, who]);
  expect(new Set(state().mailboxes.map((folder) => folder.name.split(' ')[0]))).toEqual(new Set(['mine']));
  expect(new Set(state().accountMailboxes.browsed.map((folder) => folder.name.split(' ')[0]))).toEqual(new Set(['browsed']));
  expect(clients[who].getEmails).toHaveBeenCalled();
  expect(clients.theirs.getEmails).not.toHaveBeenCalled();
  for (const client of Object.values(clients)) client.moveToTrash.mockClear();
  const row = state().emails[1];
  await act(async () => { await state().deleteEmail(clients.mine, row.id, false, emailKeyFor(row)); });
  expect(Object.entries(clients).flatMap(([login, client]) => client.moveToTrash.mock.calls.map(([id]) => [login, id]))).toEqual([[who, `m-${who}`]]);
};

describe.each(['mine', 'browsed'] as const)('with the list of %s on screen', (who) => {
  beforeEach(async () => {
    if (who === 'mine') return;
    useEmailStore.setState({ viewingAccountId: 'browsed', emails: [mail('browsed', 'm1'), mail('browsed', 'm-browsed')] });
  });
  const point = { id: 'm9', mailboxIds: { inbox: true }, seen: true };
  const batches = () => [{ client: clients.theirs, accountId: undefined, points: [point] }];

  it('Undo in another login leaves it on screen, and counts in the other login', async () => {
    await act(async () => { await state().undoMove(clients.theirs, batches(), []); });
    expect(clients.theirs.restoreEmails).toHaveBeenCalledWith([point], undefined);
    expect(clients.theirs.getAllMailboxes.mock.calls.length + clients.theirs.getMailboxes.mock.calls.length + clients.theirs.getAllMailboxesWithState.mock.calls.length).toBeGreaterThan(0);
    await shows(who);
  });

  it('so does the Undo of a move between accounts', async () => {
    const receipt = { sourceLogin: 'theirs', sourceJmapAccountId: 'acc', sourceEmailId: 'm9', destLogin: 'theirs', destJmapAccountId: 'team', destEmailId: 'm8' };
    await act(async () => { await state().undoMove(clients.theirs, batches(), [receipt]); });
    expect(clients.theirs.copyEmailAcrossAccounts.mock.calls.map(([id, from, to]) => [id, from, to])).toEqual([['m8', 'team', 'acc']]);
    expect(clients.theirs.restoreEmails).toHaveBeenCalledWith([{ ...point, id: 'copy' }], undefined);
    await shows(who);
  });

  it('so does a delete for good of a message that is elsewhere', async () => {
    const source = { clientAccountId: 'theirs', email: mail('theirs', 'm9', 'trash') };
    await act(async () => {
      await expect(state().deleteEmail(clients.theirs, 'm9', true, undefined, source, undefined, {})).rejects.toThrow('no longer where');
    });
    expect(clients.theirs.deleteEmail).not.toHaveBeenCalled();
    await shows(who);
  });

  const call = (name: string, ...args: unknown[]) => (viewer.props![name] as (...args: unknown[]) => unknown)(...args);
  const first = (criterion: string) => () => useEmailStore.setState({ listOrder: [{ criterion, direction: 'desc' }] as never });
  it.each<[string, string, () => void, () => unknown]>([
    ['opening an unread message', 'Unread first', first('unread'), () => call('onMarkAsRead', 'm9', true, { automatic: true })],
    ['a star', 'Starred first', first('starred'), () => call('onToggleStar')],
    ['a tag', "a plugin's filter for it", () => {
      setPluginListFilters('triage', 'Triage', [{ id: 'red', label: 'Red', hasKeyword: '$label:red' }]);
      setListFilterActive('triage:red', true);
    }, () => call('onSetTag', 'm9', 'red')],
  ])('so does %s in a tab of another login, with %s', async (_action, _list, order, run) => {
    order();
    clients.theirs.getEmail.mockImplementation(async (id: string) => ({ ...mail('theirs', id), keywords: {} }));
    render(<ProEmailView emailId="m9" client={clients.theirs} clientAccountId="theirs" onClose={() => {}} />);
    await waitFor(() => expect(viewer.props?.email).toBeTruthy());
    await act(async () => { await run(); });
    await shows(who);
  });
});

it('Undo goes by the login on screen by then', async () => {
  let answer = () => {};
  clients.mine.restoreEmails.mockImplementation(() => new Promise<void>((resolve) => { answer = resolve; }));
  const undone = state().undoMove(clients.mine, [{ client: clients.mine, accountId: undefined, points: [{ id: 'm9', mailboxIds: { inbox: true }, seen: true }] }], []);
  // Another login is switched to meanwhile.
  useAuthStore.setState({ client: clients.browsed, activeAccountId: 'browsed' });
  useEmailStore.setState({ mailboxes: foldersOf('browsed'), emails: [] });
  await act(async () => { answer(); await undone; });
  await settled();
  expect(state().emails.map((email) => email.subject)).toEqual(['browsed', 'browsed']);
  expect(state().mailboxes[0].name).toBe('browsed inbox');
  expect(clients.mine.getEmails).not.toHaveBeenCalled();
});

describe('while the list is read again after Undo', () => {
  const namesOf = (folders: Mailbox[]) => folders.map((folder) => folder.name);
  const foldersRead = (who: keyof typeof clients) => clients[who].getAllMailboxesWithState.mock.calls.length + clients[who].getAllMailboxes.mock.calls.length + clients[who].getMailboxes.mock.calls.length;
  const undo = (...logins: Array<keyof typeof clients>) => state().undoMove(clients.mine, logins.map((login) => (
    { client: clients[login], accountId: undefined, points: [{ id: 'm9', mailboxIds: { inbox: true }, seen: true }] })), []);

  it.each([['', null], [', also with the first one browsed then', 'mine']])('a switch leaves the folders to the login switched to%s', async (_also, viewingAccountId) => {
    const list = Promise.withResolvers<{ emails: Email[]; total: number; hasMore: boolean; state: string }>();
    clients.mine.getEmails.mockImplementation(() => list.promise);
    const undone = undo('mine', 'browsed');
    await vi.waitFor(() => expect(clients.mine.getEmails).toHaveBeenCalled());
    useAuthStore.setState({ client: clients.theirs, activeAccountId: 'theirs' });
    useEmailStore.setState({ mailboxes: foldersOf('theirs'), viewingAccountId, accountMailboxes: { mine: [], browsed: [] } });
    await act(async () => { list.resolve({ emails: [], total: 0, hasMore: false, state: 's' }); await undone; });
    await settled();
    expect(namesOf(state().mailboxes)).toEqual(namesOf(foldersOf('theirs')));
    expect(foldersRead('theirs')).toBe(0);
    // The counts of the logins the Undo was in come all the same, each into its own list.
    expect(namesOf(state().accountMailboxes.mine)).toEqual(namesOf(foldersOf('mine')));
    expect(namesOf(state().accountMailboxes.browsed)).toEqual(namesOf(foldersOf('browsed')));
  });

  it('without a switch its login has its folders read again', async () => {
    useEmailStore.setState({ mailboxes: foldersOf('mine').slice(0, 2) });
    await act(async () => { await undo('browsed'); });
    await settled();
    expect(namesOf(state().mailboxes)).toEqual(namesOf(foldersOf('mine')));
    expect(foldersRead('mine')).toBe(1);
  });

  it('a login signed in again meanwhile is left to read its own', async () => {
    const list = Promise.withResolvers<void>();
    const readList = vi.fn(() => list.promise);
    useEmailStore.setState({ refreshCurrentMailbox: readList });
    const undone = undo('mine');
    await vi.waitFor(() => expect(readList).toHaveBeenCalledWith(clients.mine));
    const first = clients.mine;
    clients.mine = clientOf('mine');
    useAuthStore.setState({ client: clients.mine });
    await act(async () => { list.resolve(); await undone; });
    await settled();
    expect([foldersRead('mine'), first.getAllMailboxesWithState.mock.calls.length]).toEqual([0, 0]);
  });

  it('a sign-out ends it: no folders are asked for', async () => {
    const list = Promise.withResolvers<void>();
    const readList = vi.fn(() => list.promise);
    useEmailStore.setState({ refreshCurrentMailbox: readList });
    const undone = undo('mine');
    await vi.waitFor(() => expect(readList).toHaveBeenCalledWith(clients.mine));
    useAuthStore.setState({ client: null, activeAccountId: null, isAuthenticated: false, getClientForAccount: () => undefined, getAllConnectedClients: () => new Map() });
    useEmailStore.setState({ mailboxes: [], emails: [] });
    await act(async () => { list.resolve(); await undone; });
    await settled();
    expect([foldersRead('mine'), foldersRead('browsed'), foldersRead('theirs')]).toEqual([0, 0, 0]);
    expect(state().mailboxes).toEqual([]);
  });
});

describe.each([['a tab', false], ['a window', true]])('from %s of another login', (_where, isWindow) => {
  it.each<[string, () => unknown]>([
    ['a delete', () => (viewer.props!.onDelete as () => unknown)()],
    ['a move', () => (viewer.props!.onMoveToMailbox as (id: string) => unknown)('work')],
    ['an archive', () => (viewer.props!.onArchive as () => unknown)()],
    ['a report as spam', () => (viewer.props!.onMarkAsSpam as () => unknown)()],
  ])('the Undo of %s leaves the list on screen', async (_action, run) => {
    page.isWindow = isWindow;
    render(<ProEmailView emailId="m9" client={clients.theirs} clientAccountId="theirs" onClose={() => {}} noAutomaticActions />);
    await waitFor(() => expect(viewer.props?.email).toBeTruthy());
    await act(async () => { await run(); });
    await settled();
    // A window hands its notice to the main one.
    if (isWindow) act(() => takeOverMoved(page.notices[0] as PopoutMovedNotice, (key) => key));
    const undo = useToastStore.getState().toasts.find((toast) => toast.action)!.action!;
    await act(async () => { undo.onClick(); });
    await settled();
    expect(clients.theirs.restoreEmails.mock.calls.map(([points]) => points.map(({ id, mailboxIds }: { id: string; mailboxIds: object }) => [id, mailboxIds]))).toEqual([[['m9', { inbox: true }]]]);
    await shows('mine');
  });
});
