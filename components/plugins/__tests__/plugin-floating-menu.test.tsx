// The kit's Menu drawn by the host for a plugin frame: only while the user is
// in the frame, with the plugin named in it, as the app's menu rows, keyboard
// as the app's menus, a sheet on a phone, and back to the frame on a pick.
// The message from the frame is checked before anything is drawn.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { sanitizeFloatingMenuMsg, MAX_MENU_ITEMS } from '@/lib/plugin-sandbox/floating-menu-sanitize';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${Object.values(values).join(' ')}` : key,
  useLocale: () => 'en',
}));

const plugins = new Map<string, InstalledPlugin>();
vi.mock('@/lib/plugin-sandbox/registry', () => ({
  get: (id: string) => {
    const plugin = plugins.get(id);
    return plugin && {
      plugin, code: '', tier: 'untrusted',
      background: { evaluateShouldShow: async () => true },
      slotOffers: [{ name: 'app-top-banner', hasShouldShow: false, order: 100 }],
    };
  },
}));

type SlotOptions = { plugin: InstalledPlugin; slot: string; hostContainer: HTMLElement; onFloatingDropdown: (msg: Record<string, unknown>) => void; onResize: (h: number) => void };
type FakeInstance = { sendFloatingDropdownEvent: ReturnType<typeof vi.fn> };
const createSlotInstance = vi.fn((opts: SlotOptions) => {
  opts.hostContainer.appendChild(document.createElement('iframe'));
  return { destroy: vi.fn(), updateProps: vi.fn(), setTheme: vi.fn(), sendFloatingDropdownEvent: vi.fn(), initPromise: Promise.resolve() };
});
vi.mock('@/lib/plugin-sandbox/host-bridge', () => ({ createSlotInstance: (opts: SlotOptions) => createSlotInstance(opts) }));
vi.mock('@/lib/plugin-sandbox/host-theme', () => ({ snapshotHostTheme: () => ({}) }));

import { PluginIframeSlot } from '@/components/plugins/plugin-iframe-slot';
import { usePluginStore } from '@/stores/plugin-store';

const RECT = { left: 860, top: 4, bottom: 36, width: 32, height: 32 };
const ITEMS = [
  { id: 'h', kind: 'header', label: 'Sort' },
  { id: 'new', kind: 'radio', label: 'Newest first', checked: true },
  { id: 's', kind: 'separator' },
  { id: 'rename', kind: 'item', label: 'Rename', icon: 'pencil' },
  { id: 'arch', kind: 'item', label: 'Archive', disabled: true },
  { id: 'del', kind: 'item', label: 'Delete', icon: 'trash', danger: true },
];

beforeEach(() => {
  createSlotInstance.mockClear();
  plugins.clear();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const b = this.tagName === 'IFRAME' || this.matches('[data-plugin-iframe-slot]') ? { left: 0, top: 0, right: 900, bottom: 40 }
      : this.matches('[role="menu"]') ? { left: 0, top: 0, right: 200, bottom: 400 } : { left: 0, top: 0, right: 0, bottom: 0 };
    return { ...b, x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top, toJSON: () => b } as DOMRect;
  });
});
afterEach(() => vi.restoreAllMocks());

/** A banner frame the user is in, asking for a menu. */
async function ask(items: unknown[] = ITEMS, { focused = true } = {}) {
  const p: InstalledPlugin = {
    id: 'boards', name: 'Boards', version: '1.0.0', author: '', description: '', type: 'ui-extension',
    permissions: ['ui:app-top-banner'], grantedPermissions: ['ui:app-top-banner'], entrypoint: 'index.js',
    enabled: true, status: 'running', settings: {},
  };
  plugins.set(p.id, p);
  usePluginStore.setState({ plugins: [p] } as never);
  const view = render(<><button>elsewhere</button><PluginIframeSlot pluginId="boards" slot="app-top-banner" extraProps={{}} /></>);
  await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
  const opts = createSlotInstance.mock.calls[0][0];
  const instance = createSlotInstance.mock.results[0].value as FakeInstance;
  act(() => opts.onResize(40));
  const iframe = document.querySelector<HTMLIFrameElement>('iframe')!;
  iframe.tabIndex = 0;
  if (focused) act(() => { view.getByRole('button', { name: 'elsewhere' }).focus(); iframe.focus(); });
  act(() => opts.onFloatingDropdown({ type: 'floating-menu-open', id: 'kit-menu-1', rect: RECT, align: 'end', label: 'Board actions', items }));
  return { instance, iframe, opts, menu: () => document.querySelector<HTMLElement>('[data-plugin-menu]') };
}

