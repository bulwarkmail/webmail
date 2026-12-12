// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GET, POST, PUT } from '../v1/retention/route';
import { readAuditLog } from '@/lib/admin/audit';
import { setStoreForTests } from '@/lib/shared-store';
import { separateFakeStore } from '@/lib/admin/__tests__/shared-store-fake';
import { parseRetentionRules, previewRetention, type RetentionSample } from '@/lib/admin/retention-preview';

const auth = vi.hoisted(() => vi.fn());
vi.mock('@/lib/admin/session', () => ({
  requireAdminAuth: auth, getClientIP: () => '192.0.2.1', currentAdminActor: () => ({ via: 'password' }),
}));

const url = 'https://work.test/api/admin/v1/retention';
const request = (body: object) => new Request(url, { method: 'POST', body: JSON.stringify(body) });
const sample: RetentionSample = { user: 'jo@eu.work.test', server: 'mail', groups: ['Staff'],
  mailbox: 'Jo', folder: 'Archive', ageDays: 180, classification: 'private', hold: 'clear' };
const rules = [
  { scope: 'domain', target: '*.work.test', name: 'Age', action: 'delete', days: 180 },
  { scope: 'group', target: 'staff', name: 'Staff', action: 'retain', days: 365 },
];
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'retention-preview-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
  vi.stubEnv('ADMIN_RETENTION_PREVIEW', 'true');
  auth.mockResolvedValue({ payload: {} });
});
afterEach(async () => {
  setStoreForTests(null);
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

it('prioritizes holds and retention, detects conflicts and never infers clearance', () => {
  const policies = parseRetentionRules(rules)!;
  expect(previewRetention(policies, sample)).toMatchObject({ rule: 'Staff', outcome: 'retain', conflict: true });
  expect(previewRetention(policies, { ...sample, hold: 'active' }).outcome).toBe('held');
  expect(previewRetention(policies, { ...sample, hold: 'unknown', ageDays: 365 }).outcome).toBe('unverified');
  expect(previewRetention(policies, { ...sample, ageDays: 365 }).outcome).toBe('delete');
  expect(previewRetention(policies, { ...sample, groups: [], ageDays: 179 }).outcome).toBe('none');
  expect(parseRetentionRules([...rules, rules[0]])).toBeNull();
});

it('prefers archive over deletion regardless of draft order', () => {
  const policies = parseRetentionRules([rules[0], { ...rules[0], name: 'Move', action: 'archive' }])!;
  for (const ordered of [policies, [...policies].reverse()]) {
    expect(previewRetention(ordered, sample)).toMatchObject({ outcome: 'archive', conflict: true });
  }
});

it('denies access before loading settings and rejects attempts to execute a draft', async () => {
  auth.mockResolvedValueOnce({ error: new Response(null, { status: 403 }) });
  expect((await GET(new Request(url))).status).toBe(403);
  expect((await POST(request({ rules, samples: [sample], execute: true }))).status).toBe(400);
  expect((await POST(request({ rules, samples: [{ ...sample, hold: undefined }] }))).status).toBe(400);
  vi.stubEnv('ADMIN_RETENTION_PREVIEW', undefined);
  expect((await PUT(request({ rules, version: null }))).status).toBe(404);
});

it('refuses to save a draft when the audit request cannot be stored', async () => {
  const store = separateFakeStore(dir);
  const log = store.log.bind(store);
  store.log = (name, options) => ({ ...log(name, options), append: async () => { throw new Error('offline'); } });
  setStoreForTests(store);
  expect((await PUT(request({ version: null, rules }))).status).toBeGreaterThanOrEqual(500);
  expect(await (await GET(new Request(url))).json()).toMatchObject({ version: null, rules: [] });
});

it.each(['local', 'shared'])('saves versioned drafts and audits only aggregate counts in %s mode', async mode => {
  if (mode === 'shared') setStoreForTests(separateFakeStore(dir));
  const saved = await PUT(request({ version: null, rules }));
  expect(saved.status).toBe(200);
  expect((await PUT(request({ version: null, rules: [] }))).status).toBe(409);
  expect(await (await GET(new Request(url))).json()).toMatchObject({ enforcement: false, rules });
  const reply = await POST(request({ rules, samples: [sample, { ...sample, hold: 'active' }] }));
  expect(await reply.json()).toMatchObject({ enforcement: false, counts: { retain: 1, held: 1 } });
  const { entries } = await readAuditLog();
  expect(entries[0].action).toBe('retention.preview');
  expect(JSON.stringify(entries)).not.toContain('jo@eu.work.test');
});
