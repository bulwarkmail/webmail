/**
 * @vitest-environment node
 */
// Post-quantum directory signatures (mldsa65-ed25519). The vectors are the
// extension directory's own output (its tests/fixtures/directory-signing.vectors.json,
// the same file byte for byte), so this is the directory's signer checked by
// the webmail's verifier.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { canonicalJson } from '@/lib/extension-package';
import vectors from './fixtures/directory-signing.vectors.json';
import {
  checkBundleSignature,
  clearKeyringCache,
  keyIdOf,
  OFFICIAL_DIRECTORY,
  PINNED_ROOT_KEYS,
  POST_QUANTUM_REQUIRED_FROM,
  parsePostQuantumSetting,
  requirePostQuantumSignatures,
  rootKeysFor,
  type RootKey,
} from '../directory-keys';

const stateDir = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'bulwark-directory-keys-hybrid-'));
  process.env.ADMIN_STATE_DIR = dir;
  return dir;
});
afterAll(() => rmSync(stateDir, { recursive: true, force: true }));

const v = vectors;
const DIR = 'https://directory.test';
const bytes = new Uint8Array(Buffer.from(v.release.bundle, 'base64'));
const hybridRoot = v.rootKey.slice(v.rootKey.indexOf(':') + 1);
const hybridRootId = keyIdOf(Buffer.from(hybridRoot, 'base64'));

interface Served {
  keyring?: unknown;
  v1Keyring?: unknown;
  document?: unknown;
  documentStatus?: number;
}

