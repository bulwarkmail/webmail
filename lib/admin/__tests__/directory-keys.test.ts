/**
 * @vitest-environment node
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import { checkBundleSignature, clearKeyringCache, OFFICIAL_DIRECTORY, rootKeysFor } from '../directory-keys';
import { bytes, DIR, keypair, keyring, online, root, signedHeaders } from './helpers/signed-directory';

// The newest keyring issue date per directory is remembered in the state dir.
const stateDir = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'bulwark-directory-keys-'));
  process.env.ADMIN_STATE_DIR = dir;
  return dir;
});
afterAll(() => rmSync(stateDir, { recursive: true, force: true }));

const ISSUED = '2026-10-14T00:00:00.000Z';

const fetchKeyring = (doc: unknown): typeof fetch => (async () => Response.json(doc)) as typeof fetch;

const check = (headers: Headers, opts: { ring?: unknown; configured?: string | null; dir?: string; version?: string; data?: Uint8Array } = {}) =>
  checkBundleSignature({
    directoryUrl: opts.dir ?? DIR,
    configuredRootKeys: opts.configured === undefined ? root.raw : opts.configured,
    requirePostQuantum: false,
    slug: 'jitsi-meet', version: opts.version ?? '1.2.0', kind: 'plugin',
    bytes: opts.data ?? bytes, headers, fetchImpl: fetchKeyring(opts.ring ?? keyring(ISSUED)),
  });

beforeEach(() => clearKeyringCache());

describe('checkBundleSignature', () => {
  it('accepts a bundle signed by an online key from a root-signed keyring', async () => {
    expect(await check(signedHeaders())).toMatchObject({ status: 'verified', keyId: online.keyId, commit: 'c'.repeat(40) });
  });

  it('refuses a bundle whose bytes changed', async () => {
    expect(await check(signedHeaders(), { data: new TextEncoder().encode('zip bytez') })).toMatchObject({ status: 'invalid' });
  });

  it('refuses a valid signature for another extension or version', async () => {
    expect(await check(signedHeaders({ slug: 'other' }))).toMatchObject({ status: 'invalid', reason: expect.stringContaining('not jitsi-meet') });
    expect(await check(signedHeaders(), { version: '1.3.0' })).toMatchObject({ status: 'invalid' });
  });

  it('refuses a key the keyring revoked, or one it does not list', async () => {
    expect(await check(signedHeaders(), { ring: keyring(ISSUED, 'revoked') })).toMatchObject({ status: 'invalid', reason: expect.stringContaining('revoked') });
    expect(await check(signedHeaders({}, keypair()))).toMatchObject({ status: 'invalid', reason: expect.stringContaining('unknown key') });
  });

  it('refuses a keyring signed by a root key it does not trust', async () => {
    expect(await check(signedHeaders(), { ring: keyring(ISSUED, 'active', keypair()) })).toMatchObject({ status: 'invalid', reason: expect.stringContaining('trusted root') });
  });

  it('refuses an unsigned bundle when root keys are known', async () => {
    expect(await check(new Headers())).toMatchObject({ status: 'invalid', reason: expect.stringContaining('not signed') });
  });

  it('lets an unsigned bundle through from a directory with no known root keys', async () => {
    expect(await check(new Headers(), { configured: '' })).toEqual({ status: 'unsigned' });
  });

  it('always knows the official directory root key', async () => {
    expect(Object.keys((await rootKeysFor(OFFICIAL_DIRECTORY, null, false)).roots)).toHaveLength(1);
    expect((await rootKeysFor('https://self-hosted.example', null, false)).roots).toEqual({});
  });

  it('refuses a keyring older than the newest one it has seen from that directory', async () => {
    // A root-signed keyring stays valid on its own, so a compromised
    // directory host could replay one in which a since-revoked key is still
    // active and sign bundles with that leaked key.
    const dir = 'https://replay.directory.test';
    expect(await check(signedHeaders(), { dir, ring: keyring('2026-10-20T00:00:00.000Z') })).toMatchObject({ status: 'verified' });
    clearKeyringCache();
    expect(await check(signedHeaders(), { dir, ring: keyring('2026-10-14T00:00:00.000Z') }))
      .toMatchObject({ status: 'invalid', reason: expect.stringContaining('older than the one seen before') });
    clearKeyringCache();
    expect(await check(signedHeaders(), { dir, ring: keyring('2026-10-21T00:00:00.000Z') })).toMatchObject({ status: 'verified' });
  });
});
