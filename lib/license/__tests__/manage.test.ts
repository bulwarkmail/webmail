// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeHybridSigner, makeSigner, signLicense, signLicenseV2 } from './helpers';
import type { LicenseStateFile } from '../types';

const mode = vi.hoisted(() => ({ noThirdParty: false }));
// The BWL1 cut-off as a release would set it; null like the shipped constant unless a test sets it.
const cutoff = vi.hoisted(() => ({ value: null as string | null }));
vi.mock('../key', async (importOriginal) => {
  const real = await importOriginal<typeof import('../key')>();
  return {
    ...real,
    verifyLicense: (input: string, keys: Parameters<typeof real.verifyLicense>[1] = {}) => real.verifyLicense(input, { bwl1AcceptedUntil: cutoff.value, ...keys }),
    bwl1Cutoff: () => cutoff.value,
  };
});
vi.mock('@/lib/admin/third-party-mode', () => ({ isNoThirdPartyTrafficOn: async () => mode.noThirdParty }));
vi.mock('@/lib/telemetry/payload', () => ({
  instanceFacts: async () => ({
    version: '1.23.0', build: 'release', platform: 'docker', node_version: '22.0.0', os_family: 'linux',
    stalwart_version: '1.0.2', features: { calendar: true, files: false }, extensions_installed: 3, themes_installed: 1,
  }),
}));
vi.mock('@/lib/telemetry/login-tracker', () => ({ getLoginCounts: async () => ({ total: 263, active7d: 180 }) }));

const signer = makeSigner('dev');
let dir: string;
let calls: { url: string; body: Record<string, unknown> }[];
let answer: (url: string, body: Record<string, unknown>) => { status?: number; json: unknown } | Error;

