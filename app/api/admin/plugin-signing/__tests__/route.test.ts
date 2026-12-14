/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

// "Sign as installed": an admin action, with the admin gate (which also
// refuses cross-origin requests), a body naming exactly what was shown, and
// an entry in the audit log.

const mocks = vi.hoisted(() => ({
  admin: true,
  signAsInstalled: vi.fn(),
  auditLog: vi.fn(async () => {}),
}));
vi.mock('@/lib/admin/session', () => ({
  requireAdminAuth: vi.fn(async () => (mocks.admin ? { session: {} } : { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) })),
  getClientIP: () => '203.0.113.5',
}));
vi.mock('@/lib/admin/audit', () => ({ auditLog: mocks.auditLog }));
vi.mock('@/lib/admin/plugin-signature-backfill', () => ({
  pluginSigningStatus: vi.fn(async () => ({ state: 'none', refused: [] })),
  signAsInstalled: mocks.signAsInstalled,
  SignAsInstalledError: class extends Error {},
}));

import { POST } from '../route';

const post = (body: unknown) => POST(new NextRequest('http://localhost/api/admin/plugin-signing', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));

beforeEach(() => {
  mocks.admin = true;
  mocks.signAsInstalled.mockReset().mockResolvedValue([{ id: 'alpha', version: '1.0.0', bundleHash: 'h' }]);
  mocks.auditLog.mockClear();
});

describe('POST /api/admin/plugin-signing', () => {
  it('signs what the admin confirmed and logs it', async () => {
    const res = await post({ plugins: [{ id: 'alpha', statement: 'S' }] });
    expect(res.status).toBe(200);
    expect(mocks.signAsInstalled).toHaveBeenCalledWith([{ id: 'alpha', statement: 'S' }]);
    expect(mocks.auditLog).toHaveBeenCalledWith('plugin.sign-as-installed', { plugins: [{ id: 'alpha', version: '1.0.0', bundleHash: 'h' }] }, '203.0.113.5');
  });

  it('is for admins only', async () => {
    mocks.admin = false;
    expect((await post({ plugins: [{ id: 'alpha', statement: 'S' }] })).status).toBe(401);
    expect(mocks.signAsInstalled).not.toHaveBeenCalled();
  });

  it.each([[{}], [{ plugins: [] }], [{ plugins: [{ id: 'alpha' }] }], [{ plugins: [{ id: 'alpha', statement: 'S' }, 'beta'] }]])(
    'refuses a body that does not name each plugin with its statement (%j)', async (body) => {
      expect((await post(body)).status).toBe(400);
      expect(mocks.signAsInstalled).not.toHaveBeenCalled();
    },
  );

  it('answers a plugin that changed since with its own status and message, and logs nothing', async () => {
    mocks.signAsInstalled.mockRejectedValue(Object.assign(new Error('Plugin alpha changed since the list was shown'), { name: 'SignAsInstalledError', status: 409 }));
    const res = await post({ plugins: [{ id: 'alpha', statement: 'S' }] });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/changed since/);
    expect(mocks.auditLog).not.toHaveBeenCalled();
  });
});
