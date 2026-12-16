/**
 * A slot whose plugin's shouldShow said yes the last times starts its frame
 * while the plugin is asked again, hidden until the answer; and a slot that
 * drew nothing the last time starts after the others.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { rememberShouldShow } from '@/lib/plugin-sandbox/should-show-memory';
import { rememberSlotSize } from '@/lib/plugin-sandbox/slot-heights';

const plugin = (id: string): InstalledPlugin => ({
  id, name: id, version: '1.0.0', author: '', description: '', type: 'ui-extension',
  permissions: ['ui:email-banner', 'ui:sidebar-widget'], grantedPermissions: ['ui:email-banner', 'ui:sidebar-widget'], entrypoint: 'index.js',
  enabled: true, status: 'running', settings: {},
});
let hasShouldShow = true;
const evaluateShouldShow = vi.fn<(slot: string, ctx: unknown) => Promise<boolean>>(async () => true);

vi.mock('@/lib/plugin-sandbox/registry', () => ({
  get: (id: string) => ({
    plugin: plugin(id),
    code: '',
    bundleHash: 'hash-1',
    tier: 'untrusted',
    background: { evaluateShouldShow },
    slotOffers: [{ name: 'email-banner', hasShouldShow, order: 100 }, { name: 'sidebar-section', hasShouldShow: false, order: 100 }],
  }),
  subscribe: () => () => {},
}));

type SlotOptions = { plugin: InstalledPlugin; slot: string; onResize: (h: number) => void };
const started: string[] = [];
const createSlotInstance = vi.fn((opts: SlotOptions) => {
  started.push(opts.slot === 'email-banner' ? opts.plugin.id : `${opts.plugin.id}:${opts.slot}`);
  return { destroy: vi.fn(), updateProps: vi.fn(), setTheme: vi.fn(), initPromise: new Promise(() => {}), iframe: null };
});
vi.mock('@/lib/plugin-sandbox/host-bridge', () => ({
  createSlotInstance: (opts: SlotOptions) => createSlotInstance(opts),
}));
vi.mock('@/lib/plugin-sandbox/host-theme', () => ({ snapshotHostTheme: () => ({}) }));

import { PluginIframeSlot } from '../plugin-iframe-slot';

const wrapperOf = (container: HTMLElement) => container.querySelector('[data-plugin-iframe-slot]') as HTMLElement | null;

beforeEach(() => {
  vi.clearAllMocks();
  started.length = 0;
  localStorage.clear();
  hasShouldShow = true;
});

describe('a slot whose plugin said yes the last times', () => {
  it('starts its frame before the answer, hidden in its kept place, and shows it on yes', async () => {
    rememberShouldShow('p1', 'hash-1', 'email-banner', 'desktop', true);
    rememberShouldShow('p1', 'hash-1', 'email-banner', 'desktop', true);
    rememberSlotSize('p1', 'hash-1', 'email-banner', 'desktop', { height: 48 });
    let answer!: (show: boolean) => void;
    evaluateShouldShow.mockImplementationOnce(() => new Promise<boolean>((resolve) => { answer = resolve; }));

    const { container } = render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    // Its place from the first paint, nothing of it seen yet.
    expect(wrapperOf(container)?.style.height).toBe('48px');
    expect(wrapperOf(container)?.style.visibility).toBe('hidden');
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());

    await act(async () => answer(true));
    expect(wrapperOf(container)?.style.visibility).toBe('');
    expect(createSlotInstance).toHaveBeenCalledTimes(1);
  });

  it('takes the place away again when the plugin says no this time', async () => {
    rememberShouldShow('p1', 'hash-1', 'email-banner', 'desktop', true);
    rememberShouldShow('p1', 'hash-1', 'email-banner', 'desktop', true);
    let answer!: (show: boolean) => void;
    evaluateShouldShow.mockImplementationOnce(() => new Promise<boolean>((resolve) => { answer = resolve; }));
    const { container } = render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    expect(wrapperOf(container)).not.toBeNull();
    await act(async () => answer(false));
    expect(wrapperOf(container)).toBeNull();
  });

  it('waits for the answer after one yes, or a no among the last ones', async () => {
    rememberShouldShow('p1', 'hash-1', 'email-banner', 'desktop', false);
    rememberShouldShow('p1', 'hash-1', 'email-banner', 'desktop', true);
    let answer!: (show: boolean) => void;
    evaluateShouldShow.mockImplementationOnce(() => new Promise<boolean>((resolve) => { answer = resolve; }));
    const { container } = render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    expect(wrapperOf(container)).toBeNull();
    await new Promise((r) => setTimeout(r, 100));
    expect(createSlotInstance).not.toHaveBeenCalled();
    await act(async () => answer(true));
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
  });

  it('remembers the answers it gets', async () => {
    const first = render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalledTimes(1));
    first.unmount();
    const second = render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalledTimes(2));
    second.unmount();
    // Two yes: the third starts at once.
    evaluateShouldShow.mockImplementationOnce(() => new Promise<boolean>(() => {}));
    render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalledTimes(3));
  });
});

describe('a slot that drew nothing the last time', () => {
  it('starts after the slots that drew something', async () => {
    hasShouldShow = false;
    rememberSlotSize('empty', 'hash-1', 'email-banner', 'desktop', { height: 0 });
    rememberSlotSize('drawn', 'hash-1', 'email-banner', 'desktop', { height: 40 });
    // The empty one comes first on the page.
    render(<>
      <PluginIframeSlot pluginId="empty" slot="email-banner" />
      <PluginIframeSlot pluginId="drawn" slot="email-banner" />
    </>);
    await waitFor(() => expect(started).toHaveLength(2), { timeout: 5000 });
    expect(started).toEqual(['drawn', 'empty']);
  });
});

describe('when a new frame starts', () => {
  it('starts a part on every page (a sidebar section) at once, and a message banner after the paint', async () => {
    hasShouldShow = false;
    render(<>
      <PluginIframeSlot pluginId="banner" slot="email-banner" />
      <PluginIframeSlot pluginId="rows" slot="sidebar-section" />
    </>);
    await act(async () => {});
    expect(started).toEqual(['rows:sidebar-section']);
    await waitFor(() => expect(started).toEqual(['rows:sidebar-section', 'banner']));
  });
});
