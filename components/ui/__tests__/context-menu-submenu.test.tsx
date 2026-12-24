import { act, render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ContextMenu, ContextMenuSubMenu, ContextMenuItem } from '../context-menu';

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

afterEach(() => vi.restoreAllMocks());

function openSubmenu(subOrigin: { left: number; top: number }) {
  // Parent menu at (400, 200); the entry spans 400..600 x 240..272. The
  // submenu, before it is placed, sits at the origin `position: fixed`
  // resolves against.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.getAttribute('role') === 'menu' && this.textContent === 'Spam') {
      return rect(subOrigin.left, subOrigin.top, 180, 120);
    }
    if ((this.firstElementChild as HTMLElement | null)?.dataset.testid === 'sub') return rect(400, 240, 200, 32);
    return rect(400, 200, 200, 300);
  });
  render(
    <ContextMenu isOpen position={{ x: 400, y: 200 }} onClose={() => {}}>
      <ContextMenuSubMenu label="Move to" testId="sub">
        <ContextMenuItem label="Spam" onClick={() => {}} />
      </ContextMenuSubMenu>
    </ContextMenu>,
  );
  fireEvent.mouseEnter(screen.getByTestId('sub').parentElement!);
  return screen.getByText('Spam').closest('[role="menu"]') as HTMLElement;
}

describe('ContextMenuSubMenu placement', () => {
  it('opens beside its entry', () => {
    const sub = openSubmenu({ left: 0, top: 0 });
    expect(sub.style.left).toBe('600px');
    expect(sub.style.top).toBe('240px');
  });

  it('stays beside its entry when a theme makes the parent menu the containing block (#1149)', () => {
    // A backdrop-filter on the parent menu moves the fixed origin to (400, 200).
    const sub = openSubmenu({ left: 400, top: 200 });
    expect(sub.style.left).toBe('200px');
    expect(sub.style.top).toBe('40px');
  });
});

describe('on the way into a submenu', () => {
  // The menu at 400..600, rows of 32px from 200; the submenu on its right, 600..780 x 200..400.
  const ROWS = ['Move to', 'Tag', 'Delete'];
  const onDelete = vi.fn();
  afterEach(() => { vi.useRealTimers(); onDelete.mockClear(); });

  function openMoveTo() {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.submenuPanel !== undefined) return rect(600, 200, 180, 200);
      const row = ROWS.findIndex((label) => this.querySelector('[data-menu-label]')?.textContent === label);
      return this.getAttribute('role') === 'menu' || row < 0 ? rect(400, 200, 200, 96) : rect(400, 200 + row * 32, 200, 32);
    });
    render(
      <ContextMenu isOpen position={{ x: 400, y: 200 }} onClose={() => {}}>
        <ContextMenuSubMenu label="Move to" testId="move"><ContextMenuItem label="Spam" onClick={() => {}} /></ContextMenuSubMenu>
        <ContextMenuSubMenu label="Tag" testId="tag"><ContextMenuItem label="Work" onClick={() => {}} /></ContextMenuSubMenu>
        <ContextMenuItem label="Delete" onClick={onDelete} />
      </ContextMenu>,
    );
    fireEvent.mouseEnter(screen.getByTestId('move').parentElement!, { clientX: 420, clientY: 216 });
    expect(open()).toEqual(['Move to']);
  }
  const open = () => ROWS.filter((name) => screen.queryByRole('menu', { name }));
  const move = (x: number, y: number) => fireEvent.pointerMove(document, { clientX: x, clientY: y });
  const tag = () => screen.getByTestId('tag').parentElement!;
  const root = () => screen.getByTestId('tag').closest('[role="menu"]')!;

  it('an entry crossed changes nothing and does not light up; arriving leaves the submenu open', () => {
    openMoveTo();
    move(432, 222);
    move(446, 230);
    fireEvent.mouseEnter(tag(), { clientX: 450, clientY: 233 });
    expect(open()).toEqual(['Move to']);
    expect(root()).toHaveAttribute('data-menu-aiming');
    move(610, 300);
    fireEvent.mouseLeave(tag());
    expect(open()).toEqual(['Move to']);
    expect(root()).not.toHaveAttribute('data-menu-aiming');
  });

  it('resting on an entry opens its submenu without another move', () => {
    openMoveTo();
    move(432, 222);
    move(446, 230);
    fireEvent.mouseEnter(tag(), { clientX: 450, clientY: 233 });
    act(() => { vi.advanceTimersByTime(250); });
    expect(open()).toEqual(['Move to']);
    act(() => { vi.advanceTimersByTime(60); });
    expect(open()).toEqual(['Tag']);
  });

  it('straight down the next entry takes over at once', () => {
    openMoveTo();
    move(420, 226);
    fireEvent.mouseEnter(tag(), { clientX: 420, clientY: 234 });
    expect(open()).toEqual(['Tag']);
    move(420, 256);
    fireEvent.mouseEnter(screen.getByText('Delete').closest('button')!, { clientX: 420, clientY: 266 });
    expect(open()).toEqual([]);
  });

  it('a click on an entry crossed is a click on that entry', () => {
    openMoveTo();
    move(432, 222);
    move(446, 230);
    fireEvent.click(screen.getByText('Delete'));
    expect(onDelete).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('tag'));
    expect(open()).toEqual(['Tag']);
  });
});
