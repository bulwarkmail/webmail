import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', () => ({ apiFetch }));

import { putPolicy } from '../put-policy';
import type { SettingsPolicy } from '@/lib/admin/types';

const policy = { features: {} } as unknown as SettingsPolicy;

beforeEach(() => apiFetch.mockReset());

describe('putPolicy', () => {
  it('sends the policy with the ETag it read and keeps the new one', async () => {
    const stored = { features: { x: true } };
    apiFetch.mockResolvedValue(new Response(JSON.stringify({ policy: stored }), { status: 200, headers: { ETag: '"2"' } }));
    const etag = { current: '"1"' };
    const result = await putPolicy(policy, etag);
    expect(apiFetch).toHaveBeenCalledWith('/api/admin/policy', expect.objectContaining({
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-Match': '"1"' },
      body: JSON.stringify(policy),
    }));
    expect(result).toEqual({ ok: true, stored });
    expect(etag.current).toBe('"2"');
  });

  it('sends no If-Match before the policy was read, and copes with a body that is not JSON', async () => {
    apiFetch.mockResolvedValue(new Response('ok', { status: 200 }));
    const result = await putPolicy(policy, { current: null });
    expect(apiFetch.mock.calls[0][1].headers).toEqual({ 'Content-Type': 'application/json' });
    expect(result).toEqual({ ok: true, stored: null });
  });

  it('gives the server error, or none when the error page is not JSON', async () => {
    apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Changed elsewhere' }), { status: 412 }));
    await expect(putPolicy(policy, { current: null })).resolves.toEqual({ ok: false, error: 'Changed elsewhere' });
    apiFetch.mockResolvedValueOnce(new Response('<html>', { status: 502 }));
    await expect(putPolicy(policy, { current: null })).resolves.toEqual({ ok: false, error: undefined });
  });
});
