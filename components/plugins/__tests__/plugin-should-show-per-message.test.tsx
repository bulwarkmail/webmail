/**
 * A banner with shouldShow waited for the plugin's answer on every open, so
 * it came after the body even for a message the plugin had said yes to a
 * moment before. The last answer for a message now holds from the first
 * render, and the plugin is asked again behind it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import type { InstalledPlugin } from '@/lib/plugin-types';

const plugin: InstalledPlugin = {
  id: 'parcels', name: 'Parcels', version: '1.0.0', author: '', description: '', type: 'ui-extension',
  permissions: ['ui:email-banner', 'email:read'], grantedPermissions: ['ui:email-banner', 'email:read'], entrypoint: 'index.js',
  enabled: true, status: 'running', settings: {},
};
const answers = vi.hoisted(() => ({ next: null as null | (() => Promise<boolean>) }));
vi.mock('@/lib/plugin-sandbox/registry', () => ({
  get: (id: string) => (id === 'parcels' ? {
    plugin, code: '', bundleHash: 'hash-1', tier: 'untrusted',
    background: { evaluateShouldShow: () => answers.next!() },
    slotOffers: [{ name: 'email-banner', hasShouldShow: true, order: 100 }],
  } : undefined),
  all: () => [],
  subscribe: () => () => {},
}));
vi.mock('@/lib/plugin-sandbox/host-bridge', () => ({
  createSlotInstance: (opts: { hostContainer: HTMLElement }) => {
    const iframe = document.createElement('iframe');
    opts.hostContainer.appendChild(iframe);
    return { iframe, initPromise: Promise.resolve({}), destroy: () => iframe.remove(), park: vi.fn(), reuse: vi.fn(() => Promise.resolve()), updateProps: vi.fn(), setTheme: vi.fn() };
  },
}));
vi.mock('@/lib/plugin-sandbox/host-theme', () => ({ snapshotHostTheme: () => ({}) }));

import { PluginIframeSlot } from '../plugin-iframe-slot';
import { forgetAnswersForMessages, rememberShouldShow, SHOULD_SHOW_HISTORY } from '@/lib/plugin-sandbox/should-show-memory';

const shown = (container: HTMLElement) => {
  const wrapper = container.querySelector<HTMLElement>('[data-plugin-iframe-slot="parcels:email-banner"]');
  return !!wrapper && wrapper.style.visibility !== 'hidden';
};

beforeEach(() => {
  localStorage.clear();
  forgetAnswersForMessages();
});

describe('a banner opened again for the same message', () => {
  it('shows from the first render with the answer the plugin gave for it', async () => {
    answers.next = async () => true;
    const first = render(<PluginIframeSlot pluginId="parcels" slot="email-banner" extraProps={{ email: { id: 'm1' } }} />);
    expect(shown(first.container)).toBe(false);
    await waitFor(() => expect(shown(first.container)).toBe(true));
    first.unmount();

    // The plugin hasn't answered yet this time.
    answers.next = () => new Promise(() => {});
    const again = render(<PluginIframeSlot pluginId="parcels" slot="email-banner" extraProps={{ email: { id: 'm1' } }} />);
    expect(shown(again.container)).toBe(true);
    again.unmount();

    // Another message: asked first, as before.
    const other = render(<PluginIframeSlot pluginId="parcels" slot="email-banner" extraProps={{ email: { id: 'm2' } }} />);
    expect(shown(other.container)).toBe(false);
    other.unmount();
  });

  it('stays away from the first render for a message the plugin said no to', async () => {
    answers.next = async () => false;
    const first = render(<PluginIframeSlot pluginId="parcels" slot="email-banner" extraProps={{ email: { id: 'm3' } }} />);
    await new Promise((r) => setTimeout(r, 20));
    first.unmount();
    // It said yes for every message since: the banner of a new one would be there from the first render.
    for (let i = 0; i < SHOULD_SHOW_HISTORY; i++) rememberShouldShow('parcels', 'hash-1', 'email-banner', 'desktop', true);
    answers.next = () => new Promise(() => {});
    const again = render(<PluginIframeSlot pluginId="parcels" slot="email-banner" extraProps={{ email: { id: 'm3' } }} />);
    expect(again.container.querySelector('[data-plugin-iframe-slot]')).toBeNull();
  });
});
