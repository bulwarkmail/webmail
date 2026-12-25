import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContextMenu, ContextMenuItem } from '../context-menu';

// A menu that grows after it opened (a plugin frame in it reports its
// height late) stays where it is and scrolls, so it never moves under the pointer.

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

const resizes = new Set<() => void>();
class ManualResizeObserver {
  constructor(private readonly cb: () => void) {}
  observe() { resizes.add(this.cb); }
  unobserve() {}
  disconnect() { resizes.delete(this.cb); }
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resizes.clear();
});

describe('ContextMenu fit', () => {
  it('stays in place when its content grows past the bottom of the window, and scrolls', () => {
    vi.stubGlobal('ResizeObserver', ManualResizeObserver);
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    let height = 200;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'menu' ? rect(0, 0, 220, height) : rect(0, 0, 0, 0);
    });

    render(
      <ContextMenu isOpen position={{ x: 400, y: 500 }} onClose={() => {}}>
        <ContextMenuItem label="Reply" onClick={() => {}} />
      </ContextMenu>,
    );
    const menu = screen.getByRole('menu');
    expect(menu.style.top).toBe('500px');

    height = 624;
    act(() => { for (const cb of [...resizes]) cb(); });
    expect(menu.style.top).toBe('500px');
    expect((menu.firstElementChild as HTMLElement).style.maxHeight).toBe(`${800 - 10 - 500 - 2}px`);
  });
});
