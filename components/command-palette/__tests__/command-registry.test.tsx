import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ pathname: '/', push: vi.fn() }));

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, params?: Record<string, string>) =>
    params ? `${key}(${Object.values(params).join(',')})` : key,
  useLocale: () => 'en',
}));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: nav.push, back: vi.fn(), replace: vi.fn() }),
  usePathname: () => nav.pathname,
  Link: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/components/keyboard-shortcuts-modal', () => ({
  KeyboardShortcutsModal: ({ isOpen }: { isOpen: boolean }) => (isOpen ? <div>shortcuts help</div> : null),
}));
vi.mock('@/components/global-search/global-search-palette', () => ({
  GlobalSearchPalette: () => null,
}));

const { CommandPaletteHost } = await import('../command-palette');
const { useRegisterCommands, commandMatches } = await import('@/lib/command-registry');
const { useAuthStore } = await import('@/stores/auth-store');
const { useAccountStore } = await import('@/stores/account-store');
const { usePolicyStore } = await import('@/stores/policy-store');
const { useGlobalSearchStore } = await import('@/stores/global-search-store');
const { DEFAULT_POLICY } = await import('@/lib/admin/types');
const { Plus } = await import('@/components/icons');

const pressCtrlK = () => act(() => { fireEvent.keyDown(document.body, { key: 'k', code: 'KeyK', ctrlKey: true }); });
const optionIds = () => screen.getAllByRole('option').map((o) => o.getAttribute('data-command-id'));
const search = (text: string) => act(() => { fireEvent.change(screen.getByRole('combobox'), { target: { value: text } }); });

function CalendarApp({ newEvent = () => {}, todayVisible = true }: { newEvent?: () => void; todayVisible?: boolean }) {
  useRegisterCommands('Calendar', [
    { id: 'new-event', label: 'New event', icon: Plus, keywords: ['appointment', 'meeting'], shortcut: 'c', run: newEvent },
    { id: 'today', label: 'Go to today', run: () => {}, when: () => todayVisible },
  ]);
  return null;
}

// The palette's code loads the first time it opens (lazyComponent). Open it
// once up front, so every test below finds it drawn as soon as it opens.
beforeAll(async () => {
  useAuthStore.setState({ isAuthenticated: true, client: null } as never);
  const view = render(<CommandPaletteHost />);
  pressCtrlK();
  await screen.findByRole('dialog', undefined, { timeout: 10_000 });
  view.unmount();
}, 15_000);

beforeEach(() => {
  nav.pathname = '/calendar';
  nav.push.mockClear();
  useAuthStore.setState({ isAuthenticated: true, client: null, activeAccountId: 'a' } as never);
  useAccountStore.setState({ accounts: [] } as never);
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY } });
  useGlobalSearchStore.setState({ isOpen: false });
});

