/**
 * ui.prompt({ validate }): the runtime keeps the plugin's validator in the
 * frame as a handler of its own, hands the host only its name, answers the
 * host's call with the validator's verdict, and drops it once the prompt is
 * answered.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { waitFor } from '@testing-library/react';
import { framedByHost, hostWindow, mountRuntime, post } from './helpers/plugin-frame';

describe('ui.prompt validate in the runtime', () => {
  const g = globalThis as { __api?: { ui: { prompt: (o: unknown) => Promise<unknown> } } };

  framedByHost();
  afterEach(() => { delete g.__api; });

  it('runs the validator for the host and forgets it after the answer', async () => {
    await mountRuntime();
    post({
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

    post({ type: 'hook-invoke', id: 'h1', hookName: handler, args: [{ p: 'no' }] });
    await waitFor(() => expect(sent().find((m) => m.id === 'h1')).toEqual({ type: 'hook-result', id: 'h1', ok: true, result: 'Wrong' }));

    post({ type: 'api-response', id: request.id, ok: true, result: { p: 'ok' } });
    await expect(answer).resolves.toEqual({ p: 'ok' });
    post({ type: 'hook-invoke', id: 'h2', hookName: handler, args: [{ p: 'no' }] });
    await waitFor(() => expect(sent().find((m) => m.id === 'h2')).toMatchObject({ ok: false }));
  }, 30_000);
});
