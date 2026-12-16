/**
 * A slot frame says init-done once its first render is on the page, with its
 * size just before, so the host shows the finished slot at its height. It
 * used to say it right after asking React to render, and the host showed an
 * empty frame at 0 px that grew a moment later.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup, waitFor } from '@testing-library/react';
import { markTestHostMessage } from './helpers/host-message';

const HOST_ORIGIN = window.location.origin;
const BUNDLE = `module.exports = { slots: { 'email-banner': { component: function (props) {
  return React.createElement('div', { 'data-testid': 'banner', style: { height: '40px' } }, props.label);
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
  // jsdom has no layout: an element is as tall as its inline style says.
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

describe('a slot frame\'s first paint', () => {
  it('says init-done once the slot is drawn, after its size', async () => {
    let drawnAtInitDone: boolean | null = null;
    hostWindow.postMessage.mockImplementation((msg: { type: string }) => {
      if (msg.type === 'init-done') drawnAtInitDone = !!document.querySelector('[data-testid="banner"]');
    });
    const { SandboxRuntime } = await import('@/lib/plugin-sandbox/runtime');
    render(React.createElement(SandboxRuntime));
    post(hostWindow, {
      type: 'init',
      payload: {
        mode: 'slot', pluginId: 'x', tier: 'privileged', slot: 'email-banner', locale: 'en',
        manifest: { id: 'x', version: '1.0.0', permissions: [], settings: {} },
        code: BUNDLE, extraProps: { label: 'hello' },
        theme: { dark: false, fontFamily: 'sans-serif', vars: {} },
      },
    });

    await waitFor(() => expect(drawnAtInitDone).not.toBeNull());
    expect(drawnAtInitDone).toBe(true);
    const types = hostWindow.postMessage.mock.calls.map(([m]) => (m as { type: string }).type);
    const resize = types.indexOf('slot-resize');
    expect(resize).toBeGreaterThanOrEqual(0);
    expect(resize).toBeLessThan(types.indexOf('init-done'));
    expect(hostWindow.postMessage.mock.calls[resize][0]).toEqual({ type: 'slot-resize', height: 40 });
  }, 30_000);

  it('gives the frame no scrollbar of its own while its content fits the slot', async () => {
    const { SandboxRuntime } = await import('@/lib/plugin-sandbox/runtime');
    render(React.createElement(SandboxRuntime));
    post(hostWindow, {
      type: 'init',
      payload: {
        mode: 'slot', pluginId: 'x', tier: 'privileged', slot: 'email-banner', locale: 'en',
        manifest: { id: 'x', version: '1.0.0', permissions: [], settings: {} },
        code: BUNDLE, extraProps: { label: 'hello' },
        theme: { dark: false, fontFamily: 'sans-serif', vars: {} },
      },
    });
    await waitFor(() => expect(hostWindow.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'init-done' }), HOST_ORIGIN));
    // 40 px in a slot of 400: a hit area poking out under the last row can't make it scroll.
    expect(document.documentElement.style.overflowY).toBe('hidden');
    document.documentElement.style.overflowY = '';
  }, 30_000);

  it('lets content past the limit of the slot scroll inside the frame', async () => {
    const { SandboxRuntime } = await import('@/lib/plugin-sandbox/runtime');
    render(React.createElement(SandboxRuntime));
    post(hostWindow, {
      type: 'init',
      payload: {
        mode: 'slot', pluginId: 'x', tier: 'privileged', slot: 'email-banner', locale: 'en',
        manifest: { id: 'x', version: '1.0.0', permissions: [], settings: {} },
        code: `module.exports = { slots: { 'email-banner': { component: function () { return React.createElement('div', { style: { height: '900px' } }); } } } };`,
        extraProps: {},
        theme: { dark: false, fontFamily: 'sans-serif', vars: {} },
      },
    });
    await waitFor(() => expect(hostWindow.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'init-done' }), HOST_ORIGIN));
    expect(document.documentElement.style.overflowY).toBe('auto');
    document.documentElement.style.overflowY = '';
  }, 30_000);

  it('tells the host when the slot component throws, and still starts', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { SandboxRuntime } = await import('@/lib/plugin-sandbox/runtime');
    render(React.createElement(SandboxRuntime));
    post(hostWindow, {
      type: 'init',
      payload: {
        mode: 'slot', pluginId: 'x', tier: 'privileged', slot: 'email-banner', locale: 'en',
        manifest: { id: 'x', version: '1.0.0', permissions: [], settings: {} },
        code: `module.exports = { slots: { 'email-banner': { component: function () { throw new Error('no data'); } } } };`,
        extraProps: {},
        theme: { dark: false, fontFamily: 'sans-serif', vars: {} },
      },
    });

    await waitFor(() => expect(hostWindow.postMessage).toHaveBeenCalledWith({ type: 'slot-error', error: 'no data' }, HOST_ORIGIN));
    await waitFor(() => expect(hostWindow.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'init-done' }), HOST_ORIGIN));
    vi.mocked(console.error).mockRestore();
  }, 30_000);
});