function stateFile(): LicenseStateFile {
  return JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8')) as LicenseStateFile;
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-license-'));
  mode.noThirdParty = false;
  cutoff.value = null;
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

describe('installLicense', () => {
  it('stores a licence that verifies and makes an installation id', async () => {
    const { installLicense } = await import('../manage');
    const text = signLicense(signer);
    const result = await installLicense(`# Bulwark licence\n${text}\n`);
    expect(result).toMatchObject({ ok: true, testKey: true });
    const state = stateFile();
    expect(state.license).toBe(text);
    expect(state.installationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls).toEqual([]);
  });

  it('refuses a licence that does not verify and keeps the installed one', async () => {
    const { installLicense } = await import('../manage');
    const text = signLicense(signer);
    await installLicense(text);
    const result = await installLicense(signLicense(makeSigner('dev')));
    expect(result).toMatchObject({ ok: false, reason: 'signature' });
    expect(stateFile().license).toBe(text);
  });
});

describe('BWL2 licences', () => {
  it('tells the admin what to do with a BWL2 licence this version has no key for', async () => {
    const { installLicense } = await import('../manage');
    const result = await installLicense(await signLicenseV2(await makeHybridSigner('2027-1')));
    expect(result).toEqual({
      ok: false,
      reason: 'needs-update',
      error: 'This licence needs a newer version of Bulwark. Update Bulwark, or download the licence for older versions from the licence portal and upload that one.',
    });
  });

  it('takes the BWL2 text of the installed BWL1 licence from a sync and sends both key ids', async () => {
    const hybrid = await makeHybridSigner('dev-pq');
    vi.stubEnv('BULWARK_LICENSE_PUBLIC_KEYS', `dev:${signer.key.publicKey},dev-pq:mldsa65-ed25519:${hybrid.key.publicKey}`);
    const v1 = signLicense(signer);
    const v2 = await signLicenseV2(hybrid);
    answer = () => ({ json: { license: v2 } });
    const { installLicense, syncOnce } = await import('../manage');
    await installLicense(v1);
    expect(await syncOnce()).toEqual({ ok: true, renewed: true });
    // Only the built-in key ids go to the licence server, never the test keys from the environment.
    expect(calls[0].body.license_keys).toEqual(['2026-1']);
    expect(stateFile().license).toBe(v2);
  });

  it('never swaps an installed BWL2 licence for a BWL1 one, even a newer one', async () => {
    const hybrid = await makeHybridSigner('dev-pq');
    vi.stubEnv('BULWARK_LICENSE_PUBLIC_KEYS', `dev:${signer.key.publicKey},dev-pq:mldsa65-ed25519:${hybrid.key.publicKey}`);
    const v2 = await signLicenseV2(hybrid);
    answer = () => ({ json: { license: signLicense(signer, { issuedAt: '2027-12-01T00:00:00.000Z', validUntil: '2028-12-15T00:00:00.000Z' }) } });
    const { installLicense, syncOnce } = await import('../manage');
    await installLicense(v2);
    const { OLDER_FORMAT_ERRORS } = await import('../manage');
    // Kept, but not silently: the sync counts as failed and says what to do.
    expect(await syncOnce()).toEqual({ ok: false, error: OLDER_FORMAT_ERRORS.unknown });
    expect(stateFile()).toMatchObject({ license: v2, lastSyncOk: false, lastSyncError: OLDER_FORMAT_ERRORS.unknown });
    expect(OLDER_FORMAT_ERRORS.unknown).toContain('download the licence file for older versions from the licence portal');
    // The server says why, and the text follows: wait for the server, or update Bulwark.
    const offered = answer;
    answer = (url, body) => ({ ...(offered(url, body) as { json: Record<string, unknown> }), json: { ...((offered(url, body) as { json: Record<string, unknown> }).json), bwl1_reason: 'degraded' } });
    expect(await syncOnce()).toEqual({ ok: false, error: OLDER_FORMAT_ERRORS.degraded });
    expect(OLDER_FORMAT_ERRORS.degraded).toContain('once the licence server is fixed');
    answer = (url, body) => ({ json: { ...((offered(url, body) as { json: Record<string, unknown> }).json), bwl1_reason: 'key-retired' } });
    expect(await syncOnce()).toEqual({ ok: false, error: OLDER_FORMAT_ERRORS['key-retired'] });
    expect(OLDER_FORMAT_ERRORS['key-retired']).toContain('Update Bulwark');
    // A renewed BWL2 licence is taken, and the sync is fine again.
    const renewed = await signLicenseV2(hybrid, { issuedAt: '2027-12-01T00:00:00.000Z', validUntil: '2028-12-15T00:00:00.000Z' });
    answer = () => ({ json: { license: renewed } });
    expect(await syncOnce()).toEqual({ ok: true, renewed: true });
    expect(stateFile()).toMatchObject({ license: renewed, lastSyncOk: true, lastSyncError: null });
  });
});

describe('activateWithCode', () => {
  it('swaps the code for a licence and installs it', async () => {
    const text = signLicense(signer);
    answer = () => ({ json: { license: text } });
    const { activateWithCode } = await import('../manage');
    expect(await activateWithCode('BW-ABCD-EFGH-JKLM', async () => true)).toMatchObject({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://license.test/v1/activate');
    // license_keys: the key ids this instance verifies with, so the server hands out a format it reads.
    expect(calls[0].body).toEqual({
      code: 'BW-ABCD-EFGH-JKLM', preview: true, installation_id: stateFile().installationId, license_keys: ['2026-1'], bwl1_accepted_until: null,
    });
    expect(stateFile().license).toBe(text);
  });

  it('passes on the server\'s refusal', async () => {
    answer = () => ({ status: 429, json: { error: 'Too many requests.' } });
    const { activateWithCode } = await import('../manage');
    expect(await activateWithCode('BW-0000-0000-0000', async () => true)).toEqual({
      ok: false, error: 'Too many requests.', status: 429,
    });
    expect(stateFile().license).toBeNull();
  });

  it('does not install what the server sends when it does not verify', async () => {
    answer = () => ({ json: { license: signLicense(makeSigner('other')) } });
    const { activateWithCode } = await import('../manage');
    expect(await activateWithCode('BW-ABCD-EFGH-JKLM', async () => true)).toMatchObject({ ok: false, reason: 'unknown-key' });
    expect(stateFile().license).toBeNull();
  });

  it('makes no request in the no-third-party mode', async () => {
    mode.noThirdParty = true;
    const { activateWithCode } = await import('../manage');
    expect((await activateWithCode('BW-ABCD-EFGH-JKLM', async () => true)).ok).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe('syncOnce', () => {
  it('sends this version\'s cut-off with the sync and the activation', async () => {
    cutoff.value = '2030-06-30';
    const text = signLicense(signer, { validUntil: '2030-06-30T00:00:00.000Z' });
    answer = (url) => ({ json: url.endsWith('/v1/activate') ? { license: text } : {} });
    const { activateWithCode, syncOnce } = await import('../manage');
    expect((await activateWithCode('BW-ABCD-EFGH-JKLM', async () => true)).ok).toBe(true);
    await syncOnce();
    expect(calls.map((c) => [c.url, c.body.bwl1_accepted_until, c.body.license_keys])).toEqual([
      ['https://license.test/v1/activate', '2030-06-30', ['2026-1']],
      ['https://license.test/v1/sync', '2030-06-30', ['2026-1']],
    ]);
  });

  it('reports exact usage under the licence and stores the notices', async () => {
    const text = signLicense(signer);
    answer = () => ({
      json: {
        license: text,
        notices: [
          { id: 'sec-2027-01', kind: 'security-release', text: 'A security release is planned.', date: '2027-01-12', url: 'https://bulwarkmail.org/x' },
          { id: 'bad', kind: 'info', text: 'x', url: 'javascript:alert(1)' },
          { id: 'worse', kind: 'script', text: 'x' },
        ],
      },
    });
    const { installLicense, syncOnce } = await import('../manage');
    await installLicense(text);
    expect(await syncOnce()).toEqual({ ok: true, renewed: false });

    expect(calls[0].url).toBe('https://license.test/v1/sync');
    expect(calls[0].body.license).toBe(text);
    expect(calls[0].body.installation_id).toBe(stateFile().installationId);
    expect(calls[0].body.license_keys).toEqual(['2026-1']);
    expect(calls[0].body.report).toMatchObject({
      schema: 1, version: '1.23.0', stalwart_version: '1.0.2', users: { total_90d: 263, active_7d: 180 },
    });

    const state = stateFile();
    expect(state.lastSyncOk).toBe(true);
    expect(state.notices).toEqual([
      { id: 'sec-2027-01', kind: 'security-release', text: 'A security release is planned.', date: '2027-01-12', url: 'https://bulwarkmail.org/x' },
      { id: 'bad', kind: 'info', text: 'x', date: null, url: null },
    ]);
  });

  it('takes a renewed licence for the same id', async () => {
    const text = signLicense(signer);
    const renewed = signLicense(signer, { issuedAt: '2027-12-01T00:00:00.000Z', validUntil: '2028-12-15T00:00:00.000Z', seats: 300 });
    answer = () => ({ json: { license: renewed } });
    const { installLicense, syncOnce } = await import('../manage');
    await installLicense(text);
    expect(await syncOnce()).toEqual({ ok: true, renewed: true });
    expect(stateFile().license).toBe(renewed);
  });

  it('keeps the installed licence when the server sends another id, an older one or a forged one, and says so', async () => {
    const text = signLicense(signer);
    const { installLicense, syncOnce, refusedRenewalError } = await import('../manage');
    await installLicense(text);
    for (const [other, reason] of [
      [signLicense(signer, { id: 'lic_Zzzzzzzz99999999' }), 'other'],
      [signLicense(signer, { issuedAt: '2026-01-01T00:00:00.000Z', validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2026-06-01T00:00:00.000Z' }), 'other'],
      [signLicense(makeSigner('dev'), { seats: 99999 }), 'signature'],
    ] as const) {
      answer = () => ({ json: { license: other } });
      const error = refusedRenewalError(reason);
      expect(await syncOnce()).toEqual({ ok: false, error });
      expect(stateFile()).toMatchObject({ license: text, lastSyncOk: false, lastSyncError: error });
    }
    expect(refusedRenewalError('signature')).toContain('its signature does not match');
  });

  it('records a renewal refused by the BWL1 cut-off as a failed sync', async () => {
    cutoff.value = '2027-06-30';
    const text = signLicense(signer, { validUntil: '2027-06-30T12:00:00.000Z' });
    const { installLicense, syncOnce, refusedRenewalError } = await import('../manage');
    expect((await installLicense(text)).ok).toBe(true);
    answer = () => ({ json: { license: signLicense(signer, { issuedAt: '2027-06-01T00:00:00.000Z', validUntil: '2028-06-30T00:00:00.000Z' }) } });
    expect(await syncOnce()).toEqual({ ok: false, error: refusedRenewalError('bwl1-retired') });
    expect(stateFile()).toMatchObject({ license: text, lastSyncOk: false });
    // An upload past the cut-off says where to get the current file, and what to do when the portal can't help.
    expect(await installLicense(signLicense(signer, { validUntil: '2028-06-30T00:00:00.000Z' }))).toEqual({
      ok: false,
      reason: 'bwl1-retired',
      error: 'This licence file is in a format this version of Bulwark no longer accepts. Sync with the licence server, or download the current licence file from the licence portal and upload it. '
        + 'If the portal offers only the file for older versions, update Bulwark first.',
    });
  });

  it('records a failed sync when the server answers an installed BWL1 past the cut-off with the same BWL1', async () => {
    const v1 = signLicense(signer);
    const { installLicense, syncOnce, RETIRED_NOT_REPLACED } = await import('../manage');
    expect((await installLicense(v1)).ok).toBe(true);
    cutoff.value = '2027-06-30';
    answer = () => ({ json: { license: v1 } });
    expect(await syncOnce()).toEqual({ ok: false, error: RETIRED_NOT_REPLACED.other });
    expect(stateFile()).toMatchObject({ license: v1, lastSyncOk: false, lastSyncError: RETIRED_NOT_REPLACED.other });
    expect(RETIRED_NOT_REPLACED.other).toContain('update Bulwark first');
    // While the licence server's key is broken, the text says to wait for it.
    answer = () => ({ json: { license: v1, bwl1_reason: 'degraded' } });
    expect(await syncOnce()).toEqual({ ok: false, error: RETIRED_NOT_REPLACED.degraded });
    // Without the cut-off the same answer is a plain successful sync.
    cutoff.value = null;
    answer = () => ({ json: { license: v1 } });
    expect(await syncOnce()).toEqual({ ok: true, renewed: false });
  });

  it('syncs an installed BWL1 licence past the cut-off and takes the BWL2 licence the server answers with', async () => {
    const hybrid = await makeHybridSigner('dev-pq');
    vi.stubEnv('BULWARK_LICENSE_PUBLIC_KEYS', `dev:${signer.key.publicKey},dev-pq:mldsa65-ed25519:${hybrid.key.publicKey}`);
    const v1 = signLicense(signer);
    const { installLicense, syncOnce } = await import('../manage');
    expect((await installLicense(v1)).ok).toBe(true);
    // A release with the cut-off: the installed BWL1 runs past it.
    cutoff.value = '2027-06-30';
    const { verifyLicense } = await import('../key');
    expect(await verifyLicense(v1)).toEqual({ ok: false, reason: 'bwl1-retired' });
    const v2 = await signLicenseV2(hybrid);
    answer = () => ({ json: { license: v2 } });
    expect(await syncOnce()).toEqual({ ok: true, renewed: true });
    expect(calls[0].body.license).toBe(v1);
    expect(stateFile()).toMatchObject({ license: v2, lastSyncOk: true });
  });

  it('records a failure and keeps the licence', async () => {
    const text = signLicense(signer);
    const { installLicense, syncOnce } = await import('../manage');
    await installLicense(text);
    answer = () => new Error('getaddrinfo ENOTFOUND license.test');
    expect(await syncOnce()).toEqual({ ok: false, error: 'getaddrinfo ENOTFOUND license.test' });
    const state = stateFile();
    expect(state.license).toBe(text);
    expect(state.lastSyncOk).toBe(false);
    expect(state.lastSyncError).toBe('getaddrinfo ENOTFOUND license.test');
  });

  it('notes that the subscription renews by itself, and forgets it when the server stops saying so', async () => {
    const { installLicense, syncOnce } = await import('../manage');
    await installLicense(signLicense(signer));
    expect(stateFile().renews).toBe(false);
    answer = () => ({ json: { renews: true } });
    await syncOnce();
    expect(stateFile().renews).toBe(true);
    answer = () => ({ json: {} });
    await syncOnce();
    expect(stateFile().renews).toBe(false);
  });

  it('starts a newly installed licence without the note', async () => {
    const { installLicense, syncOnce } = await import('../manage');
    await installLicense(signLicense(signer));
    answer = () => ({ json: { renews: true } });
    await syncOnce();
    await installLicense(signLicense(signer));
    expect(stateFile().renews).toBe(false);
  });

  it('marks a cancelled subscription', async () => {
    const { installLicense, syncOnce } = await import('../manage');
    await installLicense(signLicense(signer));
    answer = () => ({ json: { cancelled: true } });
    await syncOnce();
    expect(stateFile().cancelled).toBe(true);
  });

  it.each([
    ['the admin switched sync off', async () => {
      const { updateState } = await import('../state');
      await updateState((state) => { state.sync = 'off'; });
    }],
    ['BULWARK_LICENSE_SYNC=off', async () => { vi.stubEnv('BULWARK_LICENSE_SYNC', 'off'); }],
    ['the no-third-party mode is on', async () => { mode.noThirdParty = true; }],
  ])('sends nothing when %s', async (_name, switchOff) => {
    const { installLicense, syncOnce } = await import('../manage');
    await installLicense(signLicense(signer));
    await switchOff();
    expect(await syncOnce()).toEqual({ ok: false, error: 'sync is off' });
    expect(calls).toEqual([]);
  });

  it('sends nothing without a licence', async () => {
    const { syncOnce } = await import('../manage');
    expect(await syncOnce()).toEqual({ ok: false, error: 'no licence' });
    expect(calls).toEqual([]);
  });
});

describe('sendSupportRequest', () => {
  const request = { subject: 'Calendar', message: 'It does not load.', replyTo: 'admin@example.org' };

  it('sends the request with diagnostics only when asked', async () => {
    answer = () => ({ json: { reference: 'BW-1042' } });
    const { installLicense, sendSupportRequest } = await import('../manage');
    await installLicense(signLicense(signer));

    expect(await sendSupportRequest({ ...request, includeDiagnostics: false })).toEqual({ ok: true, reference: 'BW-1042' });
    expect(calls[0].url).toBe('https://license.test/v1/support');
    expect(calls[0].body).toMatchObject({ subject: 'Calendar', reply_to: 'admin@example.org', diagnostics: null });

    await sendSupportRequest({ ...request, includeDiagnostics: true });
    expect(calls[1].body.diagnostics).toMatchObject({ version: '1.23.0', users: { total_90d: 263 } });
  });

  it('refuses without the support entitlement', async () => {
    const { installLicense, sendSupportRequest } = await import('../manage');
    await installLicense(signLicense(signer, { plan: 'community', seats: null, entitlements: ['advisories'] }));
    expect((await sendSupportRequest({ ...request, includeDiagnostics: false })).ok).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe('removeLicense', () => {
  it('forgets the licence but keeps the installation id', async () => {
    const { installLicense, removeLicense } = await import('../manage');
    await installLicense(signLicense(signer));
    const id = stateFile().installationId;
    await removeLicense();
    expect(stateFile()).toMatchObject({ license: null, installationId: id, notices: [] });
  });
});
