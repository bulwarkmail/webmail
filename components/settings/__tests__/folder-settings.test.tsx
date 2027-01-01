import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FolderSettings } from '../folder-settings';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import type { Mailbox } from '@/lib/jmap/types';

// Settings > Folders, the real page against the stores.

vi.mock('../settings-section', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings-section')>()),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const rights = {
  mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true,
  mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
};

function makeMailbox(overrides: Partial<Mailbox>): Mailbox {
  return {
    id: 'mb', name: 'Folder', sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
    myRights: rights, isSubscribed: true, isShared: false, ...overrides,
  } as Mailbox;
}

// Each part sets the settings it reads; these are the ones others change.
beforeEach(() => {
  useSettingsStore.setState({ folderCountModes: {}, hideUnsubscribedFolders: false } as never);
});


// A folder without Rename or Delete (Inbox) keeps those slots empty, so its
// counter select sits in the same column as the one of a folder that has them.

describe('FolderSettings action columns', () => {
  beforeEach(() => {
    useAuthStore.setState({ client: null } as never);
    useSettingsStore.setState({ folderCountModes: {}, hideUnsubscribedFolders: false } as never);
    useEmailStore.setState({
      mailboxes: [
        makeMailbox({ id: 'inbox', name: 'Inbox', role: 'inbox', sortOrder: 1, myRights: { ...rights, mayRename: false, mayDelete: false } }),
        makeMailbox({ id: 'projects', name: 'Projects', sortOrder: 2 }),
      ],
      fetchMailboxes: vi.fn(),
    } as never);
  });

  it('closes the icon menu on a second click on the folder icon', () => {
    render(<FolderSettings />);
    const icon = screen.getAllByTitle('change_icon')[0];
    const click = () => { fireEvent.mouseDown(icon); fireEvent.mouseUp(icon); fireEvent.click(icon); };
    click();
    expect(screen.getByTitle('Archive')).toBeInTheDocument();
    click();
    expect(screen.queryByTitle('Archive')).toBeNull();
  });

  it('gives every row the same number of slots after the counter', () => {
    render(<FolderSettings />);
    const selects = screen.getAllByRole('combobox', { name: /count_mode/ });
    expect(selects).toHaveLength(2);
    const counts = selects.map((s) => s.parentElement!.children.length);
    expect(counts[0]).toBe(counts[1]);
    // Inbox: subfolder button plus two empty slots; Projects: three buttons.
    expect(selects[0].parentElement!.querySelectorAll('[aria-hidden="true"]').length).toBeGreaterThanOrEqual(2);
  });
});

// #982: each folder row has a counter select that stores a per-folder override.

describe('FolderSettings counter mode (#982)', () => {
  beforeEach(() => {
    useAuthStore.setState({ client: null } as never);
    useSettingsStore.setState({ folderCountModes: { other: 'none' } } as never);
    useEmailStore.setState({
      mailboxes: [makeMailbox({ id: 'drafts', name: 'Drafts', role: 'drafts' })],
      fetchMailboxes: vi.fn(),
    } as never);
  });

  it('stores the chosen mode for the folder and removes it again on default', () => {
    render(<FolderSettings />);
    const select = screen.getByRole('combobox', { name: /count_mode/ }) as HTMLSelectElement;
    expect(select.value).toBe('');

    fireEvent.change(select, { target: { value: 'all' } });
    expect(useSettingsStore.getState().folderCountModes).toEqual({ other: 'none', drafts: 'all' });
    expect(select.value).toBe('all');

    fireEvent.change(select, { target: { value: '' } });
    expect(useSettingsStore.getState().folderCountModes).toEqual({ other: 'none' });
  });
});

// Folders with a role are named as in the sidebar (settings-9, 2026-11-04):
// the server's "Sent Items" or "Junk Mail" never shows, and no second chip
// repeats the role next to the name.

