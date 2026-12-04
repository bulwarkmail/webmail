import { renderHook } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { useKeyboardShortcuts, KEYBOARD_SHORTCUTS } from '../use-keyboard-shortcuts';

// #683: the help modal advertises `x` for thread expansion and the hook binds
// it; the handler must actually be invoked when a message is selected.

function pressX() {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', bubbles: true }));
}

describe('useKeyboardShortcuts: x toggles thread expansion', () => {
  it('calls onToggleThreadExpansion for the selected email', () => {
    const onToggleThreadExpansion = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts({
        enabled: true,
        emails: [],
        selectedEmailId: 'e1',
        handlers: { onToggleThreadExpansion },
      }),
    );

    pressX();

    expect(onToggleThreadExpansion).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a selected email', () => {
    const onToggleThreadExpansion = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts({
        enabled: true,
        emails: [],
        handlers: { onToggleThreadExpansion },
      }),
    );

    pressX();

    expect(onToggleThreadExpansion).not.toHaveBeenCalled();
  });
});

// #992: Shift + arrow (or j/k) extends the selection instead of moving to the
// next message; plain arrows still move.
describe('useKeyboardShortcuts: Shift + arrow extends the selection', () => {
  // From inside the message list: the arrows only move the selection there.
  function press(key: string, code: string, shiftKey: boolean) {
    const list = document.createElement('div');
    list.id = 'message-list';
    document.body.appendChild(list);
    try {
      list.dispatchEvent(new KeyboardEvent('keydown', { key, code, shiftKey, bubbles: true }));
    } finally {
      list.remove();
    }
  }

  it.each([
    ['ArrowDown', 'ArrowDown', 1],
    ['ArrowUp', 'ArrowUp', -1],
    ['J', 'KeyJ', 1],
    ['K', 'KeyK', -1],
  ] as const)('Shift + %s (%s) extends by %i', (key, code, direction) => {
    const onExtendSelection = vi.fn();
    const onNextEmail = vi.fn();
    const onPreviousEmail = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts({
        emails: [],
        selectedEmailId: 'e1',
        handlers: { onExtendSelection, onNextEmail, onPreviousEmail },
      }),
    );

    press(key, code, true);

    expect(onExtendSelection).toHaveBeenCalledWith(direction);
    expect(onNextEmail).not.toHaveBeenCalled();
    expect(onPreviousEmail).not.toHaveBeenCalled();
  });

  it('plain ArrowDown still moves to the next message', () => {
    const onExtendSelection = vi.fn();
    const onNextEmail = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts({
        emails: [],
        selectedEmailId: 'e1',
        handlers: { onExtendSelection, onNextEmail },
      }),
    );

    press('ArrowDown', 'ArrowDown', false);

    expect(onNextEmail).toHaveBeenCalledTimes(1);
    expect(onExtendSelection).not.toHaveBeenCalled();
  });
});

// #514: `n` jumps to the next unread message, with or without one open.
describe('useKeyboardShortcuts: n opens the next unread message', () => {
  function pressN(shiftKey = false) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: shiftKey ? 'N' : 'n', code: 'KeyN', shiftKey, bubbles: true }));
  }

  it('calls onNextUnread with a message open', () => {
    const onNextUnread = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts({ enabled: true, emails: [], selectedEmailId: 'e1', handlers: { onNextUnread } }),
    );

    pressN();

    expect(onNextUnread).toHaveBeenCalledTimes(1);
  });

  it('calls onNextUnread with nothing open', () => {
    const onNextUnread = vi.fn();
    renderHook(() => useKeyboardShortcuts({ enabled: true, emails: [], handlers: { onNextUnread } }));

    pressN();

    expect(onNextUnread).toHaveBeenCalledTimes(1);
  });

  it('ignores Shift + N', () => {
    const onNextUnread = vi.fn();
    renderHook(() => useKeyboardShortcuts({ enabled: true, emails: [], handlers: { onNextUnread } }));

    pressN(true);

    expect(onNextUnread).not.toHaveBeenCalled();
  });

  it('is listed in the help modal under navigation', () => {
    expect(KEYBOARD_SHORTCUTS.navigation).toContainEqual({ key: 'n', description: 'shortcuts.navigation.next_unread' });
  });
});

