/**
 * "No downloads" in a plugin's slot frame: a plugin that shows mail
 * pictures in its frame let them be saved or dragged out, since the page's
 * blocker doesn't see events in a frame. The host now tells the frame's
 * runtime (app code, installed before the plugin's bundle runs) the policy
 * with init and on every change, and the runtime refuses the context menu
 * and dragging on pictures there.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { usePolicyStore } from '@/stores/policy-store';
import { markTestHostMessage } from './helpers/host-message';

function setNoDownloads(on: boolean) {
  const policy = { ...DEFAULT_POLICY, organisation: { ...DEFAULT_ORGANISATION_POLICY, devices: { ...DEFAULT_ORGANISATION_POLICY.devices, noDownloads: on } } };
  usePolicyStore.setState({ policy, rawPolicy: policy, subject: null, loaded: true });
}

const initialPolicy = usePolicyStore.getState();
afterEach(() => {
  usePolicyStore.setState(initialPolicy, true);
  document.body.innerHTML = '';
});

describe('host bridge', () => {
  it('puts the policy into a slot frame\'s init and pushes changes to running slot frames', async () => {
    setNoDownloads(true);
    const { createSlotInstance } = await import('@/lib/plugin-sandbox/host-bridge');
    const plugin = { id: 'p', name: 'P', version: '1.0.0', permissions: [], settings: {}, settingsSchema: {} } as never;
    const instance = createSlotInstance({ plugin, tier: 'untrusted', slot: 'email-banner' as never, code: '', locale: 'en', extraProps: {}, hostContainer: document.body, onResize: () => {} });
    const pending = (instance as unknown as { pendingInit: { noDownloads?: boolean } | null }).pendingInit;
    expect(pending?.noDownloads).toBe(true);
    setNoDownloads(false);
    expect(pending?.noDownloads).toBe(false);

    const sent: unknown[] = [];
    (instance as unknown as { pendingInit: unknown }).pendingInit = null;
    (instance as unknown as { send: (m: unknown) => void }).send = (m) => sent.push(m);
    setNoDownloads(true);
    expect(sent).toContainEqual({ type: 'device-policy', noDownloads: true });
    instance.destroy();
  }, 30_000);
});

const HOST_ORIGIN = window.location.origin;

function post(source: unknown, data: unknown): void {
  const ev = new MessageEvent('message', { data, origin: HOST_ORIGIN });
  Object.defineProperty(ev, 'source', { value: source });
  window.dispatchEvent(markTestHostMessage(ev));
}

function refused(element: Element, type: 'contextmenu' | 'dragstart'): boolean {
  const event = new Event(type, { bubbles: true, cancelable: true, composed: true });
  element.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('the slot frame\'s runtime', () => {
  let hostWindow: { postMessage: ReturnType<typeof vi.fn> };
  const realParent = Object.getOwnPropertyDescriptor(window, 'parent');

  beforeEach(() => {
    vi.resetModules();
    hostWindow = { postMessage: vi.fn() };
    Object.defineProperty(window, 'parent', { configurable: true, get: () => hostWindow as unknown as Window });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    if (realParent) Object.defineProperty(window, 'parent', realParent);
  });

  it('refuses saving pictures while the host says "No downloads", also ahead of a plugin\'s own listener', async () => {
    const { SandboxRuntime } = await import('@/lib/plugin-sandbox/runtime');
    render(React.createElement(SandboxRuntime));
    post(hostWindow, {
      type: 'init',
      payload: {
        mode: 'slot', pluginId: 'x', tier: 'untrusted', slot: 'email-banner', locale: 'en', extraProps: {}, noDownloads: true,
        manifest: { id: 'x', version: '1.0.0', permissions: [], settings: {} }, code: 'module.exports = {};',
        theme: { dark: false, tokens: {}, fontFamily: '' },
      },
    });
    const picture = document.createElement('img');
    document.body.append(picture);
    // A plugin listener that tries to stop the event before the page sees it.
    window.addEventListener('contextmenu', (event) => event.stopImmediatePropagation(), true);
    expect(refused(picture, 'contextmenu')).toBe(true);
    expect(refused(picture, 'dragstart')).toBe(true);
    expect(Array.from(document.head.querySelectorAll('style'), (s) => s.textContent).join('')).toContain('-webkit-user-drag:none!important');

    // The plugin's own code fires a 'device-policy' message at its window,
    // naming the host as source and origin: not a real postMessage, ignored.
    const forged = new MessageEvent('message', { data: { type: 'device-policy', noDownloads: false }, origin: HOST_ORIGIN });
    Object.defineProperty(forged, 'source', { value: hostWindow });
    window.dispatchEvent(forged);
    expect(refused(picture, 'dragstart')).toBe(true);

    post(hostWindow, { type: 'device-policy', noDownloads: false });
    expect(refused(picture, 'dragstart')).toBe(false);
  }, 30_000);
});
