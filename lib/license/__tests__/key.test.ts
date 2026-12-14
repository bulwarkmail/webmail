import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_KEYS, daysLeft, extractLicenseText, keysFromEnv, licenseCoversHost, licenseValidity, usersOverSeats, verifyLicense,
} from '../key';
import { licensePayload, makeSigner, signLicense, signPayload } from './helpers';

const signer = makeSigner();
const builtIn = { builtIn: [signer.key], extra: [] };

describe('verifyLicense', () => {
  it('accepts a licence signed by a built-in key', () => {
    const result = verifyLicense(signLicense(signer), builtIn);
    expect(result).toMatchObject({ ok: true, kid: 'test-1', testKey: false });
    if (result.ok) expect(result.license).toEqual(licensePayload());
  });

  it('marks a licence signed by an env key as a test key', () => {
    const result = verifyLicense(signLicense(signer), { builtIn: [], extra: [signer.key] });
    expect(result).toMatchObject({ ok: true, testKey: true });
  });

  it('prefers the built-in key when both lists hold the key id', () => {
    const result = verifyLicense(signLicense(signer), { builtIn: [signer.key], extra: [signer.key] });
    expect(result).toMatchObject({ ok: true, testKey: false });
  });

  it('reads a licence file with comment lines and line breaks', () => {
    const token = signLicense(signer);
    const file = `# Bulwark licence for Example GmbH\r\n# Valid until 2027-12-15\r\n${token.slice(0, 40)}\r\n${token.slice(40)}\r\n`;
    expect(extractLicenseText(file)).toBe(token);
    expect(verifyLicense(file, builtIn).ok).toBe(true);
  });

  it('refuses a licence whose payload was changed after signing', () => {
    const [prefix, kid, , signature] = signLicense(signer).split('.');
    const forged = Buffer.from(JSON.stringify(licensePayload({ seats: 100_000 })), 'utf8').toString('base64url');
    expect(verifyLicense(`${prefix}.${kid}.${forged}.${signature}`, builtIn)).toEqual({ ok: false, reason: 'signature' });
  });

  it('refuses a licence signed by a key that is not trusted', () => {
    const other = makeSigner('test-1'); // same key id, different key
    expect(verifyLicense(signLicense(other), builtIn)).toEqual({ ok: false, reason: 'signature' });
    expect(verifyLicense(signLicense(makeSigner('other')), builtIn)).toEqual({ ok: false, reason: 'unknown-key' });
  });

  it('refuses text that is not a licence', () => {
    for (const text of ['', 'hello', 'BWL1.a.b', 'BWL2.test-1.e30.AAAA', 'BWL1.test-1.e30.not base64!']) {
      expect(verifyLicense(text, builtIn)).toEqual({ ok: false, reason: 'format' });
    }
    expect(verifyLicense('x'.repeat(9000), builtIn)).toEqual({ ok: false, reason: 'format' });
  });

  it('refuses a correctly signed payload with a wrong shape', () => {
    const bad: unknown[] = [
      { ...licensePayload(), v: 2 },
      { ...licensePayload(), id: 'nope' },
      { ...licensePayload(), customer: '' },
      { ...licensePayload(), seats: 0 },
      { ...licensePayload(), seats: 1.5 },
      { ...licensePayload(), hosts: ['https://mail.example.org'] },
      { ...licensePayload(), entitlements: ['<script>'] },
      { ...licensePayload(), validUntil: 'soon' },
      { ...licensePayload(), validFrom: '2028-01-01T00:00:00.000Z' },
      'a string',
    ];
    for (const payload of bad) {
      expect(verifyLicense(signPayload(signer, payload), builtIn)).toEqual({ ok: false, reason: 'payload' });
    }
  });

  it('keeps entitlements it does not know', () => {
    const result = verifyLicense(signLicense(signer, { entitlements: ['advisories', 'future-thing'] }), builtIn);
    expect(result.ok && result.license.entitlements).toEqual(['advisories', 'future-thing']);
  });

  it('takes a plan that does not count users', () => {
    const result = verifyLicense(signLicense(signer, { plan: 'community', seats: null }), builtIn);
    expect(result.ok && result.license.seats).toBeNull();
  });
});

describe('BUILT_IN_KEYS', () => {
  it('holds usable Ed25519 keys with distinct ids', () => {
    expect(BUILT_IN_KEYS.length).toBeGreaterThan(0);
    expect(new Set(BUILT_IN_KEYS.map((k) => k.kid)).size).toBe(BUILT_IN_KEYS.length);
    // keysFromEnv keeps only entries whose key decodes to a 32-byte Ed25519 key.
    const usable = keysFromEnv(BUILT_IN_KEYS.map((k) => `${k.kid}:${k.publicKey}`).join(','));
    expect(usable).toEqual([...BUILT_IN_KEYS]);
  });

  it('does not verify a licence signed by another key under a built-in key id', () => {
    const other = makeSigner(BUILT_IN_KEYS[0].kid);
    expect(verifyLicense(signLicense(other), { extra: [] })).toEqual({ ok: false, reason: 'signature' });
  });
});

describe('keysFromEnv', () => {
  it('reads kid:key pairs and drops what is not a key', () => {
    const value = `dev:${signer.key.publicKey}, bad:AAAA, nokey, :${signer.key.publicKey}`;
    expect(keysFromEnv(value)).toEqual([{ kid: 'dev', publicKey: signer.key.publicKey }]);
    expect(keysFromEnv('')).toEqual([]);
  });
});

describe('validity and limits', () => {
  const license = licensePayload();

  it('says whether the licence is in its period', () => {
    expect(licenseValidity(license, Date.parse('2026-11-30T23:59:59Z'))).toBe('not-yet-valid');
    expect(licenseValidity(license, Date.parse('2027-06-01T00:00:00Z'))).toBe('active');
    expect(licenseValidity(license, Date.parse('2027-12-15T00:00:00Z'))).toBe('expired');
  });

  it('counts the days left', () => {
    expect(daysLeft(license, Date.parse('2027-12-14T12:00:00Z'))).toBe(1);
    expect(daysLeft(license, Date.parse('2027-12-16T00:00:00Z'))).toBe(-1);
  });

  it('compares the host with the licensed hosts', () => {
    expect(licenseCoversHost(license, 'mail.example.org')).toBe(true);
    expect(licenseCoversHost(license, 'MAIL.example.org:8443')).toBe(true);
    expect(licenseCoversHost(license, 'other.example.org')).toBe(false);
    expect(licenseCoversHost(licensePayload({ hosts: [] }), 'anything.test')).toBe(true);
    expect(licenseCoversHost(license, null)).toBe(true);
  });

  it('counts users over the licensed number', () => {
    expect(usersOverSeats(license, 250)).toBe(0);
    expect(usersOverSeats(license, 263)).toBe(13);
    expect(usersOverSeats(licensePayload({ seats: null }), 5000)).toBe(0);
  });
});
