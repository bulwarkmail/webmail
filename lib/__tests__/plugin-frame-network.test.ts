/**
 * An untrusted plugin's frame reaches nothing by itself: before the bundle
 * runs, the runtime adds a policy that lets no script load but its own files
 * and takes WebRTC, which no such policy covers, out of the window.
 * What browsers make of it was checked in Chromium, Firefox and WebKit.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup, waitFor } from '@testing-library/react';
import { markTestHostMessage } from './helpers/host-message';
import { pluginFramePolicy } from '@/lib/plugin-sandbox/frame-network';

const HOST_ORIGIN = window.location.origin;
let hostWindow: { postMessage: ReturnType<typeof vi.fn> };
const realParent = Object.getOwnPropertyDescriptor(window, 'parent');
const g = globalThis as { __seen?: { rtc: string; policy: string | null } };

// What the bundle finds when its first line runs.
const LOOK = `globalThis.__seen = { rtc: typeof RTCPeerConnection, policy: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content ?? null };
  module.exports = { slots: { 'email-banner': { component: () => null } } };`;

async function start(payload: Record<string, unknown>): Promise<void> {
  const { SandboxRuntime } = await import('@/lib/plugin-sandbox/runtime');
  render(React.createElement(SandboxRuntime));
  const ev = new MessageEvent('message', {
    data: { type: 'init', payload: { pluginId: 'x', locale: 'en', code: LOOK, manifest: { id: 'x', version: '1.0.0', permissions: [], settings: {}, frameOrigins: ['https://meet.example.com'] }, ...payload } },
    origin: HOST_ORIGIN,
  });
  Object.defineProperty(ev, 'source', { value: hostWindow });
  window.dispatchEvent(markTestHostMessage(ev));
  await waitFor(() => expect(hostWindow.postMessage.mock.calls.map(([m]) => (m as { type: string }).type)).toContain('init-done'));
}

const directives = (policy: string | null) => Object.fromEntries((policy ?? '').split('; ').map((d) => d.split(' ')).map(([name, ...rest]) => [name, rest]));

beforeEach(() => {
  vi.resetModules();
  hostWindow = { postMessage: vi.fn() };
  Object.defineProperty(window, 'parent', { configurable: true, get: () => hostWindow as unknown as Window });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.querySelectorAll('meta[http-equiv], script[type="module"]').forEach((el) => el.remove());
  delete g.__seen;
  if (realParent) Object.defineProperty(window, 'parent', realParent);
});

describe('the network of a plugin frame', () => {
  // First: the names stay taken out of this window for good.
  it('is left as it is for a privileged plugin, which may make calls', async () => {
    (window as unknown as Record<string, unknown>).RTCPeerConnection = class {};
    await start({ mode: 'background', tier: 'privileged' });

    expect(g.__seen).toEqual({ rtc: 'function', policy: null });
  });

  it.each([
    ['background', {}],
    ['slot', { slot: 'email-banner', extraProps: {}, theme: { dark: false, fontFamily: 'sans-serif', vars: {} } }],
  ])('is closed before the bundle of an untrusted plugin runs (%s frame)', async (mode, more) => {
    if (!('RTCPeerConnection' in window)) (window as unknown as Record<string, unknown>).RTCPeerConnection = class {};
    await start({ mode, tier: 'untrusted', ...more });

    expect(g.__seen?.rtc).toBe('undefined');
    const policy = directives(g.__seen!.policy);
    expect(policy['default-src']).toEqual(["'none'"]);
    expect(policy['connect-src']).toBeUndefined();
    expect(policy['script-src'].join(' ')).not.toMatch(/nonce|https:( |$)|\*/);
  });

  it('lets scripts come from the folder of its own script only', async () => {
    const script = document.createElement('script');
    script.type = 'module';
    script.setAttribute('src', '/webmail/plugin-sandbox-assets/runtime-ABC.js');
    document.head.append(script);
    await start({ mode: 'background', tier: 'untrusted' });

    expect(directives(g.__seen!.policy)['script-src']).toEqual([`${HOST_ORIGIN}/webmail/plugin-sandbox-assets/`, "'unsafe-eval'"]);
  });

  it('keeps blob workers, blob frames and the pages the plugin itself declared', async () => {
    const policy = directives(pluginFramePolicy("'self'", ['https://meet.example.com', 'https://a.example; script-src *', 'javascript:1']));

    expect(policy['worker-src']).toEqual(['blob:']);
    expect(policy['frame-src']).toEqual(['blob:', 'https://meet.example.com']);
    expect(policy['img-src']).toEqual(["'self'", 'data:', 'blob:']);
    expect(directives(pluginFramePolicy("'self'", undefined))['frame-src']).toEqual(['blob:']);
  });
});
