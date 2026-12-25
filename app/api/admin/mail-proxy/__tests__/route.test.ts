/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

// The console's half of the mail proxy: nothing reaches the proxy without an
// admin session.

const auth = vi.hoisted(() => ({ ok: false }));
vi.mock('@/lib/admin/session', () => ({
  getClientIP: () => '192.0.2.1',
  requireAdminAuth: async () => (auth.ok ? { payload: {} } : { error: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }),
}));
vi.mock('@/lib/admin/audit', () => ({ auditLog: vi.fn() }));
const saved = vi.hoisted(() => vi.fn(async () => {}));
const call = vi.hoisted(() => vi.fn(async () => ({ status: 200, body: { servers: [] } })));
vi.mock('@/lib/mail-proxy/client', async (original) => ({ ...(await original<object>()), callMailProxy: call }));

vi.mock('@/lib/admin/config-manager', () => ({ configManager: { ensureLoaded: async () => {}, get: (_key: string, fallback: unknown) => fallback, setAdminConfig: saved } }));

import { GET, POST, PUT } from '../route';

const get = () => GET(new NextRequest('http://localhost/api/admin/mail-proxy'));
const post = () => POST(new NextRequest('http://localhost/api/admin/mail-proxy', { method: 'POST', body: JSON.stringify({ action: 'check' }) }));

const put = () => PUT(new NextRequest('http://localhost/api/admin/mail-proxy', { method: 'PUT', body: JSON.stringify({ publicUrl: 'https://mail.example.com' }) }));

beforeEach(() => call.mockClear());

describe('/api/admin/mail-proxy', () => {
  it('needs an admin session', async () => {
    auth.ok = false;
    expect([(await get()).status, (await post()).status, (await put()).status]).toEqual([401, 401, 401]);
    expect(call).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
    auth.ok = true;
    expect([(await get()).status, (await post()).status]).toEqual([200, 200]);
    expect(call).toHaveBeenCalled();
  });
});
