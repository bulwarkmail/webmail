import { act, renderHook } from '@testing-library/react';
import type { DragEvent } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DragDropProvider, useDragDropContext } from '@/contexts/drag-drop-context';
import { UNIFIED_MAILBOX_IDS, type Email, type Mailbox } from '@/lib/jmap/types';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useMailboxDrop } from '../use-mailbox-drop';
import { useTagDrop } from '../use-tag-drop';

// Another folder opens while messages are dragged: one from a link, or the
// inbox when the open one is deleted. The message is one of the folder left.

const box = (id: string, team = false) => ({
  id: team ? `team:${id}` : id, originalId: id, name: id, role: id === 'a' ? 'inbox' : 'none', isShared: team, accountId: team ? 'team' : 'own',
  totalEmails: 1, unreadEmails: 0, totalThreads: 1, unreadThreads: 0, sortOrder: 0, isSubscribed: true, myRights: { mayAddItems: true },
}) as unknown as Mailbox;
const folders = [box('a'), box('p'), box('a', true), box('p', true)];
const mail = (who: string) => ({ id: 'm1', threadId: 't1', subject: `${who} m1`, receivedAt: '2026-11-11T10:00:00Z', keywords: {}, mailboxIds: { a: true }, from: [], to: [], size: 1 }) as unknown as Email;

let writes: unknown[][];
const client = new Proxy({}, { get: (_target, name: string) => {
  if (name === 'then') return undefined;
  if (name === 'getAccountId' || name === 'getUsername') return () => 'own';
  if (name === 'getServerUrl') return () => 'https://mail.example';
  if (name === 'getSharedAccounts' || name === 'hiddenMailboxIds') return () => [];
  if (/^(keeps|has|is|supports|get(Session|MaxDelayedSend|AccountCapability))/.test(name)) return () => false;
  if (name === 'getAllMailboxesWithState') return async () => ({ mailboxes: folders.slice(0, 3), states: {} });
  return async (...args: unknown[]) => { if (/^(batch)?(move|update|set|patch|copy)/i.test(name)) writes.push([name, ...args]); return undefined; };
} }) as never;

beforeEach(() => {
  writes = [];
  clearAllHooks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useAuthStore.setState({ client, activeAccountId: 'me', isAuthenticated: true, getClientForAccount: (() => client) as never, getAllConnectedClients: (() => new Map([['me', client]])) as never } as never);
  useEmailStore.setState({
    ...useEmailStore.getInitialState(), mailboxes: folders, selectedMailbox: 'a', emails: [mail('own')],
    fetchMailboxes: vi.fn(), fetchEmails: vi.fn(), refreshCurrentMailbox: vi.fn(), fetchTagCounts: vi.fn(), fetchAccountMailboxes: vi.fn(),
  } as never, true);
});

const from = { selectedMailbox: 'a', isUnifiedView: false, unifiedRole: null, mailboxes: folders };
/** Drags `row` to the own folder "p" and to a tag, with `meanwhile` in between. */
const drop = async (meanwhile: () => unknown, row = mail('own'), start: Record<string, unknown> = from) => {
  const onError = vi.fn();
  const { result } = renderHook(() => ({
    drag: useDragDropContext(), folder: useMailboxDrop({ mailbox: folders[1], onError }), tag: useTagDrop({ tagId: 'work', onError }),
  }), { wrapper: DragDropProvider });
  const event = { preventDefault() {}, stopPropagation() {}, dataTransfer: { getData: () => '["m1"]' } } as unknown as DragEvent<HTMLDivElement>;
  for (const target of ['folder', 'tag'] as const) {
    act(() => useEmailStore.setState({ ...start, emails: [row] }));
    act(() => result.current.drag.startDrag([row], useEmailStore.getState().selectedMailbox));
    await act(async () => { await meanwhile(); });
    await act(async () => { await result.current[target].dropHandlers.onDrop(event); });
  }
  return { errors: onError.mock.calls.length, dragging: result.current.drag.isDragging };
};
const wrote = () => writes.map(([name, ...args]) => [name, JSON.stringify(args).includes('"team"') ? 'team' : 'own']);

describe('dropping a message on a folder or a tag', () => {
  it('writes to the message dragged', async () => {
    expect(await drop(() => {})).toEqual({ errors: 0, dragging: false });
    expect(wrote()).toEqual([['moveEmail', 'own'], ['batchUpdateKeywords', 'own']]);
  });

  it('writes to the message dragged from the unified inbox, whatever account it is in', async () => {
    const unified = { selectedMailbox: UNIFIED_MAILBOX_IDS.inbox, isUnifiedView: true, unifiedRole: 'inbox', mailboxes: folders };
    const stamped = (account: string) => ({ ...mail(account), sourceClientAccountId: 'me', sourceAccountId: account });
    expect(await drop(() => {}, stamped('own'), unified)).toEqual({ errors: 0, dragging: false });
    expect(wrote()).toEqual([['batchMoveEmails', 'own'], ['batchUpdateKeywords', 'own']]);
    writes = [];
    expect(await drop(() => {}, stamped('team'), unified)).toEqual({ errors: 0, dragging: false });
    expect(wrote().at(-1)).toEqual(['batchUpdateKeywords', 'team']);
  });

  it.each([
    ['a link opened another folder', from, () => { useEmailStore.getState().selectAccountMailbox(null, 'team:a'); useEmailStore.setState({ emails: [mail('team')] }); }],
    ['the open folder was deleted', { ...from, selectedMailbox: 'team:p' }, () => useEmailStore.getInitialState().fetchMailboxes(client)],
  ])('writes nothing and says so once %s', async (_what, start, meanwhile) => {
    expect(await drop(meanwhile, mail(start.selectedMailbox === 'a' ? 'own' : 'team'), start)).toEqual({ errors: 2, dragging: false });
    expect(useEmailStore.getState().selectedMailbox).not.toBe(start.selectedMailbox);
    expect(writes).toEqual([]);
  });
});
