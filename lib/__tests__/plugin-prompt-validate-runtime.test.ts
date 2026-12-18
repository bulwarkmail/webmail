/**
 * ui.prompt({ validate }): the runtime keeps the plugin's validator in the
 * frame as a handler of its own, hands the host only its name, answers the
 * host's call with the validator's verdict, and drops it once the prompt is
 * answered.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { markTestHostMessage } from './helpers/host-message';

const HOST_ORIGIN = window.location.origin;

function post(source: unknown, data: unknown): void {
  const ev = new MessageEvent('message', { data, origin: HOST_ORIGIN });
  Object.defineProperty(ev, 'source', { value: source });
  window.dispatchEvent(markTestHostMessage(ev));
}

describe('ui.prompt validate in the runtime', () => {
  let hostWindow: { postMessage: ReturnType<typeof vi.fn> };
  const realParent = Object.getOwnPropertyDescriptor(window, 'parent');
  const g = globalThis as { __api?: { ui: { prompt: (o: unknown) => Promise<unknown> } } };

  beforeEach(() => {
    vi.resetModules();
    hostWindow = { postMessage: vi.fn() };
    Object.defineProperty(window, 'parent', { configurable: true, get: () => hostWindow as unknown as Window });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    delete g.__api;
    if (realParent) Object.defineProperty(window, 'parent', realParent);
  });

  it('runs the validator for the host and forgets it after the answer', async () => {
    const { SandboxRuntime } = await import('@/lib/plugin-sandbox/runtime');
    render(React.createElement(SandboxRuntime));
    post(hostWindow, {
      type: 'init',
      payload: {
        mode: 'background', pluginId: 'smime', tier: 'privileged', locale: 'en',
        manifest: { id: 'smime', version: '1.0.0', permissions: [], settings: {} },
        code: 'module.exports = { activate: function (api) { globalThis.__api = api; } };',
      },
    });
    await waitFor(() => expect(g.__api).toBeDefined());
    const answer = g.__api!.ui.prompt({
      title: 'Unlock', fields: [{ name: 'p', label: 'P' }],
      validate: (values: Record<string, string>) => (values.p === 'ok' ? null : 'Wrong'),
    });
    const sent = () => hostWindow.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>);
    const request = sent().find((m) => m.method === 'ui.prompt')!;
    const handler = (request.args as Array<{ validate: string }>)[0].validate;
    expect(handler).toMatch(/^__prompt-validate:/);

    post(hostWindow, { type: 'hook-invoke', id: 'h1', hookName: handler, args: [{ p: 'no' }] });
    await waitFor(() => expect(sent().find((m) => m.id === 'h1')).toEqual({ type: 'hook-result', id: 'h1', ok: true, result: 'Wrong' }));

    post(hostWindow, { type: 'api-response', id: request.id, ok: true, result: { p: 'ok' } });
    await expect(answer).resolves.toEqual({ p: 'ok' });
    post(hostWindow, { type: 'hook-invoke', id: 'h2', hookName: handler, args: [{ p: 'no' }] });
    await waitFor(() => expect(sent().find((m) => m.id === 'h2')).toMatchObject({ ok: false }));
  }, 30_000);
});
