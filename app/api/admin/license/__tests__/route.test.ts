// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { makeHybridSigner, makeSigner, signLicense, signLicenseV2 } from '@/lib/license/__tests__/helpers';
import type { License, LicenseAdminStatus, LicenseStateFile } from '@/lib/license/types';

const auth = vi.hoisted(() => ({ ok: true }));
const mode = vi.hoisted(() => ({ noThirdParty: false }));
const audits = vi.hoisted(() => [] as { action: string; detail: Record<string, unknown> }[]);
// The BWL1 cut-off as a release would set it; null like the shipped constant unless a test sets it.
const cutoff = vi.hoisted(() => ({ value: null as string | null, damaged: false }));
vi.mock('@/lib/license/key', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/license/key')>();
  return {
    ...real,
    verifyLicense: (input: string, keys: Parameters<typeof real.verifyLicense>[1] = {}) => real.verifyLicense(input, { bwl1AcceptedUntil: cutoff.value, ...keys }),
    bwl1CutoffSettingDamaged: () => cutoff.damaged,
  };
});

vi.mock('@/lib/admin/session', async () => {
  const { NextResponse } = await import('next/server');
  return {
    requireAdminAuth: async () => (auth.ok
      ? { payload: { role: 'admin' } }
      : { error: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }),
    getClientIP: () => '203.0.113.7',
  };
});
vi.mock('@/lib/admin/audit', () => ({
  auditLog: async (action: string, detail: Record<string, unknown>) => { audits.push({ action, detail }); },
}));
vi.mock('@/lib/admin/third-party-mode', () => ({ isNoThirdPartyTrafficOn: async () => mode.noThirdParty }));
vi.mock('@/lib/telemetry/payload', () => ({
  instanceFacts: async () => ({
    version: '1.23.0', build: 'release', platform: 'docker', node_version: '22.0.0', os_family: 'linux',
    stalwart_version: '1.0.2', features: { calendar: true, files: false }, extensions_installed: 3, themes_installed: 1,
  }),
}));
vi.mock('@/lib/telemetry/login-tracker', () => ({ getLoginCounts: async () => ({ total: 263, active7d: 180 }) }));

const DAY = 86_400_000;
const signer = makeSigner('dev');
let dir: string;
let calls: { url: string; body: Record<string, unknown> }[];
let answer: (url: string, body: Record<string, unknown>) => { status?: number; json: unknown } | Error;

/** A licence that is in its period whenever the tests run. */
function license(overrides: Partial<License> = {}): string {
  return signLicense(signer, {
    issuedAt: new Date(Date.now() - 30 * DAY).toISOString(),
    validFrom: new Date(Date.now() - 30 * DAY).toISOString(),
    validUntil: new Date(Date.now() + 200 * DAY).toISOString(),
    ...overrides,
  });
}

function stateFile(): LicenseStateFile {
  return JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8')) as LicenseStateFile;
}

