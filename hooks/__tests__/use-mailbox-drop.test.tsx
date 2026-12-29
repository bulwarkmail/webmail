import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { DragEvent } from 'react';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { mailOrigin, markOrigin } from '@/lib/mail-origin';

const drag = vi.hoisted(() => ({
  isDragging: true,
  sourceMailboxId: '' as string | null,
  draggedEmails: [] as Email[],
  endDrag: () => {},
  markDropped: () => {},
}));
vi.mock('@/contexts/drag-drop-context', () => ({ useDragDropContext: () => drag }));

const { useMailboxDrop } = await import('../use-mailbox-drop');

// userb is logged in to a Stalwart 0.16.23 and a 1.0 server and is account `e`
// on both: a folder's account id can't say which login it belongs to, only
// the sidebar list it is shown in can. Both have their own Archive as `f`.

function mailbox(overrides: Partial<Mailbox>): Mailbox {
  return {
    id: 'f', name: 'Archive', role: 'archive', sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true },
    isSubscribed: true, isShared: false, accountId: 'e',
    ...overrides,
  };
}

function email(overrides: Partial<Email>): Email {
  return { id: 'x', threadId: 't', subject: 's', receivedAt: '2026-09-01T08:00:00Z', keywords: {}, mailboxIds: { a: true }, ...overrides } as Email;
}

function dropEvent(ids: string[]): DragEvent<HTMLDivElement> {
  return {
    preventDefault: () => {},
    stopPropagation: () => {},
    dataTransfer: { getData: () => JSON.stringify(ids) },
  } as unknown as DragEvent<HTMLDivElement>;
}

