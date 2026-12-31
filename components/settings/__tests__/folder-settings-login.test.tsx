import React from 'react';
import { act, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { DragEndEvent } from '@dnd-kit/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clients, put, servers, signInBoth, writes } from '@/lib/__tests__/helpers/two-logins';
import type { Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useToastStore } from '@/stores/toast-store';
import { FolderSettings } from '../folder-settings';

// The page lists the folders of `me`, the active login, while Mail has a folder of `them` open.
// Every folder id is in both.

const drag = vi.hoisted(() => ({ end: undefined as ((event: DragEndEvent) => void) | undefined }));
vi.mock('@dnd-kit/core', async (importOriginal) => ({
  ...await importOriginal<typeof import('@dnd-kit/core')>(),
  DndContext: ({ children, onDragEnd }: { children: React.ReactNode; onDragEnd: (event: DragEndEvent) => void }) => { drag.end = onDragEnd; return <>{children}</>; },
}));
vi.mock('../settings-section', async (importOriginal) => ({
  ...await importOriginal<typeof import('../settings-section')>(),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SettingItem: ({ label, children }: { label: string; children: React.ReactNode }) => <div data-testid={label}>{children}</div>,
}));

configure({ asyncUtilTimeout: 4000 });

const initialAuth = useAuthStore.getState();
const toasts = () => useToastStore.getState().toasts.map(({ type, title }) => `${type} ${title}`);
const nameOf = (folder: string) => screen.getAllByText(folder).find((el) => el.tagName === 'SPAN')!;
const row = (folder: string) => within(nameOf(folder).parentElement!.parentElement!);
const mail = () => { const { viewingAccountId, selectedMailbox, emails, accountMailboxes } = useEmailStore.getState(); return { viewingAccountId, selectedMailbox, emails, theirs: accountMailboxes.them }; };
const dragged = (active: string, over: string, x = 0) => act(async () => { drag.end!({ active: { id: active }, over: { id: over }, delta: { x, y: 0 } } as unknown as DragEndEvent); });
const set = (change: object) => `me own Mailbox/set ${JSON.stringify(change)}`;
const update = (folder: string, change: object) => set({ update: { [folder]: change } });
const listed = (folders: Mailbox[]) => folders.filter(({ isShared }) => !isShared)
  .map(({ id, name, role, parentId, sortOrder, isSubscribed }) => [id, name, role ?? null, parentId ?? null, sortOrder, isSubscribed].join()).sort();
let before: ReturnType<typeof mail>;
/** All folders but `old`, which is below the Trash: a new order is written for each. */
const TOP_LEVEL = 8;

beforeEach(async () => {
  signInBoth();
  for (const { roles, changed } of Object.values(servers)) {
    Object.assign(roles.own, { jobs: null, play: null, archive: 'archive' });
    Object.assign(changed.own, { jobs: { sortOrder: 1 }, play: { sortOrder: 2 }, work: { sortOrder: 3 } });
  }
  put('m', ['play'], { login: 'them' });
  useToastStore.setState({ toasts: [] });
  useSettingsStore.setState({ hideUnsubscribedFolders: true } as never);
  // On one server the accounts have ids of their own, and only the folders repeat.
  const theirs = (await clients.them.getMailboxes()).map((folder) => ({ ...folder, accountId: 'theirs' }));
  useEmailStore.setState({ ...useEmailStore.getInitialState(), mailboxes: await clients.me.getAllMailboxes(), accountMailboxes: { them: theirs } }, true);
  useEmailStore.getState().selectAccountMailbox('them', 'play');
  await useEmailStore.getState().fetchEmails(clients.me, 'play');
  before = mail();
  render(<FolderSettings />);
  servers.me.calls = []; servers.them.calls = [];
});
afterEach(() => { vi.unstubAllGlobals(); useAuthStore.setState(initialAuth, true); });

const done = (toast: string) => waitFor(() => expect(toasts()).toEqual([`success ${toast}`]));

it.each<[string, () => Promise<unknown>, string[]]>([
  ['a new folder', async () => {
    fireEvent.click(screen.getByText('create_folder'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'New' } });
    fireEvent.click(screen.getByRole('button', { name: 'create' }));
    await done('folder_created');
  }, ['"name":"New"']],
  ['a new subfolder', async () => {
    fireEvent.click(row('work').getByRole('button', { name: 'create_subfolder' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'New' } });
    fireEvent.click(screen.getByRole('button', { name: 'create' }));
    await done('folder_created');
  }, ['"parentId":"work"']],
  ['a new name', async () => {
    fireEvent.click(row('work').getByRole('button', { name: 'rename' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'New' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await done('folder_renamed');
  }, [update('work', { name: 'New' })]],
  ['a role', async () => {
    fireEvent.change(within(screen.getByTestId('role_archive')).getByRole('combobox'), { target: { value: 'work' } });
    await done('role_updated');
  }, [update('archive', { role: null }), update('work', { role: 'archive' })]],
  ['no role', async () => {
    fireEvent.change(within(screen.getByTestId('role_archive')).getByRole('combobox'), { target: { value: '' } });
    await done('role_updated');
  }, [update('archive', { role: null })]],
  ['a hidden folder', async () => {
    fireEvent.click(row('work').getByRole('button', { name: 'hide_folder_named' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
  }, [update('work', { isSubscribed: false })]],
  ['several moved ones', async () => {
    for (const folder of ['work', 'play']) fireEvent.click(row(folder).getByRole('checkbox'));
    fireEvent.change(screen.getByRole('combobox', { name: 'move_to' }), { target: { value: 'jobs' } });
    fireEvent.click(screen.getByRole('button', { name: 'move' }));
    await done('folders_moved');
  }, [set({ update: { play: { parentId: 'jobs' }, work: { parentId: 'jobs' } } })]],
  ['a new order', async () => { await dragged('work', 'jobs'); await waitFor(() => expect(writes()).toHaveLength(TOP_LEVEL)); },
    Array<string>(TOP_LEVEL).fill('"sortOrder"')],
  ['a folder dragged into another', async () => { await dragged('work', 'work', 16); await waitFor(() => expect(writes()).toHaveLength(1)); },
    ['"parentId":"play"']],
])('%s is for the login the page lists, and Mail stays as it is', async (_what, change, wanted) => {
  await change();
  expect(writes().every((write) => write.startsWith('me own Mailbox/set'))).toBe(true);
  expect(writes()).toHaveLength(wanted.length);
  wanted.forEach((part, nth) => expect(writes()[nth]).toContain(part));
  expect(mail()).toEqual(before);
  // The page shows what the server has now.
  await waitFor(async () => expect(listed(useEmailStore.getState().mailboxes)).toEqual(listed(await clients.me.getAllMailboxes())));
});

it.each<[string, () => unknown, number]>([
  ['a role', () => fireEvent.change(within(screen.getByTestId('role_archive')).getByRole('combobox'), { target: { value: 'work' } }), 2],
  ['a new order', () => dragged('work', 'jobs'), TOP_LEVEL],
])('all writes of %s go to one login, whichever folder is opened in between', async (_what, change, count) => {
  act(() => { useEmailStore.getState().selectAccountMailbox(null, 'inbox'); });
  servers.me.instead = (method) => {
    if (method === 'Mailbox/set') useEmailStore.getState().selectAccountMailbox('them', 'work');
    return undefined;
  };
  await change();
  await waitFor(() => expect(writes()).toHaveLength(count));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(writes().every((write) => write.startsWith('me own Mailbox/set'))).toBe(true);
  expect(writes()).toHaveLength(count);
});
