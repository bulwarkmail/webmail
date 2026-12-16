/**
 * A slot frame the host keeps for later (frame-keeper.ts): parked, its
 * component unmounts and its props go; taken back, the component mounts
 * afresh with the new props (no state of the last place carries over), and
 * the frame says so with props-drawn after its size.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup, waitFor } from '@testing-library/react';
import { markTestHostMessage } from './helpers/host-message';

const HOST_ORIGIN = window.location.origin;
// The component keeps the first label it saw in its own state, as a plugin
// that loads data for the message it opened with would.
const BUNDLE = `module.exports = { slots: { 'email-banner': { component: function (props) {
  var first = React.useState(props.label)[0];
  return React.createElement('div', { 'data-testid': 'banner', style: { height: props.label === 'b' ? '64px' : '40px' } }, first + '|' + props.label);
} } } };`;

function post(source: unknown, data: unknown): void {
  const ev = new MessageEvent('message', { data, origin: HOST_ORIGIN });
  Object.defineProperty(ev, 'source', { value: source });
  window.dispatchEvent(markTestHostMessage(ev));
}

let hostWindow: { postMessage: ReturnType<typeof vi.fn> };
const realParent = Object.getOwnPropertyDescriptor(window, 'parent');
const realRect = HTMLElement.prototype.getBoundingClientRect;

beforeEach(() => {
  vi.resetModules();
  hostWindow = { postMessage: vi.fn() };
  Object.defineProperty(window, 'parent', { configurable: true, get: () => hostWindow as unknown as Window });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const inner = this.querySelector<HTMLElement>('[style*="height"]');
    const h = parseFloat(inner?.style.height ?? '0') || 0;
    return { x: 0, y: 0, top: 0, left: 0, right: 100, bottom: h, width: 100, height: h, toJSON() {} } as DOMRect;
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  HTMLElement.prototype.getBoundingClientRect = realRect;
  if (realParent) Object.defineProperty(window, 'parent', realParent);
});

const sent = () => hostWindow.postMessage.mock.calls.map(([m]) => m as { type: string; seq?: number; height?: number });
const banner = () => document.querySelector('[data-testid="banner"]');

async function bootedSlot() {
  const { SandboxRuntime } = await import('@/lib/plugin-sandbox/runtime');
  render(React.createElement(SandboxRuntime));
  post(hostWindow, {
    type: 'init',
    payload: {
      mode: 'slot', pluginId: 'x', tier: 'privileged', slot: 'email-banner', locale: 'en',
      manifest: { id: 'x', version: '1.0.0', permissions: [], settings: {} },
      code: BUNDLE, extraProps: { label: 'a' },
      theme: { dark: false, fontFamily: 'sans-serif', vars: {} },
    },
  });
  await waitFor(() => expect(banner()?.textContent).toBe('a|a'), { timeout: 10_000 });
}

describe('a kept slot frame', () => {
  it('unmounts the component and drops its props when parked', async () => {
    await bootedSlot();
    post(hostWindow, { type: 'slot-park' });
    // Never drawn with the props dropped.
    expect(banner()?.textContent).not.toBe('a|undefined');
    await waitFor(() => expect(banner()).toBeNull());
  }, 30_000);

  it('mounts the component afresh with the new props when taken back, then says it has drawn them', async () => {
    await bootedSlot();
    post(hostWindow, { type: 'slot-park' });
    await waitFor(() => expect(banner()).toBeNull());
    hostWindow.postMessage.mockClear();

    post(hostWindow, { type: 'props-update', props: { label: 'b' }, remount: 1 });
    // Fresh state: the first label it sees is the new message's, not the old one's.
    await waitFor(() => expect(banner()?.textContent).toBe('b|b'));
    await waitFor(() => expect(sent().some((m) => m.type === 'props-drawn')).toBe(true));
    const types = sent().map((m) => m.type);
    const drawn = types.indexOf('props-drawn');
    expect(sent()[drawn]).toEqual({ type: 'props-drawn', seq: 1 });
    // Its size goes out first, so the host shows the frame at its height.
    const resize = types.lastIndexOf('slot-resize', drawn);
    expect(resize).toBeGreaterThanOrEqual(0);
    expect(sent()[resize]).toEqual({ type: 'slot-resize', height: 64 });
  }, 30_000);

  it('keeps the component and its state on a plain props update', async () => {
    await bootedSlot();
    post(hostWindow, { type: 'props-update', props: { label: 'b' } });
    await waitFor(() => expect(banner()?.textContent).toBe('a|b'));
    expect(sent().some((m) => m.type === 'props-drawn')).toBe(false);
  }, 30_000);

  it('started ahead of need, says it has started without mounting the component, and mounts when taken', async () => {
    const { SandboxRuntime } = await import('@/lib/plugin-sandbox/runtime');
    render(React.createElement(SandboxRuntime));
    post(hostWindow, {
      type: 'init',
      payload: {
        mode: 'slot', pluginId: 'x', tier: 'privileged', slot: 'email-banner', locale: 'en', parked: true,
        manifest: { id: 'x', version: '1.0.0', permissions: [], settings: {} },
        code: BUNDLE, extraProps: {},
        theme: { dark: false, fontFamily: 'sans-serif', vars: {} },
      },
    });
    await waitFor(() => expect(sent().some((m) => m.type === 'init-done')).toBe(true), { timeout: 10_000 });
    expect(banner()).toBeNull();
    post(hostWindow, { type: 'props-update', props: { label: 'b' }, remount: 1 });
    await waitFor(() => expect(banner()?.textContent).toBe('b|b'));
    await waitFor(() => expect(sent()).toContainEqual({ type: 'props-drawn', seq: 1 }));
  }, 30_000);
});
