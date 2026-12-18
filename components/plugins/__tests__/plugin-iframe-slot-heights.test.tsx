/**
 * A slot frame gets its place from the first paint: the height it had the
 * last time (per bundle), else the height the plugin declares for its first
 * run. The reserved height gives way to the frame's own size as soon as the
 * frame has drawn, taller or shorter, at once. A slot whose shouldShow says no
 * reserves nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { rememberSlotSize, rememberedSlotSize } from '@/lib/plugin-sandbox/slot-heights';

let bundleHash = 'hash-1';
let placeholderHeight: number | undefined;
let hasShouldShow = false;
const evaluateShouldShow = vi.fn(async () => true);
const plugin: InstalledPlugin = {
  id: 'p1', name: 'P', version: '1.0.0', author: '', description: '', type: 'ui-extension',
  permissions: ['ui:email-banner'], grantedPermissions: ['ui:email-banner'], entrypoint: 'index.js',
  enabled: true, status: 'running', settings: {},
};

vi.mock('@/lib/plugin-sandbox/registry', () => ({
  get: () => ({
    plugin,
    code: '',
    bundleHash,
    tier: 'untrusted',
    background: { evaluateShouldShow },
    slotOffers: [{ name: 'email-banner', hasShouldShow, order: 100, ...(placeholderHeight ? { placeholderHeight } : {}) }],
  }),
}));

type SlotOptions = { onResize: (height: number, width?: number) => void };
const createSlotInstance = vi.fn((opts: SlotOptions) => { void opts; return { destroy: vi.fn(), updateProps: vi.fn(), setTheme: vi.fn(), initPromise: new Promise(() => {}) }; });
vi.mock('@/lib/plugin-sandbox/host-bridge', () => ({
  createSlotInstance: (opts: SlotOptions) => createSlotInstance(opts),
}));
vi.mock('@/lib/plugin-sandbox/host-theme', () => ({ snapshotHostTheme: () => ({}) }));

import { SETTLE_MS, PluginIframeSlot } from '../plugin-iframe-slot';

const reportSize = (height: number) => act(() => {
  (createSlotInstance.mock.calls.at(-1)![0]).onResize(height);
});
const wrapperOf = (container: HTMLElement) => container.querySelector('[data-plugin-iframe-slot]') as HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  bundleHash = 'hash-1';
  placeholderHeight = undefined;
  hasShouldShow = false;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the height a slot frame starts with', () => {
  it('keeps the height the frame had the last time from the first paint', async () => {
    rememberSlotSize('p1', 'hash-1', 'email-banner', 'desktop', { height: 64 });
    const { container } = render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    expect(wrapperOf(container).style.height).toBe('64px');
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
    // Still empty and out of the Tab order: the frame hasn't drawn yet.
    expect(wrapperOf(container)).toHaveAttribute('inert');
  });

  it('uses the height the plugin declares when the slot was never drawn here', async () => {
    placeholderHeight = 48;
    const { container } = render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    expect(wrapperOf(container).style.height).toBe('48px');
  });

  it('forgets heights measured with another bundle', () => {
    rememberSlotSize('p1', 'hash-1', 'email-banner', 'desktop', { height: 64 });
    bundleHash = 'hash-2';
    const { container } = render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    expect(wrapperOf(container).style.height).toBe('0px');
  });

  it('reserves nothing while shouldShow decides, and nothing when it says no', async () => {
    rememberSlotSize('p1', 'hash-1', 'email-banner', 'desktop', { height: 64 });
    hasShouldShow = true;
    let answer!: (show: boolean) => void;
    evaluateShouldShow.mockImplementationOnce(() => new Promise<boolean>((resolve) => { answer = resolve; }));
    const { container } = render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    expect(wrapperOf(container)).toBeNull();
    await act(async () => answer(false));
    expect(container.innerHTML).toBe('');
  });

  it('takes the size of the frame at once when it is taller than the reserved one', async () => {
    rememberSlotSize('p1', 'hash-1', 'email-banner', 'desktop', { height: 64 });
    const { container } = render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
    reportSize(120);
    expect(wrapperOf(container).style.height).toBe('120px');
    expect(wrapperOf(container)).not.toHaveAttribute('inert');
  });

  it('keeps the reserved height while a loading first drawing grows to it, without a jump', async () => {
    // Paperless's page: a loading line first, its list a moment later. With
    // the reserve given up at once it went 596 > 192 > 176 > 596.
    rememberSlotSize('p1', 'hash-1', 'email-banner', 'desktop', { height: 300 });
    const { container } = render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
    vi.useFakeTimers();
    const seen: string[] = [];
    for (const h of [192, 176, 300]) {
      reportSize(h);
      seen.push(wrapperOf(container).style.height);
    }
    expect(seen).toEqual(['300px', '300px', '300px']);
    // Drawn: a stop for Tab while it keeps the reserved height.
    expect(wrapperOf(container)).not.toHaveAttribute('inert');
  });

  it('takes a shorter size once the settle time is over', async () => {
    rememberSlotSize('p1', 'hash-1', 'email-banner', 'desktop', { height: 64 });
    const { container } = render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
    vi.useFakeTimers();
    reportSize(24);
    expect(wrapperOf(container).style.height).toBe('64px');
    act(() => { vi.advanceTimersByTime(SETTLE_MS); });
    expect(wrapperOf(container).style.height).toBe('24px');
  });

  it('keeps the reserved height for content that comes right after an empty first drawing', async () => {
    rememberSlotSize('p1', 'hash-1', 'email-banner', 'desktop', { height: 64 });
    const { container } = render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
    vi.useFakeTimers();
    reportSize(0);
    expect(wrapperOf(container).style.height).toBe('64px');
    reportSize(64);
    expect(wrapperOf(container).style.height).toBe('64px');
    expect(wrapperOf(container)).not.toHaveAttribute('inert');
  });

  it('gives the place up when no content follows an empty first drawing', async () => {
    rememberSlotSize('p1', 'hash-1', 'email-banner', 'desktop', { height: 64 });
    const { container } = render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
    vi.useFakeTimers();
    reportSize(0);
    act(() => { vi.advanceTimersByTime(SETTLE_MS); });
    expect(wrapperOf(container).style.height).toBe('0px');
  });

  it('remembers the size the frame settles at for the next time', async () => {
    const { unmount } = render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
    reportSize(10);
    reportSize(72);
    unmount();
    expect(rememberedSlotSize('p1', 'hash-1', 'email-banner', 'desktop')).toEqual({ height: 72 });
  });

  it('keeps sizes apart per page of the same slot', async () => {
    rememberSlotSize('p1', 'hash-1', 'email-banner', 'desktop:a', { height: 30 });
    rememberSlotSize('p1', 'hash-1', 'email-banner', 'desktop:b', { height: 90 });
    const { container } = render(<PluginIframeSlot pluginId="p1" slot="email-banner" heightKey="b" />);
    expect(wrapperOf(container).style.height).toBe('90px');
  });
});


describe('a slot frame hidden by the page around it', () => {
  it('keeps its last size while an ancestor is display: none, and takes new sizes once shown', async () => {
    // A toolbar that puts the frame into More hides its item with display: none.
    // The frame then lays out at no width and reports sizes that mean nothing;
    // taken over, the toolbar found room again and showed it, and hid it again.
    const { container } = render(<div data-item=""><PluginIframeSlot pluginId="p1" slot="email-banner" /></div>);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
    reportSize(32);
    expect(wrapperOf(container).style.height).toBe('32px');
    const item = container.querySelector('[data-item]') as HTMLElement;
    item.style.display = 'none';
    reportSize(9);
    expect(wrapperOf(container).style.height).toBe('32px');
    item.style.display = '';
    reportSize(40);
    expect(wrapperOf(container).style.height).toBe('40px');
  });
});
