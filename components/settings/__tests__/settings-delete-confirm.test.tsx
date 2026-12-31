import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Calendar, Mailbox } from '@/lib/jmap/types';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { useAuthStore } from '@/stores/auth-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { useEmailStore } from '@/stores/email-store';
import { useFilterStore } from '@/stores/filter-store';
import { useSettingsStore } from '@/stores/settings-store';
import { toast } from '@/stores/toast-store';
import { FolderSettings } from '../folder-settings';
import { CalendarManagementSettings } from '../calendar-management-settings';
import { FilterSettings } from '../filter-settings';

// R3: what can't be brought back (a folder, a calendar, its events, a
// subscription, a script typed in the raw editor) asks in its own row:
// "Delete …?", Cancel first, the destructive verb last.

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), update: vi.fn(), dismiss: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('../settings-section', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings-section')>()),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const initial = {
  auth: useAuthStore.getState(),
  calendar: useCalendarStore.getState(),
  email: useEmailStore.getState(),
  filter: useFilterStore.getState(),
  settings: useSettingsStore.getState(),
};
afterEach(() => {
  useAuthStore.setState(initial.auth, true);
  useCalendarStore.setState(initial.calendar, true);
  useEmailStore.setState(initial.email, true);
  useFilterStore.setState(initial.filter, true);
  useSettingsStore.setState(initial.settings, true);
});

function question() {
  expect(screen.queryByRole('alertdialog')).toBeNull();
  return within(screen.getByRole('group'));
}

describe('deleting a folder', () => {
  const rights = {
    mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true,
    mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
  };
  let deleteMailbox: ReturnType<typeof vi.fn>;
  const updateMailbox = vi.fn();
  beforeEach(() => {
    deleteMailbox = vi.fn(async () => true);
    updateMailbox.mockClear();
    const client = makeClientDouble({ deleteMailbox, updateMailbox, getMailboxes: async () => useEmailStore.getState().mailboxes });
    useAuthStore.setState({ client } as never);
    useEmailStore.setState({
      mailboxes: [{ id: 'old', name: 'Old stuff', sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0, myRights: rights, isSubscribed: true, isShared: false } as Mailbox, { id: "bin", name: "Trash", role: "trash", myRights: rights } as Mailbox],
      fetchMailboxes: vi.fn(),
    } as never);
  });

  it('asks in the row and deletes only on the destructive button', async () => {
    render(<FolderSettings />);
    fireEvent.click(screen.getAllByRole('button', { name: 'delete' })[0]);

    await screen.findByRole('group');
    const row = question();
    expect(row.getByText(/mailbox_context_menu.trash_tree/)).toBeTruthy();
    const [cancel, confirm] = row.getAllByRole('button');
    expect(cancel.textContent).toBe('cancel');
    expect(confirm.textContent).toBe('mail_p2_folders.empty_folder_move');
    await act(async () => { fireEvent.click(cancel); });
    expect(deleteMailbox).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole('button', { name: 'delete' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'mail_p2_folders.empty_folder_move' }));
    await waitFor(() => expect(updateMailbox).toHaveBeenCalledWith('old', { parentId: 'bin' }, undefined));
  });

  it('asks for permanent deletion only under Trash', async () => {
    useEmailStore.setState(s => ({ mailboxes: s.mailboxes.map(m => m.id === 'old' ? { ...m, parentId: 'bin', totalEmails: 12 } : m) }));
    render(<FolderSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'expand' }));
    fireEvent.click(await screen.findByRole('button', { name: 'delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'mail_p2_folders.empty_folder_delete' }));
    await waitFor(() => expect(deleteMailbox).toHaveBeenCalledWith('old', undefined, { removeEmails: true }));
  });

  it('forgets the question when another account comes on screen, whose folders can have the same ids', async () => {
    useAuthStore.setState({ activeAccountId: 'a' });
    render(<FolderSettings />);
    fireEvent.click(screen.getAllByRole('button', { name: 'delete' })[0]);
    expect(await screen.findByRole('group')).toBeTruthy();
    act(() => useAuthStore.setState({ activeAccountId: 'b' }));
    expect(screen.queryByRole('group')).toBeNull();
    expect(deleteMailbox).not.toHaveBeenCalled();
  });
});