describe('commands an app registers', () => {
  it("lead the actions outside Mail while the app is mounted, and go when it unmounts", () => {
    const { rerender } = render(<><CalendarApp /><CommandPaletteHost /></>);
    pressCtrlK();
    const ids = optionIds();
    expect(ids.slice(0, 5)).toEqual(['app:Calendar:new-event', 'app:Calendar:today', 'compose', 'search', 'search-everything']);
    expect(ids.indexOf('search-everything')).toBeLessThan(ids.indexOf('go-mail'));
    // One Actions heading over the app's and the global actions.
    expect(screen.getAllByText('group_actions')).toHaveLength(1);
    act(() => { fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' }); });

    rerender(<CommandPaletteHost />);
    pressCtrlK();
    expect(optionIds()).not.toContain('app:Calendar:new-event');
    expect(optionIds()[0]).toBe('compose');
  });

  it('are found by label and keywords and run from the palette', () => {
    const newEvent = vi.fn();
    render(<><CalendarApp newEvent={newEvent} /><CommandPaletteHost /></>);
    pressCtrlK();
    search('appoint');
    expect(optionIds()).toEqual(['app:Calendar:new-event']);
    search('new event');
    expect(optionIds()).toContain('app:Calendar:new-event');
    act(() => { fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' }); });
    expect(newEvent).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('leave out commands whose `when` is false', () => {
    render(<><CalendarApp todayVisible={false} /><CommandPaletteHost /></>);
    pressCtrlK();
    expect(optionIds()).not.toContain('app:Calendar:today');
    expect(optionIds()).toContain('app:Calendar:new-event');
  });

  it('match every word in any order', () => {
    expect(commandMatches('event new', 'New event')).toBe(true);
    expect(commandMatches('meeting', 'New event', ['appointment', 'meeting'])).toBe(true);
    expect(commandMatches('event task', 'New event')).toBe(false);
  });
});

function MailApp() {
  useRegisterCommands('Mail', [
    { id: 'reply', label: 'Reply', shortcut: 'r', run: () => {} },
    { id: 'go-archive', kind: 'place', label: 'Archive', keywords: ['Go to Archive'], run: () => {} },
    { id: 'go-2025', kind: 'place', label: '2025', detail: 'in Archive', keywords: ['Go to 2025'], run: () => {} },
  ], true, 'Folders');
  useRegisterCommands('Accessibility', [
    { id: 'panel', kind: 'general', label: 'Accessibility options', run: () => {} },
  ]);
  return null;
}

describe('the order in Mail', () => {
  beforeEach(() => { nav.pathname = '/'; });

  it('puts New message and Search first, then the apps by name, then the folders, then the general entries', () => {
    render(<><MailApp /><CommandPaletteHost /></>);
    pressCtrlK();
    const ids = optionIds();
    expect(ids.slice(0, 4)).toEqual(['compose', 'search', 'search-everything', 'app:Mail:reply']);
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');
    // Registered after the folders' app, listed after them all the same.
    expect(ids.indexOf('app:Accessibility:panel')).toBeGreaterThan(ids.indexOf('app:Mail:go-2025'));
    expect(ids.indexOf('go-settings')).toBeLessThan(ids.indexOf('app:Mail:go-archive'));
    expect(ids.indexOf('go-mail')).toBeGreaterThan(ids.indexOf('app:Mail:reply'));
    const headings = [...document.querySelectorAll('[role="listbox"] div[aria-hidden="true"]')].map((h) => h.textContent);
    expect(headings.slice(0, 4)).toEqual(['group_actions', 'group_navigation', 'Folders', 'group_general']);
    // An app by its name; a subfolder with its parent after it.
    expect(screen.getByRole('option', { name: 'mail' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '2025 in Archive' })).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveAttribute('placeholder', 'placeholder_folders');
  });

  it('still finds apps and folders by "go to" and a folder by its parent', () => {
    render(<><MailApp /><CommandPaletteHost /></>);
    pressCtrlK();
    search('go to sett');
    expect(optionIds()).toEqual(['go-settings']);
    search('2025 archive');
    expect(optionIds()).toEqual(['app:Mail:go-2025']);
  });

  it('says "a command" alone where no folders are listed', () => {
    render(<CommandPaletteHost />);
    pressCtrlK();
    expect(screen.getByRole('combobox')).toHaveAttribute('placeholder', 'placeholder');
  });
});

describe('global commands', () => {
  it('opens the global search from "Search everything"', () => {
    render(<CommandPaletteHost />);
    pressCtrlK();
    act(() => { fireEvent.click(screen.getByRole('option', { name: 'title' })); });
    expect(useGlobalSearchStore.getState().isOpen).toBe(true);
  });

  it('switches to another account and signs out', () => {
    const switchAccount = vi.fn().mockResolvedValue(undefined);
    const logout = vi.fn().mockResolvedValue(undefined);
    useAuthStore.setState({ switchAccount, logout } as never);
    useAccountStore.setState({
      accounts: [
        { id: 'a', label: '', email: 'me@example.com', username: 'me', isConnected: true },
        { id: 'b', label: 'Work', email: 'me@work.example', username: 'me', isConnected: true },
      ],
    } as never);
    render(<CommandPaletteHost />);
    pressCtrlK();
    // The open account isn't offered as a switch target; Sign out names it.
    expect(screen.queryByRole('option', { name: /^switch_to\(me@example\.com/ })).toBeNull();
    act(() => { fireEvent.click(screen.getByRole('option', { name: 'switch_to(Work)' })); });
    expect(switchAccount).toHaveBeenCalledWith('b');

    pressCtrlK();
    act(() => { fireEvent.click(screen.getByRole('option', { name: 'sign_out_of(me@example.com)' })); });
    expect(logout).toHaveBeenCalled();
  });
});

describe('the ? key', () => {
  it('opens the keyboard shortcuts in any app, but not while typing or with a modifier', async () => {
    render(<><input aria-label="field" /><CommandPaletteHost /></>);
    act(() => { fireEvent.keyDown(screen.getByLabelText('field'), { key: '?', code: 'Slash', shiftKey: true }); });
    act(() => { fireEvent.keyDown(document.body, { key: '?', code: 'Slash', shiftKey: true, ctrlKey: true }); });
    // The help's code comes with its first open: let a wrongly opened one arrive before looking.
    await act(async () => { await import('@/components/keyboard-shortcuts-modal'); });
    expect(screen.queryByText('shortcuts help')).toBeNull();

    const appHandler = vi.fn();
    document.addEventListener('keydown', appHandler);
    act(() => { fireEvent.keyDown(document.body, { key: '?', code: 'Slash', shiftKey: true }); });
    document.removeEventListener('keydown', appHandler);
    expect(await screen.findByText('shortcuts help')).toBeInTheDocument();
    // Mail's own handler doesn't open a second copy.
    expect(appHandler).not.toHaveBeenCalled();
  });
});