// Enter on the focused "Skip to message list" link (or any button) belongs to
// that control: it must not open the selected message.
describe('useKeyboardShortcuts: Enter on a link or button', () => {
  function setup() {
    const onOpenEmail = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts({ enabled: true, emails: [], selectedEmailId: 'e1', handlers: { onOpenEmail } }),
    );
    return onOpenEmail;
  }

  it.each([
    ['a link', () => { const a = document.createElement('a'); a.href = '#message-list'; return a; }],
    ['a button', () => document.createElement('button')],
  ])('leaves Enter on %s to it', (_name, make) => {
    const onOpenEmail = setup();
    const el = make();
    document.body.appendChild(el);
    try {
      const event = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });
      el.dispatchEvent(event);
      expect(onOpenEmail).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    } finally {
      el.remove();
    }
  });

  it('still opens the selected message with Enter elsewhere', () => {
    const onOpenEmail = setup();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
    expect(onOpenEmail).toHaveBeenCalledTimes(1);
  });
});

describe('useKeyboardShortcuts: Ctrl+A', () => {
  // Dispatched from `target`, appended to the page (the list or the reading pane).
  const pressCtrlA = (target: HTMLElement) => {
    document.body.appendChild(target);
    const event = new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', ctrlKey: true, bubbles: true, cancelable: true });
    try {
      target.dispatchEvent(event);
    } finally {
      target.remove();
    }
    return event;
  };
  const el = (id: string) => Object.assign(document.createElement('div'), { id });

  it('selects all from inside the message list', () => {
    const onSelectAll = vi.fn();
    const { unmount } = renderHook(() => useKeyboardShortcuts({ emails: [], handlers: { onSelectAll } }));
    expect(pressCtrlA(el('message-list')).defaultPrevented).toBe(true);
    expect(onSelectAll).toHaveBeenCalled();
    unmount();
  });

  // #1993: in the reading pane it is the browser's select-all of the message text.
  it('leaves it to the browser outside the message list', () => {
    const onSelectAll = vi.fn();
    const { unmount } = renderHook(() => useKeyboardShortcuts({ emails: [], handlers: { onSelectAll } }));
    expect(pressCtrlA(el('reading-pane')).defaultPrevented).toBe(false);
    expect(onSelectAll).not.toHaveBeenCalled();
    unmount();
  });

  it('leaves it to the browser without a list', () => {
    const { unmount } = renderHook(() => useKeyboardShortcuts({ emails: [], selectedEmailId: 'e1', handlers: {} }));
    expect(pressCtrlA(el('message-list')).defaultPrevented).toBe(false);
    unmount();
  });
});

// #1714: shortcuts follow the letter the key types, not its US place.
describe('useKeyboardShortcuts: keyboard layouts', () => {
  const setup = () => {
    const onArchive = vi.fn();
    const onForward = vi.fn();
    renderHook(() => useKeyboardShortcuts({ emails: [], selectedEmailId: 'e1', handlers: { onArchive, onForward } }));
    return { onArchive, onForward };
  };
  const press = (key: string, code: string) =>
    document.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true }));

  it('archives with the key that types e on Colemak', () => {
    const { onArchive, onForward } = setup();
    press('e', 'KeyF');
    expect(onArchive).toHaveBeenCalledTimes(1);
    expect(onForward).not.toHaveBeenCalled();
  });

  it('keeps the US place on a Cyrillic layout', () => {
    const { onArchive } = setup();
    press('у', 'KeyE');
    expect(onArchive).toHaveBeenCalledTimes(1);
  });
});
