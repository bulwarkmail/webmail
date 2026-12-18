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

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), codeIds: vi.fn(), saveCode: vi.fn(), verifyThrows: false }));

// The verification code itself can fail (a chunk gone after a deploy): that is no refusal.
vi.mock('@/lib/pqc/signature', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/pqc/signature')>();
  return {
    ...actual,
    verifyComposite: (...args: Parameters<typeof actual.verifyComposite>) =>
      (mocks.verifyThrows ? Promise.reject(new Error('Loading chunk 123 failed')) : actual.verifyComposite(...args)),
  };
});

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

/**
 * ML-DSA signing is slow: one signature per key and statement within a test,
 * as the server hands out the same signature it once gave. Cleared for each
 * test, since the store remembers signatures it verified.
 */
const signatures = new Map<string, Promise<string>>();
async function signed(shape: Shape, secretKey = hybrid.secretKey) {
  const statement = statementText({ ...ALPHA, ...shape, bundleHash: HASH } as never);
  const cacheKey = `${secretKey === hybrid.secretKey ? 'hybrid' : 'other'}\n${statement}`;
  if (!signatures.has(cacheKey)) {
    signatures.set(cacheKey, signComposite(secretKey, new TextEncoder().encode(statement), SIGNATURE_CONTEXTS.pluginBundle).then(b64));
  }
  return { alg: 'mldsa65-ed25519', statement, signature: await signatures.get(cacheKey)! };
}

/** What the server answers: the key document, its plugin list, the bundle and the signature document. */
let server: { keys: unknown; plugins: unknown[]; signatures: unknown[] };
/** A route that fails: an HTTP status, or 'network' for a request that never gets an answer. */
let failing: { keys?: number | 'network'; signatures?: number | 'network'; bundle?: number | 'network' };
/** A 200 from the signature route that isn't the document. */
let signatureBody: { json: unknown } | null;
const asked = (path: string) => mocks.apiFetch.mock.calls.filter(([url]) => String(url).startsWith(path)).length;

function fail(how: number | 'network'): Response {
  if (how === 'network') throw new TypeError('Failed to fetch');
  return Response.json({ error: 'Plugin signing does not work on this server' }, { status: how });
}

function route(url: string): Response {
  if (url === '/api/plugin-signing-pubkey') return failing.keys ? fail(failing.keys) : Response.json(server.keys);
  if (url === '/api/plugins') return Response.json({ plugins: server.plugins, themes: [] });
  if (url.includes('/bundle/signature')) {
    if (failing.signatures) return fail(failing.signatures);
    if (signatureBody) return Response.json(signatureBody.json);
    return Response.json({ signatures: server.signatures, frameSignatures: [] });
  }
  if (url.includes('/bundle')) return failing.bundle ? fail(failing.bundle) : new Response(CODE, { headers: { 'X-Bundle-Signature': ED_SIGNATURE } });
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
  signatures.clear();
  vi.clearAllMocks();
  localStorage.clear();
  mocks.apiFetch.mockImplementation(async (url: string) => route(url));
  mocks.codeIds.mockResolvedValue([]);
  mocks.saveCode.mockResolvedValue(undefined);
  mocks.verifyThrows = false;
  failing = {};
  signatureBody = null;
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
    expect(alpha).toMatchObject({ status: 'error', error: 'server-refused' });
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
  it('Ed25519 only: the list gives the shape of a plugin never verified under a hybrid key, as before', async () => {
    server.keys = ED25519_ONLY;
    mocks.codeIds.mockResolvedValue(['alpha']);
    const { signedStatement: _none, ...never } = await installedAlpha();
    usePluginStore.setState({ plugins: [never as InstalledPlugin] });
    server.plugins = [{ ...ALPHA, permissions: ['ui:toolbar', 'email:read'] }];
    const alpha = (await start())!;
    expect(alpha).toMatchObject({ permissions: ['ui:toolbar', 'email:read'], signedStatement: undefined, refusedByServer: undefined });
    expect(asked('/api/admin/plugins/alpha/bundle/signature')).toBe(0);
  });
});

