// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GET, POST } from '../sessions/route';
import { adminConfigDocs } from '@/lib/admin/admin-store';
import { ACCESS_FILE, readAccess } from '@/lib/admin/delegation';
import { readAuditLog } from '@/lib/admin/audit';
import { recordSession } from '@/lib/admin/session-inventory';
import { isAdminSessionRevoked, resetAdminCacheForTests } from '@/lib/admin/password';
import { separateFakeStore } from '@/lib/admin/__tests__/shared-store-fake';
import { setStoreForTests } from '@/lib/shared-store';

const auth = vi.hoisted(() => vi.fn());
vi.mock('@/lib/admin/session', () => ({
  requireAdminAuth: auth, getClientIP: () => '192.0.2.1', currentAdminActor: () => ({ via: 'password' }),
}));
vi.mock('@/lib/admin/config-manager', () => ({ configManager: { ensureLoaded: async () => {}, get: () => true } }));

const url = 'http://localhost/api/admin/sessions';
const current = { role: 'admin' as const, sid: 'internal-id-1', gen: 0, iat: 1, exp: 4102444800 };
const other = { ...current, sid: 'internal-id-2' };
const post = (ids: string[]) => POST(new Request(url, { method: 'POST', body: JSON.stringify({ ids }) }));
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'admin-sessions-'));
  vi.stubEnv('ADMIN_SESSION_INVENTORY', 'true');
  vi.stubEnv('ADMIN_STATE_DIR', dir);
  auth.mockResolvedValue({ payload: current });
});
afterEach(async () => {
  resetAdminCacheForTests();
  setStoreForTests(null);
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

it('authorizes both operations before processing input', async () => {
  auth.mockResolvedValue({ error: new Response(null, { status: 403 }) });
  expect((await GET(new Request(url))).status).toBe(403);
  expect((await post([])).status).toBe(403);
});

it('keeps inventory disabled by default', async () => {
  vi.stubEnv('ADMIN_SESSION_INVENTORY', undefined);
  expect(await (await GET(new Request(url))).json()).toEqual({ enabled: false });
  expect((await post([])).status).toBe(404);
});

it('reports a shared-store outage instead of returning an empty list', async () => {
  const store = separateFakeStore(dir);
  setStoreForTests(store);
  store.down = true;
  expect((await GET(new Request(url))).status).toBe(503);
  expect((await post(['a'.repeat(64)])).status).toBe(503);
});

it.each(['local', 'shared'])('protects full administrators from delegated revocation in %s mode', async mode => {
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
  vi.stubEnv('ADMIN_DELEGATION', 'true');
  if (mode === 'shared') setStoreForTests(separateFakeStore(dir));
  await adminConfigDocs().put(ACCESS_FILE, JSON.stringify({ roles: [], assignments: [] }));
  const { version } = await readAccess();
  const delegation = { version: version!, expires: current.exp, permissions: ['sessions.view' as const, 'sessions.delete' as const], via: 'group' as const };
  const helper = { ...current, via: 'group' as const, slot: 1, delegation };
  const peer = { ...helper, sid: 'peer', name: 'Dee' };
  const owner = { ...other, via: 'superuser' as const, slot: 2, name: 'Jo' };
  auth.mockResolvedValue({ payload: helper });
  for (const payload of [helper, peer, owner, { ...other, sid: 'password-session' }]) await recordSession(payload, '');
  const data = await (await GET(new Request(url))).json();
  expect(data.sessions.filter((r: { protected?: boolean }) => r.protected)).toHaveLength(2);
  const target = data.sessions.find((r: { name?: string }) => r.name === 'Dee');
  expect(target.delegated).toBe(true);
  expect(await (await post(data.sessions.map((r: { id: string }) => r.id))).json()).toEqual({ revoked: [target.id] });
  expect(await isAdminSessionRevoked(owner.sid)).toBe(false);
  expect(await isAdminSessionRevoked('password-session')).toBe(false);
  expect(await isAdminSessionRevoked(peer.sid)).toBe(true);
  const { entries } = await readAuditLog();
  expect(entries[0].detail.targets).toMatchObject([{ name: 'Dee', via: 'group', delegated: true }]);
});

it('revokes only other sessions, recording public references in a single audit entry', async () => {
  await recordSession(current, 'Firefox Windows');
  await recordSession(other, 'Chrome Android private-info');
  const response = await GET(new Request(url));
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  const data = await response.json();
  expect(JSON.stringify(data)).not.toMatch(/internal-id|private-info/);
  const target = data.sessions.find((row: { current: boolean }) => !row.current);
  expect(target.client).toBe('Chrome / Android');
  expect((await post([target.id, target.id])).status).toBe(400);
  expect((await post([other.sid])).status).toBe(400);
  const ids = data.sessions.map((row: { id: string }) => row.id);
  expect(await (await post(ids)).json()).toEqual({ revoked: [target.id] });
  expect(await (await post(ids)).json()).toEqual({ revoked: [] });
  expect(await isAdminSessionRevoked(other.sid)).toBe(true);
  expect(await isAdminSessionRevoked(current.sid)).toBe(false);
  const { entries } = await readAuditLog();
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ action: 'admin.sessions_revoked', outcome: 'success', detail: { references: [target.id] } });
  expect(JSON.stringify(entries)).not.toContain('internal-id');
});
