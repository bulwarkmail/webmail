import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { folderToEmpty } from '@/lib/__tests__/helpers/folder-to-empty';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { jmapError } from '@/lib/jmap/core/errors';
import { DEFAULT_MAILBOX_RIGHTS, UNIFIED_MAILBOX_IDS, type Mailbox } from '@/lib/jmap/types';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import { generateScript } from '@/lib/sieve/generator';
import { parseScript } from '@/lib/sieve/parser';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useToastStore } from '@/stores/toast-store';
import { runUndo, undoHistory } from '@/lib/undo-history';
import { useFolderActions } from '../use-folder-actions';

const box = (id: string, parentId?: string, role?: string): Mailbox => ({
  id, name: id, parentId, role, sortOrder: 1, totalEmails: 2, unreadEmails: 0,
  totalThreads: 1, unreadThreads: 0, myRights: DEFAULT_MAILBOX_RIGHTS, isSubscribed: true,
});
const rule = (id: string, value: string, mailboxId?: string, enabled = true): FilterRule => ({
  id, name: id, enabled, matchType: 'all', conditions: [{ field: 'all', comparator: 'any', value: '' }],
  actions: [{ type: 'copy', value, mailboxId }], stopProcessing: true,
});
const extensions = ['fileinto', 'copy', 'mailboxid'];
const initial = () => [box('inbox', undefined, 'inbox'), box('bin', undefined, 'trash'),
  box('work'), box('travel', 'work'), box('tickets', 'travel')];

beforeEach(() => useToastStore.setState({ toasts: [] }));

function setup(folders = initial()) {
  let content = generateScript([rule('id', 'old', 'tickets'), rule('path', 'work/travel'),
    rule('already off', 'work/travel', undefined, false), rule('other', 'work/other')], undefined, { extensions });
  const events: string[] = [];
  const client = makeClientDouble({
    getMailboxes: async () => folders,
    getAllMailboxesWithState: async () => ({ mailboxes: folders, states: {} }),
    supportsSieve: () => true,
    getSieveCapabilities: () => ({ sieveExtensions: extensions }),
    getSieveScripts: async () => [{ id: 's', blobId: 'b', name: 'Rules', isActive: true }],
    getSieveScriptContent: async () => content,
    updateSieveScript: async (_id: string, script: string) => {
      content = script;
      events.push(parseScript(script).rules.filter(r => r.enabled).map(r => r.name).join());
    },
    updateMailbox: async (id: string, patch: { parentId: string; name?: string }) => {
      events.push(patch.parentId);
      folders = folders.map(m => m.id === id ? { ...m, ...patch } : m);
    },
  });
  const confirm = vi.fn(async () => true);
  useAuthStore.setState({ client, activeAccountId: 'a', getClientForAccount: () => client } as never);
  useEmailStore.setState({ mailboxes: folders, selectedMailbox: 'inbox', viewingAccountId: null });
  const { result } = renderHook(() => useFolderActions({
    client, mailboxes: folders, selectedMailbox: 'inbox', ask: { confirm } as never,
    openFolder: vi.fn(async () => {}), showListOnPhone: vi.fn(), buildPopulatedUnifiedAccounts: vi.fn(async () => []),
  }));
  const remove = () => act(async () => { await result.current.handleDeleteFolder('travel'); });
  const undo = () => act(async () => { useToastStore.getState().toasts.find(t => t.action)?.action?.onClick(); });
  return { client, confirm, events, remove, undo, folders: () => folders, script: (s: string) => { content = s; }, result };
}

it('switches id and path deliveries off before moving, then restores only those after Undo', async () => {
  const { events, remove, undo } = setup();
  await remove();
  expect(events).toEqual(['other', 'bin']);
  await undo();
  await waitFor(() => expect(events).toEqual(['other', 'bin', 'work', 'id,path,other']));
});

it('restores delivery when the server refuses the move', async () => {
  const { client, events, remove } = setup();
  client.updateMailbox.mockRejectedValueOnce(new Error('refused'));
  await remove();
  expect(events).toEqual(['other', 'id,path,other']);
  expect(useToastStore.getState().toasts.at(-1)?.type).toBe('error');
});

it('stops before moving when the filter write fails', async () => {
  const { client, remove } = setup();
  client.updateSieveScript.mockRejectedValueOnce(new Error('refused'));
  await remove();
  expect(client.updateSieveScript).toHaveBeenCalledOnce();
  expect(client.updateMailbox).not.toHaveBeenCalled();
});

