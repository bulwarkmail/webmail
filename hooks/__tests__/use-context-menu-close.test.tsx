import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ignoreNextMenuCloseScroll, useContextMenu } from '../use-context-menu';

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

  it('ignores only a programmatic sidebar-unfold scroll, and closes on list scrolls including the opening container (#2537)', async () => {
    const nav = document.createElement('nav');
    const row = document.createElement('button');
    nav.appendChild(row);
    document.body.appendChild(nav);
    nav.getBoundingClientRect = () => new DOMRect(0, 0, 240, 600);
    row.getBoundingClientRect = () => new DOMRect(8, 200, 55, 40);

    const { result } = renderHook(() => useContextMenu<string>());
    act(() => { result.current.openContextMenuFrom(row, 'folder'); });
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(result.current.contextMenu.isOpen).toBe(true);

    // Programmatic unfold adjustment keeps the menu open for that single scroll.
    ignoreNextMenuCloseScroll(nav);
    act(() => { nav.dispatchEvent(new Event('scroll')); });
    expect(result.current.contextMenu.isOpen).toBe(true);

    // The next real scroll on the same container closes the menu.
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    act(() => { nav.dispatchEvent(new Event('scroll')); });
    expect(result.current.contextMenu.isOpen).toBe(false);

    // Scrolling the container the menu opened on (Files, Mail, Contacts background) closes it.
    act(() => { result.current.openContextMenuFrom(nav, 'background'); });
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(result.current.contextMenu.isOpen).toBe(true);
    act(() => { nav.dispatchEvent(new Event('scroll')); });
    expect(result.current.contextMenu.isOpen).toBe(false);

    nav.remove();
  });
});
