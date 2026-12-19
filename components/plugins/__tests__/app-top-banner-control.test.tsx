// The top banner sits above every page and a plugin draws anything in it. The host names the
// plugin beside the banner, in a part the banner's frame can't reach, with a menu that turns the
// plugin off; a plugin the administrator turned on for everyone gets the name only. The frame's
// wrapper is never taller than the slot's limit.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { InstalledPlugin } from '@/lib/plugin-types';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${Object.values(values).join(' ')}` : key,
  useLocale: () => 'en',
}));

const plugins = new Map<string, InstalledPlugin>();
vi.mock('@/lib/plugin-sandbox/registry', () => ({
  subscribe: () => () => {},
  get: (id: string) => {
    const plugin = plugins.get(id);
    return plugin && {
      plugin, code: '', tier: 'untrusted',
      background: { evaluateShouldShow: async () => true },
      slotOffers: [
        { name: 'app-top-banner', hasShouldShow: false, order: 100 },
        { name: 'email-banner', hasShouldShow: false, order: 100 },
      ],
    };
  },
}));

type SlotOptions = { slot: string; hostContainer: HTMLElement; onResize: (h: number) => void };
const createSlotInstance = vi.fn((opts: SlotOptions) => {
  opts.hostContainer.appendChild(document.createElement('iframe'));
  return { destroy: vi.fn(), updateProps: vi.fn(), setTheme: vi.fn(), sendFloatingDropdownEvent: vi.fn(), initPromise: Promise.resolve() };
});
vi.mock('@/lib/plugin-sandbox/host-bridge', () => ({
  createSlotInstance: (opts: SlotOptions) => createSlotInstance(opts),
}));
vi.mock('@/lib/plugin-sandbox/host-theme', () => ({ snapshotHostTheme: () => ({}) }));

import { PluginIframeSlot } from '@/components/plugins/plugin-iframe-slot';
import { resetLocalesMemory } from '@/lib/plugin-sandbox/plugin-locales';
import { usePluginStore } from '@/stores/plugin-store';
import { useUIStore } from '@/stores/ui-store';

const disablePlugin = vi.fn();

function install(extra: Partial<InstalledPlugin> = {}): InstalledPlugin {
  const p: InstalledPlugin = {
    id: 'agenda', name: 'Calendar agenda', version: '1.0.0', author: '', description: '', type: 'ui-extension',
    permissions: ['ui:app-top-banner', 'ui:email-banner'], grantedPermissions: ['ui:app-top-banner', 'ui:email-banner'],
    entrypoint: 'index.js', enabled: true, status: 'running', settings: {}, ...extra,
  };
  plugins.set(p.id, p);
  usePluginStore.setState({ plugins: [p], disablePlugin } as never);
  return p;
}

/** Mounts the plugin's frame in `slot` and has it report `height`. */
async function mount(slot: 'app-top-banner' | 'email-banner', height: number) {
  const view = render(<PluginIframeSlot pluginId="agenda" slot={slot} extraProps={{}} />);
  await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
  act(() => createSlotInstance.mock.calls[0][0].onResize(height));
  return view;
}

beforeEach(() => {
  localStorage.clear();
  resetLocalesMemory();
  plugins.clear();
  createSlotInstance.mockClear();
  disablePlugin.mockClear();
});

describe('the host\'s control beside a plugin\'s top banner', () => {
  it('names the plugin and turns it off from its menu', async () => {
    install();
    await mount('app-top-banner', 40);

    const button = screen.getByRole('button', { name: 'plugin_menu Calendar agenda' });
    expect(button.closest('[data-plugin-iframe-slot]')).toBeNull();
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('menuitem', { name: /turn_off Calendar agenda/ }));

    expect(disablePlugin).toHaveBeenCalledWith('agenda');
  });

  it('heads its menu with the plugin\'s name, which a narrow window hides from the chip', async () => {
    install();
    await mount('app-top-banner', 40);
    fireEvent.click(screen.getByRole('button', { name: 'plugin_menu Calendar agenda' }));
    const menu = screen.getByRole('menu');
    expect(menu.querySelector('[data-context-menu-header]')?.textContent).toBe('from_plugin Calendar agenda');
  });

  it('names the plugin as its own translations name it, like its Settings entry', async () => {
    install({ locales: { en: { 'Calendar agenda': 'Agenda' } } });
    await mount('app-top-banner', 40);
    fireEvent.click(screen.getByRole('button', { name: 'plugin_menu Agenda' }));
    expect(screen.getByRole('menu').querySelector('[data-context-menu-header]')?.textContent).toBe('from_plugin Agenda');
  });

  it('gives a plugin the administrator turned on for everyone the name only', async () => {
    install({ forceEnabled: true });
    await mount('app-top-banner', 40);

    const note = screen.getByLabelText('from_plugin Calendar agenda');
    expect(screen.queryByRole('button', { name: /plugin_menu/ })).toBeNull();
    // With no menu, the name itself shows at every width.
    expect(note.textContent).toBe('Calendar agenda');
    expect(note.querySelector('.hidden')).toBeNull();
  });

  it('on a phone leaves the banner the width: the plugin mark alone, its menu naming the plugin', async () => {
    useUIStore.setState({ isMobile: true, isCompact: false });
    try {
      install({ forceEnabled: true });
      await mount('app-top-banner', 40);
      // No name beside the banner, also for a plugin the administrator keeps on.
      const chip = screen.getByRole('button', { name: 'from_plugin Calendar agenda' });
      expect(chip.textContent).toBe('');
      fireEvent.click(chip);
      expect(screen.getByRole('menu').querySelector('[data-context-menu-header]')?.textContent).toBe('from_plugin Calendar agenda');
      // The administrator keeps it on: nothing to turn off.
      expect(screen.queryByRole('menuitem', { name: /turn_off/ })).toBeNull();
    } finally {
      useUIStore.setState({ isMobile: false, isCompact: false });
    }
  });

  it('names the plugin beside a banner that shows nothing too', async () => {
    install();
    await mount('app-top-banner', 0);
    expect(screen.getByRole('button', { name: 'plugin_menu Calendar agenda' })).toBeTruthy();
  });

  it('adds no control to the reader\'s banners', async () => {
    install();
    await mount('email-banner', 40);
    expect(screen.queryByRole('button', { name: /plugin_menu/ })).toBeNull();
  });

  it('keeps the frame\'s wrapper to the slot\'s limit, whatever height it is given', async () => {
    install();
    const { container } = await mount('app-top-banner', 2000);
    const wrapper = container.querySelector<HTMLElement>('[data-plugin-iframe-slot="agenda:app-top-banner"]')!;
    expect(wrapper.style.maxHeight).toBe('120px');
    expect(wrapper.style.overflow).toBe('hidden');
  });

  it('never lets a top banner fill its panel, even when asked to', async () => {
    install();
    const { container } = render(<PluginIframeSlot pluginId="agenda" slot="app-top-banner" extraProps={{}} fill />);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
    expect(createSlotInstance.mock.calls[0][0]).not.toMatchObject({ fill: true });
    act(() => createSlotInstance.mock.calls[0][0].onResize(2000));
    const wrapper = container.querySelector<HTMLElement>('[data-plugin-iframe-slot="agenda:app-top-banner"]')!;
    expect(wrapper.hasAttribute('data-plugin-iframe-fill')).toBe(false);
    expect(wrapper.style.maxHeight).toBe('120px');
  });
});
