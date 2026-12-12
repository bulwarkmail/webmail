// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GET, POST } from '../v1/cases/route';
import { readAuditLog } from '@/lib/admin/audit';
import { setStoreForTests } from '@/lib/shared-store';
import { separateFakeStore } from '@/lib/admin/__tests__/shared-store-fake';

const auth = vi.hoisted(() => vi.fn());
vi.mock('@/lib/admin/session', () => ({
  requireAdminAuth: auth, getClientIP: () => '192.0.2.1', currentAdminActor: () => ({ via: 'group', name: 'Jo' }),
}));
const url = 'https://work.test/api/admin/v1/cases';
const signIn = (account: string, issuer = 'https://work.test') =>
  auth.mockResolvedValue({ payload: { slot: 1, caseIdentity: { issuer, account } } });
const get = (id?: string) => GET(new Request(id ? url + '?id=' + id : url));
const post = (body: object, id?: string) => POST(new Request(id ? url + '?id=' + id : url, {
  method: 'POST', body: JSON.stringify(body),
}));
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'discovery-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
  vi.stubEnv('ADMIN_DISCOVERY_CASES', 'true');
  signIn('Jo');
});
afterEach(async () => {
  setStoreForTests(null);
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

it('requires a verified account and fails closed on unavailable storage', async () => {
  auth.mockResolvedValueOnce({ payload: { name: 'Jo' } });
  expect((await get()).status).toBe(403);
  const store = separateFakeStore(dir);
  setStoreForTests(store);
  store.down = true;
  expect((await get()).status).toBe(503);
  vi.stubEnv('ADMIN_DISCOVERY_CASES', undefined);
  expect(await (await get()).json()).toEqual({ enabled: false });
});

it('transfers control to an existing member and removes access for the previous owner', async () => {
  const { item, version } = await (await post({ action: 'create', title: 'Transfer' })).json();
  expect((await post({ action: 'transfer', version, value: 'Unknown' }, item.id)).status).toBe(400);
  const added = await (await post({ action: 'member', version, value: 'Sam' }, item.id)).json();
  expect((await post({ action: 'transfer', version: added.version, value: 'Sam' }, item.id)).status).toBe(200);
  expect((await get(item.id)).status).toBe(404);
  signIn('Sam');
  expect((await (await get(item.id)).json()).item).toMatchObject({ owner: 'Sam', members: [] });
});

it('does not save a case if the audit log cannot record the request', async () => {
  const store = separateFakeStore(dir);
  const log = store.log.bind(store);
  store.log = (name, options) => ({ ...log(name, options), append: async () => { throw new Error('offline'); } });
  setStoreForTests(store);
  expect((await post({ action: 'create', title: 'Private' })).status).toBeGreaterThanOrEqual(500);
  store.log = log;
  expect((await (await get()).json()).rows).toEqual([]);
});

it.each(['local', 'shared'])('isolates membership and records draft-only requests in %s mode', async mode => {
  if (mode === 'shared') setStoreForTests(separateFakeStore(dir));
  const created = await (await post({ action: 'create', title: 'Private inquiry' })).json();
  const id = created.item.id;
  expect(created.capabilities).toEqual({ preservation: false, mailboxSearch: false, contentExport: false });
  expect((await (await get()).json()).rows).toHaveLength(1);
  signIn('Jo', 'https://different.test');
  expect((await get(id)).status).toBe(404);
  signIn('Sam');
  expect((await (await get()).json()).rows).toEqual([]);
  expect((await get(id)).status).toBe(404);
  signIn('Jo');
  let version = created.version;
  async function change(action: string, value: string, fields = {}) {
    const response = await post({ version, action, value, ...fields }, id);
    if (!response.ok) throw new Error(await response.text());
    const result = await response.json();
    version = result.version;
    return result.item;
  }
  await change('member', 'Sam');
  signIn('Sam');
  expect((await get(id)).status).toBe(200);
  expect((await post({ version, action: 'close' }, id)).status).toBe(400);
  for (const action of ['member', 'custodian', 'removeMember', 'transfer', 'request', 'withdraw']) {
    expect((await post({ action, value: 'Sam', version }, id)).status).toBe(400);
  }
  await change('note', 'Private note');
  signIn('Jo');
  expect((await post({ version: created.version, action: 'close' }, id)).status).toBe(409);
  await change('custodian', 'custodian@work.test');
  const target = { scope: 'user', from: '2026-02-01', through: '2026-03-01' };
  const draft = await change('request', 'custodian@work.test', target);
  expect(draft.requests[0].state).toBe('draft');
  expect((await post({ version, action: 'activate' }, id)).status).toBe(400);
  expect((await post({ version, action: 'close' }, id)).status).toBe(400);
  await change('withdraw', draft.requests[0].id);
  await change('close', '');
  await change('removeMember', 'Sam');
  expect((await post({ version, action: 'note', value: 'extra' }, id)).status).toBe(400);
  signIn('Sam');
  expect((await get(id)).status).toBe(404);
  const { entries } = await readAuditLog();
  expect(JSON.stringify(entries)).not.toMatch(/Private note|Private inquiry|custodian@/);
});
