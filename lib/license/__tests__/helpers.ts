import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { SIGNATURE_CONTEXTS, type SignatureContext } from '@/lib/pqc/ids';
import { generateCompositeKeyPair, signComposite } from '@/lib/pqc/signature';
import type { TrustedKey } from '../key';
import type { License } from '../types';

export interface TestSigner {
  key: TrustedKey;
  privateKey: KeyObject;
}

export function makeSigner(kid = 'test-1'): TestSigner {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ format: 'der', type: 'spki' });
  return { key: { kid, alg: 'ed25519', publicKey: der.subarray(der.length - 32).toString('base64') }, privateKey };
}

export interface HybridTestSigner {
  key: TrustedKey;
  /** The 64-byte composite secret key: ML-DSA-65 seed, then the Ed25519 private key. */
  secretKey: Uint8Array;
}

/** A mldsa65-ed25519 key made for the test run. */
export async function makeHybridSigner(kid = 'test-pq'): Promise<HybridTestSigner> {
  const { publicKey, secretKey } = await generateCompositeKeyPair();
  return { key: { kid, alg: 'mldsa65-ed25519', publicKey: Buffer.from(publicKey).toString('base64') }, secretKey };
}

export function licensePayload(overrides: Partial<License> = {}): License {
  return {
    v: 1,
    id: 'lic_Abcdef0123456789',
    customer: 'Example GmbH',
    plan: 'standard',
    seats: 250,
    hosts: ['mail.example.org'],
    entitlements: ['advisories', 'lts', 'support'],
    issuedAt: '2026-12-01T00:00:00.000Z',
    validFrom: '2026-12-01T00:00:00.000Z',
    validUntil: '2027-12-15T00:00:00.000Z',
    ...overrides,
  };
}

/** Sign any payload, valid or not, the way the licence server does. */
export function signPayload(signer: TestSigner, payload: unknown): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signed = `BWL1.${signer.key.kid}.${body}`;
  const signature = sign(null, Buffer.from(signed, 'ascii'), signer.privateKey).toString('base64url');
  return `${signed}.${signature}`;
}

export function signLicense(signer: TestSigner, overrides: Partial<License> = {}): string {
  return signPayload(signer, licensePayload(overrides));
}

/**
 * A BWL2 licence the way the licence server signs one. `prefix` and `context` are for the tests
 * that check a licence signed for another format or use is refused.
 */
export async function signPayloadV2(
  signer: HybridTestSigner,
  payload: unknown,
  { prefix = 'BWL2', context = SIGNATURE_CONTEXTS.licence }: { prefix?: string; context?: SignatureContext } = {},
): Promise<string> {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signed = `${prefix}.${signer.key.kid}.${body}`;
  const signature = await signComposite(signer.secretKey, new Uint8Array(Buffer.from(signed, 'ascii')), context);
  return `${signed}.${Buffer.from(signature).toString('base64url')}`;
}

export function signLicenseV2(signer: HybridTestSigner, overrides: Partial<License> = {}): Promise<string> {
  return signPayloadV2(signer, licensePayload(overrides));
}