/** The directory: /api/v3 answers from `served`, /api/v2/keys the v1 keyring. Records what was asked. */
function directory(served: Served = {}) {
  const asked: string[] = [];
  const fetchImpl = (async (url: string) => {
    const path = new URL(String(url)).pathname;
    asked.push(path);
    if (path === '/api/v3/keys') return Response.json(served.keyring ?? v.keyring);
    if (path === '/api/v2/keys') return served.v1Keyring ? Response.json(served.v1Keyring) : new Response('', { status: 404 });
    // The same document for every version: the check must notice it names another one.
    if (path.startsWith(`/api/v3/bundles/${v.release.slug}/`) && path.endsWith('/signature')) {
      return served.documentStatus ? new Response('', { status: served.documentStatus }) : Response.json(served.document ?? v.signatureDocument);
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, asked };
}

const check = (opts: { served?: Served; configured?: string | null; dir?: string; requirePostQuantum?: boolean; data?: Uint8Array; version?: string; headers?: Headers } = {}) => {
  const { fetchImpl, asked } = directory(opts.served);
  return checkBundleSignature({
    directoryUrl: opts.dir ?? DIR,
    configuredRootKeys: opts.configured === undefined ? v.rootKey : opts.configured,
    requirePostQuantum: opts.requirePostQuantum ?? false,
    slug: v.release.slug,
    version: opts.version ?? v.release.version,
    kind: v.release.kind as 'plugin',
    bytes: opts.data ?? bytes,
    headers: opts.headers ?? new Headers(),
    fetchImpl,
  }).then((result) => ({ result, asked }));
};

/** v1 headers whose statement names the vector's bundle; the signature itself is beside the point. */
function v1Headers() {
  const statement = canonicalJson({
    _type: 'https://extensions.bulwarkmail.org/release/v1', slug: v.release.slug, version: v.release.version, kind: 'plugin',
    bundle: { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.byteLength },
    source: { host: 'github.com', repo: 'o/r', commit: null, subpath: '' }, approvedAt: '2026-12-14T00:00:00.000Z',
  });
  return new Headers({
    'x-bundle-statement': Buffer.from(statement, 'utf8').toString('base64'),
    'x-bundle-signature': Buffer.alloc(64).toString('base64'),
    'x-bundle-signature-key': v.signatureDocument.keyId,
  });
}

beforeEach(() => clearKeyringCache());

describe('a directory held to post-quantum signatures', () => {
  it("verifies the directory's signature document against its keyring v2", async () => {
    const { result, asked } = await check();
    expect(result).toEqual({ status: 'verified', keyId: v.signatureDocument.keyId, commit: 'a'.repeat(40), repo: 'bulwarkmail/vector-plugin' });
    expect(asked).not.toContain('/api/v2/keys');
  });

  it.each(v.keyringMustFail.map((entry) => [entry.name, entry] as const))('refuses: %s', async (_name, entry) => {
    const configured = entry.roots === 'hybrid' ? v.rootKey : `${v.ed25519RootKey},${v.rootKey}`;
    const { result } = await check({ configured, served: { keyring: entry.keyring } });
    expect(result).toMatchObject({ status: 'invalid', reason: expect.stringContaining('keyring') });
  });

  it.each(v.signatureMustFail.map((entry) => [entry.name, entry] as const))('refuses: %s', async (_name, entry) => {
    const { result } = await check({ served: { document: entry.document } });
    expect(result).toMatchObject({ status: 'invalid' });
  });

  it('refuses a stripped answer: no signature document, the Ed25519 headers still there', async () => {
    const { result, asked } = await check({ served: { documentStatus: 404 }, headers: v1Headers() });
    expect(result).toMatchObject({ status: 'invalid', reason: expect.stringContaining('no post-quantum signature') });
    expect(asked).not.toContain('/api/v2/keys');
  });

  it('refuses a downgraded keyring: v1 at the v2 address', async () => {
    const v1 = v.keyringMustFail.find((e) => e.keyring._type.endsWith('/keyring/v1'))!.keyring;
    const { result } = await check({ configured: `${v.ed25519RootKey},${v.rootKey}`, served: { keyring: v1 } });
    expect(result).toMatchObject({ status: 'invalid', reason: expect.stringContaining('post-quantum root key') });
  });

  it('refuses other bytes, and the signature for another version', async () => {
    expect((await check({ data: new TextEncoder().encode('other bytes') })).result).toMatchObject({ status: 'invalid', reason: expect.stringContaining('not the one the directory signed') });
    expect((await check({ version: '1.0.1' })).result).toMatchObject({ status: 'invalid', reason: 'the signature is for vector-plugin 1.0.0, not vector-plugin 1.0.1' });
  });

  it('refuses a keyring v2 signed by its hybrid root that lists an Ed25519 key', async () => {
    const { generateCompositeKeyPair, signComposite } = await import('@/lib/pqc/signature');
    const root = await generateCompositeKeyPair();
    const ed = Buffer.from(v.ed25519RootKey, 'base64');
    const body = {
      _type: 'https://extensions.bulwarkmail.org/keyring/v2', rootKeyId: keyIdOf(root.publicKey), issuedAt: '2026-12-14T00:00:00.000Z',
      keys: [{ keyId: keyIdOf(ed), alg: 'ed25519', publicKey: v.ed25519RootKey, status: 'active', notBefore: '2026-12-14T00:00:00.000Z', notAfter: null }],
    };
    const signature = await signComposite(root.secretKey, new TextEncoder().encode(canonicalJson(body)), 'bulwark-directory-keyring-v1');
    const keyring = { ...body, signature: { alg: 'mldsa65-ed25519', value: Buffer.from(signature).toString('base64') } };
    const { result } = await check({ dir: 'https://ed-key.directory.test', configured: `mldsa65-ed25519:${Buffer.from(root.publicKey).toString('base64')}`, served: { keyring } });
    expect(result).toMatchObject({ status: 'invalid', reason: expect.stringContaining('keyring') });
  });

  it('checks a directory with both kinds of root against the hybrid one only', async () => {
    const { result } = await check({ configured: `${v.ed25519RootKey},${v.rootKey}` });
    expect(result).toMatchObject({ status: 'verified' });
  });
});

describe('a directory whose roots are Ed25519 only', () => {
  it('refuses a v1 keyring signed by its root that lists a hybrid key', async () => {
    const v1 = v.keyringMustFail.find((e) => e.keyring._type.endsWith('/keyring/v1'))!.keyring;
    const { result, asked } = await check({ configured: v.ed25519RootKey, served: { v1Keyring: v1 }, headers: v1Headers() });
    expect(asked).toContain('/api/v2/keys');
    expect(result).toMatchObject({ status: 'invalid', reason: expect.stringContaining('trusted root key') });
  });

  it('is checked with Ed25519 while "Require post-quantum signatures" is off, and refused while it is on', async () => {
    const off = await check({ configured: v.ed25519RootKey, requirePostQuantum: false });
    expect(off.result).toMatchObject({ status: 'invalid', reason: expect.stringContaining('not signed by the directory') });
    const on = await check({ configured: v.ed25519RootKey, requirePostQuantum: true, headers: v1Headers() });
    expect(on.result).toMatchObject({ status: 'invalid', reason: expect.stringContaining('post-quantum signatures are required') });
    expect(on.asked).toEqual([]);
  });
});

describe('root keys', () => {
  it('hold the official directory to v2 once a hybrid root is pinned, with only that root', async () => {
    const pinned: Record<string, RootKey> = { ...PINNED_ROOT_KEYS, [hybridRootId]: { alg: 'mldsa65-ed25519', publicKey: hybridRoot } };
    const trust = await rootKeysFor(OFFICIAL_DIRECTORY, null, false, pinned);
    expect(trust).toMatchObject({ scheme: 'hybrid', official: true, refusal: null });
    expect(Object.keys(trust.roots)).toEqual([hybridRootId]);
  });

  it('keep the official directory on Ed25519 while no hybrid root is pinned, whatever the setting says', async () => {
    expect(await rootKeysFor(OFFICIAL_DIRECTORY, null, true)).toMatchObject({ scheme: 'ed25519', official: true, refusal: null });
    expect(Object.values(PINNED_ROOT_KEYS).some((k) => k.alg === 'mldsa65-ed25519')).toBe(false);
  });

  it('refuse a configured entry with an unknown algorithm instead of reading it as Ed25519', async () => {
    expect((await rootKeysFor(DIR, `ed448:${v.ed25519RootKey}`, false)).refusal).toMatch(/"ed448:" is not a key algorithm this release knows; expected/);
    expect((await rootKeysFor(DIR, `${v.ed25519RootKey},not a key`, false)).refusal).toMatch(/can't be read/);
    expect((await rootKeysFor(DIR, `mldsa65-ed25519:${v.ed25519RootKey}`, false)).refusal).toMatch(/a mldsa65-ed25519 key is 1984/);
    expect(await rootKeysFor(DIR, `ed25519:${v.ed25519RootKey}`, false)).toMatchObject({ scheme: 'ed25519', refusal: null });
  });

  it('say which form a hex, PEM or labelled entry is, and which one is expected', async () => {
    const expected = /expected the base64 of a raw 32-byte Ed25519 public key, or mldsa65-ed25519:<base64>/;
    const hex = Buffer.from(v.ed25519RootKey, 'base64').toString('hex');
    const hexRefusal = (await rootKeysFor(DIR, hex, false)).refusal;
    expect(hexRefusal).toMatch(/looks like hex/);
    expect(hexRefusal).toMatch(expected);
    const pem = `-----BEGIN PUBLIC KEY-----MCowBQYDK2VwAyEA${v.ed25519RootKey}-----END PUBLIC KEY-----`;
    expect((await rootKeysFor(DIR, pem, false)).refusal).toMatch(/is a PEM block; expected/);
    expect((await rootKeysFor(DIR, `main:${v.ed25519RootKey}`, false)).refusal).toMatch(/"main:" is not a key algorithm this release knows; expected/);
  });

  it('refuse a configured hybrid root whose Ed25519 half is weak', async () => {
    const identity = new Uint8Array(32);
    identity[0] = 1; // the identity point: of small order
    const weak = Buffer.concat([Buffer.from(hybridRoot, 'base64').subarray(0, 1952), identity]).toString('base64');
    expect((await rootKeysFor(DIR, `mldsa65-ed25519:${weak}`, false)).refusal).toMatch(/Ed25519 half that can't be a public key/);
  });

  it('refuse a self-hosted directory with no root key while post-quantum signatures are required', async () => {
    expect(await rootKeysFor(DIR, null, false)).toMatchObject({ scheme: 'none', refusal: null });
    expect((await rootKeysFor(DIR, null, true)).refusal).toMatch(/post-quantum signatures are required \(Require post-quantum signatures\), and no root key is configured.*EXTENSION_DIRECTORY_ROOT_KEYS/);
    expect((await rootKeysFor(OFFICIAL_DIRECTORY, null, true)).refusal).toBeNull();
    const { result } = await check({ configured: '', requirePostQuantum: true });
    expect(result).toMatchObject({ status: 'invalid', reason: expect.stringContaining('no root key is configured') });
    expect((await check({ configured: '', requirePostQuantum: false })).result).toEqual({ status: 'unsigned' });
  });
});

describe('the official directory once its hybrid root is pinned', () => {
  const pinned = PINNED_ROOT_KEYS as Record<string, RootKey>;
  beforeEach(() => { pinned[hybridRootId] = { alg: 'mldsa65-ed25519', publicKey: hybridRoot }; });
  afterEach(() => { delete pinned[hybridRootId]; });

  it('accepts the hybrid signature and refuses an answer without one', async () => {
    expect((await check({ dir: OFFICIAL_DIRECTORY, configured: null })).result).toMatchObject({ status: 'verified' });
    clearKeyringCache();
    const stripped = await check({ dir: OFFICIAL_DIRECTORY, configured: null, served: { documentStatus: 404 }, headers: v1Headers() });
    expect(stripped.result).toMatchObject({ status: 'invalid' });
    expect(stripped.asked).not.toContain('/api/v2/keys');
  });
});

describe('"Require post-quantum signatures"', () => {
  afterEach(() => vi.useRealTimers());

  it('defaults to off before 1 January 2030 and to on from then', () => {
    vi.useFakeTimers();
    vi.setSystemTime(POST_QUANTUM_REQUIRED_FROM - 1);
    expect(requirePostQuantumSignatures('auto')).toBe(false);
    expect(requirePostQuantumSignatures(undefined)).toBe(false);
    vi.setSystemTime(POST_QUANTUM_REQUIRED_FROM);
    expect(new Date().toISOString()).toBe('2030-01-01T00:00:00.000Z');
    expect(requirePostQuantumSignatures('auto')).toBe(true);
    expect(requirePostQuantumSignatures(undefined)).toBe(true);
  });

  it('reads on, off and auto in any case, true and 1 as on, false and 0 as off, and anything else as on with an error', () => {
    for (const value of ['on', 'ON', 'On', 'true', 'TRUE', '1', true, 1]) expect(parsePostQuantumSetting(value)).toEqual({ setting: 'on', error: null });
    for (const value of ['off', 'OFF', 'false', '0', false, 0]) expect(parsePostQuantumSetting(value)).toEqual({ setting: 'off', error: null });
    for (const value of ['auto', 'AUTO', '', undefined, null]) expect(parsePostQuantumSetting(value)).toEqual({ setting: 'auto', error: null });
    const typo = parsePostQuantumSetting('yes please');
    expect(typo.setting).toBe('on');
    expect(typo.error).toMatch(/\(EXTENSION_DIRECTORY_REQUIRE_POST_QUANTUM or extensionDirectoryRequirePostQuantum in the admin config\) is "yes please", which is none of auto, on or off/);
    expect(parsePostQuantumSetting('yes', 'env').error).toMatch(/^EXTENSION_DIRECTORY_REQUIRE_POST_QUANTUM is "yes"/);
    expect(parsePostQuantumSetting('yes', 'admin').error).toMatch(/^Require post-quantum signatures \(extensionDirectoryRequirePostQuantum in the admin config\) is "yes"/);
    vi.useFakeTimers();
    vi.setSystemTime(POST_QUANTUM_REQUIRED_FROM - 1);
    expect(requirePostQuantumSignatures('yes please')).toBe(true);
    expect(requirePostQuantumSignatures('OFF')).toBe(false);
  });

  it('follows the admin either way, before and after the date', () => {
    vi.useFakeTimers();
    for (const at of [POST_QUANTUM_REQUIRED_FROM - 1, POST_QUANTUM_REQUIRED_FROM]) {
      vi.setSystemTime(at);
      expect(requirePostQuantumSignatures('on')).toBe(true);
      expect(requirePostQuantumSignatures('off')).toBe(false);
    }
  });
});