it('leaves a script changed while the question was open alone', async () => {
  const { client, confirm, remove, script } = setup();
  confirm.mockImplementationOnce(async () => { script('keep;'); return true; });
  await remove();
  expect(confirm).toHaveBeenCalledOnce();
  expect(client.updateSieveScript).not.toHaveBeenCalled();
  expect(client.updateMailbox).not.toHaveBeenCalled();
});

it('keeps hand-written delivery intact and warns about it', async () => {
  const { client, confirm, remove, script } = setup();
  script('require ["fileinto", "mailboxid"]; fileinto :mailboxid "tickets" "old";');
  await remove();
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('readonly_rules') }));
  expect(client.updateSieveScript).not.toHaveBeenCalled();
  expect(client.updateMailbox).toHaveBeenCalledOnce();
});

it('uses a free name in Trash and restores the name and parent in one update', async () => {
  const { client, remove, undo } = setup([...initial(), { ...box('taken', 'bin'), name: 'travel' }]);
  await remove();
  expect(client.updateMailbox).toHaveBeenCalledWith('travel', { name: 'travel (2)', parentId: 'bin' }, undefined);
  await undo();
  await waitFor(() => expect(client.updateMailbox).toHaveBeenLastCalledWith('travel', { name: 'travel', parentId: 'work' }, undefined));
});

it('deletes only inside Trash, deepest first, without Undo', async () => {
  const { client, remove, confirm } = setup(initial().map(m => m.id === 'work' ? { ...m, parentId: 'bin' } : m));
  await remove();
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('delete_tree_forever') }));
  expect(client.deleteMailbox.mock.calls).toEqual([['tickets', undefined, { removeEmails: true }], ['travel', undefined, { removeEmails: true }]]);
  expect(useToastStore.getState().toasts.some(t => t.action)).toBe(false);
});

it.each(['flat', 'missing', 'unmovable'])('asks before permanently deleting on a %s folder/Trash account', async kind => {
  const folders = kind === 'missing' ? initial().filter(m => m.role !== 'trash')
    : kind === 'flat' ? initial().map(m => m.role === 'trash' ? { ...m, myRights: { ...m.myRights, mayCreateChild: false } } : m)
      : initial().map(m => m.id === 'travel' ? { ...m, myRights: { ...m.myRights, mayRename: false } } : m);
  const { client, remove, confirm } = setup(folders);
  confirm.mockResolvedValueOnce(false);
  await remove();
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('delete_tree_forever') }));
  expect(client.deleteMailbox).not.toHaveBeenCalled();
  await remove();
  expect(client.deleteMailbox.mock.calls.map(([id]) => id)).toEqual(['tickets', 'travel']);
  expect(client.updateMailbox).not.toHaveBeenCalled();
});

it('asks before dropping onto Trash and respects cancellation', async () => {
  const { client, confirm, result } = setup();
  confirm.mockResolvedValueOnce(false);
  await act(async () => { await result.current.handleMoveFolder('travel', 'bin'); });
  expect(confirm).toHaveBeenCalledOnce();
  expect(client.updateSieveScript).not.toHaveBeenCalled();
  expect(client.updateMailbox).not.toHaveBeenCalled();
});

it('empties the folders under Trash before emptying Trash itself', async () => {
  const { client } = setup(initial().map(m => m.id === 'work' ? { ...m, parentId: 'bin' } : m));
  await useEmailStore.getState().emptyMailbox(client, 'bin', folderToEmpty(useEmailStore.getState(), 'bin'));
  expect(client.deleteMailbox.mock.calls.map(([id]) => id)).toEqual(['tickets', 'travel', 'work']);
  expect(client.emptyMailbox).toHaveBeenCalledWith('bin', undefined);
});

it('keeps new folders out of a previously confirmed Empty Trash', async () => {
  const folders = initial().map(m => m.id === 'work' ? { ...m, parentId: 'bin' } : m);
  const { client } = setup(folders);
  client.getMailboxes.mockResolvedValueOnce([...folders, box('new', 'bin')]);
  await expect(useEmailStore.getState().emptyMailbox(client, 'bin', folderToEmpty(useEmailStore.getState(), 'bin'))).rejects.toThrow();
  expect(client.deleteMailbox).not.toHaveBeenCalled();
  expect(client.emptyMailbox).not.toHaveBeenCalled();
});

