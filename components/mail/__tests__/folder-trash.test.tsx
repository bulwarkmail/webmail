import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { DEFAULT_MAILBOX_RIGHTS, type Mailbox } from '@/lib/jmap/types';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import { generateScript } from '@/lib/sieve/generator';
import { parseScript } from '@/lib/sieve/parser';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useToastStore } from '@/stores/toast-store';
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
    openFolder: vi.fn(), showListOnPhone: vi.fn(), buildPopulatedUnifiedAccounts: vi.fn(),
  }));
  const remove = () => act(async () => { await result.current.handleDeleteFolder('travel'); });
  const undo = () => act(async () => { useToastStore.getState().toasts.find(t => t.action)?.action?.onClick(); });
  return { client, confirm, events, remove, undo, script: (s: string) => { content = s; }, result };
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

it('refuses deletion without a Trash role or permission to move', async () => {
  const leaf = initial().filter(m => m.id !== 'tickets');
  const locked = leaf.map(m => m.id === 'bin' ? { ...m, myRights: { ...m.myRights, mayCreateChild: false } } : m);
  for (const folders of [leaf.filter(m => !m.role), locked]) {
    const { client, remove } = setup(folders);
    await remove();
    expect(client.deleteMailbox).not.toHaveBeenCalled();
    expect(client.updateMailbox).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts.at(-1)?.type).toBe('error');
  }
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
  await useEmailStore.getState().emptyMailbox(client, 'bin');
  expect(client.deleteMailbox.mock.calls.map(([id]) => id)).toEqual(['tickets', 'travel', 'work']);
  expect(client.emptyMailbox).toHaveBeenCalledWith('bin', undefined);
});

it('keeps new folders out of a previously confirmed Empty Trash', async () => {
  const folders = initial().map(m => m.id === 'work' ? { ...m, parentId: 'bin' } : m);
  const { client } = setup(folders);
  client.getMailboxes.mockResolvedValueOnce([...folders, box('new', 'bin')]);
  await expect(useEmailStore.getState().emptyMailbox(client, 'bin')).rejects.toThrow();
  expect(client.deleteMailbox).not.toHaveBeenCalled();
  expect(client.emptyMailbox).not.toHaveBeenCalled();
});

it('restores an open child on Undo, without switching logins', async () => {
  const { remove, undo } = setup();
  useEmailStore.setState({ selectedMailbox: 'tickets' });
  await remove();
  expect(useEmailStore.getState().selectedMailbox).toBe('inbox');
  await undo();
  await waitFor(() => expect(useEmailStore.getState().selectedMailbox).toBe('tickets'));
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
