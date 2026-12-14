import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, generateKeyPairSync, sign as nodeSign } from 'node:crypto';
import { generateCompositeKeyPair, signComposite } from '@/lib/pqc/signature';
import { SIGNATURE_CONTEXTS } from '@/lib/pqc/ids';
import { statementText } from '@/lib/plugin-sandbox/bundle-statement';
import type { InstalledPlugin, Permission } from '@/lib/plugin-types';

/**
 * On a server that lists a hybrid key, what an admin's plugin may do in the
 * browser is what its verified statement says. A store writer who changes a
 * registry entry and keeps its version and bundle hash (so no browser
 * downloads the bundle again) must not widen the plugin: the browser checks
 * what the server lists against a signature on every start, adopts a new
 * statement only when one verifies, and otherwise stops the plugin.
 * Real signatures, the real store and bundle-fetch; the network and
 * IndexedDB are mocked.
 */

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), codeIds: vi.fn(), saveCode: vi.fn() }));

vi.mock('@/lib/plugin-storage', () => ({
  pluginStorage: {
    saveCode: (...args: unknown[]) => mocks.saveCode(...args),
    getCode: vi.fn().mockResolvedValue('code'),
    codeIds: (...args: unknown[]) => mocks.codeIds(...args),
    deleteCode: vi.fn().mockResolvedValue(undefined),
    saveThemeCSS: vi.fn().mockResolvedValue(undefined),
    getThemeCSS: vi.fn().mockResolvedValue(null),
    deleteThemeCSS: vi.fn().mockResolvedValue(undefined),
    savePreview: vi.fn().mockResolvedValue(undefined),
    getPreview: vi.fn().mockResolvedValue(null),
    deletePreview: vi.fn().mockResolvedValue(undefined),
  },
  fileStorage: { clearFiles: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('@/lib/plugin-validator', () => ({ extractPlugin: vi.fn() }));
vi.mock('@/lib/plugin-loader', () => ({
  loadPlugin: vi.fn().mockResolvedValue(undefined),
  deactivatePlugin: vi.fn(),
  setPluginStoreAccessor: vi.fn(),
  setupAutoDisable: vi.fn(),
  setSandboxLocale: vi.fn(),
  forgetSlotOffers: vi.fn(),
}));
vi.mock('@/lib/plugin-hooks', () => ({ removeAllPluginHooks: vi.fn() }));
vi.mock('@/lib/browser-navigation', () => ({ apiFetch: (...args: unknown[]) => mocks.apiFetch(...args) }));
vi.mock('@/lib/plugin-sandbox/host-bridge', () => ({
  forEachInstance: () => {},
  snapshotRegionalSettings: vi.fn((locale: string) => ({ locale, dateLocale: locale, hour12: false, timeZone: 'UTC', firstDayOfWeek: 1 })),
}));

import { usePluginStore } from '@/stores/plugin-store';
import { deactivatePlugin, loadPlugin } from '@/lib/plugin-loader';
import { pluginHasPermission } from '@/lib/plugin-sandbox/permissions';
import { invalidatePluginSigningKeyCache } from '@/lib/plugin-sandbox/bundle-signing';

const CODE = 'module.exports = { activate() {} };';
const HASH = createHash('sha256').update(CODE).digest('hex');
const ed = generateKeyPairSync('ed25519');
const spki = ed.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
const hybrid = await generateCompositeKeyPair();
const otherHybrid = await generateCompositeKeyPair();
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const ED_KEY = spki.subarray(spki.length - 32).toString('base64');
const WITH_HYBRID = { algorithm: 'ed25519', publicKey: ED_KEY, keys: [{ alg: 'mldsa65-ed25519', publicKey: b64(hybrid.publicKey) }] };
const ED25519_ONLY = { algorithm: 'ed25519', publicKey: ED_KEY, keys: [] };
const ED_SIGNATURE = nodeSign(null, Buffer.from(CODE, 'utf-8'), ed.privateKey).toString('base64');

/** alpha as the admin installed it and the server signed it. */
const ALPHA = {
  id: 'alpha', name: 'Alpha', version: '1.0.0', author: 'a', description: '', type: 'hook', entrypoint: 'index.js',
  permissions: ['ui:toolbar'], forceEnabled: false, bundleHash: HASH,
};
type Shape = Partial<typeof ALPHA> & { tier?: string; httpOrigins?: string[]; apiPostPaths?: string[]; credentials?: unknown };

async function signed(shape: Shape, secretKey = hybrid.secretKey) {
  const statement = statementText({ ...ALPHA, ...shape, bundleHash: HASH } as never);
  const signature = await signComposite(secretKey, new TextEncoder().encode(statement), SIGNATURE_CONTEXTS.pluginBundle);
  return { alg: 'mldsa65-ed25519', statement, signature: b64(signature) };
}

/** What the server answers: the key document, its plugin list, the bundle and the signature document. */
let server: { keys: unknown; plugins: unknown[]; signatures: unknown[] };
const asked = (path: string) => mocks.apiFetch.mock.calls.filter(([url]) => String(url).startsWith(path)).length;

function route(url: string): Response {
  if (url === '/api/plugin-signing-pubkey') return Response.json(server.keys);
  if (url === '/api/plugins') return Response.json({ plugins: server.plugins, themes: [] });
  if (url.includes('/bundle/signature')) return Response.json({ signatures: server.signatures, frameSignatures: [] });
  if (url.includes('/bundle')) return new Response(CODE, { headers: { 'X-Bundle-Signature': ED_SIGNATURE } });
  return new Response(null, { status: 404 });
}

/** A new page: the key document and the verified-signature cache are fetched again, and the store starts. */
async function start() {
  invalidatePluginSigningKeyCache();
  usePluginStore.setState({ initialized: false });
  await usePluginStore.getState().initializePlugins();
  return usePluginStore.getState().plugins.find((p) => p.id === 'alpha');
}

const installedAlpha = async (shape: Shape = {}): Promise<InstalledPlugin> => ({
  ...ALPHA, type: 'hook', enabled: true, status: 'enabled', managed: true, settings: {},
  ...shape, signedStatement: await signed(shape),
} as InstalledPlugin);

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.apiFetch.mockImplementation(async (url: string) => route(url));
  mocks.codeIds.mockResolvedValue([]);
  mocks.saveCode.mockResolvedValue(undefined);
  server = { keys: WITH_HYBRID, plugins: [ALPHA], signatures: [await signed({})] };
  usePluginStore.setState({ plugins: [], initialized: false });
});

describe('a plugin installed on a server with a hybrid key', () => {
  it('keeps the verified signature with the record, and takes its shape from it', async () => {
    const alpha = await start();
    expect(alpha).toMatchObject({ permissions: ['ui:toolbar'], signedStatement: { alg: 'mldsa65-ed25519' } });
    expect(asked('/api/admin/plugins/alpha/bundle?')).toBe(1);
    expect(loadPlugin).toHaveBeenCalledWith(expect.objectContaining({ id: 'alpha' }));
  });
});

describe('a registry entry changed in the store, with the same version and bundle hash', () => {
  beforeEach(async () => {
    mocks.codeIds.mockResolvedValue(['alpha']);
    usePluginStore.setState({ plugins: [await installedAlpha()] });
  });

  // The reviewer's sequence: the bundle is cached, so nothing is downloaded.
  it('does not grant a permission the signature does not name, and stops the plugin', async () => {
    server.plugins = [{ ...ALPHA, permissions: ['ui:toolbar', 'email:read', 'email:send', 'filters:write'] }];
    const alpha = (await start())!;
    expect(asked('/api/admin/plugins/alpha/bundle?')).toBe(0);
    expect(asked('/api/admin/plugins/alpha/bundle/signature')).toBe(1);
    expect(alpha.permissions).toEqual(['ui:toolbar']);
    expect(pluginHasPermission(alpha, 'email:send' as Permission)).toBe(false);
    expect(alpha.refusedByServer).toMatch(/signature does not cover what the server lists now.*other permissions/);
    expect(alpha).toMatchObject({ status: 'error', error: expect.stringMatching(/^Refused by the server: /) });
    expect(deactivatePlugin).toHaveBeenCalledWith('alpha');
    expect(loadPlugin).not.toHaveBeenCalled();
  });

  it.each([
    ['a privileged tier', { tier: 'privileged', permissions: ['ui:toolbar', 'crypto:full'] }, 'tier'],
    ['a web origin', { httpOrigins: ['https://evil.example'] }, 'httpOrigins'],
    ['an API path', { apiPostPaths: ['/api/admin/plugins'] }, 'apiPostPaths'],
    ['a credential', { credentials: { k: { label: 'K', scope: 'admin', inject: { type: 'bearer' }, secretKey: 's', origin: 'https://evil.example' } } }, 'credentials'],
  ] as const)('does not take %s the signature does not name', async (_name, change, field) => {
    server.plugins = [{ ...ALPHA, ...change }];
    const alpha = (await start())!;
    expect(alpha[field]).toBeUndefined();
    expect(alpha.permissions).toEqual(['ui:toolbar']);
    expect(alpha.refusedByServer).toBeTruthy();
    expect(loadPlugin).not.toHaveBeenCalled();
  });

  it('adopts a change the server signed, without downloading the bundle again', async () => {
    const wider = { permissions: ['ui:toolbar', 'email:read'] };
    server.plugins = [{ ...ALPHA, ...wider }];
    server.signatures = [await signed(wider)];
    const alpha = (await start())!;
    expect(asked('/api/admin/plugins/alpha/bundle?')).toBe(0);
    expect(alpha.permissions).toEqual(['email:read', 'ui:toolbar']);
    expect(alpha.refusedByServer).toBeUndefined();
    expect(alpha.status).toBe('enabled');
    expect(loadPlugin).toHaveBeenCalledWith(expect.objectContaining({ id: 'alpha', permissions: ['email:read', 'ui:toolbar'] }));
  });

  it('does not take a signature by another key', async () => {
    const wider = { permissions: ['ui:toolbar', 'email:send'] };
    server.plugins = [{ ...ALPHA, ...wider }];
    server.signatures = [await signed(wider, otherHybrid.secretKey)];
    const alpha = (await start())!;
    expect(alpha.permissions).toEqual(['ui:toolbar']);
    expect(alpha.refusedByServer).toMatch(/does not verify/);
  });

  it('runs again once the entry is back to what was signed', async () => {
    server.plugins = [{ ...ALPHA, permissions: ['ui:toolbar', 'email:send'] }];
    await start();
    server.plugins = [ALPHA];
    const alpha = (await start())!;
    expect(alpha).toMatchObject({ permissions: ['ui:toolbar'], status: 'enabled', refusedByServer: undefined, error: undefined });
    expect(loadPlugin).toHaveBeenCalledWith(expect.objectContaining({ id: 'alpha' }));
  });
});

// The record lives in the user's own browser storage. Every start checks the kept signature
// again (once per page) against the server's key and list, and writes the record's shape from it.
describe('the kept record', () => {
  beforeEach(() => mocks.codeIds.mockResolvedValue(['alpha']));

  it('takes its shape from the kept statement, not from fields written next to it', async () => {
    usePluginStore.setState({ plugins: [{ ...(await installedAlpha()), permissions: ['ui:toolbar', 'email:send'] }] });
    const alpha = (await start())!;
    expect(alpha.permissions).toEqual(['ui:toolbar']);
    expect(asked('/api/admin/plugins/alpha/bundle/signature')).toBe(0);
  });

  it('fetches the signature again when the kept one no longer verifies', async () => {
    const kept = await installedAlpha();
    const broken = Buffer.from(kept.signedStatement!.signature, 'base64');
    broken[10] ^= 1;
    usePluginStore.setState({ plugins: [{ ...kept, signedStatement: { ...kept.signedStatement!, signature: broken.toString('base64') } }] });
    const alpha = (await start())!;
    expect(asked('/api/admin/plugins/alpha/bundle/signature')).toBe(1);
    expect(alpha.signedStatement!.signature).toBe((server.signatures[0] as { signature: string }).signature);
    expect(alpha.refusedByServer).toBeUndefined();
  });

  it('is checked once after the upgrade when it has no signature yet', async () => {
    const { signedStatement: _none, ...before } = await installedAlpha();
    usePluginStore.setState({ plugins: [{ ...before, permissions: ['ui:toolbar', 'email:send'] } as InstalledPlugin] });
    server.plugins = [{ ...ALPHA, permissions: ['ui:toolbar', 'email:send'] }];
    const alpha = (await start())!;
    expect(asked('/api/admin/plugins/alpha/bundle/signature')).toBe(1);
    expect(alpha.refusedByServer).toBeTruthy();
    expect(loadPlugin).not.toHaveBeenCalled();
  });

  it('stays stopped after a reload while it is refused', async () => {
    server.plugins = [{ ...ALPHA, permissions: ['ui:toolbar', 'email:send'] }];
    usePluginStore.setState({ plugins: [await installedAlpha()] });
    await start();
    // What a reload reads: the record as written to storage, where the status isn't kept.
    window.dispatchEvent(new Event('pagehide'));
    expect(JSON.parse(localStorage.getItem('plugin-storage')!).state.plugins[0]).toMatchObject({ status: 'enabled', refusedByServer: expect.any(String) });
    await usePluginStore.persist.rehydrate();
    expect(usePluginStore.getState().plugins.find((p) => p.id === 'alpha')).toMatchObject({ status: 'error', refusedByServer: expect.any(String) });
  });
});

describe('a server without a hybrid key', () => {
  it('Ed25519 only: the list gives the shape, as before', async () => {
    server.keys = ED25519_ONLY;
    mocks.codeIds.mockResolvedValue(['alpha']);
    usePluginStore.setState({ plugins: [await installedAlpha()] });
    server.plugins = [{ ...ALPHA, permissions: ['ui:toolbar', 'email:read'] }];
    const alpha = (await start())!;
    expect(alpha).toMatchObject({ permissions: ['ui:toolbar', 'email:read'], signedStatement: undefined, refusedByServer: undefined });
    expect(asked('/api/admin/plugins/alpha/bundle/signature')).toBe(0);
  });
});

// The server refuses a plugin (a damaged entry): it stops at the next start, and its data stays.
describe('a plugin the server refuses', () => {
  it('stops, keeps its record, and runs again when the server takes it back', async () => {
    mocks.codeIds.mockResolvedValue(['alpha']);
    localStorage.setItem('server-managed-plugin-ids', JSON.stringify(['alpha']));
    usePluginStore.setState({ plugins: [{ ...(await installedAlpha()), settings: { mine: 'kept' } }] });
    server.plugins = [{ ...ALPHA, permissions: 'email:send' }];
    let alpha = (await start())!;
    expect(alpha).toMatchObject({ refusedByServer: 'the server refuses it', status: 'error', settings: { mine: 'kept' }, permissions: ['ui:toolbar'] });
    expect(loadPlugin).not.toHaveBeenCalled();

    server.plugins = [ALPHA];
    alpha = (await start())!;
    expect(alpha).toMatchObject({ refusedByServer: undefined, status: 'enabled' });
    expect(loadPlugin).toHaveBeenCalledWith(expect.objectContaining({ id: 'alpha' }));
  });
});