it('restores an open child on Undo, without switching logins', async () => {
  const { remove, undo, client } = setup();
  const fetch = vi.spyOn(useEmailStore.getState(), 'fetchEmails').mockResolvedValue(undefined);
  useEmailStore.setState({ selectedMailbox: 'tickets' });
  await remove();
  expect(useEmailStore.getState().selectedMailbox).toBe('inbox');
  expect(fetch).toHaveBeenCalledWith(client, 'inbox');
  await undo();
  await waitFor(() => expect(useEmailStore.getState().selectedMailbox).toBe('tickets'));
  expect(fetch).toHaveBeenLastCalledWith(client, 'tickets');
  fetch.mockRestore();
});

it('keeps delete and Undo on the other login despite matching folder ids', async () => {
  const { client, result, undo } = setup();
  let folders = initial();
  const other = makeClientDouble({
    getMailboxes: async () => folders,
    updateMailbox: async (id: string, patch: { parentId: string }) => {
      folders = folders.map(m => m.id === id ? { ...m, ...patch } : m);
    },
  });
  useAuthStore.setState({ getClientForAccount: (id: string) => id === 'b' ? other : client } as never);
  useEmailStore.setState({ accountMailboxes: { b: folders }, selectedMailbox: 'travel' });
  await act(async () => { await result.current.handleDeleteFolder('travel', 'folder:travel', 'b'); });
  expect(other.updateMailbox).toHaveBeenCalledWith('travel', { parentId: 'bin' }, undefined);
  expect(useEmailStore.getState().selectedMailbox).toBe('travel');
  await undo();
  await waitFor(() => expect(other.updateMailbox).toHaveBeenLastCalledWith('travel', { parentId: 'work' }, undefined));
  expect(client.updateMailbox).not.toHaveBeenCalled();
  expect(client.updateSieveScript).not.toHaveBeenCalled();
});

it('does not re-enable delivery when Undo cannot move the folder out of Trash', async () => {
  const { client, events, remove, undo } = setup();
  await remove();
  client.updateMailbox.mockRejectedValueOnce(new Error('parent gone'));
  await undo();
  await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.type).toBe('error'));
  expect(events).toEqual(['other', 'bin']);
});

it('never switches delivery back on if the original parent is now in Trash', async () => {
  const { client, events, remove, undo } = setup();
  await remove();
  client.getMailboxes.mockResolvedValueOnce(initial().map(m => ['work', 'travel'].includes(m.id) ? { ...m, parentId: 'bin' } : m));
  await undo();
  await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.type).toBe('error'));
  expect(events).toEqual(['other', 'bin']);
});

it('preserves the vacation reply, comments, hand-written rules and later unrelated edits', async () => {
  const { client, events, remove, undo, script } = setup();
  const external = 'if true { fileinto "Other"; }';
  const build = (enabled: boolean, later = false) => generateScript([
    rule('id', 'old', 'tickets', enabled),
    ...(later ? [rule('later', 'Outside')] : []),
    { ...rule('external', 'Other'), origin: 'external', rawBlock: external },
  ], { isEnabled: true, subject: 'Away', textBody: 'Back Monday' }, { extensions, comments: { above: '# My comment', below: '' } });
  script(build(true));
  await remove();
  const disabled = client.updateSieveScript.mock.calls[0][1] as string;
  for (const text of ['# My comment', 'Back Monday', external]) expect(disabled).toContain(text);
  script(build(false, true));
  await undo();
  await waitFor(() => expect(client.updateSieveScript).toHaveBeenCalledTimes(2));
  expect(events.at(-1)).toContain('id,later');
});

it('refuses to delete a folder containing a system folder or protected child', async () => {
  for (const child of [box('child', 'travel', 'sent'), { ...box('child', 'travel'), myRights: { ...DEFAULT_MAILBOX_RIGHTS, mayDelete: false } }]) {
    const { client, remove, confirm } = setup([...initial(), child]);
    // The local list has not seen the child yet.
    useEmailStore.setState({ mailboxes: initial().filter(m => m.id !== 'tickets') });
    await remove();
    expect(confirm).not.toHaveBeenCalled();
    expect(client.updateMailbox).not.toHaveBeenCalled();
    expect(client.updateSieveScript).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts.at(-1)?.type).toBe('error');
  }
});