describe('FolderSettings names role folders as the sidebar does', () => {
  beforeEach(() => {
    useAuthStore.setState({ client: null } as never);
    useEmailStore.setState({
      mailboxes: [
        makeMailbox({ id: 'inbox', name: 'Inbox', role: 'inbox' }),
        makeMailbox({ id: 'sent', name: 'Sent Items', role: 'sent', sortOrder: 1 }),
        makeMailbox({ id: 'junk', name: 'Junk Mail', role: 'junk', sortOrder: 2 }),
        makeMailbox({ id: 'trash', name: 'Deleted Items', role: 'trash', sortOrder: 3 }),
        makeMailbox({ id: 'sched', name: 'Scheduled', role: 'scheduled' as never, sortOrder: 4 }),
        makeMailbox({ id: 'work', name: 'Work', sortOrder: 5 }),
      ],
      fetchMailboxes: vi.fn(),
    } as never);
  });

  it('shows the sidebar name for role folders, never the server name', () => {
    render(<FolderSettings />);
    // The test i18n mock echoes the key: the sidebar's mailboxes.<role> keys.
    const rowName = (text: string) => screen.getAllByText(text).find(el => el.tagName === 'SPAN');
    expect(rowName('mailboxes.sent')).toBeTruthy();
    expect(rowName('mailboxes.spam')).toBeTruthy();
    expect(rowName('mailboxes.trash')).toBeTruthy();
    for (const serverName of ['Sent Items', 'Junk Mail', 'Deleted Items']) {
      expect(screen.queryByText(serverName)).toBeNull();
      expect(screen.queryByTitle(serverName)).toBeNull();
    }
    // Folders the sidebar has no name for keep their own.
    expect(rowName('Work')).toBeTruthy();
    expect(rowName('Scheduled')).toBeTruthy();
  });

  it('draws no role chip next to the name', () => {
    render(<FolderSettings />);
    // role_<role> is only the label of its row in Standard folder roles.
    for (const role of ['inbox', 'sent', 'junk', 'trash']) {
      expect(screen.getAllByText(`role_${role}`)).toHaveLength(1);
    }
    expect(screen.queryByText('role_scheduled')).toBeNull();
  });
});

// #984: the role assignment dropdowns listed folders in raw server order.
// They must follow the sidebar order the folder tree produces.

describe('FolderSettings role dropdown order (#984)', () => {
  beforeEach(() => {
    useAuthStore.setState({ client: null } as never);
    useEmailStore.setState({
      // Deliberately unsorted: a child before its parent, a plain folder
      // before the Inbox, and names out of alphabetical order.
      mailboxes: [
        makeMailbox({ id: 'zeta', name: 'Zeta' }),
        makeMailbox({ id: 'proj-b', name: 'Beta', parentId: 'projects' }),
        makeMailbox({ id: 'inbox', name: 'Inbox', role: 'inbox' }),
        makeMailbox({ id: 'projects', name: 'Projects' }),
        makeMailbox({ id: 'proj-a', name: 'Alpha', parentId: 'projects' }),
        makeMailbox({ id: 'alpha', name: 'Alpha' }),
      ],
      fetchMailboxes: vi.fn(),
    } as never);
  });

  it('lists options in folder-tree order, children under their parent', () => {
    render(<FolderSettings />);

    // The role dropdowns list folder ids; the per-folder counter dropdowns
    // (#982) sit on the folder rows and list modes instead.
    const roleSelect = screen
      .getAllByRole('combobox')
      .find((s) => within(s).queryAllByRole('option').some((o) => (o as HTMLOptionElement).value === 'inbox'));
    expect(roleSelect).toBeDefined();
    const values = within(roleSelect as HTMLElement)
      .getAllByRole('option')
      .map((o) => (o as HTMLOptionElement).value)
      .filter((v) => v !== '');

    expect(values).toEqual(['inbox', 'alpha', 'projects', 'proj-a', 'proj-b', 'zeta']);
  });
});

// On the phone the counter select and the row's icon buttons left no room
// for the folder name. They sit behind a ⋮ there, which right-click opens
// too, and the name keeps its full text in a tooltip.

