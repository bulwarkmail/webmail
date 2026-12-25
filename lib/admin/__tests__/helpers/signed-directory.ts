import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { canonicalJson } from '@/lib/extension-package';

/** An extension directory with a root key and one online key, and a bundle it signed. */

export function keypair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const raw = spki.subarray(spki.length - 32);
  return { privateKey, raw: raw.toString('base64'), keyId: createHash('sha256').update(raw).digest('hex').slice(0, 16) };
}
const sig = (key: KeyObject, text: string) => sign(null, Buffer.from(text, 'utf8'), key).toString('base64');

export const DIR = 'https://directory.test';
export const root = keypair();
export const online = keypair();
export const bytes = new TextEncoder().encode('zip bytes');
const sha256 = createHash('sha256').update(bytes).digest('hex');

export function keyring(issuedAt: string, status: 'active' | 'revoked' = 'active', signer = root) {
  const body = {
    _type: 'https://extensions.bulwarkmail.org/keyring/v1',
    rootKeyId: signer.keyId,
    issuedAt,
    keys: [{ keyId: online.keyId, publicKey: online.raw, status, notBefore: issuedAt, notAfter: null }],
  };
  return { ...body, signature: sig(signer.privateKey, canonicalJson(body)) };
}

export function signedHeaders(over: Record<string, unknown> = {}, key = online) {
  const statement = canonicalJson({
    _type: 'https://extensions.bulwarkmail.org/release/v1', slug: 'jitsi-meet', version: '1.2.0', kind: 'plugin',
    bundle: { sha256, size: bytes.byteLength }, source: { host: 'github.com', repo: 'o/r', commit: 'c'.repeat(40), subpath: '' },
    approvedAt: '2026-10-14T00:00:00.000Z', ...over,
  });
  return new Headers({
    'x-bundle-statement': Buffer.from(statement, 'utf8').toString('base64'),
    'x-bundle-signature': sig(key.privateKey, statement),
    'x-bundle-signature-key': key.keyId,
  });
}
