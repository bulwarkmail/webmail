/**
 * @vitest-environment node
 */
// Post-quantum directory signatures from a directory signed here, with keys
// made by lib/pqc in the test: the cases the directory's vector file can't
// hold (statements and keyrings it would never sign).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { canonicalJson } from '@/lib/extension-package';
import { checkBundleSignature, clearKeyringCache, keyIdOf } from '../directory-keys';

const stateDir = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'bulwark-directory-keys-own-'));
  process.env.ADMIN_STATE_DIR = dir;
  return dir;
});
afterAll(() => rmSync(stateDir, { recursive: true, force: true }));

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const utf8 = (text: string) => new TextEncoder().encode(text);
const bytes = utf8('zip bytes');
const sha256 = createHash('sha256').update(bytes).digest('hex');

type Pair = { publicKey: Uint8Array; secretKey: Uint8Array };
let root: Pair;
let online: Pair;
let sign: (secret: Uint8Array, text: string, context: 'bulwark-directory-keyring-v1' | 'bulwark-directory-release-v1') => Promise<string>;

beforeAll(async () => {
  const pqc = await import('@/lib/pqc/signature');
  root = await pqc.generateCompositeKeyPair();
  online = await pqc.generateCompositeKeyPair();
  sign = async (secret, text, context) => b64(await pqc.signComposite(secret, utf8(text), context));
});

async function keyring(opts: { issuedAt?: string; status?: string; keys?: Pair[] } = {}) {
  const body = {
    _type: 'https://extensions.bulwarkmail.org/keyring/v2',
    rootKeyId: keyIdOf(root.publicKey),
    issuedAt: opts.issuedAt ?? '2026-12-14T00:00:00.000Z',
    keys: (opts.keys ?? [online]).map((pair) => ({ keyId: keyIdOf(pair.publicKey), alg: 'mldsa65-ed25519', publicKey: b64(pair.publicKey), status: opts.status ?? 'active', notBefore: '2026-12-14T00:00:00.000Z', notAfter: null })),
  };
  return { ...body, signature: { alg: 'mldsa65-ed25519', value: await sign(root.secretKey, canonicalJson(body), 'bulwark-directory-keyring-v1') } };
}

async function signatureDocument(over: Record<string, unknown> = {}, signer?: Pair) {
  const by = signer ?? online;
  const statement = canonicalJson({
    _type: 'https://extensions.bulwarkmail.org/release/v2', alg: 'mldsa65-ed25519', slug: 'jitsi-meet', version: '1.2.0', kind: 'plugin',
    bundle: { sha256, size: bytes.byteLength }, source: { host: 'github.com', repo: 'o/r', commit: 'c'.repeat(40), subpath: '' },
    approvedAt: '2026-12-14T00:00:00.000Z', ...over,
  });
  return { statement: b64(utf8(statement)), alg: 'mldsa65-ed25519', keyId: keyIdOf(by.publicKey), signature: await sign(by.secretKey, statement, 'bulwark-directory-release-v1') };
}

async function check(opts: { dir?: string; ring?: unknown; keysResponse?: () => Response; doc?: unknown } = {}) {
  clearKeyringCache();
  const ring = opts.ring ?? await keyring();
  const doc = opts.doc ?? await signatureDocument();
  const fetchImpl = (async (url: string) => {
    const path = new URL(String(url)).pathname;
    if (path === '/api/v3/keys') return opts.keysResponse ? opts.keysResponse() : Response.json(ring);
    if (path === '/api/v3/bundles/jitsi-meet/1.2.0/signature') return Response.json(doc);
    return new Response('', { status: 404 });
  }) as typeof fetch;
  return checkBundleSignature({
    directoryUrl: opts.dir ?? 'https://own.directory.test',
    configuredRootKeys: `mldsa65-ed25519:${b64(root.publicKey)}`,
    requirePostQuantum: false,
    slug: 'jitsi-meet', version: '1.2.0', kind: 'plugin', bytes, headers: new Headers(), fetchImpl,
  });
}

beforeEach(() => clearKeyringCache());