describe('FolderSettings row actions menu', () => {
  beforeEach(() => {
    useAuthStore.setState({ client: null } as never);
    useSettingsStore.setState({ folderCountModes: {} } as never);
    useEmailStore.setState({
      mailboxes: [makeMailbox({ id: 'projects', name: 'Projects with a long name' })],
      fetchMailboxes: vi.fn(),
    } as never);
  });

  it('opens the row actions from a named ⋮ and sets the counter from it', () => {
    render(<FolderSettings />);
    expect(screen.getByTitle('Projects with a long name')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'actions' }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'create_subfolder' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: 'rename' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: 'delete' })).toBeTruthy();

    fireEvent.click(within(menu).getByRole('menuitem', { name: 'counter' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'count_mode_none' }));
    expect(useSettingsStore.getState().folderCountModes).toEqual({ projects: 'none' });
  });

  it('opens the same menu on right-click and starts renaming from it', () => {
    render(<FolderSettings />);
    fireEvent.contextMenu(screen.getByTitle('Projects with a long name'), { clientX: 20, clientY: 20 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'rename' }));
    expect((screen.getByDisplayValue('Projects with a long name') as HTMLInputElement).tagName).toBe('INPUT');
  });

  it('names the expand toggle of a folder with subfolders', () => {
    useEmailStore.setState({
      mailboxes: [
        makeMailbox({ id: 'p', name: 'Parent' }),
        makeMailbox({ id: 'c', name: 'Child', parentId: 'p' }),
      ],
    } as never);
    render(<FolderSettings />);
    const toggle = screen.getByRole('button', { name: 'expand' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });
});

// #1398: Settings > Folders hides unsubscribed folders on request, and shows
// or hides each folder by its subscription on the server.

const folder = (id: string, extra: Partial<Mailbox> = {}) => makeMailbox({ id, name: id, ...extra });

const updateMailbox = vi.fn(async () => {});

describe('FolderSettings subscriptions', () => {
  beforeEach(() => {
    updateMailbox.mockClear();
    useAuthStore.setState({ client: { updateMailbox, getAccountId: () => 'acc' } } as never);
    useSettingsStore.setState({ folderCountModes: {}, hideUnsubscribedFolders: false } as never);
    useEmailStore.setState({
      mailboxes: [folder('Inbox', { role: 'inbox' }), folder('Projects'), folder('Old', { isSubscribed: false })],
      viewingAccountId: null,
      fetchMailboxes: vi.fn(),
    } as never);
  });

  it('turns hiding on from its switch', () => {
    render(<FolderSettings />);
    expect(screen.queryByRole('button', { name: 'hide_folder_named' })).toBeNull();
    const row = screen.getByText('hide_unsubscribed.label').closest('[data-search-label]') as HTMLElement;
    fireEvent.click(within(row).getByRole('switch'));
    expect(useSettingsStore.getState().hideUnsubscribedFolders).toBe(true);
  });

  it('hides a folder and shows a hidden one by its subscription', async () => {
    useSettingsStore.setState({ hideUnsubscribedFolders: true } as never);
    render(<FolderSettings />);
    // Projects is shown, Old is hidden; the Inbox can't be hidden.
    expect(screen.getAllByRole('button', { name: 'hide_folder_named' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'show_folder_named' })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'hide_folder_named' }));
    await waitFor(() => expect(updateMailbox).toHaveBeenCalledWith('Projects', { isSubscribed: false }, undefined));
    expect(screen.getAllByRole('button', { name: 'show_folder_named' })).toHaveLength(2);

    fireEvent.click(screen.getAllByRole('button', { name: 'show_folder_named' })[0]);
    await waitFor(() => expect(updateMailbox).toHaveBeenCalledTimes(2));
    expect(updateMailbox.mock.calls.map((c) => (c as unknown[])[1])).toContainEqual({ isSubscribed: true });
  });

  it('shows the folder again when the server refuses', async () => {
    useSettingsStore.setState({ hideUnsubscribedFolders: true } as never);
    updateMailbox.mockRejectedValueOnce(new Error('forbidden'));
    render(<FolderSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'hide_folder_named' }));
    await waitFor(() => expect(useEmailStore.getState().mailboxes.find((m) => m.id === 'Projects')?.isSubscribed).toBe(true));
    expect(updateMailbox).toHaveBeenCalledTimes(1);
  });
});

