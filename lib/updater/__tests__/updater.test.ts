// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';

const audit = vi.hoisted(() => ({ entries: [] as { action: string; detail: unknown }[], readOnly: false }));
vi.mock('@/lib/admin/session', () => ({
  requireAdminAuth: async () => ({ payload: { role: 'admin' } }),
  getClientIP: () => '127.0.0.1',
}));
vi.mock('@/lib/admin/audit', () => ({
  auditLog: async (action: string, detail: unknown) => { audit.entries.push({ action, detail }); },
}));
vi.mock('@/lib/admin/paths', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/admin/paths')>()),
  isConfigReadOnly: () => audit.readOnly,
}));
vi.mock('@/lib/logger', () => ({ logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} } }));

import { GET, POST } from '@/app/api/admin/updater/route';
import { GET as getLog } from '@/app/api/admin/updater/log/route';
import { isAgentPresent, readRunLog, readStatus } from '../files';
import { parseStatus, validateSettingsInput } from '../validate';
import { UPDATER_CODE_TEXT, updaterCodeKey } from '../codes';
import en from '@/locales/en/common.json';

const settings = {
  channel: 'stable', window: { start: '02:00', end: '05:00' }, timezone: 'local',
  securityImmediately: true, osUpdates: false, osReboot: false,
};

function status(overrides: Record<string, unknown> = {}) {
  return {
    schema: 1, agentVersion: '1.0.0', dev: false, state: 'idle', settings,
    settingsSeq: 4, settingsError: null, requestSeq: 7, requestError: null,
    current: { version: '1.24.0', digest: 'sha256:' + 'a'.repeat(64), since: '2026-12-20T03:00:00Z' },
    previous: { version: '1.23.2', digest: null },
    available: { version: '1.24.1', severity: 'security', advisory: 'GHSA-xxxx', releasedAt: '2026-12-21T08:00:00Z', autoInstallAt: null, held: false },
    nextRun: '2026-12-22T02:00:00Z', rebootPending: false, last: null, skipped: [], backups: [],
    ...overrides,
  };
}

let dir: string;
const out = (name: string) => path.join(dir, 'out', name);

function beat(at = new Date()) {
  writeFileSync(out('heartbeat.json'), JSON.stringify({ schema: 1, at: at.toISOString(), agentVersion: '1.0.0' }));
}