it('moves the confirmed tree even when mail arrives while the question is open', async () => {
  const { client, remove, confirm, folders } = setup();
  confirm.mockImplementationOnce(async () => { folders().at(-1)!.totalEmails++; return true; });
  await remove();
  expect(client.updateMailbox).toHaveBeenCalledOnce();
});

it.each([-1, 1])('only refuses permanent deletion when more mail arrived (%i)', async delta => {
  const { client, remove, confirm, folders } = setup(initial().map(m => m.id === 'travel' ? { ...m, parentId: 'bin' } : m));
  confirm.mockImplementationOnce(async () => { folders().at(-1)!.totalEmails += delta; return true; });
  await remove();
  expect(client.deleteMailbox).toHaveBeenCalledTimes(delta > 0 ? 0 : 2);
  if (delta > 0) expect(useToastStore.getState().toasts.at(-1)?.title).toContain('tree_changed');
});

it('asks again if mail arrives in an empty parent after deleting its child', async () => {
  const { client, remove, confirm, folders } = setup(initial().filter(m => m.role !== 'trash').map(m => ({ ...m, totalEmails: 0 })));
  confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  client.deleteMailbox.mockImplementationOnce(async () => {
    folders().pop();
    folders().at(-1)!.totalEmails = 1;
  }).mockRejectedValueOnce(jmapError('new mail', { type: 'mailboxHasEmail' }));
  await remove();
  expect(client.deleteMailbox.mock.calls.map(([id, , options]) => [id, options?.removeEmails]))
    .toEqual([['tickets', undefined], ['travel', undefined]]);
  expect(confirm).toHaveBeenCalledTimes(2);
  const warning = useToastStore.getState().toasts.at(-1)?.title;
  expect(warning).toContain('delete_incomplete');
  expect(warning).toContain('filters_off');
});

it.each(['bin', 'tickets'])('rechecks the confirmed mail count in %s before emptying Trash', async id => {
  const folders = initial().map(m => m.id === 'work' ? { ...m, parentId: 'bin' } : m);
  const { client } = setup(folders);
  const changed = (n: number) => folders.map(m => m.id === id ? { ...m, totalEmails: n } : m);
  client.getMailboxes.mockResolvedValueOnce(changed(3)).mockResolvedValueOnce(changed(1));
  await expect(useEmailStore.getState().emptyMailbox(client, 'bin', folderToEmpty(useEmailStore.getState(), 'bin'))).rejects.toThrow();
  expect(client.deleteMailbox).not.toHaveBeenCalled();
  await useEmailStore.getState().emptyMailbox(client, 'bin', folderToEmpty(useEmailStore.getState(), 'bin'));
  expect(client.emptyMailbox).toHaveBeenCalledOnce();
});

it.each([0, 1])('resumes a shared rule only after both targets return, undoing index %i first', async first => {
  const { client, remove, script, result, folders } = setup([...initial(), box('receipts')]);
  const shared = rule('both', 'work/travel');
  shared.actions.push({ type: 'move', mailboxId: 'receipts', value: 'receipts' });
  script(generateScript([shared], undefined, { extensions }));
  await remove();
  await act(async () => { await result.current.handleDeleteFolder('receipts'); });
  const entries = undoHistory().slice(-2);
  await act(async () => { runUndo(entries[first].id); });
  await waitFor(() => expect(folders().filter(m => m.parentId === 'bin')).toHaveLength(1));
  expect(client.updateSieveScript).toHaveBeenCalledOnce();
  await act(async () => { runUndo(entries[1 - first].id); });
  await waitFor(() => expect(client.updateSieveScript).toHaveBeenCalledTimes(2));
  expect(parseScript(client.updateSieveScript.mock.calls[1][1] as string).rules[0].enabled).toBe(true);
});

it('matches descendants by relative path across two IMAP renames and repairs the rule id', async () => {
  const { client, remove, undo, folders } = setup();
  const update = client.updateMailbox.getMockImplementation()!;
  client.updateMailbox.mockImplementation(async (...args) => {
    await update(...args);
    folders().at(-1)!.id += '-new';
  });
  await remove();
  await undo();
  await waitFor(() => expect(client.updateSieveScript).toHaveBeenCalledTimes(2));
  const restored = parseScript(client.updateSieveScript.mock.calls[1][1] as string).rules[0];
  expect(restored.actions[0].mailboxId).toBe('tickets-new-new');
  expect(restored.enabled).toBe(true);
});