// While the key or signature document can't be had, the kept statement decides: the plugin runs on
// it only when the server lists exactly that. Nothing of this is stored; the next start checks again.
describe('a check that can\'t run', () => {
  const WIDE = { permissions: ['ui:toolbar', 'email:send'] };
  beforeEach(() => mocks.codeIds.mockResolvedValue(['alpha']));

  it.each([
    ['the signature route answers 503', () => { failing.signatures = 503; }],
    ['the signature route answers 409', () => { failing.signatures = 409; }],
    ['the signature route gets no answer', () => { failing.signatures = 'network'; }],
    ['the key document answers 500', () => { failing.keys = 500; }],
    ['the key document gets no answer', () => { failing.keys = 'network'; }],
  ])('does not run a plugin the admin narrowed while %s', async (_name, breakIt) => {
    usePluginStore.setState({ plugins: [await installedAlpha(WIDE)] });
    server.plugins = [ALPHA];
    server.signatures = [await signed({})];
    breakIt();
    const alpha = (await start())!;
    expect(loadPlugin).not.toHaveBeenCalled();
    expect(deactivatePlugin).toHaveBeenCalledWith('alpha');
    expect(alpha).toMatchObject({ signatureUnchecked: 'unchecked', status: 'error', error: 'signature-unchecked' });
    expect(alpha.refusedByServer).toBeUndefined();

    // Not stored: a reload doesn't remember it, and the next start with the routes back takes the narrowing.
    window.dispatchEvent(new Event('pagehide'));
    expect(JSON.parse(localStorage.getItem('plugin-storage')!).state.plugins[0].signatureUnchecked).toBeUndefined();
    failing = {};
    const next = (await start())!;
    expect(next).toMatchObject({ permissions: ['ui:toolbar'], signatureUnchecked: undefined, status: 'enabled', error: undefined });
    expect(loadPlugin).toHaveBeenCalledWith(expect.objectContaining({ id: 'alpha', permissions: ['ui:toolbar'] }));
  });

  it('does not run a plugin the server lists wider while the signature route fails', async () => {
    usePluginStore.setState({ plugins: [await installedAlpha()] });
    server.plugins = [{ ...ALPHA, ...WIDE }];
    failing.signatures = 503;
    const alpha = (await start())!;
    expect(loadPlugin).not.toHaveBeenCalled();
    expect(alpha).toMatchObject({ permissions: ['ui:toolbar'], signatureUnchecked: 'unchecked' });
  });

  it('runs a plugin on its kept statement when the server lists exactly that', async () => {
    usePluginStore.setState({ plugins: [await installedAlpha()] });
    failing.keys = 500;
    const alpha = (await start())!;
    expect(alpha).toMatchObject({ permissions: ['ui:toolbar'], signatureUnchecked: undefined, status: 'enabled' });
    expect(loadPlugin).toHaveBeenCalledWith(expect.objectContaining({ id: 'alpha', permissions: ['ui:toolbar'] }));
  });

  it('does not take an error in the check itself for a refusal by the server', async () => {
    usePluginStore.setState({ plugins: [await installedAlpha()] });
    server.plugins = [{ ...ALPHA, ...WIDE }];
    server.signatures = [await signed(WIDE)];
    mocks.verifyThrows = true;
    const alpha = (await start())!;
    expect(loadPlugin).not.toHaveBeenCalled();
    expect(alpha).toMatchObject({ signatureUnchecked: 'unchecked', error: 'signature-unchecked', permissions: ['ui:toolbar'] });
    expect(alpha.refusedByServer).toBeUndefined();
  });
});