// #1173: tick several folders (Shift+click for a range) and move them under
// one parent in a single step.

const client = {};
let moveMailboxes: ReturnType<typeof vi.fn>;

// The folder name appears in the row and in the role dropdowns; the row's
// label is the span next to the checkbox.
function rowFor(name: string): HTMLElement {
  const label = screen.getAllByText(name).find(el => el.tagName === 'SPAN')!;
  return label.parentElement!;
}

const checkboxFor = (name: string) => within(rowFor(name)).getByRole('checkbox');
const isTicked = (name: string) => checkboxFor(name).getAttribute('aria-checked') === 'true';

function destinationOptions(): string[] {
  const select = screen.getByRole('combobox', { name: 'move_to' });
  return within(select).getAllByRole('option').map(o => (o as HTMLOptionElement).value);
}

describe('FolderSettings bulk move (#1173)', () => {
  beforeEach(() => {
    moveMailboxes = vi.fn().mockResolvedValue([]);
    useAuthStore.setState({ client } as never);
    useEmailStore.setState({
      mailboxes: [
        makeMailbox({ id: 'inbox', name: 'Inbox', role: 'inbox' }),
        makeMailbox({ id: 'a1', name: 'A1' }),
        makeMailbox({ id: 'a2', name: 'A2' }),
        makeMailbox({ id: 'a2-child', name: 'A2 child', parentId: 'a2' }),
        makeMailbox({ id: 'a3', name: 'A3' }),
        makeMailbox({ id: 'a4', name: 'A4' }),
        makeMailbox({ id: 'old', name: 'Old mailbox' }),
      ],
      fetchMailboxes: vi.fn(),
      moveMailboxes,
    } as never);
  });

  it('ticks the visible range on Shift+click', () => {
    render(<FolderSettings />);
    expect(screen.queryByRole('combobox', { name: 'move_to' })).toBeNull();

    fireEvent.click(checkboxFor('A1'));
    fireEvent.click(checkboxFor('A3'), { shiftKey: true });

    expect(['A1', 'A2', 'A3'].map(isTicked)).toEqual([true, true, true]);
    // The Inbox row carries the sidebar's name (mailboxes.inbox under the key-echo mock).
    expect(['mailboxes.inbox', 'A4', 'Old mailbox'].map(isTicked)).toEqual([false, false, false]);
    expect(screen.getByText('selected_count')).toBeTruthy();
  });

  it('unticks the range when the Shift+clicked folder was ticked', () => {
    render(<FolderSettings />);

    fireEvent.click(checkboxFor('A1'));
    fireEvent.click(checkboxFor('A4'), { shiftKey: true });
    fireEvent.click(checkboxFor('A3'));
    fireEvent.click(checkboxFor('A2'), { shiftKey: true });

    expect(['A1', 'A2', 'A3', 'A4'].map(isTicked)).toEqual([true, false, false, true]);
  });

  it('moves the ticked folders and leaves them out of the destinations', async () => {
    render(<FolderSettings />);

    fireEvent.click(checkboxFor('A1'));
    fireEvent.click(checkboxFor('A3'), { shiftKey: true });

    // A2's child would put A2 inside itself.
    expect(destinationOptions()).toEqual(['', '__top__', 'inbox', 'a4', 'old']);

    fireEvent.change(screen.getByRole('combobox', { name: 'move_to' }), { target: { value: 'old' } });
    fireEvent.click(screen.getByRole('button', { name: 'move' }));

    await waitFor(() => expect(moveMailboxes).toHaveBeenCalledWith(client, ['a1', 'a2', 'a3'], 'old', { ofActiveLogin: true }));
    await waitFor(() => expect(isTicked('A1')).toBe(false));
  });

  it('moves a ticked subfolder together with its ticked parent', async () => {
    render(<FolderSettings />);

    fireEvent.click(within(rowFor('A2')).getAllByRole('button')[0]); // expand
    fireEvent.click(checkboxFor('A2'));
    fireEvent.click(checkboxFor('A2 child'));
    fireEvent.change(screen.getByRole('combobox', { name: 'move_to' }), { target: { value: 'old' } });
    fireEvent.click(screen.getByRole('button', { name: 'move' }));

    await waitFor(() => expect(moveMailboxes).toHaveBeenCalledWith(client, ['a2'], 'old', { ofActiveLogin: true }));
  });

  it('keeps the refused folders ticked', async () => {
    moveMailboxes.mockResolvedValue(['a2']);
    render(<FolderSettings />);

    fireEvent.click(checkboxFor('A1'));
    fireEvent.click(checkboxFor('A2'), { shiftKey: true });
    fireEvent.change(screen.getByRole('combobox', { name: 'move_to' }), { target: { value: '__top__' } });
    fireEvent.click(screen.getByRole('button', { name: 'move' }));

    // Both are already top-level, so nothing needs to move.
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'move_to' })).toBeNull());
    expect(moveMailboxes).not.toHaveBeenCalled();

    fireEvent.click(checkboxFor('A1'));
    fireEvent.click(checkboxFor('A2'), { shiftKey: true });
    fireEvent.change(screen.getByRole('combobox', { name: 'move_to' }), { target: { value: 'old' } });
    fireEvent.click(screen.getByRole('button', { name: 'move' }));

    await waitFor(() => expect(moveMailboxes).toHaveBeenCalledWith(client, ['a1', 'a2'], 'old', { ofActiveLogin: true }));
    await waitFor(() => expect(isTicked('A1')).toBe(false));
    expect(isTicked('A2')).toBe(true);
  });
});

