// A frame that asks for a list while nobody has touched the page for a few seconds gets none:
// where the browser has `navigator.userActivation`, a request while it isn't active is ignored and
// the frame hears that its list closed. A click or a key in the frame activates the page too, so
// the kit's Combobox keeps working. Where the API is missing the check is skipped.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import type { InstalledPlugin } from '@/lib/plugin-types';

vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).keysWithValues());

vi.mock('@/lib/plugin-sandbox/registry', async () => (await import('./helpers/frame-rig')).registry());

vi.mock('@/lib/plugin-sandbox/host-bridge', async () => (await import('./helpers/frame-rig')).hostBridge());
vi.mock('@/lib/plugin-sandbox/host-theme', () => ({ snapshotHostTheme: () => ({}) }));

import { PluginIframeSlot } from '@/components/plugins/plugin-iframe-slot';
import { usePluginStore } from '@/stores/plugin-store';
import { domRect } from './helpers/boxes';
import { createSlotInstance, plugins, type FakeInstance } from './helpers/frame-rig';

function setActivation(value: { isActive: boolean; hasBeenActive: boolean } | undefined) {
  if (value === undefined) {
    delete (navigator as unknown as Record<string, unknown>).userActivation;
    return;
  }
  Object.defineProperty(navigator, 'userActivation', { configurable: true, value });
}

beforeEach(() => {
  createSlotInstance.mockClear();
  plugins.clear();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const b = this.tagName === 'IFRAME' || this.matches('[data-plugin-iframe-slot]') ? { left: 0, top: 0, right: 900, bottom: 40 } : { left: 0, top: 0, right: 0, bottom: 0 };
    return domRect(b);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  setActivation(undefined);
});

/** A banner whose frame has the focus (as after a click into it, or a frame that took it), asking for a list. */
async function ask() {
  const p: InstalledPlugin = {
    id: 'helper', name: 'Helpful plugin', version: '1.0.0', author: '', description: '', type: 'ui-extension',
    permissions: ['ui:app-top-banner'], grantedPermissions: ['ui:app-top-banner'], entrypoint: 'index.js',
    enabled: true, status: 'running', settings: {},
  };
  plugins.set(p.id, p);
  usePluginStore.setState({ plugins: [p] } as never);
  const view = render(<><button>elsewhere</button><PluginIframeSlot pluginId="helper" slot="app-top-banner" extraProps={{}} /></>);
  await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
  const opts = createSlotInstance.mock.calls[0][0];
  const instance = createSlotInstance.mock.results[0].value as FakeInstance;
  act(() => opts.onResize(40));
  const iframe = document.querySelector<HTMLIFrameElement>('iframe')!;
  iframe.tabIndex = 0;
  act(() => { view.getByRole('button', { name: 'elsewhere' }).focus(); iframe.focus(); });
  act(() => opts.onFloatingDropdown({
    type: 'floating-dropdown-open', id: 'l1', rect: { left: 0, top: 0, bottom: 40, width: 400, height: 40 },
    options: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }], selectedValues: [], highlightedIndex: -1,
  }));
  return { instance, list: () => document.querySelector('[role="listbox"][id^="plugin-dropdown-"]') };
}

describe('a list asked for while nobody touched the page', () => {
  it('is ignored when the page has no user activation, and the frame hears it closed', async () => {
    setActivation({ isActive: false, hasBeenActive: true });
    const { list, instance } = await ask();
    expect(list()).toBeNull();
    expect(instance.sendFloatingDropdownEvent).toHaveBeenCalledWith({ type: 'floating-dropdown-dismiss', id: 'l1' });
  });

  // Controls.
  it('is drawn right after a click or a key (the page is activated)', async () => {
    setActivation({ isActive: true, hasBeenActive: true });
    const { list } = await ask();
    expect(list()).not.toBeNull();
  });

  it('is drawn in a browser without the API', async () => {
    setActivation(undefined);
    expect('userActivation' in navigator).toBe(false);
    const { list } = await ask();
    expect(list()).not.toBeNull();
  });
});
