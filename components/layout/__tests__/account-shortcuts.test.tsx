import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const pathname = vi.hoisted(() => ({ value: '/mail' }));
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => pathname.value,
}));

import { AccountShortcutsHost, accountShortcutIndex } from '../account-shortcuts';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useUIStore } from '@/stores/ui-store';

// #2021: Alt+1 … Alt+9 switch to the account in that place of the account
// menu. Not in a text field, with a composer open or in a pop-out (the layout
// mounts the host in MainWindowOnly), and listed in the shortcut help.

const switchAccount = vi.fn().mockResolvedValue(undefined);

const account = (id: string, isDefault = false) => ({
  id, email: `${id}@example.org`, username: `${id}@example.org`, displayName: id, label: id,
  serverUrl: 'https://mail.example.org', isDefault, isConnected: true, hasError: false, lastLoginAt: 0, avatarColor: '#888888',
});

// On a Mac, Option+1 types "¡": the key's place counts, not its character.
const pressAlt = (digit: number, init: KeyboardEventInit = {}, target: Element | Window = window) =>
  fireEvent.keyDown(target, { key: '¡', code: `Digit${digit}`, altKey: true, ...init });

beforeEach(() => {
  pathname.value = '/mail';
  switchAccount.mockClear();
  // Stored order b, c, a with a as the default: the menu lists a, b, c.
  useAccountStore.setState({ accounts: [account('b'), account('c'), account('a', true)] } as never);
  useAuthStore.setState({ isAuthenticated: true, activeAccountId: 'a', switchAccount } as never);
});

afterEach(() => {
  cleanup();
  while (useUIStore.getState().composingCount > 0) useUIStore.getState().endComposing();
  document.body.innerHTML = '';
});

describe('Alt + digit switches the account', () => {
  it('takes the account in that place of the account menu, the default first', () => {
    render(<AccountShortcutsHost />);
    pressAlt(2);
    expect(switchAccount).toHaveBeenLastCalledWith('b');
    pressAlt(3);
    expect(switchAccount).toHaveBeenLastCalledWith('c');
  });

  it('passes on the open account, which stops a switch away from it, and leaves the key', () => {
    render(<AccountShortcutsHost />);
    expect(pressAlt(1)).toBe(true);
    expect(switchAccount).toHaveBeenCalledWith('a');
  });

  it('does nothing for a place with no account', () => {
    render(<AccountShortcutsHost />);
    pressAlt(4);
    pressAlt(9);
    expect(switchAccount).not.toHaveBeenCalled();
  });

  it('claims the key only when it switches', () => {
    render(<AccountShortcutsHost />);
    expect(pressAlt(2)).toBe(false); // fireEvent returns false once preventDefault ran
    expect(pressAlt(4)).toBe(true);
  });

  it('leaves the key to a text field, where Option + digit types a character', () => {
    render(<AccountShortcutsHost />);
    const input = document.createElement('input');
    document.body.appendChild(input);
    pressAlt(2, {}, input);
    expect(switchAccount).not.toHaveBeenCalled();
  });

  it('does nothing while a composer or an expanded quick reply is open', () => {
    render(<AccountShortcutsHost />);
    act(() => useUIStore.getState().beginComposing());
    pressAlt(2);
    expect(switchAccount).not.toHaveBeenCalled();
    act(() => useUIStore.getState().endComposing());
    pressAlt(2);
    expect(switchAccount).toHaveBeenCalledWith('b');
  });

  it('does nothing while a dialog is open', () => {
    render(<AccountShortcutsHost />);
    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    document.body.appendChild(dialog);
    pressAlt(2);
    expect(switchAccount).not.toHaveBeenCalled();
  });

  it('does nothing signed out or on the sign-in page', () => {
    pathname.value = '/login';
    const { unmount } = render(<AccountShortcutsHost />);
    pressAlt(2);
    unmount();
    pathname.value = '/mail';
    useAuthStore.setState({ isAuthenticated: false } as never);
    render(<AccountShortcutsHost />);
    pressAlt(2);
    expect(switchAccount).not.toHaveBeenCalled();
  });
});

describe('accountShortcutIndex', () => {
  const ev = (init: KeyboardEventInit) => new KeyboardEvent('keydown', { altKey: true, ...init });

  it('reads the digit row by place, Alt + 1 to Alt + 9', () => {
    expect(accountShortcutIndex(ev({ key: '1', code: 'Digit1' }))).toBe(0);
    expect(accountShortcutIndex(ev({ key: 'ª', code: 'Digit9' }))).toBe(8);
    // AZERTY: the digit row types & without Shift.
    expect(accountShortcutIndex(ev({ key: '&', code: 'Digit1' }))).toBe(0);
    expect(accountShortcutIndex(ev({ key: '0', code: 'Digit0' }))).toBeNull();
  });

  it('leaves the keypad to Windows Alt codes, and other modifiers alone', () => {
    expect(accountShortcutIndex(ev({ key: '1', code: 'Numpad1' }))).toBeNull();
    expect(accountShortcutIndex(ev({ key: '1', code: 'Digit1', shiftKey: true }))).toBeNull();
    // AltGr on Windows reports Ctrl and Alt.
    expect(accountShortcutIndex(ev({ key: '1', code: 'Digit1', ctrlKey: true }))).toBeNull();
    expect(accountShortcutIndex(ev({ key: '1', code: 'Digit1', metaKey: true }))).toBeNull();
    expect(accountShortcutIndex(new KeyboardEvent('keydown', { key: '1', code: 'Digit1' }))).toBeNull();
    expect(accountShortcutIndex(ev({ key: '1', code: 'Digit1', repeat: true }))).toBeNull();
  });
});