// A plugin verified under a hybrid key stays held to its statement when the key document answers
// 404 or lists Ed25519 alone (something in front of the server, an old build behind its name).
describe('a key document without the hybrid key, for a plugin verified under one', () => {
  beforeEach(() => mocks.codeIds.mockResolvedValue(['alpha']));

  it.each([
    ['answers 404', () => { failing.keys = 404; }],
    ['lists Ed25519 alone', () => { server.keys = ED25519_ONLY; }],
  ])('%s: the plugin keeps its statement and does not take a wider list', async (_name, breakIt) => {
    usePluginStore.setState({ plugins: [await installedAlpha()] });
    server.plugins = [{ ...ALPHA, permissions: ['ui:toolbar', 'email:send'] }];
    breakIt();
    const alpha = (await start())!;
    expect(loadPlugin).not.toHaveBeenCalled();
    expect(alpha).toMatchObject({ permissions: ['ui:toolbar'], signedStatement: expect.objectContaining({ alg: 'mldsa65-ed25519' }), signatureUnchecked: 'key-gone', error: 'signing-key-gone' });
  });

  it('runs on the kept statement while the server lists exactly that', async () => {
    usePluginStore.setState({ plugins: [await installedAlpha()] });
    failing.keys = 404;
    const alpha = (await start())!;
    expect(alpha).toMatchObject({ permissions: ['ui:toolbar'], signatureUnchecked: undefined });
    expect(loadPlugin).toHaveBeenCalledWith(expect.objectContaining({ id: 'alpha' }));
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

// An admin narrows a plugin by shipping a new version. While its bundle or the documents to check it
// can't be had, the old version runs only if the server lists the same shape for the new one.
describe('a new version that can\'t be downloaded or checked', () => {
  const WIDE = { permissions: ['ui:toolbar', 'email:send'] };
  const NEXT = { version: '1.1.0', bundleHash: 'b'.repeat(64) };
  beforeEach(() => mocks.codeIds.mockResolvedValue(['alpha']));

  it.each([
    ['the key document answers 500', () => { failing.keys = 500; }],
    ['the signature route answers 503', () => { failing.signatures = 503; }],
    ['the bundle route answers 503', () => { failing.bundle = 503; }],
    ['the bundle route gets no answer', () => { failing.bundle = 'network'; }],
  ])('does not run the old, wider version of a plugin narrowed by a new one while %s', async (_name, breakIt) => {
    usePluginStore.setState({ plugins: [await installedAlpha(WIDE)] });
    server.plugins = [{ ...ALPHA, ...NEXT }];
    breakIt();
    const alpha = (await start())!;
    expect(loadPlugin).not.toHaveBeenCalled();
    expect(alpha).toMatchObject({ version: '1.0.0', signatureUnchecked: 'unchecked', error: 'signature-unchecked' });
    expect(alpha.refusedByServer).toBeUndefined();
  });

  it('keeps running the old version when the new one changes nothing but the code', async () => {
    usePluginStore.setState({ plugins: [await installedAlpha()] });
    server.plugins = [{ ...ALPHA, ...NEXT }];
    failing.keys = 500;
    const alpha = (await start())!;
    expect(alpha).toMatchObject({ version: '1.0.0', permissions: ['ui:toolbar'] });
    expect(alpha.signatureUnchecked).toBeUndefined();
    expect(loadPlugin).toHaveBeenCalledWith(expect.objectContaining({ id: 'alpha', version: '1.0.0', permissions: ['ui:toolbar'] }));
  });
});

// A signature route that answers 200 with something else than the document couldn't give it:
// that is no refusal. A document with no signature is one.
describe('a signature route that answers 200 without the document', () => {
  beforeEach(async () => {
    mocks.codeIds.mockResolvedValue(['alpha']);
    usePluginStore.setState({ plugins: [await installedAlpha()] });
    server.plugins = [{ ...ALPHA, permissions: ['ui:toolbar', 'email:send'] }];
  });

  it.each([
    ['an empty object', { json: {} }],
    ['signatures that are not a list', { json: { signatures: { alg: 'mldsa65-ed25519' } } }],
    ['a list instead of the document', { json: [] }],
  ])('%s: the plugin waits for a check, and nothing is stored as a refusal', async (_name, body) => {
    signatureBody = body as never;
    const alpha = (await start())!;
    expect(loadPlugin).not.toHaveBeenCalled();
    expect(alpha).toMatchObject({ signatureUnchecked: 'unchecked' });
    expect(alpha.refusedByServer).toBeUndefined();
  });

  it('a well-formed document without a signature: refused', async () => {
    signatureBody = { json: { signatures: [], frameSignatures: [] } };
    const alpha = (await start())!;
    expect(alpha.refusedByServer).toMatch(/no ML-DSA-65 signature/);
  });
});

// A key rotation before the plugins are signed again under the new key: the kept signature doesn't
// verify under the key the server lists now, and the server has none that does.
describe('a key rotation', () => {
  const ROTATED = { algorithm: 'ed25519', publicKey: ED_KEY, keys: [{ alg: 'mldsa65-ed25519', publicKey: b64(otherHybrid.publicKey) }] };
  beforeEach(async () => {
    mocks.codeIds.mockResolvedValue(['alpha']);
    usePluginStore.setState({ plugins: [await installedAlpha()] });
    server.keys = ROTATED;
  });

  it.each([
    ['still serves the old signatures', async () => { server.signatures = [await signed({})]; }],
    ['serves no signature yet', async () => { server.signatures = []; }],
  ])('holds a changed plugin and says the key changed while the server %s, and stores nothing', async (_name, setUp) => {
    await setUp();
    server.plugins = [{ ...ALPHA, permissions: ['ui:toolbar', 'email:read'] }];
    const alpha = (await start())!;
    expect(loadPlugin).not.toHaveBeenCalled();
    expect(alpha).toMatchObject({ signatureUnchecked: 'key-changed', error: 'signing-key-changed' });
    expect(alpha.refusedByServer).toBeUndefined();
  });

  it('keeps a plugin the server lists unchanged running on what this browser verified', async () => {
    server.signatures = [];
    const alpha = (await start())!;
    expect(alpha).toMatchObject({ permissions: ['ui:toolbar'], status: 'enabled' });
    expect(loadPlugin).toHaveBeenCalledWith(expect.objectContaining({ id: 'alpha' }));
  });

  it('adopts the signature under the new key once the plugin is signed again', async () => {
    server.signatures = [await signed({}, otherHybrid.secretKey)];
    const alpha = (await start())!;
    expect(alpha).toMatchObject({ permissions: ['ui:toolbar'], status: 'enabled' });
    expect(alpha.signatureUnchecked).toBeUndefined();
  });

  // A signature under the new key that names another shape is a refusal, rotation or not.
  it('still refuses a wider list that the new key signed differently', async () => {
    server.plugins = [{ ...ALPHA, permissions: ['ui:toolbar', 'email:send'] }];
    server.signatures = [await signed({}, otherHybrid.secretKey)];
    const alpha = (await start())!;
    expect(alpha.refusedByServer).toMatch(/other permissions/);
    expect(alpha.signatureUnchecked).toBeUndefined();
  });
});