describe('FolderSettings, deleting a folder', () => {
  const updateMailbox = vi.fn();
  beforeEach(() => {
    updateMailbox.mockClear();
    const client = makeClientDouble({ updateMailbox, getMailboxes: async () => useEmailStore.getState().mailboxes });
    useAuthStore.setState({ client } as never);
    useEmailStore.setState({
      mailboxes: [
        makeMailbox({ id: 'parent', name: 'Parent', sortOrder: 1 }),
        makeMailbox({ id: 'child', name: 'Child', parentId: 'parent', sortOrder: 2 }),
        makeMailbox({ id: 'plain', name: 'Plain', sortOrder: 3 }),
        makeMailbox({ id: 'bin', role: 'trash', name: 'Trash', sortOrder: 4 }),
      ],
      fetchMailboxes: vi.fn(),
    } as never);
  });
  const bins = () => screen.getAllByRole('button', { name: /^delete/ });

  it('asks before moving a parent with its children to Trash', async () => {
    render(<FolderSettings />);
    fireEvent.click(bins()[0]);
    const confirm = await screen.findByRole('button', { name: 'mail_p2_folders.empty_folder_move' });
    expect(updateMailbox).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(updateMailbox).toHaveBeenCalledWith('parent', { parentId: 'bin' }, undefined));
  });

  it('drops a name being typed and the ticked folders when another account comes on screen', () => {
    useAuthStore.setState({ activeAccountId: 'login-a' });
    render(<FolderSettings />);
    fireEvent.click(checkboxFor('Parent'));
    fireEvent.click(screen.getAllByRole('button', { name: 'rename' })[1]);
    fireEvent.change(screen.getByDisplayValue('Plain'), { target: { value: 'Plain 2026' } });

    // Its folders have the same ids.
    act(() => {
      useAuthStore.setState({ activeAccountId: 'login-b' });
      useEmailStore.setState({ mailboxes: [makeMailbox({ id: 'parent', name: 'Clients' }), makeMailbox({ id: 'plain', name: 'Invoices' })] });
    });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(isTicked('Invoices')).toBe(false);
    expect(isTicked('Clients')).toBe(false);
  });

  it('asks before it deletes one without', async () => {
    render(<FolderSettings />);
    fireEvent.click(bins()[1]);
    fireEvent.click(await screen.findByRole('button', { name: 'mail_p2_folders.empty_folder_move' }));
    await waitFor(() => expect(updateMailbox).toHaveBeenCalledWith('plain', { parentId: 'bin' }, undefined));
  });
});
