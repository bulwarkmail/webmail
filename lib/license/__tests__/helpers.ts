import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { LICENSE_PREFIX, type TrustedKey } from '../key';
import type { License } from '../types';

export interface TestSigner {
  key: TrustedKey;
  privateKey: KeyObject;
}

export function makeSigner(kid = 'test-1'): TestSigner {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ format: 'der', type: 'spki' });
  return { key: { kid, publicKey: der.subarray(der.length - 32).toString('base64') }, privateKey };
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
  const signed = `${LICENSE_PREFIX}.${signer.key.kid}.${body}`;
  const signature = sign(null, Buffer.from(signed, 'ascii'), signer.privateKey).toString('base64url');
  return `${signed}.${signature}`;
}

export function signLicense(signer: TestSigner, overrides: Partial<License> = {}): string {
  return signPayload(signer, licensePayload(overrides));
}
