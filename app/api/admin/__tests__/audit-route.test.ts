// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '../audit/route';
import { readAuditLog } from '@/lib/admin/audit';
import { setStoreForTests } from '@/lib/shared-store';
import { separateFakeStore } from '@/lib/admin/__tests__/shared-store-fake';

const auth = vi.hoisted(() => vi.fn());
vi.mock('@/lib/admin/session', () => ({
  requireAdminAuth: auth,
  currentAdminActor: async () => ({ via: 'group', name: 'reviewer' }),
  getClientIP: () => '192.0.2.1',
}));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
vi.mock('next-intl', async () => ({ createTranslator: (await import('use-intl/core')).createTranslator }));

let dir: string;
const get = (query: string) => GET(new NextRequest('http://localhost/api/admin/audit?' + query));
const legacy = {
  ts: '2026-03-01T23:59:59.999Z', action: 'config.update', ip: '192.0.2.2',
  actor: { via: 'group', name: 'Alice', sid: 'sensitive' }, token: 'sensitive',
  detail: { changes: [{ key: 'sessionSecret', old: 'sensitive' }, { key: 'appName', new: 'Mailroom' }] },
};
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'audit-route-'));
  vi.stubEnv('ADMIN_STATE_DIR', dir);
  auth.mockResolvedValue({ payload: {} });
  await writeFile(path.join(dir, 'audit.log.1'), 'broken\n' + JSON.stringify(legacy) + '\n');
});
afterEach(async () => {
  setStoreForTests(null);
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe('admin audit investigation', () => {
  it('authenticates before parsing or exporting', async () => {
    auth.mockResolvedValueOnce({ error: NextResponse.json({}, { status: 403 }) });
    expect((await get('format=json&from=invalid')).status).toBe(403);
    expect(auth).toHaveBeenLastCalledWith(expect.any(NextRequest), 'audit.export');
    expect((await readAuditLog()).total).toBe(1);
  });

  it('combines inclusive UTC dates, actor, action, outcome and literal redacted search before paging', async () => {
    const rows = ['2026-02-28T23:59:59.999Z', '2026-03-01T00:00:00.000Z', '2026-03-02T00:00:00.000Z'];
    await writeFile(path.join(dir, 'audit.log'), rows.map(ts => JSON.stringify({ ...legacy, ts })).join('\n'));
    const res = await get('from=2026-03-01&to=2026-03-01&actor=ALIce&action=config.update&outcome=success&q=mailROOM&page=2&limit=1');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toMatchObject({ page: 2, limit: 1, total: 2, entries: [{ ts: legacy.ts }] });
    for (const query of ['actor=Bob', 'q=sensitive', 'q=.*', 'outcome=denied', 'action=admin.login']) {
      expect((await (await get(query)).json()).total).toBe(0);
    }
    expect((await (await get('limit=5000')).json()).limit).toBe(200);
  });

  it('also finds entries by the names the page shows in the admin\'s language', async () => {
    // The page shows config.update as "Einstellungen geändert" in German.
    expect((await (await get('q=einstellungen')).json()).total).toBe(0);
    expect((await (await get('q=einstellungen&lang=de')).json()).total).toBe(1);
    expect((await (await get('q=settings%20changed&lang=de')).json()).total).toBe(1);
    expect((await (await get('q=passwort&lang=de')).json()).total).toBe(0);
  });

  it.each(['format=xml', 'outcome=maybe', 'from=2026-02-30', 'to=bad', 'from=2026-03-01&to=2026-02-28',
    'q=' + 'x'.repeat(257), 'page=NaN', 'limit=0', 'action=a&action=b', 'lang=xx', 'lang=de&lang=fr'])('rejects invalid filters %s', async query => {
    expect((await get(query)).status).toBe(400);
  });

  it('exports all filtered rows, omits secret fields and records who exported without copying the query', async () => {
    const res = await get('format=json&q=mailroom&limit=1&page=2');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="bulwark-audit-.*\.json"$/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const text = await res.text();
    expect(text).not.toContain('sensitive');
    expect(text).toContain('[redacted]');
    expect(JSON.parse(text)).toMatchObject([{ actor: { name: 'Alice' }, action: 'config.update' }]);
    const line = await readFile(path.join(dir, 'audit.log'), 'utf8');
    expect(line.toLowerCase()).not.toContain('mailroom');
    expect(JSON.parse(line)).toMatchObject({
      action: 'audit.export', actor: { name: 'reviewer' }, outcome: 'success', ip: '192.0.2.1',
      detail: { format: 'json', count: 1 }, correlationId: res.headers.get('x-correlation-id'),
    });
  });

  it('quotes CSV columns and neutralises formula prefixes even after leading whitespace', async () => {
    const row = { ...legacy, actor: { via: 'group', name: ' \t=SUM(1,2)"' }, ip: '@example', detail: { id: 'a,"b"\nc' } };
    await writeFile(path.join(dir, 'audit.log'), JSON.stringify(row));
    const res = await get('format=csv');
    expect(res.headers.get('content-type')).toContain('text/csv');
    const text = await res.text();
    expect(text.trimEnd().split('\r\n')).toHaveLength(3);
    expect(text).toContain(`"' \t=SUM(1,2)"""`);
    expect(text).toContain(`"'@example"`);
    expect(text).toContain('""id""');
    expect(text).not.toContain('sensitive');
  });

  it('refuses oversized downloads without sending partial data and records the failed export', async () => {
    await writeFile(path.join(dir, 'audit.log'), (JSON.stringify(legacy) + '\n').repeat(5000));
    const res = await get('format=json');
    expect(res.status).toBe(413);
    expect(res.headers.has('content-disposition')).toBe(false);
    expect((await readAuditLog(1, 1)).entries[0]).toMatchObject({ action: 'audit.export', outcome: 'failure' });
  });

  it('does not return an empty download during a shared store outage', async () => {
    const store = separateFakeStore(dir);
    setStoreForTests(store);
    store.down = true;
    expect((await get('format=json')).status).toBe(503);
  });

  it('refuses to release a file when the audit event cannot be saved', async () => {
    const store = separateFakeStore(dir);
    setStoreForTests(store);
    const log = store.log.bind(store);
    vi.spyOn(store, 'log').mockImplementation((name, options) => ({
      ...log(name, options), append: async () => { throw new Error('disk full'); },
    }));
    const res = await get('format=csv');
    expect(res.status).toBe(500);
    expect(res.headers.has('content-disposition')).toBe(false);
    expect(await res.text()).not.toContain('disk full');
  });

  it('limits exported bytes independently of the entry count', async () => {
    const row = { ...legacy, detail: { label: 'ü'.repeat(1024 * 512) } };
    await writeFile(path.join(dir, 'audit.log'), (JSON.stringify(row) + '\n').repeat(8));
    expect((await get('format=csv')).status).toBe(413);
  });
});