it('offers Undo when the server moved the folder but the reply was lost without filters', async () => {
  const { client, remove, undo, script } = setup();
  script('keep;');
  const update = client.updateMailbox.getMockImplementation()!;
  client.updateMailbox.mockImplementationOnce(async (...args) => { await update(...args); throw Error('lost'); });
  await remove();
  await undo();
  await waitFor(() => expect(client.updateMailbox).toHaveBeenCalledTimes(2));
});

it('reports when the folder came back but its filters could not be restored', async () => {
  const { client, remove, undo } = setup();
  await remove();
  client.updateSieveScript.mockRejectedValueOnce(Error('connection lost'));
  await undo();
  await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.title).toContain('folder_restored'));
});

it('reports a refused move and a failed filter rollback together', async () => {
  const { client, remove, script } = setup();
  client.updateMailbox.mockImplementationOnce(async () => { script('keep;'); throw Error('refused'); });
  await remove();
  expect(useToastStore.getState().toasts.at(-1)?.title).toContain('filters_off');
});

it('reports a partial permanent deletion with delivery already off', async () => {
  const { client, remove } = setup(initial().filter(m => m.role !== 'trash'));
  client.deleteMailbox.mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('refused'));
  await remove();
  expect(useToastStore.getState().toasts.at(-1)?.title).toContain('delete_incomplete');
  expect(useToastStore.getState().toasts.at(-1)?.title).toContain('filters_off');
});

it('restores original bytes when no other edits were made', async () => {
  const { client, remove, undo, script } = setup();
  const original = generateScript([rule('r', 'work/travel')], undefined, { extensions }).replaceAll('\n', '\r\n') + '\r\n# end\r\n';
  script(original);
  await remove();
  await undo();
  await waitFor(() => expect(client.updateSieveScript).toHaveBeenCalledTimes(2));
  expect(client.updateSieveScript.mock.calls[1][1]).toBe(original);
});

it('matches lower-case inbox and dotted paths', async () => {
  const { remove, events, script } = setup(initial().map(m => m.id === 'work' ? { ...m, parentId: 'inbox' } : m));
  script(generateScript([rule('lower', 'inbox/work/travel'), rule('dot', 'INBOX.work.travel.tickets')], undefined, { extensions }));
  await remove();
  expect(events).toEqual(['', 'bin']);
});

it('warns about active managed delivery without modifying it', async () => {
  const { client, remove, confirm, script } = setup();
  client.getSieveScripts.mockResolvedValue([{ id: 'm', name: 'managed', blobId: 'managed', isActive: true }]);
  script('require "fileinto"; fileinto "work/travel";');
  await remove();
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('readonly_rules') }));
  expect(client.updateSieveScript).not.toHaveBeenCalled();
});

it('warns when an included script cannot be inspected', async () => {
  const { client, remove, confirm } = setup();
  client.getSieveScripts.mockResolvedValue([{ id: 's', blobId: 'b', name: 'Rules', isActive: true },
    { id: 'v', blobId: 'v', name: 'vacation', isActive: false }]);
  client.getSieveScriptContent.mockImplementation(async (blob: string) => {
    if (blob === 'v') throw Error('unreadable');
    return 'require "include"; include :optional "vacation";';
  });
  await remove();
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('filters_unavailable') }));
  expect(client.updateMailbox).toHaveBeenCalledOnce();
});

it('keeps a search open and refreshes it when the folder underneath it is deleted', async () => {
  const { remove, client } = setup();
  const refresh = vi.fn(async () => {});
  const before = useEmailStore.getState();
  useEmailStore.setState({ selectedMailbox: 'travel', searchQuery: 'trip', refreshCurrentMailbox: refresh });
  try {
    await remove();
    expect(refresh).toHaveBeenCalledWith(client);
    expect(useEmailStore.getState().searchQuery).toBe('trip');
  } finally {
    useEmailStore.setState(before);
  }
});

it('refreshes an open unified view and closes the reader on a removed message', async () => {
  const { remove, client } = setup();
  const refresh = vi.fn(async () => {});
  const before = useEmailStore.getState();
  useEmailStore.setState({ isUnifiedView: true, unifiedRole: 'trash', selectedMailbox: UNIFIED_MAILBOX_IDS.trash,
    selectedEmail: { id: 'm', mailboxIds: { tickets: true } } as never, refreshCurrentMailbox: refresh });
  try {
    await remove();
    expect(refresh).toHaveBeenCalledWith(client);
    expect(useEmailStore.getState().selectedEmail).toBeNull();
  } finally {
    useEmailStore.setState(before);
  }
});

