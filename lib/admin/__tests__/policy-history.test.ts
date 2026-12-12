// @vitest-environment node
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { adminConfigDocs } from '../admin-store';
import { checkpointPolicy, policyHistory } from '../policy-history';
import { setStoreForTests } from '@/lib/shared-store';
import { separateFakeStore } from './shared-store-fake';
import { GET } from '@/app/api/admin/v1/policy/history/route';

const auth = vi.hoisted(() => vi.fn());
vi.mock('@/lib/admin/session', () => ({ requireAdminAuth: auth, getClientIP: () => '192.0.2.1' }));
vi.mock('@/lib/admin/audit', () => ({ auditLog: vi.fn() }));

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'policy-history-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
  vi.stubEnv('ADMIN_POLICY_HISTORY', 'true');
  auth.mockResolvedValue({ payload: {} });
});
afterEach(async () => {
  setStoreForTests(null);
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

it.each(['local', 'shared'])('captures only stored policies, preserving version checks in %s mode', async mode => {
  if (mode === 'shared') setStoreForTests(separateFakeStore(dir));
  expect(await checkpointPolicy()).toBe('default');
  const docs = adminConfigDocs();
  await docs.put('policy.json', JSON.stringify({ features: { calendarEnabled: false } }));
  expect(await checkpointPolicy('default')).toBeNull();
  const version = await checkpointPolicy();
  expect(await checkpointPolicy()).toBe(version);
  const rows = await policyHistory();
  expect(rows).toHaveLength(2);
  expect(rows[0].policy.features.calendarEnabled).toBe(false);
  expect(rows[1].policy.features.calendarEnabled).toBe(true);
  const url = 'https://mail.example.org/api/admin/v1/policy/history';
  expect(JSON.stringify(await (await GET(new Request(url))).json())).not.toContain('calendarEnabled');
  expect((await (await GET(new Request(url + '?version=' + encodeURIComponent(version!)))).json()).policy.features.calendarEnabled).toBe(false);
  auth.mockResolvedValue({ error: new Response(null, { status: 403 }) });
  expect((await GET(new Request(url))).status).toBe(403);
});

it('bounds history and retains the most recent policy', async () => {
  for (let n = 1; n <= 22; n++) {
    await adminConfigDocs().put('policy.json', JSON.stringify({ defaults: { fontSize: n } }));
    await checkpointPolicy();
  }
  const rows = await policyHistory();
  expect(rows).toHaveLength(20);
  expect(rows[0].policy.defaults?.fontSize).toBe(22);
  expect(rows[19].policy.defaults?.fontSize).toBe(3);
});
