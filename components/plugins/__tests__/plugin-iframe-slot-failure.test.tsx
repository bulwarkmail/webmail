/**
 * Nothing fails silently: a slot whose component throws, whose frame doesn't
 * start in time or fails to start, or whose plugin doesn't answer shouldShow,
 * gets one quiet line in its place with a Retry. A slot in a toolbar row gets
 * only a dimmed icon with a title. One broken slot leaves the others alone.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import type { InstalledPlugin } from '@/lib/plugin-types';

let hasShouldShow = false;
let brokenInPage = '';
let failed: string | undefined;
const evaluateShouldShow = vi.fn(async () => true);
const plugin = (id: string): InstalledPlugin => ({
  id, name: id === 'p1' ? 'Parcels' : 'Other', version: '1.0.0', author: '', description: '', type: 'ui-extension',
  permissions: ['ui:email-banner', 'ui:toolbar'], grantedPermissions: ['ui:email-banner', 'ui:toolbar'], entrypoint: 'index.js',
  enabled: true, status: 'running', settings: {},
});

vi.mock('@/lib/plugin-sandbox/registry', () => ({
  get: (id: string) => {
    if (id === brokenInPage) throw new Error('host part broke');
    return {
      plugin: plugin(id),
      code: '',
      bundleHash: 'h',
      failed,
      tier: 'untrusted',
      background: { evaluateShouldShow },
      slotOffers: [{ name: 'email-banner', hasShouldShow, order: 100 }, { name: 'toolbar-actions', hasShouldShow: false, order: 100 }],
    };
  },
}));

type SlotOptions = { onResize: (h: number, w?: number) => void; onSlotError?: (e: string) => void };
let initFor: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];
const createSlotInstance = vi.fn((opts: SlotOptions) => {
  void opts;
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const initPromise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  initPromise.catch(() => {});
  initFor.push({ resolve, reject });
  return { destroy: vi.fn(), updateProps: vi.fn(), setTheme: vi.fn(), initPromise };
});
vi.mock('@/lib/plugin-sandbox/host-bridge', () => ({
  createSlotInstance: (opts: SlotOptions) => createSlotInstance(opts),
}));
// The strings as the user reads them.
vi.mock('next-intl', async () => {
  const en = (await import('@/locales/en/common.json')).default as unknown as { plugin_frames: Record<string, string> };
  return {
    useLocale: () => 'en',
    useTranslations: () => (key: string, values: Record<string, string> = {}) =>
      (en.plugin_frames[key] ?? key).replace(/\{(\w+)\}/g, (_m: string, k: string) => values[k] ?? ''),
  };
});
vi.mock('@/lib/plugin-sandbox/host-theme', () => ({ snapshotHostTheme: () => ({}) }));

import { FRAME_READY_LIMIT_MS, PluginIframeSlot, SHOULD_SHOW_LIMIT_MS } from '../plugin-iframe-slot';

const lastOpts = () => createSlotInstance.mock.calls.at(-1)![0];

beforeEach(() => {
  vi.clearAllMocks();
  initFor = [];
  hasShouldShow = false;
  brokenInPage = '';
  failed = undefined;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.useRealTimers());

describe('a slot that could not be shown', () => {
  it('draws the line when the component of the plugin throws, and starts the frame again on Retry', async () => {
    const { container } = render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalledTimes(1));
    act(() => lastOpts().onSlotError?.('boom'));

    expect(screen.getByRole('status')).toHaveTextContent('Parcels could not be shown');
    // The frame keeps no room beside the line.
    expect((container.querySelector('[data-plugin-iframe-slot]') as HTMLElement).style.height).toBe('0px');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('draws the line when the frame fails to start (its bundle does not load)', async () => {
    render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
    await act(async () => initFor[0].reject(new Error('init failed')));
    expect(screen.getByRole('status')).toHaveTextContent('Parcels could not be shown');
  });

  it('draws the line when the frame has not started within its limit, and shows a frame that starts late', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
    act(() => { vi.advanceTimersByTime(FRAME_READY_LIMIT_MS); });
    expect(screen.getByRole('status')).toHaveTextContent('Parcels could not be shown');

    await act(async () => initFor[0].resolve());
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('draws the line when the plugin does not say whether the slot shows, and takes a late answer', async () => {
    hasShouldShow = true;
    let answer!: (show: boolean) => void;
    evaluateShouldShow.mockImplementationOnce(() => new Promise<boolean>((resolve) => { answer = resolve; }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    act(() => { vi.advanceTimersByTime(SHOULD_SHOW_LIMIT_MS); });
    expect(screen.getByRole('status')).toHaveTextContent('Parcels could not be shown');

    await act(async () => answer(true));
    expect(screen.queryByRole('status')).toBeNull();
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
  });

  it('draws the line right away for a plugin that failed to start, without asking it or starting a frame', async () => {
    failed = 'init timed out';
    render(<PluginIframeSlot pluginId="p1" slot="email-banner" failedStart />);
    expect(await screen.findByRole('status')).toHaveTextContent('Parcels could not be shown');
    expect(evaluateShouldShow).not.toHaveBeenCalled();
    expect(createSlotInstance).not.toHaveBeenCalled();
  });

  it('draws the line when the plugin fails to start after the slot was drawn, in a host that passes no flag (the sidebar sections)', async () => {
    hasShouldShow = true;
    evaluateShouldShow.mockImplementationOnce(() => new Promise<boolean>(() => {}));
    const { rerender } = render(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    expect(screen.queryByRole('status')).toBeNull();
    // The loader gives up; the host re-renders on the registry change.
    failed = 'init timed out';
    rerender(<PluginIframeSlot pluginId="p1" slot="email-banner" />);
    expect(await screen.findByRole('status')).toHaveTextContent('Parcels could not be shown');
  });

  it('shows only a dimmed icon with a title in a toolbar row', async () => {
    render(<PluginIframeSlot pluginId="p1" slot="toolbar-actions" />);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
    act(() => lastOpts().onSlotError?.('boom'));
    const icon = screen.getByRole('img', { name: 'Parcels could not be shown' });
    expect(icon).toHaveAttribute('title', 'Parcels could not be shown');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps the slots of other plugins when the part of one slot in the page breaks', async () => {
    brokenInPage = 'p1';
    render(
      <div>
        <PluginIframeSlot pluginId="p1" slot="email-banner" />
        <PluginIframeSlot pluginId="p2" slot="email-banner" />
      </div>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('p1 could not be shown');
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalledTimes(1));
  });
});
