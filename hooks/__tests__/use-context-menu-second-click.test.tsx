import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextMenu } from '@/components/ui/context-menu';
import { useContextMenu } from '../use-context-menu';

// A button that only knows how to open: the second click has to close all the same,
// and the press before it closes the menu already.

function Menus() {
  const menu = useContextMenu<string>();
  return (
    <>
      {['one', 'two'].map((name) => (
        <button
          key={name}
          type="button"
          aria-expanded={menu.contextMenu.isOpen && menu.contextMenu.data === name}
          onClick={(e) => menu.openContextMenuFrom(e.currentTarget, name)}
          onContextMenu={(e) => menu.openContextMenu(e, name)}
        >
          {name}
        </button>
      ))}
      <ContextMenu ref={menu.menuRef} isOpen={menu.contextMenu.isOpen} position={menu.contextMenu.position} onClose={menu.closeContextMenu}>
        <span>{`entries of ${menu.contextMenu.data}`}</span>
      </ContextMenu>
    </>
  );
}

const settle = () => act(() => { vi.runAllTimers(); });
function press(name: string) {
  const button = screen.getByRole('button', { name, hidden: true });
  fireEvent.mouseDown(button);
  fireEvent.mouseUp(button);
  fireEvent.click(button, { detail: 1 });
  settle();
  return button;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('a second click on the button of a menu', () => {
  it('closes it, and the third opens it again', () => {
    render(<Menus />);
    const button = press('one');
    expect(screen.getByRole('menu')).toBeTruthy();
    press('one');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    press('one');
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  it('closes it from the keyboard, where no press comes first', () => {
    render(<Menus />);
    const button = press('one');
    fireEvent.click(button, { detail: 0 });
    settle();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens the menu of another button, or of another row by a right-click', () => {
    render(<Menus />);
    press('one');
    const two = press('two');
    expect(screen.getByText('entries of two')).toBeTruthy();
    const one = screen.getByRole('button', { name: 'one', hidden: true });
    fireEvent.mouseDown(one, { button: 2 });
    fireEvent.contextMenu(one, { clientX: 5, clientY: 5 });
    settle();
    expect(screen.getByText('entries of one')).toBeTruthy();
    expect(two.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens again after a press that was let go elsewhere', () => {
    render(<Menus />);
    const button = press('one');
    fireEvent.mouseDown(button);
    fireEvent.mouseUp(document.body);
    settle();
    fireEvent.click(button, { detail: 0 });
    settle();
    expect(screen.getByRole('menu')).toBeTruthy();
  });
});