it('does not delete another login’s shared folder from a pick-only row', async () => {
  const { result, client } = setup();
  const shared = { ...box('owner:travel'), name: 'travel', originalId: 'travel', isShared: true, accountId: 'owner' };
  useEmailStore.setState({ accountSharedMailboxes: { b: [shared] } });
  await act(async () => { await result.current.handleDeleteFolder(shared.id, 'folder:travel', 'b'); });
  expect(client.getMailboxes).not.toHaveBeenCalled();
});

it('routes Empty Trash from the unified toolbar through the unified confirmation', async () => {
  const { result, confirm } = setup();
  confirm.mockResolvedValueOnce(false);
  await act(async () => { await result.current.handleEmptyFolder(UNIFIED_MAILBOX_IDS.trash); });
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'mailbox_context_menu.empty_folder_all_accounts' }));
});

it('never remaps a rule if the old child id is now used elsewhere', async () => {
  const { client, remove, undo, folders, events } = setup();
  useEmailStore.setState({ selectedMailbox: 'tickets' });
  await remove();
  const update = client.updateMailbox.getMockImplementation()!;
  client.updateMailbox.mockImplementationOnce(async (...args) => {
    await update(...args);
    folders().at(-1)!.id = 'replacement';
    folders().push(box('tickets', 'bin'));
  });
  await undo();
  await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.type).toBe('error'));
  expect(events).toEqual(['other', 'bin', 'work']);
  expect(useEmailStore.getState().selectedMailbox).toBe('inbox');
});

it.each([false, true])('rolls back only filters paused by the refused move (first folder restored elsewhere=%s)', async restored => {
  const { client, remove, result, script, folders } = setup([...initial(), box('receipts')]);
  const shared = rule('both', 'work/travel');
  shared.actions.push({ type: 'move', mailboxId: 'receipts', value: 'receipts' });
  script(generateScript([shared, rule('receipts', 'receipts')], undefined, { extensions }));
  await remove();
  const afterFirst = client.updateSieveScript.mock.calls[0][1];
  client.updateMailbox.mockImplementationOnce(async () => {
    if (restored) folders().find(m => m.id === 'travel')!.parentId = 'work';
    throw Error('refused');
  });
  await act(async () => { await result.current.handleDeleteFolder('receipts'); });
  expect(client.updateSieveScript.mock.calls.at(-1)?.[1]).toBe(afterFirst);
  expect(useToastStore.getState().toasts.at(-1)?.title).toBe('settings.folders.move_error');
});

it('warns when managed includes the inactive filters script without activating it', async () => {
  const { client, remove, confirm } = setup();
  client.getSieveScripts.mockResolvedValue([
    { id: 'm', name: 'managed', blobId: 'managed', isActive: true },
    { id: 's', name: 'filters', blobId: 'filters', isActive: false },
  ]);
  client.getSieveScriptContent.mockImplementation(async (blob: string) => blob === 'managed'
    ? 'require "include"; include "filters";' : 'require "fileinto"; fileinto "work/travel";');
  await remove();
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('readonly_rules') }));
  expect(client.updateSieveScript).not.toHaveBeenCalled();
});

it.each([true, false])('closes a shared search result only for its own folder (deleting shared=%s)', async shared => {
  const { result, client } = setup();
  const before = useEmailStore.getState();
  const folder = { ...box('owner:travel'), name: 'travel', originalId: 'travel', isShared: true, accountId: 'owner' };
  const reading = { id: 'm', sourceAccountId: 'owner', sourceClientAccountId: 'a', mailboxIds: { travel: true } };
  useEmailStore.setState({ mailboxes: [...initial(), folder], searchQuery: 'trip', selectedEmail: reading as never,
    refreshCurrentMailbox: vi.fn(async () => {}) });
  try {
    await act(async () => { await result.current.handleDeleteFolder(shared ? folder.id : 'travel'); });
    expect(client.updateMailbox).toHaveBeenCalledOnce();
    expect(useEmailStore.getState().selectedEmail).toEqual(shared ? null : reading);
  } finally {
    useEmailStore.setState(before);
  }
});