describe('a directory signed here', () => {
  it('verifies', async () => {
    expect(await check()).toMatchObject({ status: 'verified', keyId: keyIdOf(online.publicKey) });
  });

  it('refuses a release v2 statement without the algorithm, or with another one, also when it is signed', async () => {
    expect(await check({ doc: await signatureDocument({ alg: undefined }) })).toEqual({ status: 'invalid', reason: 'unknown signature statement' });
    expect(await check({ doc: await signatureDocument({ alg: 'ed25519' }) })).toEqual({ status: 'invalid', reason: 'unknown signature statement' });
  });

  it('refuses a post-quantum keyring older than the newest one seen from that directory', async () => {
    const dir = 'https://rollback.directory.test';
    expect(await check({ dir, ring: await keyring({ issuedAt: '2026-12-20T00:00:00.000Z' }) })).toMatchObject({ status: 'verified' });
    clearKeyringCache();
    expect(await check({ dir, ring: await keyring({ issuedAt: '2026-12-14T00:00:00.000Z' }) }))
      .toMatchObject({ status: 'invalid', reason: expect.stringContaining('older than the one seen before') });
  });

  it('accepts only an active key in keyring v2: retired, revoked and unknown statuses are refused', async () => {
    expect(await check({ ring: await keyring({ status: 'retired' }) })).toMatchObject({ status: 'invalid', reason: expect.stringContaining('retired key') });
    expect(await check({ ring: await keyring({ status: 'revoked' }) })).toMatchObject({ status: 'invalid', reason: expect.stringContaining('revoked key') });
    expect(await check({ ring: await keyring({ status: 'trusted' }) })).toMatchObject({ status: 'invalid', reason: expect.stringContaining('unknown status') });
  });

  it('stops reading a keyring as soon as it passes the size limit', async () => {
    let pulled = 0;
    const chunk = new Uint8Array(64 * 1024).fill(0x20);
    const keysResponse = () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        if (pulled > 64) controller.close(); // 4 MB in all
        else controller.enqueue(chunk);
      },
    }));
    expect(await check({ keysResponse })).toMatchObject({ status: 'invalid', reason: expect.stringContaining('too large') });
    expect(pulled).toBeLessThan(8);
  });

  it('refuses a keyring whose declared length is over the limit without reading it', async () => {
    let read = false;
    const keysResponse = () => new Response(new ReadableStream({ pull() { read = true; } }, { highWaterMark: 0 }), { headers: { 'content-length': String(10 * 1024 * 1024) } });
    expect(await check({ keysResponse })).toMatchObject({ status: 'invalid', reason: expect.stringContaining('too large') });
    expect(read).toBe(false);
  });
});

describe('a key the cached keyring does not list', () => {
  let next: Pair;
  beforeAll(async () => {
    next = (await (await import('@/lib/pqc/signature')).generateCompositeKeyPair());
  });

  /** A directory whose keyring and signature can change between installs; counts keyring fetches. */
  function rotatingDirectory(dir: string) {
    const state = { ring: null as unknown, doc: null as unknown, keyFetches: 0 };
    const fetchImpl = (async (url: string) => {
      const path = new URL(String(url)).pathname;
      if (path === '/api/v3/keys') {
        state.keyFetches++;
        return Response.json(state.ring);
      }
      return Response.json(state.doc);
    }) as typeof fetch;
    const install = () => checkBundleSignature({
      directoryUrl: dir, configuredRootKeys: `mldsa65-ed25519:${b64(root.publicKey)}`, requirePostQuantum: false,
      slug: 'jitsi-meet', version: '1.2.0', kind: 'plugin', bytes, headers: new Headers(), fetchImpl,
    });
    return { state, install };
  }

  afterEach(() => vi.useRealTimers());

  it('fetches the keyring once more after a rotation, and installs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 11, 14, 12));
    const { state, install } = rotatingDirectory('https://rotating.directory.test');
    state.ring = await keyring({ issuedAt: '2026-12-14T00:00:00.000Z' });
    state.doc = await signatureDocument();
    expect(await install()).toMatchObject({ status: 'verified', keyId: keyIdOf(online.publicKey) });
    // Two minutes later the directory lists a new key and signs with it; the cached keyring has 8 minutes left.
    vi.setSystemTime(Date.UTC(2026, 11, 14, 12, 2));
    state.ring = await keyring({ issuedAt: '2026-12-14T11:00:00.000Z', keys: [online, next] });
    state.doc = await signatureDocument({}, next);
    expect(await install()).toMatchObject({ status: 'verified', keyId: keyIdOf(next.publicKey) });
    expect(state.keyFetches).toBe(2);
  });

  it('refuses a key that stays unknown after one refetch, and refetches no more often than the floor', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 11, 14, 12));
    const { state, install } = rotatingDirectory('https://unknown-key.directory.test');
    state.ring = await keyring();
    state.doc = await signatureDocument();
    expect(await install()).toMatchObject({ status: 'verified' });
    state.doc = await signatureDocument({}, next);
    vi.setSystemTime(Date.UTC(2026, 11, 14, 12, 2));
    expect(await install()).toMatchObject({ status: 'invalid', reason: expect.stringContaining('unknown key') });
    expect(state.keyFetches).toBe(2);
    // Within the floor after that refetch: refused from the cache, nothing fetched.
    vi.setSystemTime(Date.UTC(2026, 11, 14, 12, 2, 30));
    expect(await install()).toMatchObject({ status: 'invalid', reason: expect.stringContaining('unknown key') });
    expect(state.keyFetches).toBe(2);
  });
});