describe('useMailboxDrop', () => {
  const client016 = { getAccountId: () => 'e' } as unknown as IJMAPClient;
  const client10 = { getAccountId: () => 'e' } as unknown as IJMAPClient;
  let moveEmailsToMailbox: ReturnType<typeof vi.fn>;
  let crossAccountMoveEmails: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    moveEmailsToMailbox = vi.fn().mockResolvedValue(true);
    crossAccountMoveEmails = vi.fn().mockResolvedValue(true);
    useAuthStore.setState({
      client: client016,
      activeAccountId: 'userb@v016',
      getClientForAccount: (id: string) => (id === 'userb@v016' ? client016 : id === 'userb@v10' ? client10 : undefined),
      // The 1.0 login first: matching the folder's account id against each
      // login's own used to pick it for the 0.16.23 login's folders too.
      getAllConnectedClients: () => new Map([['userb@v10', client10], ['userb@v016', client016]]),
    } as never);
    useEmailStore.setState({
      isUnifiedView: false,
      selectedKeyword: null,
      searchQuery: '',
      viewingAccountId: null,
      selectedMailbox: 'a',
      mailboxes: [mailbox({ id: 'a', name: 'Inbox', role: 'inbox' }), mailbox({})],
      selectedEmailKeys: new Set(),
      moveEmailsToMailbox: moveEmailsToMailbox as never,
      crossAccountMoveEmails: crossAccountMoveEmails as never,
      refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined) as never,
    });
    drag.sourceMailboxId = 'a';
    drag.draggedEmails = [email({ id: 'm1' })];
  });

  const drop = async (target: Mailbox, ids: string[], accountId?: string) => {
    const { result } = renderHook(() => useMailboxDrop({ mailbox: target, accountId, onSuccess: () => {}, onError: () => {} }));
    await act(async () => { result.current.dropHandlers.onDrop(dropEvent(ids)); });
  };

  it('lets the store move a drop from the unified view, into the folder of the login it is listed under', async () => {
    useEmailStore.setState({ isUnifiedView: true, selectedMailbox: '__unified_inbox' });
    drag.sourceMailboxId = '__unified_inbox';
    drag.draggedEmails = [
      email({ id: 'm016', accountId: 'userb@v016', sourceClientAccountId: 'userb@v016', sourceAccountId: 'e' }),
      email({ id: 't016', accountId: 'c', sourceClientAccountId: 'userb@v016', sourceAccountId: 'c' }),
    ];

    await drop(mailbox({}), ['m016', 't016'], 'userb@v10');
    await drop(mailbox({}), ['m016', 't016']);

    expect(moveEmailsToMailbox.mock.calls).toEqual([
      [client016, ['m016', 't016'], 'f', 'userb@v10', drag.draggedEmails, []],
      [client016, ['m016', 't016'], 'f', 'userb@v016', drag.draggedEmails, []],
    ]);
    expect(crossAccountMoveEmails).not.toHaveBeenCalled();
  });

  // The team's `x` and usera's own `x` are unrelated messages; one of them
  // is dragged.
  it('hands the store the dragged row, not only its id, in a list that mixes accounts', async () => {
    useEmailStore.setState({ isUnifiedView: true, selectedMailbox: '__unified_inbox' });
    drag.sourceMailboxId = '__unified_inbox';
    const dragged = email({ id: 'x', sourceClientAccountId: 'userb@v016', sourceAccountId: 'c' });
    drag.draggedEmails = [dragged];

    await drop(mailbox({}), ['x']);

    expect(moveEmailsToMailbox).toHaveBeenCalledWith(client016, ['x'], 'f', 'userb@v016', [dragged], []);
  });

  it('moves a drop onto another login\'s folder across accounts, although both logins are account `e`', async () => {
    useAuthStore.setState({
      getAllConnectedClients: () => new Map([['userb@v016', client016], ['userb@v10', client10]]),
    } as never);

    await drop(mailbox({}), ['m1'], 'userb@v10');

    expect(crossAccountMoveEmails).toHaveBeenCalledWith(new Map([['userb@v016', ['m1']]]), 'userb@v10', 'f', undefined, undefined, { receipts: [] });
    expect(moveEmailsToMailbox).not.toHaveBeenCalled();
  });

  it('moves a drop onto the active login\'s own folder in place', async () => {
    await drop(mailbox({}), ['m1']);

    expect(moveEmailsToMailbox).toHaveBeenCalledWith(client016, ['m1'], 'f', 'userb@v016', drag.draggedEmails, []);
    expect(crossAccountMoveEmails).not.toHaveBeenCalled();
  });

  // The 1.0 login is account `k` and browsed in the sidebar; its Inbox has the
  // id of the active login's Inbox. The folder on screen is the browsed
  // login's, so a drop onto that login's own Archive stays in its account.
  it('moves a drop from a browsed login\'s folder onto that login\'s own folder in place', async () => {
    useEmailStore.setState({
      viewingAccountId: 'userb@v10',
      accountMailboxes: { 'userb@v10': [mailbox({ id: 'a', name: 'Inbox', role: 'inbox', accountId: 'k' }), mailbox({ accountId: 'k' })] },
    } as never);

    await drop(mailbox({ accountId: 'k' }), ['m1'], 'userb@v10');

    expect(moveEmailsToMailbox).toHaveBeenCalledWith(client016, ['m1'], 'f', 'userb@v10', drag.draggedEmails, []);
    expect(crossAccountMoveEmails).not.toHaveBeenCalled();
  });

  // mail-p3-7: the toast counts what the list shows, conversations when it groups them.
  it('counts the conversations dropped, or the emails with conversations off', async () => {
    drag.draggedEmails = [
      email({ id: 'a1', threadId: 'ta' }), email({ id: 'a2', threadId: 'ta' }),
      email({ id: 'b1', threadId: 'tb' }), email({ id: 'b2', threadId: 'tb' }),
    ];
    const counts: number[] = [];
    const dropCounting = async () => {
      const { result } = renderHook(() => useMailboxDrop({ mailbox: mailbox({}), onSuccess: (count) => { counts.push(count); }, onError: () => {} }));
      await act(async () => { result.current.dropHandlers.onDrop(dropEvent(['a1', 'a2', 'b1', 'b2'])); });
    };
    useSettingsStore.setState({ disableThreading: false });
    await dropCounting();
    useSettingsStore.setState({ disableThreading: true });
    await dropCounting();
    expect(counts).toEqual([2, 4]);
  });
});

