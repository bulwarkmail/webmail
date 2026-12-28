import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BulwarkDesktopBridge } from '@/lib/desktop/types';
import { coverWindowRow, useWindowRow } from '@/lib/desktop/window-row';
import { WindowMenuBar } from '@/components/layout/window-menu-bar';

const report = vi.fn();
const last = () => report.mock.calls.at(-1)?.[0];

beforeEach(() => {
  report.mockClear();
  useWindowRow.setState({ height: null, covers: 0 });
  window.bulwarkDesktop = {
    version: 1,
    platform: 'win32',
    menu: { setState: () => {}, bar: { entries: async () => [], menus: async () => [], open: () => {}, run: () => {}, onEvent: () => () => {}, report } },
  } as unknown as BulwarkDesktopBridge;
});
afterEach(() => { window.bulwarkDesktop = undefined; });

it('makes the window buttons as low as the page\'s top row, and as tall as before under a view over the whole window', () => {
  render(<WindowMenuBar />);
  expect(last()).toEqual({ height: 0, active: false });
  act(() => useWindowRow.setState({ height: 36 }));
  expect(last()).toEqual({ height: 36, active: false });
  let uncover = () => {};
  act(() => { uncover = coverWindowRow(); });
  expect(last()).toEqual({ height: 0, active: false });
  act(() => uncover());
  expect(last()).toEqual({ height: 36, active: false });
});