function post(body: unknown) {
  return POST(new NextRequest('http://localhost/api/admin/updater', {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  }));
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bulwark-updater-'));
  mkdirSync(path.join(dir, 'in'));
  mkdirSync(path.join(dir, 'out', 'logs'), { recursive: true });
  vi.stubEnv('BULWARK_UPDATER_DIR', dir);
  audit.entries = [];
  audit.readOnly = false;
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('settings validation', () => {
  it('takes a window that wraps past midnight and refuses one shorter than 30 min or longer than 23 h', () => {
    expect(validateSettingsInput({ ...settings, window: { start: '23:00', end: '01:00' } }).ok).toBe(true);
    expect(validateSettingsInput({ ...settings, window: { start: '02:00', end: '02:29' } }).ok).toBe(false);
    expect(validateSettingsInput({ ...settings, window: { start: '02:00', end: '02:00' } }).ok).toBe(false);
    expect(validateSettingsInput({ ...settings, window: { start: '02:00', end: '01:30' } }).ok).toBe(false);
    expect(validateSettingsInput({ ...settings, window: { start: '2:00', end: '05:00' } }).ok).toBe(false);
  });

  it('refuses unknown fields and unknown time zones', () => {
    expect(validateSettingsInput({ ...settings, extra: 1 })).toEqual({ ok: false, error: 'unknown field: extra' });
    expect(validateSettingsInput({ ...settings, timezone: 'Europe/Berlin' }).ok).toBe(true);
    expect(validateSettingsInput({ ...settings, timezone: 'Mars/Olympus' }).ok).toBe(false);
    expect(validateSettingsInput({ ...settings, timezone: '../etc' }).ok).toBe(false);
  });
});

describe('reading the agent files', () => {
  it('drops a status with a malformed field', () => {
    expect(parseStatus(status())).not.toBeNull();
    expect(parseStatus(status({ requestSeq: -1 }))).toBeNull();
    expect(parseStatus(status({ current: { version: '<script>', digest: null, since: null } }))).toBeNull();
    expect(parseStatus(status({ last: { id: '../../etc/passwd', action: 'update', from: null, to: null, result: 'ok', reason: null, startedAt: '2026-12-21T00:00:00Z', finishedAt: null } }))).toBeNull();
  });

  it('takes an advisory as long as the agent passes on, and drops only the text of a longer one', () => {
    const available = (over: Record<string, unknown>) => ({ ...status().available, ...over });
    const long = `First line\n${'ä'.repeat(1018)}`;
    expect(new TextEncoder().encode(long).length).toBeLessThanOrEqual(2048);
    expect(parseStatus(status({ available: available({ advisory: long }) }))?.available?.advisory).toBe(long);
    expect(parseStatus(status({ available: available({ advisory: 'a'.repeat(2048) }) }))?.available?.advisory).toHaveLength(2048);
    expect(parseStatus(status({ available: available({ advisory: 'a'.repeat(2049) }) }))?.available)
      .toMatchObject({ version: '1.24.1', severity: 'security', advisory: null });
    expect(parseStatus(status({ available: available({ advisory: 7 }) }))).toBeNull();
  });

  it('takes the longest version the agent passes on', () => {
    const version = `1.25.0-${'a'.repeat(64)}`;
    expect(parseStatus(status({ available: { ...status().available, version } }))?.available?.version).toBe(version);
  });

  it('still reads the status when the agent reports a seq above what JavaScript counts to', () => {
    const raw = JSON.parse(JSON.stringify(status()).replace('"settingsSeq":4', '"settingsSeq":18446744073709551615'));
    expect(parseStatus(raw)).toMatchObject({ settingsSeq: Number.MAX_SAFE_INTEGER, requestSeq: 7 });
  });

  it('counts the agent present only while the heartbeat is younger than 90 s', async () => {
    expect(await isAgentPresent()).toBe(false);
    beat(new Date(Date.now() - 60_000));
    expect(await isAgentPresent()).toBe(true);
    beat(new Date(Date.now() - 120_000));
    expect(await isAgentPresent()).toBe(false);
    vi.stubEnv('BULWARK_UPDATER_DIR', '');
    beat();
    expect(await isAgentPresent()).toBe(false);
  });

  it('refuses an oversized status file', async () => {
    writeFileSync(out('status.json'), JSON.stringify(status({ skipped: ['x'.repeat(300 * 1024)] })));
    expect(await readStatus()).toBeNull();
  });

  it('reads a log only by a well-formed id and never through a symlink out of out/', async () => {
    const id = '20261221T030000Z-update';
    writeFileSync(out(`logs/${id}.log`), 'pulled\nfailed\n');
    expect(await readRunLog(id)).toBe('pulled\nfailed\n');
    expect(await readRunLog('../status')).toBeNull();

    writeFileSync(path.join(dir, 'secret.txt'), 'secret');
    const linked = '20261221T040000Z-update';
    symlinkSync(path.join(dir, 'secret.txt'), out(`logs/${linked}.log`));
    expect(await readRunLog(linked)).toBeNull();

    const res = await getLog(new NextRequest(`http://localhost/api/admin/updater/log?id=${encodeURIComponent('../in/settings')}`));
    expect(res.status).toBe(400);
  });

  it('keeps the end of a log longer than 256 KiB', async () => {
    const id = '20261221T030000Z-update';
    writeFileSync(out(`logs/${id}.log`), 'a'.repeat(300 * 1024) + 'the end');
    const text = await readRunLog(id);
    expect(text?.length).toBe(256 * 1024);
    expect(text?.endsWith('the end')).toBe(true);
  });
});

describe('/api/admin/updater', () => {
  it('reports no agent without the directory, and without a fresh heartbeat', async () => {
    vi.stubEnv('BULWARK_UPDATER_DIR', '');
    let body = await (await GET(new NextRequest('http://localhost/api/admin/updater'))).json();
    expect(body).toMatchObject({ configured: false, present: false, status: null });

    vi.stubEnv('BULWARK_UPDATER_DIR', dir);
    writeFileSync(out('status.json'), JSON.stringify(status()));
    body = await (await GET(new NextRequest('http://localhost/api/admin/updater'))).json();
    expect(body).toMatchObject({ configured: true, present: false, status: null });

    beat();
    body = await (await GET(new NextRequest('http://localhost/api/admin/updater'))).json();
    expect(body).toMatchObject({ present: true, status: { requestSeq: 7 }, settingsLocked: false });
  });

  it('writes a request with the next seq, atomically, and audits it', async () => {
    beat();
    writeFileSync(out('status.json'), JSON.stringify(status()));
    const res = await post({ action: 'update' });
    expect(await res.json()).toEqual({ ok: true, seq: 8 });
    const written = JSON.parse(readFileSync(path.join(dir, 'in', 'request.json'), 'utf8'));
    expect(Object.keys(written).sort()).toEqual(['action', 'at', 'schema', 'seq']);
    expect(written).toMatchObject({ schema: 1, seq: 8, action: 'update' });
    expect(written.at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(statSync(path.join(dir, 'in', 'request.json')).mode & 0o777).toBe(0o644);
    expect(readdirSync(path.join(dir, 'in'))).toEqual(['request.json']);
    expect(audit.entries.map((e) => e.action)).toEqual(['updater.update']);
  });

  it('numbers a second request above the first while the status still shows the old seq', async () => {
    beat();
    writeFileSync(out('status.json'), JSON.stringify(status()));
    await post({ action: 'check' });
    const res = await post({ action: 'update' });
    expect(await res.json()).toEqual({ ok: true, seq: 9 });
  });

  it('numbers on from the status when the file in the folder is further ahead than the agent accepts', async () => {
    beat();
    writeFileSync(out('status.json'), JSON.stringify(status()));
    writeFileSync(path.join(dir, 'in', 'request.json'), JSON.stringify({ schema: 1, seq: 50_000 }));
    expect(await (await post({ action: 'check' })).json()).toEqual({ ok: true, seq: 8 });
  });

  it('says what to do on the host when no seq can follow the one the agent has', async () => {
    beat();
    writeFileSync(out('status.json'), JSON.stringify(status({ settingsSeq: Number.MAX_SAFE_INTEGER })));
    const res = await post({ settings });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/bulwark channel/);
    expect(readdirSync(path.join(dir, 'in'))).toEqual([]);
    // The requests have their own number.
    expect(await (await post({ action: 'check' })).json()).toEqual({ ok: true, seq: 8 });
  });

  it('writes settings with the next seq, and refuses them with a read-only config while actions still go through', async () => {
    beat();
    writeFileSync(out('status.json'), JSON.stringify(status()));
    const next = { ...settings, channel: 'beta', timezone: 'Europe/Berlin' };
    expect(await (await post({ settings: next })).json()).toEqual({ ok: true, seq: 5 });
    expect(JSON.parse(readFileSync(path.join(dir, 'in', 'settings.json'), 'utf8'))).toEqual({ schema: 1, seq: 5, ...next });
    expect(audit.entries.map((e) => e.action)).toEqual(['updater.settings']);

    audit.readOnly = true;
    const refused = await post({ settings: { ...next, channel: 'off' } });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatch(/read-only/);
    expect((await post({ action: 'restart' })).status).toBe(200);
  });

  it('refuses bad bodies and answers 409 without an agent', async () => {
    expect((await post({ action: 'update', settings })).status).toBe(400);
    expect((await post({ action: 'format-disk' })).status).toBe(400);
    expect((await post({ settings: { ...settings, osReboot: 'yes' } })).status).toBe(400);
    expect((await post({ action: 'update' })).status).toBe(409);
  });
});

describe('error codes', () => {
  it('names the catalog sentence of known codes and none for unknown ones, which show as they are', () => {
    expect(updaterCodeKey('disk-full')).toBe('codes.disk_full');
    expect(updaterCodeKey('config-unreadable')).toBe('codes.config_unreadable');
    expect(updaterCodeKey('new-code')).toBeNull();
    expect(updaterCodeKey('constructor')).toBeNull();
    expect(updaterCodeKey(null)).toBeNull();
  });

  it('has each sentence in the admin catalog, the same in English, for the updates page (#2078)', () => {
    const codes: Record<string, string> = en.admin.updater.codes;
    for (const [code, text] of Object.entries(UPDATER_CODE_TEXT)) {
      expect(codes[updaterCodeKey(code)!.replace(/^codes\./, '')], code).toBe(text);
    }
    expect(Object.keys(codes)).toHaveLength(Object.keys(UPDATER_CODE_TEXT).length);
  });
});
