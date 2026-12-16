/**
 * A plugin's frame is named for screen readers by its plugin and what the
 * slot is, in the user's language, and Escape in a frame in a side panel
 * closes the panel, as it closes a dialog.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { FRAME_ESCAPE_EVENT } from '@/lib/plugin-sandbox/frame-escape';

const createSlotInstance = vi.fn((opts: { hostContainer: HTMLElement }) => {
  const iframe = document.createElement('iframe');
  iframe.title = 'plugin-x-slot';
  opts.hostContainer.appendChild(iframe);
  return { iframe, destroy: vi.fn(() => iframe.remove()), updateProps: vi.fn(), setTheme: vi.fn(), initPromise: new Promise(() => {}) };
});
vi.mock('@/lib/plugin-sandbox/host-bridge', () => ({
  createSlotInstance: (opts: { hostContainer: HTMLElement }) => createSlotInstance(opts),
}));
vi.mock('@/lib/plugin-sandbox/host-theme', () => ({ snapshotHostTheme: () => ({}) }));
// The strings as the user reads them.
vi.mock('next-intl', async () => {
  const en = (await import('@/locales/en/common.json')).default as unknown as Record<string, Record<string, string>>;
  const t = (ns: string) => (key: string, values: Record<string, string> = {}) =>
    (en[ns]?.[key] ?? key).replace(/\{(\w+)\}/g, (_m: string, k: string) => values[k] ?? '');
  return { useLocale: () => 'en', useTranslations: (ns: string) => t(ns) };
});

const { PluginIframeSlot } = await import('../plugin-iframe-slot');
const { PluginSidePanel } = await import('../plugin-side-panels');
const registry = await import('@/lib/plugin-sandbox/registry');
const { clearSidePanel } = await import('@/lib/plugin-sandbox/side-panels');

function offer(id: string, name: string, slot: string) {
  const plugin: InstalledPlugin = {
    id, name, version: '1.0.0', author: '', description: '', type: 'ui-extension',
    permissions: ['ui:email-banner', 'ui:sidebar-widget'], grantedPermissions: ['ui:email-banner', 'ui:sidebar-widget'], entrypoint: 'index.js',
    enabled: true, status: 'running', settings: {},
  };
  registry.register({
    plugin, code: '', tier: 'untrusted',
    background: { evaluateShouldShow: vi.fn(async () => true) } as never,
    slotOffers: [{ name: slot as never, order: 100, hasShouldShow: false }],
    hookDisposables: [],
  });
}

beforeEach(() => {
  createSlotInstance.mockClear();
  localStorage.clear();
});
afterEach(() => {
  for (const p of registry.all()) {
    clearSidePanel(p.plugin.id);
    registry.deregister(p.plugin.id);
  }
});

describe('frame names', () => {
  it('names the frame by its plugin and what the slot is', async () => {
    offer('parcels', 'Parcels', 'email-banner');
    const { container } = render(<PluginIframeSlot pluginId="parcels" slot="email-banner" />);
    await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());
    expect(container.querySelector('iframe')).toHaveAttribute('title', 'Parcels: Message banner');
  });
});

describe('Escape in a side panel', () => {
  it('closes the panel and puts the focus on the plugin\'s button in the rail', async () => {
    offer('fu', 'Follow-ups', 'side-panel');
    const { container } = render(<PluginSidePanel />);
    act(() => screen.getByRole('button', { name: 'Follow-ups' }).click());
    await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());
    const frame = container.querySelector('iframe')!;
    expect(frame).toHaveAttribute('title', 'Follow-ups: Side panel');

    await act(async () => {
      frame.dispatchEvent(new CustomEvent(FRAME_ESCAPE_EVENT, { bubbles: true, cancelable: true }));
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
    expect(container.querySelector('[data-plugin-side-panel]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Follow-ups' })).toHaveFocus();
  });

  it('leaves a panel alone for Escape in a frame outside it', async () => {
    offer('fu', 'Follow-ups', 'side-panel');
    const { container } = render(<PluginSidePanel />);
    act(() => screen.getByRole('button', { name: 'Follow-ups' }).click());
    const outside = document.createElement('iframe');
    document.body.appendChild(outside);
    act(() => { outside.dispatchEvent(new CustomEvent(FRAME_ESCAPE_EVENT, { bubbles: true, cancelable: true })); });
    expect(container.querySelector('[data-plugin-side-panel]')).not.toBeNull();
    outside.remove();
  });
});
