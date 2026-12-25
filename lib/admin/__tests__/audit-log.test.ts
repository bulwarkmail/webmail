// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// The admin audit log: today's audit.log in the state dir on one instance,
// one log for every replica with a shared store (#1066).

const log = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: log }));

import { AUDIT_LOG_OPTIONS, auditLog, readAuditLines, readAuditLog } from '../audit';
import type { Translate } from '../audit-format';
import { createTranslator } from 'use-intl/core';
import de from '@/locales/de/common.json';
import { getStore, setStoreForTests } from '@/lib/shared-store';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';
import { separateFakeStore } from './shared-store-fake';

let dir: string;
const statePath = (file: string) => path.join(dir, 'state', file);
/** The shared log as another replica reads it. */
const sharedLines = () => getStore().log('audit', {
  local: { path: () => statePath('audit.log'), maxBytes: 10 * 1024 * 1024, rotations: 3 },
  maxEntries: 50_000,
}).readAll();

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'bw-audit-'));
  vi.stubEnv('ADMIN_STATE_DIR', path.join(dir, 'state'));
  resetLocalStoreForTests();
  log.error.mockClear();
});

afterEach(async () => {
  setStoreForTests(null);
  resetLocalStoreForTests();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe('audit log on one instance', () => {
  it('appends one JSON line per entry to audit.log and reads them newest first', async () => {
    await auditLog('admin.login', {}, '203.0.113.1');
    await auditLog('config.update', { changes: [{ key: 'sessionSecret', old: 'a', new: 'b' }] }, '203.0.113.2');
    const lines = (await readFile(statePath('audit.log'), 'utf-8')).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe('');
    expect(JSON.parse(lines[0])).toMatchObject({ action: 'admin.login', detail: {}, ip: '203.0.113.1' });
    expect(JSON.parse(lines[0])).toEqual({
      ts: expect.any(String), action: 'admin.login', detail: {}, ip: '203.0.113.1',
      outcome: 'success', correlationId: expect.stringMatching(/^[a-f0-9]{32}$/),
    });
    expect(JSON.parse(lines[1]).detail.changes[0]).toEqual({ key: 'sessionSecret', old: '[redacted]', new: '[redacted]' });

    const { entries, total } = await readAuditLog();
    expect(total).toBe(2);
    expect(entries.map((e) => e.action)).toEqual(['config.update', 'admin.login']);
  });

  it('correlates related actions in the server and audit logs, without storing credentials', async () => {
    const correlationId = 'a'.repeat(32);
    await auditLog('admin.login_blocked', {}, '203.0.113.2', null, { correlationId });
    await auditLog('license.activate', {
      ok: false, nested: [{ access_token: 'private-value' }], url: 'https://user:private-value@example.org/?key=private-value',
    }, '203.0.113.2', null, { correlationId });
    const file = await readFile(statePath('audit.log'), 'utf-8');
    expect(file).not.toContain('private-value');
    expect(log.info).toHaveBeenLastCalledWith('audit: license.activate', { audit: expect.objectContaining({ correlationId, outcome: 'failure' }) });
    expect(JSON.stringify(log.info.mock.calls)).not.toContain('private-value');
    expect((await readAuditLog(1, 50, { q: correlationId })).entries.map(e => e.outcome)).toEqual(['failure', 'denied']);
    expect((await readAuditLog(1, 50, { outcome: 'denied' })).total).toBe(1);
  });

  it('rotates audit.log at 10 MB and keeps three older files', async () => {
    await mkdir(path.join(dir, 'state'), { recursive: true });
    await writeFile(statePath('audit.log'), `${'x'.repeat(10 * 1024 * 1024)}\n`);
    await writeFile(statePath('audit.log.1'), 'one\n');
    await writeFile(statePath('audit.log.2'), 'two\n');
    await writeFile(statePath('audit.log.3'), 'three\n');
    await auditLog('admin.login', {}, '203.0.113.1');

    expect(existsSync(statePath('audit.log'))).toBe(false);
    expect((await readFile(statePath('audit.log.1'), 'utf-8')).endsWith('"ip":"203.0.113.1"}\n')).toBe(true);
    expect(await readFile(statePath('audit.log.2'), 'utf-8')).toBe('one\n');
    expect(await readFile(statePath('audit.log.3'), 'utf-8')).toBe('two\n');
    // The entry moved to audit.log.1 and is still shown.
    expect((await readAuditLog()).entries.map((e) => e.action)).toEqual(['admin.login']);

    await auditLog('admin.logout', {}, '203.0.113.1');
    expect((await readAuditLog()).entries.map((e) => e.action)).toEqual(['admin.logout', 'admin.login']);
  });

  it('shows the entries of the rotated files too, newest first, with the filter and pages', async () => {
    await mkdir(path.join(dir, 'state'), { recursive: true });
    const line = (action: string, n: number) => `${JSON.stringify({ ts: `2026-11-0${n}T00:00:00.000Z`, action, detail: { n }, ip: '203.0.113.1' })}\n`;
    await writeFile(statePath('audit.log.3'), line('config.update', 1));
    await writeFile(statePath('audit.log.2'), line('admin.login_failed', 2));
    await writeFile(statePath('audit.log.1'), line('config.update', 3) + line('admin.login_failed', 4));
    await auditLog('admin.login', {}, '203.0.113.1');

    const all = await readAuditLog();
    expect(all.total).toBe(5);
    expect(all.entries.map((e) => e.action)).toEqual(['admin.login', 'admin.login_failed', 'config.update', 'admin.login_failed', 'config.update']);
    const changes = await readAuditLog(1, 50, { action: 'config.update' });
    expect(changes.entries.map((e) => (e.detail as { n: number }).n)).toEqual([3, 1]);
    const second = await readAuditLog(2, 2);
    expect(second.entries.map((e) => e.action)).toEqual(['config.update', 'admin.login_failed']);
  });

  it('finds a plugin denial by the words its line shows, in the admin language too', async () => {
    await auditLog('plugin.approval', { pluginId: 'p', bundleHash: 'h', decision: 'approved' }, '203.0.113.1');
    await auditLog('plugin.approval', { pluginId: 'p', bundleHash: 'h', decision: 'denied' }, '203.0.113.1');
    const tDe = createTranslator({ locale: 'de', messages: de, namespace: 'admin.logs' }) as unknown as Translate;
    const decisions = async (q: string, words?: Translate) =>
      (await readAuditLog(1, 50, { q }, words)).entries.map((e) => e.detail.decision);
    expect(await decisions('plugin denied')).toEqual(['denied']);
    expect(await decisions('plugin abgelehnt', tDe)).toEqual(['denied']);
    expect(await decisions('plugin approved')).toEqual(['approved']);
  });
});

describe('audit log with a shared store', () => {
  let store: ReturnType<typeof separateFakeStore>;
  beforeEach(() => {
    store = separateFakeStore(path.join(dir, 'store'));
    setStoreForTests(store);
  });

  it('keeps every entry of replicas writing at once, whole', async () => {
    const replicas = await Promise.all([0, 1, 2].map(async () => {
      vi.resetModules();
      return (await import('../audit')).auditLog;
    }));
    await Promise.all(Array.from({ length: 60 }, (_, i) => replicas[i % 3]('admin.login', { n: i, note: 'line\nbreak' }, `198.51.100.${i}`)));

    const lines = await sharedLines();
    expect(lines).toHaveLength(60);
    const numbers = lines.map((line) => JSON.parse(line).detail.n).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 60 }, (_, i) => i));
    expect((await readAuditLog(1, 100)).total).toBe(60);
    // Nothing in this replica's state dir.
    expect(existsSync(statePath('audit.log'))).toBe(false);
  });

  it('keeps refused sign-ins apart, so no number of them pushes out what admins did', async () => {
    await auditLog('config.update', { changes: [{ key: 'appName' }] }, '203.0.113.1');
    for (let i = 0; i < 30; i++) await auditLog(i % 2 ? 'admin.login_failed' : 'admin.login_blocked', {}, `198.51.100.${i}`, null);
    await auditLog('admin.login', {}, '203.0.113.1');
    expect((await sharedLines()).map((line) => JSON.parse(line).action)).toEqual(['config.update', 'admin.login']);
    expect((await readAuditLog(1, 100)).total).toBe(32);
    expect((await readAuditLog(1, 5, { action: 'admin.login_failed' })).total).toBe(15);
  });

  it('shows both in one list by time, with the refused sign-ins older versions wrote among the rest', async () => {
    const line = (second: number, action: string) => JSON.stringify({ ts: `2026-12-01T10:00:0${second}.000Z`, action, detail: {}, ip: '1' });
    await getStore().log('audit', AUDIT_LOG_OPTIONS).appendMany([line(1, 'admin.login_failed'), line(3, 'config.update'), line(5, 'admin.logout')]);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (const second of [2, 4, 6]) {
        vi.setSystemTime(new Date(`2026-12-01T10:00:0${second}.000Z`));
        await auditLog('admin.login_failed', {}, '2', null);
      }
    } finally {
      vi.useRealTimers();
    }
    const { entries } = await readAuditLog(1, 10);
    expect(entries.map((e) => [e.ts.slice(17, 19), e.ip])).toEqual([['06', '2'], ['05', '1'], ['04', '2'], ['03', '1'], ['02', '2'], ['01', '1']]);
    // Going back to one instance takes both along.
    expect(await readAuditLines()).toHaveLength(6);
  });

  it('puts the entry in the server log when the store is down', async () => {
    store.down = true;
    await expect(auditLog('admin.login_failed', {}, '203.0.113.9')).resolves.toBeUndefined();
    expect(log.error).toHaveBeenCalledWith('Failed to write audit log', expect.objectContaining({
      entry: expect.objectContaining({ action: 'admin.login_failed', ip: '203.0.113.9' }),
    }));
  });

  it('applies filters before paging across replicas and propagates outages', async () => {
    for (const name of ['Alice', 'Bob', 'Alice']) {
      await auditLog('policy.update', { name }, '203.0.113.2', { via: 'group', name });
    }
    const page = await readAuditLog(2, 1, { actor: 'ali', q: '203.0', action: 'policy.update', outcome: 'success' });
    expect(page.total).toBe(2);
    expect(page.entries.map(e => e.actor?.name)).toEqual(['Alice']);
    store.down = true;
    await expect(readAuditLog()).rejects.toThrow();
  });
});
