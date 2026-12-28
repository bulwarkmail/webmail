import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Calendar, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { useEmailStore } from '@/stores/email-store';
import { useFilterStore } from '@/stores/filter-store';
import { useSettingsStore } from '@/stores/settings-store';
import { FolderSettings } from '../folder-settings';
import { CalendarManagementSettings } from '../calendar-management-settings';
import { FilterSettings } from '../filter-settings';

// R3: what can't be brought back (a folder, a calendar, its events, a
// subscription, a script typed in the raw editor) asks in its own row:
// "Delete …?", Cancel first, the destructive verb last.

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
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
  beforeEach(() => {
    deleteMailbox = vi.fn(async () => true);
    useAuthStore.setState({ client: {} } as never);
    useEmailStore.setState({
      mailboxes: [{ id: 'old', name: 'Old stuff', sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0, myRights: rights, isSubscribed: true, isShared: false } as Mailbox],
      fetchMailboxes: vi.fn(),
      deleteMailbox,
    } as never);
  });

  it('asks in the row and deletes only on the destructive button', async () => {
    render(<FolderSettings />);
    fireEvent.click(screen.getAllByRole('button', { name: 'delete' })[0]);

    const row = question();
    expect(row.getByText('delete_confirm_message')).toBeTruthy();
    const [cancel, confirm] = row.getAllByRole('button');
    expect(cancel.textContent).toBe('cancel');
    expect(confirm.textContent).toBe('delete_folder');
    await act(async () => { fireEvent.click(cancel); });
    expect(deleteMailbox).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole('button', { name: 'delete' })[0]);
    fireEvent.click(question().getAllByRole('button')[1]);
    await waitFor(() => expect(deleteMailbox).toHaveBeenCalledWith(expect.anything(), 'old', undefined));
  });

  it('says that the messages go too when the folder has mail, and takes them along', async () => {
    useEmailStore.setState((s) => ({ mailboxes: s.mailboxes.map((m) => ({ ...m, totalEmails: 12 })) }));
    render(<FolderSettings />);
    fireEvent.click(screen.getAllByRole('button', { name: 'delete' })[0]);
    expect(question().getByText('delete_with_contents_message')).toBeTruthy();
    fireEvent.click(question().getByRole('button', { name: 'delete_with_contents_confirm' }));
    await waitFor(() => expect(deleteMailbox).toHaveBeenCalledWith(expect.anything(), 'old', { removeEmails: true }));
  });

  it('forgets the question when another account comes on screen, whose folders can have the same ids', async () => {
    useAuthStore.setState({ activeAccountId: 'a' });
    render(<FolderSettings />);
    fireEvent.click(screen.getAllByRole('button', { name: 'delete' })[0]);
    expect(screen.getByRole('group')).toBeTruthy();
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
  beforeEach(() => {
    removeCalendar = vi.fn(async () => {});
    clearCalendarEvents = vi.fn(async () => 3);
    useAuthStore.setState({ client: { getAccountId: () => 'acct-1' }, serverUrl: null, username: null } as never);
    useCalendarStore.setState({ calendars: [work], icalSubscriptions: [], removeCalendar, clearCalendarEvents } as never);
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

  it('asks in the row before clearing the events', async () => {
    render(<CalendarManagementSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'row_actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'clear_all_events' }));
    expect(question().getByText('confirm_clear')).toBeTruthy();
    fireEvent.click(question().getByRole('button', { name: 'clear_events' }));
    await waitFor(() => expect(clearCalendarEvents).toHaveBeenCalledWith(expect.anything(), 'work'));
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
