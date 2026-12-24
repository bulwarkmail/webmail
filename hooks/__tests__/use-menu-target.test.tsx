import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContextMenu, ContextMenuItem } from '@/components/ui/context-menu';
import { useContextMenu } from '../use-context-menu';
import { useMenuTarget } from '../use-menu-target';

// What opens a row's menu, and when the browser keeps its own.

function Rows() {
  const menu = useContextMenu<string>();
  const target = useMenuTarget(menu);
  return (
    <div data-testid="space" {...target.area('space')}>
      <button {...target('row')}>Row</button>
      <input aria-label="Name" />
      <p>Some words</p>
      <ContextMenu ref={menu.menuRef} isOpen={menu.contextMenu.isOpen} position={menu.contextMenu.position} onClose={menu.closeContextMenu}>
        <ContextMenuItem icon={() => null} label={`Menu of ${menu.contextMenu.data}`} onClick={() => {}} />
      </ContextMenu>
    </div>
  );
}

afterEach(() => {
  vi.useRealTimers();
  window.getSelection()?.removeAllRanges();
});

const shown = () => screen.queryByRole('menuitem')?.textContent;

describe('useMenuTarget', () => {
  it('opens the menu of the row clicked, and of the space beside it', () => {
    render(<Rows />);
    expect(fireEvent.contextMenu(screen.getByText('Row'), { clientX: 5, clientY: 5 })).toBe(false);
    expect(shown()).toBe('Menu of row');
    fireEvent.contextMenu(screen.getByTestId('space'), { clientX: 5, clientY: 50 });
    expect(shown()).toBe('Menu of space');
  });

  it('a right-click in the open menu is not one on the space the menu is drawn in', () => {
    render(<Rows />);
    fireEvent.contextMenu(screen.getByText('Row'), { clientX: 5, clientY: 5 });
    fireEvent.contextMenu(screen.getByRole('menuitem'), { clientX: 9, clientY: 9 });
    expect(shown()).toBe('Menu of row');
  });

  it('leaves the browser its menu with Shift, in a text field and on selected text', () => {
    render(<Rows />);
    expect(fireEvent.contextMenu(screen.getByText('Row'), { clientX: 5, clientY: 5, shiftKey: true })).toBe(true);
    expect(fireEvent.contextMenu(screen.getByLabelText('Name'), { clientX: 5, clientY: 5 })).toBe(true);
    const words = screen.getByText('Some words');
    window.getSelection()!.selectAllChildren(words);
    expect(fireEvent.contextMenu(words, { clientX: 5, clientY: 5 })).toBe(true);
    expect(shown()).toBeUndefined();
  });

  it('opens from Shift+F10, takes Escape and gives the focus back', () => {
    render(<Rows />);
    const row = screen.getByText('Row');
    row.focus();
    // What the browser sends for the menu key and Shift+F10: no point.
    fireEvent.contextMenu(row, { clientX: 0, clientY: 0, shiftKey: true });
    expect(shown()).toBe('Menu of row');
    fireEvent.keyDown(screen.getByRole('menuitem'), { key: 'Escape' });
    expect(shown()).toBeUndefined();
    expect(document.activeElement).toBe(row);
  });

  it('opens on a long press of a row, not of the space', () => {
    vi.useFakeTimers();
    render(<Rows />);
    fireEvent.touchStart(screen.getByTestId('space'), { touches: [{ clientX: 5, clientY: 50 }] });
    act(() => { vi.advanceTimersByTime(600); });
    expect(shown()).toBeUndefined();
    fireEvent.touchStart(screen.getByText('Row'), { touches: [{ clientX: 5, clientY: 5 }] });
    act(() => { vi.advanceTimersByTime(600); });
    expect(shown()).toBe('Menu of row');
  });
});
