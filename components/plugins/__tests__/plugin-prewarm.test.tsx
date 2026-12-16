/**
 * Frames started ahead of need (prewarm.ts): at idle, the reader's slot
 * frames start parked into the lot, and the first message takes them, so its
 * banners don't boot after the click. Slots that drew nothing the last time
 * or whose plugin didn't say yes lately aren't started.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { rememberSlotSize } from '@/lib/plugin-sandbox/slot-heights';
import { rememberShouldShow } from '@/lib/plugin-sandbox/should-show-memory';

const plugin = (id: string): InstalledPlugin => ({
  id, name: id, version: '1.0.0', author: '', description: '', type: 'ui-extension',
  permissions: ['ui:email-banner', 'email:read'], grantedPermissions: ['ui:email-banner', 'email:read'], entrypoint: 'index.js',
  enabled: true, status: 'running', settings: {},
});
const actives = new Map<string, { hasShouldShow: boolean }>();
const entry = (id: string) => ({
  plugin: plugin(id), code: '', bundleHash: 'hash-1', tier: 'untrusted',
  background: { evaluateShouldShow: async () => true },
  slotOffers: [{ name: 'email-banner', hasShouldShow: actives.get(id)!.hasShouldShow, order: 100 }],
});
vi.mock('@/lib/plugin-sandbox/registry', () => ({
  get: (id: string) => (actives.has(id) ? entry(id) : undefined),
  all: () => [...actives.keys()].map(entry),
  subscribe: () => () => {},
}));

interface Fake { iframe: HTMLIFrameElement; pluginId: string; closed: boolean; initPromise: Promise<unknown>; destroy: () => void; park: ReturnType<typeof vi.fn>; reuse: ReturnType<typeof vi.fn>; updateProps: ReturnType<typeof vi.fn>; setTheme: ReturnType<typeof vi.fn>; parkedAtStart: boolean }
const made: Fake[] = [];
const createSlotInstance = vi.fn((opts: { plugin: InstalledPlugin; hostContainer: HTMLElement; parked?: boolean }) => {
  const iframe = document.createElement('iframe');
  iframe.style.width = '100%';
  opts.hostContainer.appendChild(iframe);
  const f: Fake = {
    iframe, pluginId: opts.plugin.id, closed: false, initPromise: Promise.resolve({}),
    destroy: () => { f.closed = true; iframe.remove(); },
    park: vi.fn(), reuse: vi.fn(() => Promise.resolve()), updateProps: vi.fn(), setTheme: vi.fn(), parkedAtStart: !!opts.parked,
  };
  made.push(f);
  return f;
});
vi.mock('@/lib/plugin-sandbox/host-bridge', () => ({ createSlotInstance: (opts: never) => createSlotInstance(opts) }));
vi.mock('@/lib/plugin-sandbox/host-theme', () => ({ snapshotHostTheme: () => ({}) }));

import { PluginIframeSlot } from '../plugin-iframe-slot';
import { prewarmFrames, resetPrewarm } from '@/lib/plugin-sandbox/prewarm';
import { dropKeptFrames, keptFrameCount } from '@/lib/plugin-sandbox/frame-keeper';

type WithMove = { moveBefore?: (node: Node, child: Node | null) => void };
const proto = Element.prototype as unknown as WithMove;

beforeEach(() => {
  vi.clearAllMocks();
  made.length = 0;
  actives.clear();
  localStorage.clear();
  resetPrewarm();
  proto.moveBefore = function (this: Element, node: Node, child: Node | null) { this.insertBefore(node, child); };
});
afterEach(() => {
  dropKeptFrames();
  delete proto.moveBefore;
});

describe('frames started ahead of need', () => {
  it('start parked into the lot, and the first message takes them', async () => {
    actives.set('banner', { hasShouldShow: false });
    prewarmFrames();
    await waitFor(() => expect(keptFrameCount()).toBe(1));
    expect(made[0].parkedAtStart).toBe(true);
    expect(document.querySelector('[data-plugin-frame-lot]')?.contains(made[0].iframe)).toBe(true);

    const view = render(<PluginIframeSlot pluginId="banner" slot="email-banner" extraProps={{ email: { id: 'm1' } }} />);
    await waitFor(() => expect(made[0].reuse).toHaveBeenCalled());
    expect(createSlotInstance).toHaveBeenCalledTimes(1);
    expect(made[0].reuse).toHaveBeenCalledWith({ email: { id: 'm1' } }, expect.anything());
    expect(view.container.querySelector('[data-plugin-iframe-slot]')?.contains(made[0].iframe)).toBe(true);
    expect(made[0].iframe.style.width).toBe('100%');
  });

  it('leave out a slot that drew nothing the last time, or whose plugin said no lately', async () => {
    actives.set('empty', { hasShouldShow: false });
    actives.set('says-no', { hasShouldShow: true });
    actives.set('asks', { hasShouldShow: true });
    actives.set('drawn', { hasShouldShow: false });
    rememberSlotSize('empty', 'hash-1', 'email-banner', 'desktop', { height: 0 });
    rememberShouldShow('says-no', 'hash-1', 'email-banner', 'desktop', false);
    rememberShouldShow('says-no', 'hash-1', 'email-banner', 'desktop', false);
    prewarmFrames();
    await waitFor(() => expect(keptFrameCount()).toBe(2));
    await new Promise((r) => setTimeout(r, 50));
    expect(made.map((f) => f.pluginId).sort()).toEqual(['asks', 'drawn']);
  });

  it('happen once per page load', async () => {
    actives.set('banner', { hasShouldShow: false });
    prewarmFrames();
    await waitFor(() => expect(keptFrameCount()).toBe(1));
    prewarmFrames();
    await new Promise((r) => setTimeout(r, 50));
    expect(createSlotInstance).toHaveBeenCalledTimes(1);
  });
});
