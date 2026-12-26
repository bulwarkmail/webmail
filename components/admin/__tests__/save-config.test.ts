import { beforeEach, expect, it, vi } from 'vitest';

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('@/lib/browser-navigation', () => ({ apiFetch }));

import { revertConfig, saveConfig } from '../save-config';

beforeEach(() => apiFetch.mockReset());

it('stores values and takes them back', async () => {
  apiFetch.mockImplementation(async () => Response.json({}));
  expect(await saveConfig({ appName: 'Mail' })).toEqual({ ok: true });
  expect(await revertConfig('appName')).toEqual({ ok: true });
  expect(apiFetch.mock.calls.map(([, init]) => [init.method, init.body])).toEqual([['PATCH', '{"appName":"Mail"}'], ['DELETE', '{"key":"appName"}']]);
});

it('gives the reason of a refusal, and none for a proxy\'s error page or a failed request', async () => {
  apiFetch.mockResolvedValueOnce(Response.json({ error: 'Read-only' }, { status: 409 }));
  expect(await saveConfig({})).toEqual({ ok: false, error: 'Read-only' });
  apiFetch.mockResolvedValueOnce(new Response('<h1>Bad gateway</h1>', { status: 502 }));
  expect(await saveConfig({})).toEqual({ ok: false, error: undefined });
  apiFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  expect(await revertConfig('appName')).toEqual({ ok: false, error: undefined });
});
