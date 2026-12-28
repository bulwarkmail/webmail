import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useContextMenu } from '../use-context-menu';

// The reader closes its menus on every message it opens. A menu that is
// already closed keeps its state, so that draws nothing again.

describe('closing a context menu', () => {
  it('keeps the state of a menu that is already closed', () => {
    let renders = 0;
    const { result } = renderHook(() => { renders++; return useContextMenu<string>(); });
    const closed = result.current.contextMenu;
    const before = renders;
    act(() => { result.current.closeContextMenu(); });
    expect(result.current.contextMenu).toBe(closed);
    expect(renders).toBe(before);
  });

  it('still closes an open one', () => {
    const { result } = renderHook(() => useContextMenu<string>());
    const button = document.createElement('button');
    document.body.appendChild(button);
    act(() => { result.current.openContextMenuFrom(button, 'row'); });
    expect(result.current.contextMenu.isOpen).toBe(true);
    act(() => { result.current.closeContextMenu(); });
    expect(result.current.contextMenu.isOpen).toBe(false);
    expect(result.current.contextMenu.data).toBe('row');
    button.remove();
  });

  it('keeps the menu open when a container scrolls without moving the opener, and closes once the opener moves (#2537)', async () => {
    const nav = document.createElement('nav');
    const row = document.createElement('button');
    nav.appendChild(row);
    document.body.appendChild(nav);
    let top = 200;
    row.getBoundingClientRect = () => new DOMRect(8, top, 55, 40);

    const { result } = renderHook(() => useContextMenu<string>());
    act(() => { result.current.openContextMenuFrom(row, 'folder'); });
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(result.current.contextMenu.isOpen).toBe(true);

    // Programmatic scroll that keeps the opener at the same viewport position.
    act(() => { nav.dispatchEvent(new Event('scroll')); });
    expect(result.current.contextMenu.isOpen).toBe(true);

    // Real user scroll that moves the opener.
    top = 160;
    act(() => { nav.dispatchEvent(new Event('scroll')); });
    expect(result.current.contextMenu.isOpen).toBe(false);

    // Page scroll on document always closes the menu even if opener did not move.
    act(() => { result.current.openContextMenuFrom(row, 'folder'); });
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(result.current.contextMenu.isOpen).toBe(true);
    act(() => { document.dispatchEvent(new Event('scroll')); });
    expect(result.current.contextMenu.isOpen).toBe(false);

    nav.remove();
  });
});
