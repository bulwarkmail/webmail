/**
 * Slot frames kept between uses (frame-keeper.ts): a frame whose place
 * leaves the page (the phone's conversation closes, a banner's shouldShow
 * says no for the next message) waits in a hidden lot and the next place of
 * the same plugin and slot takes it back with its own props, instead of
 * booting a new frame. Only where the browser moves a frame without
 * reloading it (Element.moveBefore).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import { useUIStore } from '@/stores/ui-store';
import type { InstalledPlugin } from '@/lib/plugin-types';

const plugin: InstalledPlugin = {
  id: 'p1', name: 'P', version: '1.0.0', author: '', description: '', type: 'ui-extension',
  permissions: ['ui:email-banner', 'ui:email-footer', 'email:read'], grantedPermissions: ['ui:email-banner', 'ui:email-footer', 'email:read'], entrypoint: 'index.js',
  enabled: true, status: 'running', settings: {},
};
let hasShouldShow = false;
let running = true;
const evaluateShouldShow = vi.fn(async () => true);
const registryListeners = new Set<() => void>();

vi.mock('@/lib/plugin-sandbox/registry', () => ({
  get: () => (running ? {
    plugin,
    code: '',
    bundleHash: 'hash-1',
    tier: 'untrusted',
    background: { evaluateShouldShow },
    slotOffers: [{ name: 'email-banner', hasShouldShow, order: 100 }, { name: 'email-footer', hasShouldShow: false, order: 100 }],
  } : undefined),
  subscribe: (l: () => void) => { registryListeners.add(l); return () => registryListeners.delete(l); },
}));

interface FakeFrame {
  iframe: HTMLIFrameElement;
  pluginId: string;
  closed: boolean;
  initPromise: Promise<unknown>;
  destroy: ReturnType<typeof vi.fn>;
  park: ReturnType<typeof vi.fn>;
  reuse: ReturnType<typeof vi.fn>;
  updateProps: ReturnType<typeof vi.fn>;
  setTheme: ReturnType<typeof vi.fn>;
  props: Record<string, unknown>;
}
const frames: FakeFrame[] = [];
type SlotOptions = { hostContainer: HTMLElement; extraProps: Record<string, unknown> };
const createSlotInstance = vi.fn((opts: SlotOptions) => {
  const iframe = document.createElement('iframe');
  opts.hostContainer.appendChild(iframe);
  const frame: FakeFrame = {
    iframe,
    pluginId: 'p1',
    closed: false,
    initPromise: Promise.resolve({}),
    destroy: vi.fn(() => { frame.closed = true; iframe.remove(); }),
    park: vi.fn(),
    reuse: vi.fn((props: Record<string, unknown>) => { frame.props = props; return Promise.resolve(); }),
    updateProps: vi.fn((props: Record<string, unknown>) => { frame.props = props; }),
    setTheme: vi.fn(),
    props: opts.extraProps,
  };
  frames.push(frame);
  return frame;
});
vi.mock('@/lib/plugin-sandbox/host-bridge', () => ({
  createSlotInstance: (opts: SlotOptions) => createSlotInstance(opts),
}));
vi.mock('@/lib/plugin-sandbox/host-theme', () => ({ snapshotHostTheme: () => ({}) }));

import { PluginIframeSlot } from '../plugin-iframe-slot';
import { dropKeptFrames, KEPT_FRAMES, keptFrameCount } from '@/lib/plugin-sandbox/frame-keeper';

type WithMove = { moveBefore?: (node: Node, child: Node | null) => void };
const proto = Element.prototype as unknown as WithMove;

beforeEach(() => {
  vi.clearAllMocks();
  frames.length = 0;
  hasShouldShow = false;
  running = true;
  localStorage.clear();
  // Chromium's state-preserving move; jsdom has none.
  proto.moveBefore = function (this: Element, node: Node, child: Node | null) { this.insertBefore(node, child); };
});

afterEach(() => {
  dropKeptFrames();
  delete proto.moveBefore;
  vi.useRealTimers();
});

/**
 * Starts the frames of every place on the page. They start a few at a time,
 * each batch after a paint and an idle moment: on fake time, so the batches
 * don't wait for jsdom's frame clock.
 */
async function startFrames(count: number) {
  for (let step = 0; step < 200 && frames.length < count; step++) {
    await act(async () => { await vi.advanceTimersByTimeAsync(20); });
  }
  expect(frames.length).toBe(count);
  await act(async () => {});
}
const queueOnFakeTime = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });

const lot = () => document.querySelector('[data-plugin-frame-lot]');

async function shownSlot(label: string) {
  const view = render(<PluginIframeSlot pluginId="p1" slot="email-banner" extraProps={{ email: { id: label } }} />);
  await waitFor(() => expect(frames.length).toBeGreaterThan(0));
  await act(async () => {});
  return view;
}