function request(method: 'GET' | 'POST', body?: unknown, host = 'mail.example.org'): NextRequest {
  return new NextRequest('https://mail.example.org/api/admin/license', {
    method,
    headers: { host, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function get(host?: string): Promise<{ res: Response; body: LicenseAdminStatus; text: string }> {
  const { GET } = await import('../route');
  const res = await GET(request('GET', undefined, host));
  const text = await res.text();
  return { res, body: JSON.parse(text) as LicenseAdminStatus, text };
}

async function post(body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const { POST } = await import('../route');
  const res = await POST(request('POST', body));
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

async function install(text = license()): Promise<string> {
  expect((await post({ action: 'install', license: text })).status).toBe(200);
  calls.length = 0;
  audits.length = 0;
  return text;
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-license-route-'));
  auth.ok = true;
  mode.noThirdParty = false;
  audits.length = 0;
  calls = [];
  answer = () => ({ json: {} });
  vi.stubEnv('LICENSE_DATA_DIR', dir);
  vi.stubEnv('BULWARK_LICENSE_PUBLIC_KEYS', `dev:${signer.key.publicKey}`);
  vi.stubEnv('BULWARK_LICENSE_SERVER_URL', 'https://license.test/');
  vi.stubEnv('BULWARK_LICENSE_SYNC', '');
  vi.stubGlobal('fetch', vi.fn(async (url: URL, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push({ url: String(url), body });
    const result = answer(String(url), body);
    if (result instanceof Error) throw result;
    return new Response(JSON.stringify(result.json), { status: result.status ?? 200 });
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
  rmSync(dir, { recursive: true, force: true });
});

describe('GET /api/admin/license', () => {
  it('answers without a licence: the user count, the sync state and what a sync would report', async () => {
    const { res, body } = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(body.license).toBeNull();
    expect(body.invalid).toBe(false);
    expect(body.users).toEqual({ total: 263, active7d: 180, seats: null, over: 0 });
    expect(body.sync).toMatchObject({ enabled: true, source: 'file', setting: 'on', lastSyncAt: null });
    expect(body.notices).toEqual([]);
    expect(body.serverUrl).toBe('https://license.test');
    expect(body.reportPreview).toMatchObject({ schema: 1, version: '1.23.0', users: { total_90d: 263, active_7d: 180 } });
    expect(calls).toEqual([]);
  });

  it('shows the installed licence, but never its text', async () => {
    const text = await install();
    const { body, text: raw } = await get();
    expect(body.license).toMatchObject({
      id: 'lic_Abcdef0123456789', customer: 'Example GmbH', plan: 'standard', seats: 250,
      hosts: ['mail.example.org'], entitlements: ['advisories', 'lts', 'support'],
      validity: 'active', daysLeft: 200, testKey: true, hostCovered: true, cancelled: false, renews: false,
    });
    expect(body.users).toEqual({ total: 263, active7d: 180, seats: 250, over: 13 });
    expect(body.sync.lastSyncOk).toBe(true);
    const [, , payload, signature] = text.split('.');
    expect(raw).not.toContain(text);
    expect(raw).not.toContain(payload);
    expect(raw).not.toContain(signature);
    expect(raw).not.toContain('BWL1');
  });

  it('says when the panel is opened on a host the licence was not bought for', async () => {
    await install();
    expect((await get('webmail.other.example')).body.license?.hostCovered).toBe(false);
    expect((await get('MAIL.example.org:8443')).body.license?.hostCovered).toBe(true);
  });

  it('says the licence renews by itself only while the licence server says so and the sync gets through', async () => {
    await install();
    expect((await get()).body.license?.renews).toBe(false);

    answer = () => ({ json: { renews: true } });
    expect((await post({ action: 'sync-now' })).status).toBe(200);
    expect((await get()).body.license?.renews).toBe(true);

    // The renewed licence can't arrive with the sync off, so the date in the installed one counts again.
    expect((await post({ action: 'set-sync', enabled: false })).status).toBe(200);
    expect((await get()).body.license?.renews).toBe(false);
    expect((await post({ action: 'set-sync', enabled: true })).status).toBe(200);
    expect((await get()).body.license?.renews).toBe(true);

    answer = () => new Error('getaddrinfo ENOTFOUND license.test');
    await post({ action: 'sync-now' });
    expect((await get()).body.license?.renews).toBe(false);
  });

  it('shows a sync that was offered only a BWL1 licence for the installed BWL2 one as failed, with what to do', async () => {
    const hybrid = await makeHybridSigner('dev-pq');
    vi.stubEnv('BULWARK_LICENSE_PUBLIC_KEYS', `dev:${signer.key.publicKey},dev-pq:mldsa65-ed25519:${hybrid.key.publicKey}`);
    const v2 = await signLicenseV2(hybrid, {
      issuedAt: new Date(Date.now() - 30 * DAY).toISOString(),
      validFrom: new Date(Date.now() - 30 * DAY).toISOString(),
      validUntil: new Date(Date.now() + 20 * DAY).toISOString(),
    });
    await install(v2);
    answer = () => ({ json: { license: license({ validUntil: new Date(Date.now() + 400 * DAY).toISOString() }), renews: true } });
    const synced = await post({ action: 'sync-now' });
    expect(synced.status).toBe(502);
    expect(synced.body.error).toContain('only in the format for older versions of Bulwark');
    const { body } = await get();
    expect(stateFile().license).toBe(v2);
    expect(body.sync).toMatchObject({ lastSyncOk: false, lastSyncError: expect.stringContaining('download the licence file for older versions') });
    // The end date of the installed licence counts: the page warns 20 days ahead.
    expect(body.license).toMatchObject({ daysLeft: 20, renews: false });
  });

  it('installs a BWL2 licence file of 12 KB', async () => {
    const hybrid = await makeHybridSigner('dev-pq');
    vi.stubEnv('BULWARK_LICENSE_PUBLIC_KEYS', `dev:${signer.key.publicKey},dev-pq:mldsa65-ed25519:${hybrid.key.publicKey}`);
    const hosts = Array.from({ length: 30 }, (_, i) => `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.h${i}.example.org`);
    const v2 = await signLicenseV2(hybrid, { hosts, validUntil: new Date(Date.now() + 200 * DAY).toISOString() });
    const file = `# Bulwark licence
# For Bulwark 1.23.0 or later.
${v2}
`;
    expect(file.length).toBeGreaterThan(12 * 1024);
    expect((await post({ action: 'install', license: file })).status).toBe(200);
    expect(stateFile().license).toBe(v2);
  });

  it('reports an expired licence as expired, with the days since it ended', async () => {
    await install(license({ validUntil: new Date(Date.now() - 3 * DAY).toISOString() }));
    const { body } = await get();
    expect(body.license).toMatchObject({ validity: 'expired', daysLeft: -3 });
  });

  it('says an installed BWL1 licence past the cut-off is replaced by the next sync, and lets Sync now do it', async () => {
    cutoff.value = null;
    const hybrid = await makeHybridSigner('dev-pq');
    vi.stubEnv('BULWARK_LICENSE_PUBLIC_KEYS', `dev:${signer.key.publicKey},dev-pq:mldsa65-ed25519:${hybrid.key.publicKey}`);
    await install(license({ validUntil: new Date(Date.now() + 400 * DAY).toISOString() }));
    cutoff.value = new Date(Date.now() + 100 * DAY).toISOString().slice(0, 10);
    try {
      const before = (await get()).body;
      expect(before).toMatchObject({ license: null, invalid: true, invalidReason: 'bwl1-retired' });
      const v2 = await signLicenseV2(hybrid, {
        issuedAt: new Date(Date.now() - 30 * DAY).toISOString(),
        validFrom: new Date(Date.now() - 30 * DAY).toISOString(),
        validUntil: new Date(Date.now() + 400 * DAY).toISOString(),
      });
      answer = () => ({ json: { license: v2 } });
      expect((await post({ action: 'sync-now' })).status).toBe(200);
      expect((await get()).body).toMatchObject({ invalid: false, invalidReason: null, license: { validity: 'active' } });
    } finally {
      cutoff.value = null;
    }
  });

  it('marks a stored licence that no longer verifies, without showing it', async () => {
    await install();
    const { updateState } = await import('@/lib/license/state');
    await updateState((state) => { state.license = 'BWL1.dev.e30.AAAA'; });
    const { body, text } = await get();
    expect(body.license).toBeNull();
    expect(body.invalid).toBe(true);
    expect(body.invalidReason).toBe('signature');
    expect(body.settingsDamaged).toBe(false);
    cutoff.damaged = true;
    try {
      expect((await get()).body.settingsDamaged).toBe(true);
    } finally {
      cutoff.damaged = false;
    }
    expect(body.users).toMatchObject({ seats: null, over: 0 });
    expect(text).not.toContain('BWL1');
  });

  it('is for admins only', async () => {
    auth.ok = false;
    expect((await get()).res.status).toBe(401);
  });
});

describe('POST /api/admin/license', () => {
  it('refuses a request that is not from an admin', async () => {
    auth.ok = false;
    expect((await post({ action: 'install', license: license() })).status).toBe(401);
    expect(existsSync(path.join(dir, 'state.json'))).toBe(false);
    expect(calls).toEqual([]);
    expect(audits).toEqual([]);
  });

  it('refuses a missing or unknown action', async () => {
    expect((await post({})).status).toBe(400);
    expect((await post({ action: 'self-destruct' })).status).toBe(400);
    expect((await post('install')).status).toBe(400);
  });

  describe('install', () => {
    it('stores an uploaded licence, syncs once and logs whose it is', async () => {
      const text = license();
      const result = await post({ action: 'install', license: `# Bulwark licence\r\n${text}\r\n` });
      expect(result).toEqual({ status: 200, body: { ok: true, synced: true } });
      expect(stateFile().license).toBe(text);
      expect(calls.map((c) => c.url)).toEqual(['https://license.test/v1/sync']);
      expect(audits).toEqual([{
        action: 'license.install',
        detail: { licenseId: 'lic_Abcdef0123456789', plan: 'standard', customer: 'Example GmbH', testKey: true, synced: true },
      }]);
    });

    it('keeps the licence when the first sync fails', async () => {
      answer = () => new Error('getaddrinfo ENOTFOUND license.test');
      const text = license();
      const result = await post({ action: 'install', license: text });
      expect(result).toEqual({ status: 200, body: { ok: true, synced: false } });
      expect(stateFile().license).toBe(text);
    });

    it('refuses a licence that does not verify and says why', async () => {
      const result = await post({ action: 'install', license: signLicense(makeSigner('dev')) });
      expect(result.status).toBe(400);
      expect(result.body.error).toBe('The licence is damaged or was changed: its signature does not match.');
      expect(existsSync(path.join(dir, 'state.json')) ? stateFile().license : null).toBeNull();
      expect(calls).toEqual([]);
      expect(audits).toEqual([{ action: 'license.install', detail: { ok: false, reason: 'signature' } }]);
    });

    it.each([
      ['no licence', {}],
      ['an empty licence', { license: '  ' }],
      ['a licence that is not text', { license: { text: 'BWL1' } }],
    ])('refuses %s', async (_name, fields) => {
      expect((await post({ action: 'install', ...fields })).status).toBe(400);
      expect(existsSync(path.join(dir, 'state.json'))).toBe(false);
    });

    it('refuses more than a licence file can hold', async () => {
      const text = license();
      const padded = `${'# '.padEnd(8192 - text.length, 'x')}\n${text}`;
      expect(padded.length).toBe(8193);
      expect((await post({ action: 'install', license: padded })).status).toBe(400);
      expect(existsSync(path.join(dir, 'state.json'))).toBe(false);
      // One character less is a licence with a long comment.
      expect((await post({ action: 'install', license: padded.replace('x', '') })).status).toBe(200);
    });
  });

  describe('activate', () => {
    it('swaps the code for the licence, installs it and syncs once', async () => {
      const text = license();
      answer = (url) => ({ json: url.endsWith('/v1/activate') ? { license: text } : {} });
      const result = await post({ action: 'activate', code: '  bw-abcd-efgh-jklm ' });
      expect(result).toEqual({ status: 200, body: { ok: true, synced: true } });
      expect(calls.map((c) => c.url)).toEqual(['https://license.test/v1/activate', 'https://license.test/v1/sync']);
      expect(calls[0].body.code).toBe('BW-ABCD-EFGH-JKLM');
      expect(stateFile().license).toBe(text);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ action: 'license.activate', detail: { licenseId: 'lic_Abcdef0123456789', customer: 'Example GmbH' } });
      expect(JSON.stringify(audits)).not.toContain('BW-ABCD-EFGH-JKLM');
    });

    it.each([
      ['nothing', undefined],
      ['too short', 'BW-1234'],
      ['other characters', 'BW-ABCD_EFGH/JKLM'],
      ['a dash at the end', 'BW-ABCD-EFGH-'],
      ['too long', 'A'.repeat(41)],
      ['not text', 12345678],
    ])('refuses a code that is %s without asking the licence server', async (_name, code) => {
      expect((await post({ action: 'activate', code })).status).toBe(400);
      expect(calls).toEqual([]);
    });

    it('passes on the licence server\'s refusal as a 502, without the code in the log', async () => {
      answer = () => ({ status: 429, json: { error: 'Too many tries for BW-0000-0000-0000.' } });
      const result = await post({ action: 'activate', code: 'BW-0000-0000-0000' });
      expect(result).toEqual({ status: 502, body: { error: 'Too many tries for [code].' } });
      expect(audits).toEqual([{
        action: 'license.activate',
        detail: { ok: false, error: 'Too many tries for [code].', status: 429 },
      }]);
    });

    it('says a code is wrong, used up or expired when the licence server does not take it', async () => {
      answer = () => ({ status: 404, json: { error: 'This code is not known or was already used.' } });
      const result = await post({ action: 'activate', code: 'BW-0000-0000-0000' });
      expect(result.status).toBe(502);
      expect(result.body.error).toMatch(/wrong, used up or expired/);
    });

    it('says when the licence server cannot be reached', async () => {
      answer = () => new Error('fetch failed');
      const result = await post({ action: 'activate', code: 'BW-ABCD-EFGH-JKLM' });
      expect(result.status).toBe(502);
      expect(result.body.error).toMatch(/could not be reached.*Try again later.*fetch failed/);
    });

    it('answers 400 when what the licence server sent does not verify', async () => {
      answer = () => ({ json: { license: signLicense(makeSigner('other')) } });
      const result = await post({ action: 'activate', code: 'BW-ABCD-EFGH-JKLM' });
      expect(result.status).toBe(400);
      expect(stateFile().license).toBeNull();
    });

    it('answers 409 without a request when this server may not contact the licence server', async () => {
      mode.noThirdParty = true;
      const result = await post({ action: 'activate', code: 'BW-ABCD-EFGH-JKLM' });
      expect(result.status).toBe(409);
      expect(result.body.error).toContain('Upload the licence file instead');
      expect(calls).toEqual([]);
    });
  });

  describe('remove', () => {
    it('forgets the licence and logs whose it was', async () => {
      await install();
      expect(await post({ action: 'remove' })).toEqual({ status: 200, body: { ok: true } });
      expect(stateFile().license).toBeNull();
      expect((await get()).body.license).toBeNull();
      expect(audits).toEqual([{
        action: 'license.remove',
        detail: { licenseId: 'lic_Abcdef0123456789', plan: 'standard', customer: 'Example GmbH' },
      }]);
    });
  });

  describe('set-sync', () => {
    it('switches the daily sync off and on again', async () => {
      await install();
      expect((await post({ action: 'set-sync', enabled: false })).status).toBe(200);
      expect(stateFile().sync).toBe('off');
      expect((await get()).body.sync).toMatchObject({ enabled: false, source: 'file', setting: 'off' });
      expect(audits[0]).toMatchObject({ action: 'license.set-sync', detail: { licenseId: 'lic_Abcdef0123456789', from: 'on', to: 'off' } });

      expect((await post({ action: 'set-sync', enabled: true })).status).toBe(200);
      expect(stateFile().sync).toBe('on');
      expect(calls).toEqual([]);
    });

    it.each([['"off"', 'off'], ['1', 1], ['nothing', undefined]])('refuses %s for enabled', async (_name, enabled) => {
      expect((await post({ action: 'set-sync', enabled })).status).toBe(400);
      expect(existsSync(path.join(dir, 'state.json'))).toBe(false);
    });

    it('answers 409 when BULWARK_LICENSE_SYNC=off decides', async () => {
      await install();
      vi.stubEnv('BULWARK_LICENSE_SYNC', 'off');
      const result = await post({ action: 'set-sync', enabled: true });
      expect(result.status).toBe(409);
      expect(result.body.error).toContain('BULWARK_LICENSE_SYNC');
      expect((await post({ action: 'set-sync', enabled: false })).status).toBe(409);
      expect(stateFile().sync).toBe('on');
      expect(audits).toEqual([]);
      expect((await get()).body.sync).toMatchObject({ enabled: false, source: 'env', setting: 'on' });
    });

    it('answers 409 in the no-third-party mode', async () => {
      await install();
      mode.noThirdParty = true;
      const result = await post({ action: 'set-sync', enabled: false });
      expect(result.status).toBe(409);
      expect(result.body.error).toContain('NO_THIRD_PARTY_TRAFFIC');
      expect(stateFile().sync).toBe('on');
      expect((await get()).body.sync).toMatchObject({ enabled: false, source: 'no-third-party' });
    });
  });

  describe('sync-now', () => {
    it('syncs and says whether the licence was renewed', async () => {
      const text = await install();
      const renewed = license({ issuedAt: new Date().toISOString(), seats: 300 });
      answer = () => ({ json: { license: renewed } });
      expect(await post({ action: 'sync-now' })).toEqual({ status: 200, body: { ok: true, renewed: true } });
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe('https://license.test/v1/sync');
      expect(calls[0].body.license).toBe(text);
      expect(stateFile().license).toBe(renewed);
      expect((await get()).body.users).toMatchObject({ seats: 300, over: 0 });
      expect(audits).toEqual([{
        action: 'license.sync-now',
        detail: { licenseId: 'lic_Abcdef0123456789', plan: 'standard', customer: 'Example GmbH', ok: true, renewed: true, error: null },
      }]);
    });

    it('answers 502 with the reason when the licence server refuses', async () => {
      await install();
      answer = () => ({ status: 403, json: { error: 'This licence was revoked.' } });
      expect(await post({ action: 'sync-now' })).toEqual({ status: 502, body: { error: 'This licence was revoked.' } });
      expect((await get()).body.sync).toMatchObject({ lastSyncOk: false, lastSyncError: 'This licence was revoked.' });
    });

    it('answers 400 without a licence and 409 while the sync is off', async () => {
      expect((await post({ action: 'sync-now' })).status).toBe(400);
      await install();
      await post({ action: 'set-sync', enabled: false });
      expect((await post({ action: 'sync-now' })).status).toBe(409);
      expect(calls).toEqual([]);
    });
  });

  describe('support', () => {
    const form = { subject: 'Calendar', message: 'It does not load.\nSince Monday.', replyTo: 'admin@example.org', includeDiagnostics: true };

    it('sends the request and hands back the reference; the log holds neither subject nor message', async () => {
      const text = await install();
      answer = () => ({ json: { reference: 'BW-1042' } });
      expect(await post({ action: 'support', ...form })).toEqual({ status: 200, body: { ok: true, reference: 'BW-1042' } });
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe('https://license.test/v1/support');
      expect(calls[0].body).toMatchObject({
        license: text, subject: 'Calendar', message: 'It does not load.\nSince Monday.', reply_to: 'admin@example.org',
        diagnostics: { version: '1.23.0', users: { total_90d: 263 } },
      });
      expect(audits).toEqual([{
        action: 'license.support',
        detail: { licenseId: 'lic_Abcdef0123456789', plan: 'standard', customer: 'Example GmbH', ok: true, reference: 'BW-1042', includeDiagnostics: true },
      }]);
      const logged = JSON.stringify(audits);
      for (const secret of ['Calendar', 'It does not load', 'admin@example.org', text]) expect(logged).not.toContain(secret);
    });

    it('leaves the diagnostics out when the box is not ticked', async () => {
      await install();
      answer = () => ({ json: { reference: 'BW-1043' } });
      await post({ action: 'support', ...form, includeDiagnostics: false });
      expect(calls[0].body.diagnostics).toBeNull();
    });

    it.each([
      ['an empty subject', { subject: '   ' }],
      ['a subject of 201 characters', { subject: 's'.repeat(201) }],
      ['a subject of two lines', { subject: 'Calendar\nBcc: x@example.org' }],
      ['an empty message', { message: '' }],
      ['a message of 10001 characters', { message: 'm'.repeat(10_001) }],
      ['no reply address', { replyTo: '' }],
      ['a reply address that is not one', { replyTo: 'admin at example.org' }],
      ['a reply address of 255 characters', { replyTo: `${'a'.repeat(60)}@${'b'.repeat(190)}.org` }],
      ['a message that is not text', { message: ['x'] }],
      ['includeDiagnostics that is not a boolean', { includeDiagnostics: 'yes' }],
    ])('refuses %s', async (_name, fields) => {
      await install();
      expect((await post({ action: 'support', ...form, ...fields })).status).toBe(400);
      expect(calls).toEqual([]);
    });

    it('takes a subject of 200 and a message of 10000 characters', async () => {
      await install();
      answer = () => ({ json: { reference: 'BW-1044' } });
      expect((await post({ action: 'support', ...form, subject: 's'.repeat(200), message: 'm'.repeat(10_000) })).status).toBe(200);
    });

    it('answers 400 without a licence and 403 when the licence has no support', async () => {
      expect((await post({ action: 'support', ...form })).status).toBe(400);
      await install(license({ plan: 'community', seats: null, entitlements: ['advisories'] }));
      expect((await post({ action: 'support', ...form })).status).toBe(403);
      expect(calls).toEqual([]);
    });

    it('answers 502 with the reason when the licence server refuses', async () => {
      await install();
      answer = () => ({ status: 429, json: { error: 'Too many requests today.' } });
      expect(await post({ action: 'support', ...form })).toEqual({ status: 502, body: { error: 'Too many requests today.' } });
      expect(audits[0].detail).toMatchObject({ ok: false, reference: null, status: 429 });
    });
  });
});

describe('POST /api/admin/license: the admin says yes first', () => {
  const OTHER = 'lic_Zyxwvu9876543210';

  it('asks before a licence with another id takes the installed one\'s place, not before a renewal', async () => {
    const before = await install();
    const other = license({ id: OTHER, customer: 'Somebody Else' });
    const asked = await post({ action: 'install', license: other });
    expect(asked.body.confirm).toMatchObject({ license: { id: OTHER, customer: 'Somebody Else' }, current: { id: 'lic_Abcdef0123456789' }, replaces: true });
    expect(stateFile().license).toBe(before.trim());

    const renewed = license({ customer: 'Renewed' });
    expect((await post({ action: 'install', license: renewed })).body.confirm).toBeUndefined();
    expect((await post({ action: 'install', license: other, confirm: OTHER })).body.confirm).toBeUndefined();
    expect(stateFile().license).toBe(other.trim());
  });

  it.each(['link', 'mail'])('asks before a first licence that comes through a %s', async (via) => {
    const asked = await post({ action: 'install', license: license(), via });
    expect(asked.body.confirm).toMatchObject({ replaces: false, current: null });
    expect((await get()).body.license).toBeNull();
  });

  /** A licence server that can show whose licence a code is for. */
  const previewing = (text: string, shown: Record<string, unknown> = {}) => (url: string, body: Record<string, unknown>) => {
    if (!url.endsWith('/v1/activate')) return { json: {} };
    const payload = JSON.parse(Buffer.from(text.split('.')[2], 'base64url').toString('utf8')) as License;
    const { id, customer, plan, hosts, validUntil } = payload;
    return { json: body.preview ? { preview: { id, customer, plan, hosts, validUntil, ...shown } } : { license: text } };
  };
  const yes = { action: 'activate', code: 'BW-ABCD-EFGH-JKLM', via: 'link', confirm: 'lic_Abcdef0123456789', shown: { customer: 'Example GmbH', hosts: ['mail.example.org'] } };
  const activations = () => calls.filter((c) => c.url.endsWith('/v1/activate')).map((c) => c.body.preview);

  it('uses the code up only after the yes', async () => {
    const text = license();
    answer = previewing(text);
    const asked = await post({ action: 'activate', code: 'BW-ABCD-EFGH-JKLM', via: 'link' });
    expect(asked.body.confirm).toMatchObject({ license: { customer: 'Example GmbH', hosts: ['mail.example.org'] }, hostCovered: true });
    expect(asked.body.license).toBeUndefined();
    expect(activations()).toEqual([true]);

    calls.length = 0;
    expect((await post(yes)).body).toMatchObject({ ok: true });
    expect(activations()).toEqual([true, undefined]);
    expect(stateFile().license).toBe(text.trim());
  });

  it.each([
    ['id', { id: 'lic_Zyxwvu9876543210' }],
    ['customer', { customer: 'Somebody Else' }],
    ['hosts', { hosts: ['other.example.org'] }],
  ])('does not install a licence whose %s is not the one shown', async (_field, other) => {
    // The look matches what was shown; the licence that then arrives does not.
    answer = previewing(license(other));
    const look = answer;
    answer = (url, body) => (body.preview ? previewing(license())(url, body) : look(url, body));
    const result = await post(yes);
    expect(result.status).toBe(502);
    expect(result.body.error).toMatch(/another licence than the one it showed.*nothing was installed/i);
    expect((await get()).body.license).toBeNull();
  });

  it('keeps the code when what it is for changed since the admin looked', async () => {
    answer = previewing(license(), { customer: 'Somebody Else' });
    const result = await post(yes);
    expect(result.body.error).toMatch(/not the one you were shown/);
    expect(activations()).toEqual([true]);
  });

  it('hands the licence to the page when the licence server used the code up', async () => {
    const text = license();
    answer = () => ({ json: { license: text } });
    const asked = await post({ action: 'activate', code: 'BW-ABCD-EFGH-JKLM', via: 'link' });
    expect(asked.body).toMatchObject({ license: text, confirm: { license: { id: 'lic_Abcdef0123456789' } } });
    expect((await get()).body.license).toBeNull();
    expect(calls).toHaveLength(1);

    // The yes installs that text, without asking the licence server for the used code again.
    expect((await post({ action: 'install', license: asked.body.license, confirm: 'lic_Abcdef0123456789' })).body).toMatchObject({ ok: true });
    expect(activations()).toEqual([true]);
    expect((await get()).body.license).toMatchObject({ id: 'lic_Abcdef0123456789' });
  });
});
