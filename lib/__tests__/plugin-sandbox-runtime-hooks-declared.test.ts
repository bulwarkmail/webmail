/**
 * A background frame tells the host its hooks as soon as it has run the
 * bundle, before activate() returns, so events while activate() waits (for
 * the network, say) reach the plugin; it answers hook calls meanwhile.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup, waitFor } from '@testing-library/react';
import { markTestHostMessage } from './helpers/host-message';

const HOST_ORIGIN = window.location.origin;
// activate() never returns; onNewEmailReceived answers.
const BUNDLE = `module.exports = {
  hooks: { onNewEmailReceived: function (mail) { return 'seen ' + mail.id; } },
  activate: function () { return new Promise(function () {}); },
};`;

function post(source: unknown, data: unknown): void {
  const ev = new MessageEvent('message', { data, origin: HOST_ORIGIN });
  Object.defineProperty(ev, 'source', { value: source });
  window.dispatchEvent(markTestHostMessage(ev));
}

let hostWindow: { postMessage: ReturnType<typeof vi.fn> };
const realParent = Object.getOwnPropertyDescriptor(window, 'parent');

beforeEach(() => {
  vi.resetModules();
  hostWindow = { postMessage: vi.fn() };
  Object.defineProperty(window, 'parent', { configurable: true, get: () => hostWindow as unknown as Window });
});
afterEach(() => {
  cleanup();
  if (realParent) Object.defineProperty(window, 'parent', realParent);
});

const sent = () => hostWindow.postMessage.mock.calls.map(([m]) => m as { type: string; hooks?: string[]; id?: string; result?: unknown });

describe('a background frame whose activate() is still running', () => {
  it('declares its hooks and answers them', async () => {
    const { SandboxRuntime } = await import('@/lib/plugin-sandbox/runtime');
    render(React.createElement(SandboxRuntime));
    post(hostWindow, {
      type: 'init',
      payload: {
        mode: 'background', pluginId: 'x', tier: 'privileged', locale: 'en',
        manifest: { id: 'x', version: '1.0.0', permissions: ['email:read'], settings: {} },
        code: BUNDLE,
      },
    });
    await waitFor(() => expect(sent()).toContainEqual({ type: 'hooks-declared', hooks: ['onNewEmailReceived'] }), { timeout: 10_000 });
    expect(sent().some((m) => m.type === 'init-done')).toBe(false);
    post(hostWindow, { type: 'hook-invoke', id: 'h1', hookName: 'onNewEmailReceived', args: [{ id: 'm1' }] });
    await waitFor(() => expect(sent()).toContainEqual({ type: 'hook-result', id: 'h1', ok: true, result: 'seen m1' }));
  }, 30_000);
});