describe('a slot frame kept between messages', () => {
  it("isn't used for another account's page", async () => {
    const page = (account: string) => <PluginIframeSlot key={account} account={account} pluginId="p1" slot="email-banner" />;
    const view = render(page('a'));
    await waitFor(() => expect(frames.length).toBe(1));
    await act(async () => {});
    view.rerender(page('b'));
    await waitFor(() => expect(frames.length).toBe(2));
    expect(frames[0].reuse).not.toHaveBeenCalled();
  });

  it('goes into the lot when its place closes, and the next place takes it back with its own props', async () => {
    const first = await shownSlot('message 1');
    const frame = frames[0];
    first.unmount();
    expect(frame.park).toHaveBeenCalledTimes(1);
    expect(frame.destroy).not.toHaveBeenCalled();
    expect(lot()?.contains(frame.iframe)).toBe(true);
    expect(keptFrameCount()).toBe(1);

    const second = render(<PluginIframeSlot pluginId="p1" slot="email-banner" extraProps={{ email: { id: 'message 2' } }} />);
    // In its place at once, with the new props right after the body's paint
    // on a desktop (it stays hidden until it has drawn them).
    expect(second.container.querySelector('[data-plugin-iframe-slot]')?.contains(frame.iframe)).toBe(true);
    expect(frame.reuse).not.toHaveBeenCalled();
    await waitFor(() => expect(frame.reuse).toHaveBeenCalledTimes(1));
    // No new frame: the kept one, in the new place, with the new message.
    expect(createSlotInstance).toHaveBeenCalledTimes(1);
    expect(frame.props).toEqual({ email: { id: 'message 2' } });
    expect(second.container.querySelector('[data-plugin-iframe-slot]')?.contains(frame.iframe)).toBe(true);
    expect(keptFrameCount()).toBe(0);
    // And not sent the same props twice.
    expect(frame.updateProps).not.toHaveBeenCalled();
  });

  // On a phone a frame's render held the body by seconds: the props go once the page has painted.
  it('gets the new props after the paint on a phone', async () => {
    useUIStore.setState({ isMobile: true });
    try {
      const first = await shownSlot('message 1');
      const frame = frames[0];
      first.unmount();
      render(<PluginIframeSlot pluginId="p1" slot="email-banner" extraProps={{ email: { id: 'message 2' } }} />);
      expect(frame.reuse).not.toHaveBeenCalled();
      await waitFor(() => expect(frame.reuse).toHaveBeenCalledTimes(1));
    } finally {
      useUIStore.setState({ isMobile: false });
    }
  });

  it('keeps the frame of a banner whose shouldShow says no for the next message', async () => {
    hasShouldShow = true;
    const view = render(<PluginIframeSlot pluginId="p1" slot="email-banner" extraProps={{ email: { id: 'parcel' } }} />);
    await waitFor(() => expect(frames.length).toBe(1));
    await act(async () => {});
    const frame = frames[0];

    evaluateShouldShow.mockResolvedValueOnce(false);
    view.rerender(<PluginIframeSlot pluginId="p1" slot="email-banner" extraProps={{ email: { id: 'no parcel' } }} />);
    await waitFor(() => expect(frame.park).toHaveBeenCalled());
    expect(frame.destroy).not.toHaveBeenCalled();

    evaluateShouldShow.mockResolvedValueOnce(true);
    view.rerender(<PluginIframeSlot pluginId="p1" slot="email-banner" extraProps={{ email: { id: 'parcel again' } }} />);
    await waitFor(() => expect(frame.reuse).toHaveBeenCalled());
    expect(createSlotInstance).toHaveBeenCalledTimes(1);
    expect(frame.props).toEqual({ email: { id: 'parcel again' } });
  });

  it('destroys the frame where the browser cannot move it without reloading', async () => {
    delete proto.moveBefore;
    const first = await shownSlot('message 1');
    first.unmount();
    expect(frames[0].destroy).toHaveBeenCalled();
    render(<PluginIframeSlot pluginId="p1" slot="email-banner" extraProps={{ email: { id: 'message 2' } }} />);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalledTimes(2));
  });

  it('keeps nothing for a plugin that is turned off', async () => {
    const first = await shownSlot('message 1');
    first.unmount();
    expect(keptFrameCount()).toBe(1);
    running = false;
    for (const l of registryListeners) l();
    expect(keptFrameCount()).toBe(0);
    expect(frames[0].destroy).toHaveBeenCalled();
  });

  it(`keeps at most ${KEPT_FRAMES} frames, dropping the one parked first`, async () => {
    queueOnFakeTime();
    const views = [];
    for (let i = 0; i <= KEPT_FRAMES; i++) views.push(render(<PluginIframeSlot pluginId="p1" slot="email-banner" extraProps={{ email: { id: String(i) } }} />));
    await startFrames(KEPT_FRAMES + 1);
    for (const v of views) v.unmount();
    expect(keptFrameCount()).toBe(KEPT_FRAMES);
    expect(frames[0].destroy).toHaveBeenCalled();
    expect(frames[1].destroy).not.toHaveBeenCalled();
  });

  it('drops a spare copy of a kind before the only frame of another kind', async () => {
    // Two open messages of a thread park two frames of this slot; the frame
    // of the other slot was parked first but is the only one of its kind.
    queueOnFakeTime();
    const footer = render(<PluginIframeSlot pluginId="p1" slot="email-footer" extraProps={{}} />);
    await startFrames(1);
    footer.unmount();
    const views = [];
    for (let i = 0; i < KEPT_FRAMES; i++) views.push(render(<PluginIframeSlot pluginId="p1" slot="email-banner" extraProps={{}} />));
    await startFrames(KEPT_FRAMES + 1);
    for (const v of views) v.unmount();
    expect(keptFrameCount()).toBe(KEPT_FRAMES);
    expect(frames[0].destroy).not.toHaveBeenCalled();
    expect(frames[1].destroy).toHaveBeenCalled();
  });

  it("doesn't keep a dialog's frame", async () => {
    const view = render(<PluginIframeSlot pluginId="p1" slot="email-banner" extraProps={{}} takeFocus={() => true} />);
    await waitFor(() => expect(frames.length).toBe(1));
    await act(async () => {});
    view.unmount();
    expect(frames[0].park).not.toHaveBeenCalled();
    expect(frames[0].destroy).toHaveBeenCalled();
  });
});