// The folder on screen can change while the pointer is down: Back, or the folder goes away.
describe('a drop once another folder is open', () => {
  type Place = 'own' | 'team' | 'else';
  const rights = mailbox({}).myRights;
  const folderIn = (place: Place, id: string, role?: string) => mailbox({
    id: place === 'team' ? `team:${id}` : id, originalId: id, name: role ?? id, role, accountId: place, isShared: place === 'team', myRights: rights,
  });
  const foldersOf = (place: Place) => [folderIn(place, 'a', 'inbox'), folderIn(place, 'p')];
  const row = (id: string, place: Place) => {
    const own = place === 'else' ? 'else' : 'own';
    return markOrigin(email({ id, threadId: `t${id}`, subject: `${place} ${id}` }), mailOrigin(`https://${own}.example`, own, place));
  };
  const open = (place: Place) => {
    if (place === 'else') useEmailStore.getState().selectAccountMailbox('other', 'a');
    else if (useEmailStore.getState().viewingAccountId) useEmailStore.getState().selectAccountMailbox(null, folderIn(place, 'a').id);
    else useEmailStore.getState().selectMailbox(folderIn(place, 'a').id);
    useEmailStore.setState({ emails: ['m1', 'm2', 'm3'].map((id) => row(id, place)) });
  };
  let requests: unknown[][];
  const clientOf = (login: string, own: Place) => {
    const note = (method: string) => async (...args: unknown[]) => { requests.push([login, method, ...args]); return 'new'; };
    return {
      getAccountId: () => own, getServerUrl: () => `https://${own}.example`,
      moveEmail: note('move'), batchMoveEmails: note('move'), copyEmailAcrossAccounts: note('copy'),
      getEmail: async (id: string) => ({ id, blobId: `blob-${id}`, keywords: {} }), fetchBlob: async () => new Blob(['mail']),
      importRawEmail: note('import'), deleteEmail: note('delete'),
    } as unknown as IJMAPClient;
  };

  beforeEach(() => {
    requests = [];
    const logins: Record<string, IJMAPClient> = { me: clientOf('me', 'own'), other: clientOf('other', 'else') };
    useAuthStore.setState({
      client: logins.me, activeAccountId: 'me', getClientForAccount: (id: string) => logins[id], getAllConnectedClients: () => new Map(Object.entries(logins)),
    } as never);
    useEmailStore.setState({
      ...useEmailStore.getInitialState(), mailboxes: [...foldersOf('own'), ...foldersOf('team')], accountMailboxes: { other: foldersOf('else') },
      fetchMailboxes: vi.fn(), fetchAccountMailboxes: vi.fn(), refreshCurrentMailbox: vi.fn(),
    } as never, true);
  });

  it.each<[string, Place, string[], Place, Place, unknown[]]>([
    ['one', 'team', ['m1'], 'own', 'team', ['me', 'move', ['m1'], 'p', 'team']],
    ['several', 'team', ['m1', 'm2'], 'own', 'team', ['me', 'move', ['m1', 'm2'], 'p', 'team']],
    ['one, the other way round', 'own', ['m1'], 'team', 'own', ['me', 'move', ['m1'], 'p', 'own']],
    ['one, with a third folder open by then', 'own', ['m1'], 'else', 'own', ['me', 'move', ['m1'], 'p', 'own']],
    ['one of the third folder', 'else', ['m1'], 'own', 'else', ['other', 'move', ['m1'], 'p', 'else']],
    ['one into a folder beside the one open by then', 'team', ['m1'], 'own', 'own', ['me', 'copy', 'm1', 'team', 'own', 'p', undefined]],
  ])('moves the messages dragged: %s', async (_name, from, ids, shown, into, request) => {
    open(from);
    drag.sourceMailboxId = folderIn(from, 'a').id;
    drag.draggedEmails = useEmailStore.getState().emails.filter((e) => ids.includes(e.id));
    open(shown);
    useEmailStore.setState({ selectedEmail: useEmailStore.getState().emails[0], selectedEmailKeys: new Set(['m1']) });
    const undo = vi.fn();
    const { result } = renderHook(() => useMailboxDrop({
      mailbox: folderIn(into, 'p'), accountId: into === 'else' ? 'other' : 'me', onSuccess: (_count, _name, restore) => undo(restore), onError: () => {},
    }));
    await act(async () => { result.current.dropHandlers.onDrop(dropEvent(ids)); });

    expect(requests).toEqual([request]);
    // What is on screen stays as it is.
    const state = useEmailStore.getState();
    expect([state.emails.map((e) => e.subject), state.selectedEmail?.subject, [...state.selectedEmailKeys]])
      .toEqual([['m1', 'm2', 'm3'].map((id) => `${shown} ${id}`), `${shown} m1`, ['m1']]);
    expect(undo.mock.calls[0][0].map((batch: { accountId?: string; points: { id: string }[] }) => [batch.accountId, batch.points.map((p) => p.id)])).toEqual([[from, ids]]);
  });

  // The folder is listed under the other login.
  it.each<[string, Place, boolean]>([
    ['from a folder', 'team', false],
    ['from the own folder', 'own', false],
    ['from a list that mixes accounts', 'team', true],
  ])('moves into the folder dropped on, %s', async (_name, from, isMerged) => {
    useEmailStore.setState({ accountSharedMailboxes: { other: foldersOf('team') } });
    open(from);
    drag.sourceMailboxId = folderIn(from, 'a').id;
    if (isMerged) {
      useEmailStore.setState((state) => ({ isUnifiedView: true, emails: state.emails.map((e) => ({ ...e, sourceClientAccountId: 'me', sourceAccountId: from })) }));
    }
    drag.draggedEmails = [useEmailStore.getState().emails[0]];
    const errors: string[] = [];
    const { result } = renderHook(() => useMailboxDrop({ mailbox: folderIn('team', 'p'), accountId: 'other', onSuccess: () => {}, onError: (error) => { errors.push(error); } }));
    await act(async () => { result.current.dropHandlers.onDrop(dropEvent(['m1'])); });

    expect(errors).toEqual([]);
    expect(requests.map(([login, method, ...args]) => (method === 'import' ? [login, method, args[1], args[3]] : [login, method, ...args]))).toEqual([
      ['other', 'import', { p: true }, 'team'],
      ['me', 'delete', 'm1', from === 'own' && !isMerged ? undefined : from],
    ]);
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['m2', 'm3']);
  });
});
