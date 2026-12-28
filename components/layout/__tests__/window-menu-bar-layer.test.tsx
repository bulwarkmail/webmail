import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WindowMenuBar } from '@/components/layout/window-menu-bar';
import { setMenuBarSlot } from '@/lib/desktop/menu-bar-slot';

// In the bar above the tabs the menu bar stands in a row that lies under what the panes
// lift (the folder column is at z-50). Its menus have to be above the panes all the same.

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/lib/window-controls-overlay', async (original) => ({
  ...(await original<typeof import('@/lib/window-controls-overlay')>()),
  watchTitlebarArea: (onChange: (area: object | null) => void) => { onChange({ x: 0, y: 0, width: 900, height: 32 }); return () => {}; },
}));

const MENUS = [{ id: 'file', label: 'File', mnemonic: 'f', items: [{ key: 'new', id: 'compose.new', label: 'New message', type: 'normal', enabled: true }] }];

beforeEach(() => {
  (window as unknown as Record<string, unknown>).bulwarkDesktop = {
    version: 1, platform: 'win32', appVersion: '0', menu: {
      bar: {
        entries: async () => MENUS, menus: async () => MENUS, open() {}, run() {}, report() {}, setPinned() {},
        onEvent: (listener: (event: object) => void) => { listener({ visible: false, pinned: true }); return () => {}; },
      },
    },
  };
});
afterEach(() => {
  act(() => setMenuBarSlot(null));
  delete (window as unknown as Record<string, unknown>).bulwarkDesktop;
});

/** The z-index that counts against the rest of the page: the one of the outermost element that has one. */
function pageLayer(el: Element): number {
  let layer = 0;
  for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) {
    const z = /(?:^|\s)z-\[?(\d+)\]?/.exec(node.className)?.[1];
    if (z) layer = Number(z);
  }
  return layer;
}

async function openFile() {
  render(
    <>
      <header className="relative z-30"><div ref={setMenuBarSlot} /></header>
      <div className="relative z-50">folders</div>
      <WindowMenuBar />
    </>,
  );
  const name = await screen.findByRole('menuitem', { name: 'File' });
  expect(name.closest('header')).not.toBeNull();
  await act(async () => { fireEvent.pointerDown(name, { button: 0 }); });
  return name;
}

describe('the menus of the desktop menu bar in the bar above the tabs', () => {
  it('lie above what the panes lift', async () => {
    await openFile();
    expect(pageLayer(screen.getByRole('menu'))).toBeGreaterThan(pageLayer(screen.getByText('folders')));
  });

  it('close on a second press of their name', async () => {
    const name = await openFile();
    expect(name.getAttribute('aria-expanded')).toBe('true');
    await act(async () => { fireEvent.pointerDown(name, { button: 0 }); });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(name.getAttribute('aria-expanded')).toBe('false');
  });
});