describe('deleting a calendar and clearing its events', () => {
  const work = {
    id: 'work', name: 'Work', color: '#3b82f6', isDefault: false, isShared: false, shareWith: null,
    myRights: { mayShare: true, mayDelete: true, mayWriteAll: true },
  } as unknown as Calendar;
  let removeCalendar: ReturnType<typeof vi.fn>;
  let clearCalendarEvents: ReturnType<typeof vi.fn>;
  let countCalendarEvents: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    removeCalendar = vi.fn(async () => {});
    clearCalendarEvents = vi.fn(async () => 3);
    countCalendarEvents = vi.fn(async () => 3);
    useAuthStore.setState({ client: { getAccountId: () => 'acct-1' }, serverUrl: null, username: null } as never);
    useCalendarStore.setState({ calendars: [work], icalSubscriptions: [], removeCalendar, clearCalendarEvents, countCalendarEvents } as never);
  });

  it('asks in the row before deleting', async () => {
    render(<CalendarManagementSettings />);
    // Delete and clear live in the row's ⋮ since pim-20.
    fireEvent.click(screen.getByRole('button', { name: 'row_actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'delete_calendar' }));
    expect(question().getByText('confirm_delete cannot_undo')).toBeTruthy();
    fireEvent.click(question().getByRole('button', { name: 'delete_calendar' }));
    await waitFor(() => expect(removeCalendar).toHaveBeenCalledWith(expect.anything(), 'work'));
  });

  const clear = () => {
    render(<CalendarManagementSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'row_actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'clear_all_events' }));
  };

  it('says how many events there are and asks in the row before clearing them (#2779)', async () => {
    clear();
    await waitFor(() => expect(question().getByText('calendar_has_events confirm_clear')).toBeTruthy());
    expect(clearCalendarEvents).not.toHaveBeenCalled();
    fireEvent.click(question().getByRole('button', { name: 'clear_events' }));
    await waitFor(() => expect(clearCalendarEvents).toHaveBeenCalledWith(expect.anything(), 'work'));
  });

  it('asks without the number when it could not be read', async () => {
    countCalendarEvents.mockRejectedValue(new Error('offline'));
    clear();
    await waitFor(() => expect(question().getByText('confirm_clear')).toBeTruthy());
  });

  it('asks nothing about an empty calendar', async () => {
    countCalendarEvents.mockResolvedValue(0);
    clear();
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith('events_cleared'));
    expect(screen.queryByText(/confirm_clear/)).toBeNull();
  });
});

describe('resetting the raw script to the visual builder', () => {
  it('asks in its line before throwing the script away', async () => {
    const updateSieveScript = vi.fn(async () => {});
    useAuthStore.setState({ client: { updateSieveScript, getSieveAccountId: () => 'primary', getSieveScripts: async () => [] } as never });
    useEmailStore.setState({ fetchMailboxes: vi.fn(async () => {}) as never });
    useFilterStore.setState({
      rules: [], rawScript: 'keep;', isSupported: true, isLoading: false, isOpaque: true, activeScriptId: 's1',
      selectedAccountId: 'primary',
      loadedFrom: { client: useAuthStore.getState().client!, accountId: 'primary' }, sieveCapabilities: null, selectAccount: vi.fn(async () => {}),
    });
    render(<FilterSettings />);

    fireEvent.click(screen.getByRole('button', { name: /reset_to_visual/ }));
    expect(useFilterStore.getState().isOpaque).toBe(true);
    expect(await screen.findByText('reset_title')).toBeTruthy();

    fireEvent.click(question().getByRole('button', { name: 'confirm_reset' }));
    await waitFor(() => expect(useFilterStore.getState().isOpaque).toBe(false));
  });
});