describe('a kit Menu drawn by the host', () => {
  it('names the plugin, draws the app\'s rows and starts on the first one', async () => {
    const { menu } = await ask();
    await waitFor(() => expect(menu()).not.toBeNull());
    const m = menu()!;
    expect(m).toHaveAttribute('role', 'menu');
    expect(m.getAttribute('aria-label')).toBe('dropdown_list_labelled Board actions Boards');
    expect(m.querySelector('[data-plugin-menu-source]')).toHaveTextContent('from_plugin Boards');
    expect(screen.getByRole('menuitemradio', { name: 'Newest first' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('menuitem', { name: 'Archive' })).toBeDisabled();
    expect(m.querySelector('[role="separator"]')).not.toBeNull();
    // Lined up with the trigger's end edge, inside the frame's part of the window.
    expect(m.style.visibility).toBe('visible');
    // As tall as its rows, not capped at a Combobox list's 240 px.
    expect(parseFloat(m.style.maxHeight)).toBeGreaterThanOrEqual(400);
    expect(parseFloat(m.style.left)).toBeLessThanOrEqual(RECT.left + RECT.width);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'Newest first' })));
  });

  it('moves with the keys, skips what is disabled, and answers the frame with the id of the pick', async () => {
    const { menu, instance, iframe } = await ask();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'Newest first' })));
    const m = menu()!;
    fireEvent.keyDown(m, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Rename' }));
    fireEvent.keyDown(m, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Delete' }));
    fireEvent.keyDown(m, { key: 'r' });
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Rename' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    expect(instance.sendFloatingDropdownEvent).toHaveBeenCalledWith({ type: 'floating-menu-select', id: 'kit-menu-1', itemId: 'rename' });
    expect(menu()).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(iframe));
  });

  it('closes on Escape, gives the focus back to the frame and tells it', async () => {
    const { menu, instance, iframe } = await ask();
    await waitFor(() => expect(menu()).not.toBeNull());
    fireEvent.keyDown(menu()!, { key: 'Escape' });
    expect(menu()).toBeNull();
    expect(instance.sendFloatingDropdownEvent).toHaveBeenCalledWith({ type: 'floating-menu-dismiss', id: 'kit-menu-1' });
    await waitFor(() => expect(document.activeElement).toBe(iframe));
  });

  it('is a sheet from the bottom in the phone layout, also of a wide window with a large text size', async () => {
    const matchMedia = window.matchMedia;
    // 1024 px at a default text size of 32 px.
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
      const below = /width < ([\d.]+)rem/.exec(query);
      return { ...matchMedia(query), matches: !!below && 1024 < parseFloat(below[1]) * 32 };
    });
    const { menu, instance } = await ask();
    await waitFor(() => expect(menu()).not.toBeNull());
    expect(menu()!.className).toContain('bottom-0');
    expect(menu()!.className).toContain('inset-x-0');
    for (const row of screen.getAllByRole('menuitem')) expect(row.className).toContain('min-h-11');
    fireEvent.click(document.querySelector('.bg-black\\/50')!);
    expect(instance.sendFloatingDropdownEvent).toHaveBeenCalledWith({ type: 'floating-menu-dismiss', id: 'kit-menu-1' });
  });

  it('is not drawn when the user is not in the frame', async () => {
    const { menu, instance } = await ask(ITEMS, { focused: false });
    await new Promise((r) => setTimeout(r, 150));
    expect(menu()).toBeNull();
    expect(instance.sendFloatingDropdownEvent).toHaveBeenCalledWith({ type: 'floating-menu-dismiss', id: 'kit-menu-1' });
  });
});

describe('a kit Menu closed before the host opened it', () => {
  it('stays closed', async () => {
    const { menu, opts, iframe } = await ask(ITEMS, { focused: false });
    act(() => opts.onFloatingDropdown({ type: 'floating-menu-close', id: 'kit-menu-1' }));
    act(() => { screen.getByRole('button', { name: 'elsewhere' }).focus(); iframe.focus(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    expect(menu()).toBeNull();
  });
});

describe('the menu message from a frame', () => {
  const open = (over: Record<string, unknown> = {}) => ({ type: 'floating-menu-open', id: 'm', rect: RECT, items: ITEMS, ...over }) as never;

  it('keeps the trigger inside the frame and the text plain', () => {
    const clean = sanitizeFloatingMenuMsg(open({
      rect: { left: -500, top: -500, bottom: 99999, width: 99999, height: 1 },
      items: [
        { id: 'a', kind: 'item', label: 'Line\none‮two', icon: 'pencil" onerror="x', hint: 'x'.repeat(500) },
        { id: 'bad id!', kind: 'item', label: 'Dropped' },
        { id: 'b', kind: 'weird', label: 'Plain item', onSelect: 'alert(1)' },
        { id: 'a', kind: 'item', label: 'Same id again' },
        { id: 'c', kind: 'item' },
      ],
    }), 900, 40) as unknown as { rect: { left: number; top: number; bottom: number; width: number }; items: Record<string, unknown>[] };
    expect(clean.rect).toEqual({ left: 0, top: 0, bottom: 40, width: 900, height: 40 });
    expect(clean.items).toEqual([
      { id: 'a', kind: 'item', label: 'Line one two', hint: 'x'.repeat(200) },
      { id: 'b', kind: 'item', label: 'Plain item' },
    ]);
  });

  it('caps the items and refuses a menu with nothing to pick', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ id: `i${i}`, kind: 'item', label: `Item ${i}` }));
    expect((sanitizeFloatingMenuMsg(open({ items: many }), 900, 40) as { items: unknown[] }).items).toHaveLength(MAX_MENU_ITEMS);
    expect(sanitizeFloatingMenuMsg(open({ items: [{ id: 'h', kind: 'header', label: 'Only a header' }] }), 900, 40)).toBeNull();
    expect(sanitizeFloatingMenuMsg(open({ id: '../x' }), 900, 40)).toBeNull();
    expect(sanitizeFloatingMenuMsg(open({ rect: null }), 900, 40)).toBeNull();
    expect(sanitizeFloatingMenuMsg({ type: 'floating-menu-close', id: 'm' }, 900, 40)).toEqual({ type: 'floating-menu-close', id: 'm' });
  });
});
