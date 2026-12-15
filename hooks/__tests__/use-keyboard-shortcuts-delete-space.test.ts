import { renderHook } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { useKeyboardShortcuts } from '../use-keyboard-shortcuts';
import { scrollVisibleReaderPane } from '@/components/mail/use-mail-shortcuts';

function pressKey(key: string, code: string, options: KeyboardEventInit = {}, target: EventTarget = document) {
  const event = new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event);
  return event;
}

describe('useKeyboardShortcuts: d deletes message (#2154)', () => {
  it('calls onDelete when d is pressed with a selected email or checked selection', () => {
    const onDelete = vi.fn();
    const { rerender } = renderHook(
      ({ selectedEmailId, selectionCount }: { selectedEmailId?: string; selectionCount?: number }) =>
        useKeyboardShortcuts({
          emails: [],
          selectedEmailId,
          selectionCount,
          handlers: { onDelete },
        }),
      { initialProps: { selectedEmailId: 'e1' as string | undefined, selectionCount: 0 } },
    );

    const e1 = pressKey('d', 'KeyD');
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(e1.defaultPrevented).toBe(true);

    rerender({ selectedEmailId: undefined, selectionCount: 2 });
    pressKey('d', 'KeyD');
    expect(onDelete).toHaveBeenCalledTimes(2);

    rerender({ selectedEmailId: undefined, selectionCount: 0 });
    pressKey('d', 'KeyD');
    expect(onDelete).toHaveBeenCalledTimes(2);
  });

  it('disables d when singleKeyShortcuts is false while keeping Delete active', () => {
    const onDelete = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts({
        emails: [],
        selectedEmailId: 'e1',
        singleKeyShortcuts: false,
        handlers: { onDelete },
      }),
    );

    pressKey('d', 'KeyD');
    expect(onDelete).not.toHaveBeenCalled();

    pressKey('Delete', 'Delete');
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('keeps Mountain View g -> d going to Drafts without triggering delete', () => {
    const onDelete = vi.fn();
    const onGoToMailbox = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts({
        emails: [],
        selectedEmailId: 'e1',
        mountainViewKeys: true,
        handlers: { onDelete, onGoToMailbox },
      }),
    );

    pressKey('g', 'KeyG');
    pressKey('d', 'KeyD');

    expect(onGoToMailbox).toHaveBeenCalledWith('drafts');
    expect(onDelete).not.toHaveBeenCalled();
  });
});

describe('useKeyboardShortcuts: Space pages the reading pane (#2154)', () => {
  it('pages down on Space and up on Shift+Space when a message is selected', () => {
    const onPageMessage = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts({
        emails: [],
        selectedEmailId: 'e1',
        handlers: { onPageMessage },
      }),
    );

    const down = pressKey(' ', 'Space');
    expect(down.defaultPrevented).toBe(true);
    expect(onPageMessage).toHaveBeenNthCalledWith(1, 1);

    const up = pressKey(' ', 'Space', { shiftKey: true });
    expect(up.defaultPrevented).toBe(true);
    expect(onPageMessage).toHaveBeenNthCalledWith(2, -1);
  });

  it('leaves Space alone on buttons, when no email is selected, or with single-key shortcuts off', () => {
    const onPageMessage = vi.fn();
    const { rerender } = renderHook(
      ({ selectedEmailId, singleKeyShortcuts }: { selectedEmailId?: string; singleKeyShortcuts: boolean }) =>
        useKeyboardShortcuts({
          emails: [],
          selectedEmailId,
          singleKeyShortcuts,
          handlers: { onPageMessage },
        }),
      { initialProps: { selectedEmailId: 'e1' as string | undefined, singleKeyShortcuts: true } },
    );

    const button = document.createElement('button');
    document.body.appendChild(button);
    try {
      const btnEvent = pressKey(' ', 'Space', {}, button);
      expect(btnEvent.defaultPrevented).toBe(false);
      expect(onPageMessage).not.toHaveBeenCalled();
    } finally {
      button.remove();
    }

    rerender({ selectedEmailId: undefined, singleKeyShortcuts: true });
    pressKey(' ', 'Space');
    expect(onPageMessage).not.toHaveBeenCalled();

    rerender({ selectedEmailId: 'e1', singleKeyShortcuts: false });
    pressKey(' ', 'Space');
    expect(onPageMessage).not.toHaveBeenCalled();
  });

  it('scrollVisibleReaderPane skips hidden panes and scrolls the visible reading pane', () => {
    const host = document.createElement('div');
    const hiddenWrapper = document.createElement('div');
    hiddenWrapper.setAttribute('hidden', '');
    const hiddenPane = document.createElement('div');
    hiddenPane.setAttribute('data-reader-scroll', '');
    const hiddenScrollBy = vi.fn();
    hiddenPane.scrollBy = hiddenScrollBy;
    hiddenWrapper.appendChild(hiddenPane);

    const visiblePane = document.createElement('div');
    visiblePane.setAttribute('data-reader-scroll', '');
    Object.defineProperty(visiblePane, 'clientHeight', { value: 600 });
    const visibleScrollBy = vi.fn();
    visiblePane.scrollBy = visibleScrollBy;

    host.append(hiddenWrapper, visiblePane);

    expect(scrollVisibleReaderPane(1, host)).toBe(true);
    expect(hiddenScrollBy).not.toHaveBeenCalled();
    expect(visibleScrollBy).toHaveBeenCalledWith({ top: 510, behavior: 'smooth' });

    expect(scrollVisibleReaderPane(-1, host)).toBe(true);
    expect(visibleScrollBy).toHaveBeenLastCalledWith({ top: -510, behavior: 'smooth' });
  });
});
