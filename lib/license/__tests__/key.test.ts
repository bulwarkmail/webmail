// @vitest-environment node
import { sign } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SIGNATURE_CONTEXTS } from '@/lib/pqc/ids';
import { isAcceptableCompositePublicKey } from '@/lib/pqc/signature';
import {
  BUILT_IN_KEYS, BWL1_ACCEPTED_UNTIL, bwl1CutoffSettingDamaged, checkedBwl1Cutoff, daysLeft, isBwl1CutoffDate, extractLicenseText, keysFromEnv, LICENSE_FORMATS, licenseCoversHost, licenseValidity,
  trustedKeyIds, usersOverSeats, verifyLicense, type TrustedKey,
} from '../key';
import {
  licensePayload, makeHybridSigner, makeSigner, signLicense, signLicenseV2, signPayload, signPayloadV2, type HybridTestSigner,
} from './helpers';
import { MAX_LICENSE_TEXT_LENGTH } from '../types';

const signer = makeSigner();
const builtIn = { builtIn: [signer.key], extra: [] };

describe('verifyLicense', () => {
  it('accepts a licence signed by a built-in key', async () => {
    const result = await verifyLicense(signLicense(signer), builtIn);
    expect(result).toMatchObject({ ok: true, kid: 'test-1', testKey: false });
    if (result.ok) expect(result.license).toEqual(licensePayload());
  });

  it('marks a licence signed by an env key as a test key', async () => {
    const result = await verifyLicense(signLicense(signer), { builtIn: [], extra: [signer.key] });
    expect(result).toMatchObject({ ok: true, testKey: true });
  });

  it('prefers the built-in key when both lists hold the key id', async () => {
    const result = await verifyLicense(signLicense(signer), { builtIn: [signer.key], extra: [signer.key] });
    expect(result).toMatchObject({ ok: true, testKey: false });
    // A key from the environment under a built-in key id never stands in for the built-in key.
    const impostor = makeSigner(signer.key.kid);
    expect(await verifyLicense(signLicense(impostor), { builtIn: [signer.key], extra: [impostor.key] })).toEqual({ ok: false, reason: 'signature' });
  });

  it('refuses a BWL1 signature that is not canonical base64url', async () => {
    const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const text = signLicense(signer);
    // 64 bytes leave 2 unused bits in the last character: setting one keeps the bytes.
    const loose = text.slice(0, -1) + ALPHABET.charAt(ALPHABET.indexOf(text.at(-1) as string) | 1);
    expect(Buffer.from(loose.split('.')[3], 'base64url')).toEqual(Buffer.from(text.split('.')[3], 'base64url'));
    expect(await verifyLicense(text, builtIn)).toMatchObject({ ok: true });
    expect(await verifyLicense(loose, builtIn)).toEqual({ ok: false, reason: 'signature' });
  });

  it('reads a licence file with comment lines and line breaks', async () => {
    const token = signLicense(signer);
    const file = `# Bulwark licence for Example GmbH\r\n# Valid until 2027-12-15\r\n${token.slice(0, 40)}\r\n${token.slice(40)}\r\n`;
    expect(extractLicenseText(file)).toBe(token);
    expect((await verifyLicense(file, builtIn)).ok).toBe(true);
  });

  it('refuses a licence whose payload was changed after signing', async () => {
    const [prefix, kid, , signature] = signLicense(signer).split('.');
    const forged = Buffer.from(JSON.stringify(licensePayload({ seats: 100_000 })), 'utf8').toString('base64url');
    expect(await verifyLicense(`${prefix}.${kid}.${forged}.${signature}`, builtIn)).toEqual({ ok: false, reason: 'signature' });
  });

  it('refuses a licence signed by a key that is not trusted', async () => {
    const other = makeSigner('test-1'); // same key id, different key
    expect(await verifyLicense(signLicense(other), builtIn)).toEqual({ ok: false, reason: 'signature' });
    expect(await verifyLicense(signLicense(makeSigner('other')), builtIn)).toEqual({ ok: false, reason: 'unknown-key' });
  });

  it('refuses text that is not a licence', async () => {
    for (const text of ['', 'hello', 'BWL1.a.b', 'BWL1.test-1.e30.not base64!', 'bwl1.test-1.e30.AAAA', 'BWLX.test-1.e30.AAAA']) {
      expect(await verifyLicense(text, builtIn)).toEqual({ ok: false, reason: 'format' });
    }
    expect(await verifyLicense('x'.repeat(9000), builtIn)).toEqual({ ok: false, reason: 'format' });
  });

  it('refuses a correctly signed payload with a wrong shape', async () => {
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
      expect(await verifyLicense(signPayload(signer, payload), builtIn)).toEqual({ ok: false, reason: 'payload' });
    }
  });

  it('keeps entitlements it does not know', async () => {
    const result = await verifyLicense(signLicense(signer, { entitlements: ['advisories', 'future-thing'] }), builtIn);
    expect(result.ok && result.license.entitlements).toEqual(['advisories', 'future-thing']);
  });

  it('takes a plan that does not count users', async () => {
    const result = await verifyLicense(signLicense(signer, { plan: 'community', seats: null }), builtIn);
    expect(result.ok && result.license.seats).toBeNull();
  });
});

describe('BUILT_IN_KEYS', () => {
  it('holds usable keys with distinct ids', async () => {
    expect(BUILT_IN_KEYS.length).toBeGreaterThan(0);
    expect(new Set(BUILT_IN_KEYS.map((k) => k.kid)).size).toBe(BUILT_IN_KEYS.length);
    // keysFromEnv keeps only entries whose key decodes to a key of its algorithm.
    const usable = keysFromEnv(BUILT_IN_KEYS.map((k) => `${k.kid}:${k.alg}:${k.publicKey}`).join(','));
    expect(usable).toEqual([...BUILT_IN_KEYS]);
  });

  it('does not verify a licence signed by another key under a built-in key id', async () => {
    const other = makeSigner(BUILT_IN_KEYS[0].kid);
    expect(await verifyLicense(signLicense(other), { extra: [] })).toEqual({ ok: false, reason: 'signature' });
  });
});

describe('keysFromEnv', () => {
  it('reads kid:key pairs and drops what is not a key', async () => {
    const value = `dev:${signer.key.publicKey}, bad:AAAA, nokey, :${signer.key.publicKey}`;
    expect(keysFromEnv(value)).toEqual([{ kid: 'dev', alg: 'ed25519', publicKey: signer.key.publicKey }]);
    expect(keysFromEnv('')).toEqual([]);
  });
});

describe('validity and limits', () => {
  const license = licensePayload();

  it('says whether the licence is in its period', async () => {
    expect(licenseValidity(license, Date.parse('2026-11-30T23:59:59Z'))).toBe('not-yet-valid');
    expect(licenseValidity(license, Date.parse('2027-06-01T00:00:00Z'))).toBe('active');
    expect(licenseValidity(license, Date.parse('2027-12-15T00:00:00Z'))).toBe('expired');
  });

  it('counts the days left', async () => {
    expect(daysLeft(license, Date.parse('2027-12-14T12:00:00Z'))).toBe(1);
    expect(daysLeft(license, Date.parse('2027-12-16T00:00:00Z'))).toBe(-1);
  });

  it('compares the host with the licensed hosts', async () => {
    expect(licenseCoversHost(license, 'mail.example.org')).toBe(true);
    expect(licenseCoversHost(license, 'MAIL.example.org:8443')).toBe(true);
    expect(licenseCoversHost(license, 'other.example.org')).toBe(false);
    expect(licenseCoversHost(licensePayload({ hosts: [] }), 'anything.test')).toBe(true);
    expect(licenseCoversHost(license, null)).toBe(true);
  });

  it('counts users over the licensed number', async () => {
    expect(usersOverSeats(license, 250)).toBe(0);
    expect(usersOverSeats(license, 263)).toBe(13);
    expect(usersOverSeats(licensePayload({ seats: null }), 5000)).toBe(0);
  });
});

describe('BWL2 licences (mldsa65-ed25519)', () => {
  let hybrid: HybridTestSigner;
  /** The test key pinned the way the real `2027-1` key will be. */
  let pinned: { builtIn: TrustedKey[]; extra: TrustedKey[] };

  beforeAll(async () => {
    hybrid = await makeHybridSigner('2027-1');
    pinned = { builtIn: [...BUILT_IN_KEYS, hybrid.key], extra: [] };
  });

  /** A BWL2 licence with one part replaced. */
  async function withPart(index: number, replace: (part: string) => string): Promise<string> {
    const parts = (await signLicenseV2(hybrid)).split('.');
    parts[index] = replace(parts[index]);
    return parts.join('.');
  }

  it('verifies under a pinned hybrid key', async () => {
    const text = await signLicenseV2(hybrid);
    expect(text.split('.')[0]).toBe('BWL2');
    expect(Buffer.from(text.split('.')[3], 'base64url')).toHaveLength(3373);
    const result = await verifyLicense(text, pinned);
    expect(result).toMatchObject({ ok: true, kid: '2027-1', testKey: false });
    if (result.ok) expect(result.license).toEqual(licensePayload());
  });

  it('verifies under a hybrid key from the environment, as a test key', async () => {
    const extra = keysFromEnv(`dev-pq:mldsa65-ed25519:${hybrid.key.publicKey}`);
    expect(extra).toEqual([{ kid: 'dev-pq', alg: 'mldsa65-ed25519', publicKey: hybrid.key.publicKey }]);
    const text = await signLicenseV2({ ...hybrid, key: extra[0] });
    expect(await verifyLicense(text, { builtIn: BUILT_IN_KEYS, extra })).toMatchObject({ ok: true, kid: 'dev-pq', testKey: true });
  });

  it('is refused under the shipped keys until the hybrid key is pinned, as needing a newer version', async () => {
    // Holds while BUILT_IN_KEYS has no hybrid key; once 2027-1 is pinned, a licence under a key id it doesn't list.
    const unpinned = BUILT_IN_KEYS.some((k) => k.alg === 'mldsa65-ed25519') ? await makeHybridSigner('2099-1') : hybrid;
    expect(await verifyLicense(await signLicenseV2(unpinned), { extra: [] })).toEqual({ ok: false, reason: 'needs-update' });
  });

  it('refuses a BWL2 licence under an Ed25519 key id, even with a valid Ed25519 signature over it', async () => {
    const body = Buffer.from(JSON.stringify(licensePayload()), 'utf8').toString('base64url');
    const signed = `BWL2.${signer.key.kid}.${body}`;
    const text = `${signed}.${sign(null, Buffer.from(signed, 'ascii'), signer.privateKey).toString('base64url')}`;
    expect(await verifyLicense(text, builtIn)).toEqual({ ok: false, reason: 'signature' });
  });

  it('refuses a BWL1 licence under the hybrid key id, even with a valid composite signature over it', async () => {
    const text = await signPayloadV2(hybrid, licensePayload(), { prefix: 'BWL1' });
    expect(await verifyLicense(text, pinned)).toEqual({ ok: false, reason: 'signature' });
  });

  it('refuses a BWL2 licence cut down to its Ed25519 half and relabelled BWL1', async () => {
    const [, kid, payload, signature] = (await signLicenseV2(hybrid)).split('.');
    const edHalf = Buffer.from(signature, 'base64url').subarray(3309).toString('base64url');
    expect(await verifyLicense(`BWL1.${kid}.${payload}.${edHalf}`, pinned)).toEqual({ ok: false, reason: 'signature' });
    // Not even where the Ed25519 half of the hybrid key is trusted as an Ed25519 key of its own:
    // that half signs the composite's message representative, never the licence text.
    const edKey = Buffer.from(hybrid.key.publicKey, 'base64').subarray(1952).toString('base64');
    const asEd25519 = { builtIn: [{ kid: 'stripped', alg: 'ed25519' as const, publicKey: edKey }], extra: [] };
    expect(await verifyLicense(`BWL1.stripped.${payload}.${edHalf}`, asEd25519)).toEqual({ ok: false, reason: 'signature' });
  });

  it('refuses a flipped byte in either half of the signature', async () => {
    for (const at of [0, 3308, 3309, 3372]) {
      const text = await withPart(3, (part) => {
        const bytes = Buffer.from(part, 'base64url');
        bytes[at] ^= 1;
        return bytes.toString('base64url');
      });
      expect(await verifyLicense(text, pinned), `byte ${at}`).toEqual({ ok: false, reason: 'signature' });
    }
  });

  it('refuses a changed payload', async () => {
    const forged = Buffer.from(JSON.stringify(licensePayload({ seats: 100_000 })), 'utf8').toString('base64url');
    expect(await verifyLicense(await withPart(2, () => forged), pinned)).toEqual({ ok: false, reason: 'signature' });
  });

  it('refuses a signature made for another use', async () => {
    const text = await signPayloadV2(hybrid, licensePayload(), { context: SIGNATURE_CONTEXTS.pluginBundle });
    expect(await verifyLicense(text, pinned)).toEqual({ ok: false, reason: 'signature' });
  });

  it('refuses parts that are not canonical base64url', async () => {
    const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    // 3373 bytes leave 4 unused bits in the last character: setting one keeps the bytes and changes the text.
    const setUnusedBit = (part: string) => part.slice(0, -1) + ALPHABET.charAt(ALPHABET.indexOf(part.at(-1) as string) | 1);
    const text = await signLicenseV2(hybrid);
    const parts = text.split('.');
    const loose = [...parts.slice(0, 3), setUnusedBit(parts[3])].join('.');
    expect(Buffer.from(loose.split('.')[3], 'base64url')).toEqual(Buffer.from(parts[3], 'base64url'));
    expect(await verifyLicense(text, pinned)).toMatchObject({ ok: true });
    expect(await verifyLicense(loose, pinned)).toEqual({ ok: false, reason: 'signature' });
    // The payload of licensePayload() leaves unused bits in its last character too.
    expect(parts[2].length % 4).toBe(2);
    expect(await verifyLicense([parts[0], parts[1], setUnusedBit(parts[2]), parts[3]].join('.'), pinned)).toEqual({ ok: false, reason: 'format' });
  });

  it('refuses a hybrid key of the wrong length or with a small-order Ed25519 half', async () => {
    const text = await signLicenseV2(hybrid);
    const raw = Buffer.from(hybrid.key.publicKey, 'base64');
    const short = { ...hybrid.key, publicKey: raw.subarray(1).toString('base64') };
    expect(keysFromEnv(`x:mldsa65-ed25519:${short.publicKey}`)).toEqual([]);
    expect(await verifyLicense(text, { builtIn: [short], extra: [] })).toEqual({ ok: false, reason: 'signature' });
    const identity = Buffer.concat([raw.subarray(0, 1952), Buffer.from('01'.padEnd(64, '0'), 'hex')]);
    expect(await isAcceptableCompositePublicKey(new Uint8Array(identity))).toBe(false);
    expect(await verifyLicense(text, { builtIn: [{ ...hybrid.key, publicKey: identity.toString('base64') }], extra: [] }))
      .toEqual({ ok: false, reason: 'signature' });
  });

  it('says a later format needs a newer version, and refuses it without reading it as BWL1', async () => {
    const [, kid, payload, signature] = signLicense(signer).split('.');
    expect(await verifyLicense(`BWL3.${kid}.${payload}.${signature}`, builtIn)).toEqual({ ok: false, reason: 'needs-update' });
    expect(await verifyLicense(`BWL9.${kid}.${payload}.${signature}`, builtIn)).toEqual({ ok: false, reason: 'needs-update' });
  });

  it('keeps each format to its own length', async () => {
    expect(LICENSE_FORMATS.BWL1.maxLength).toBe(8192);
    expect(LICENSE_FORMATS.BWL2.maxLength).toBe(32768);
    expect(MAX_LICENSE_TEXT_LENGTH).toBe(32768);
    const pad = (text: string, length: number) => `${'# '.padEnd(length - text.length - 1, 'x')}\n${text}`;

    const v1 = signLicense(signer);
    expect(await verifyLicense(pad(v1, 8192), builtIn)).toMatchObject({ ok: true });
    expect(await verifyLicense(pad(v1, 8193), builtIn)).toEqual({ ok: false, reason: 'too-long' });

    const v2 = await signLicenseV2(hybrid);
    expect(await verifyLicense(pad(v2, 32768), pinned)).toMatchObject({ ok: true });
    expect(await verifyLicense(pad(v2, 32769), pinned)).toEqual({ ok: false, reason: 'too-long' });
  });

  it('fits the largest payload the parser takes, with room for the comment lines', async () => {
    const label = 'a'.repeat(63);
    const hosts = Array.from({ length: 50 }, (_, i) => `${label}.${label}.${label}.h${String(i).padStart(2, '0')}${'b'.repeat(58)}`);
    expect(hosts.every((h) => h.length === 253)).toBe(true);
    const entitlements = Array.from({ length: 50 }, (_, i) => `e${String(i).padStart(2, '0')}`.padEnd(40, 'x'));
    // 200 characters that JSON writes as  each.
    const customer = `x${''.repeat(199)}`;
    const text = await signLicenseV2(hybrid, { hosts, entitlements, customer, plan: 'p'.repeat(40), id: `lic_${'A'.repeat(40)}` });
    expect(text.length).toBeGreaterThan(16384);
    expect(text.length).toBeLessThan(LICENSE_FORMATS.BWL2.maxLength - 1024);
    expect(await verifyLicense(text, pinned)).toMatchObject({ ok: true });
  });
});

describe('the BWL1 cut-off setting', () => {
  it('is null or a real day as YYYY-MM-DD', () => {
    expect(BWL1_ACCEPTED_UNTIL === null || isBwl1CutoffDate(BWL1_ACCEPTED_UNTIL)).toBe(true);
    expect(isBwl1CutoffDate('2027-06-30')).toBe(true);
    for (const bad of ['2027-6-30', '2027-02-30', '30.06.2027', '2027-06-30T00:00:00Z', ' 2027-06-30', '', null, 20270630]) {
      expect(isBwl1CutoffDate(bad), String(bad)).toBe(false);
    }
  });

  it('tells the admin page when this build\'s setting is damaged', () => {
    expect(bwl1CutoffSettingDamaged()).toBe(false);
    expect(bwl1CutoffSettingDamaged(null)).toBe(false);
    expect(bwl1CutoffSettingDamaged('2027-06-30')).toBe(false);
    expect(bwl1CutoffSettingDamaged('30.06.2027')).toBe(true);
  });

  it('fails loudly in development and tests, and counts as unset in production with an error', () => {
    expect(checkedBwl1Cutoff(null)).toBeNull();
    expect(checkedBwl1Cutoff('2027-06-30')).toBe('2027-06-30');
    expect(() => checkedBwl1Cutoff('30.06.2027', false)).toThrow('BWL1_ACCEPTED_UNTIL in lib/license/key.ts must be null or a date as YYYY-MM-DD, not "30.06.2027"');
    const reports: string[] = [];
    expect(checkedBwl1Cutoff('30.06.2027', true, (m) => reports.push(m))).toBeNull();
    expect(reports).toEqual(['BWL1_ACCEPTED_UNTIL in lib/license/key.ts must be null or a date as YYYY-MM-DD, not "30.06.2027"; no BWL1 cut-off applies until it is fixed']);
  });
});

describe('BWL1 licences after BWL2', () => {
  afterEach(() => vi.useRealTimers());

  it('are refused past BWL1_ACCEPTED_UNTIL, whatever the clock says, and kept without one', async () => {
    expect(BWL1_ACCEPTED_UNTIL).toBeNull();
    // The whole day counts, in UTC: up to the last millisecond of 2028-01-31.
    const until = '2028-01-31';
    const within = signLicense(signer, { validUntil: '2028-01-31T23:59:59.999Z' });
    const past = signLicense(signer, { validUntil: '2028-02-01T00:00:00.000Z' });
    const forged = signLicense(signer, { issuedAt: '2031-01-01T00:00:00.000Z', validFrom: '2031-01-01T00:00:00.000Z', validUntil: '2099-01-01T00:00:00.000Z' });
    vi.useFakeTimers();
    for (const now of ['2027-06-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z']) {
      vi.setSystemTime(new Date(now));
      expect(await verifyLicense(within, { ...builtIn, bwl1AcceptedUntil: until })).toMatchObject({ ok: true });
      expect(await verifyLicense(past, { ...builtIn, bwl1AcceptedUntil: until })).toEqual({ ok: false, reason: 'bwl1-retired' });
      expect(await verifyLicense(forged, { ...builtIn, bwl1AcceptedUntil: until })).toEqual({ ok: false, reason: 'bwl1-retired' });
      expect(await verifyLicense(forged, { ...builtIn, bwl1AcceptedUntil: null })).toMatchObject({ ok: true });
      expect(await verifyLicense(forged, builtIn)).toMatchObject({ ok: true });
    }
    // BWL2 licences are not affected.
    const hybrid = await makeHybridSigner('2027-1');
    const v2 = await signLicenseV2(hybrid, { validUntil: '2099-01-01T00:00:00.000Z' });
    expect(await verifyLicense(v2, { builtIn: [hybrid.key], extra: [], bwl1AcceptedUntil: until })).toMatchObject({ ok: true });
  });

  it('keep verifying, and count as active until their validUntil', async () => {
    const text = signLicense(signer, { validUntil: '2027-12-15T00:00:00.000Z' });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-12-14T23:59:59.000Z'));
    const before = await verifyLicense(text, builtIn);
    expect(before.ok && licenseValidity(before.license)).toBe('active');
    vi.setSystemTime(new Date('2027-12-15T00:00:00.000Z'));
    const after = await verifyLicense(text, builtIn);
    expect(after.ok && licenseValidity(after.license)).toBe('expired');
  });
});

describe('the built-in keys', () => {
  it('keep 2026-1 as the Ed25519 key of BWL1 licences', () => {
    expect(BUILT_IN_KEYS.find((k) => k.kid === '2026-1')).toMatchObject({ alg: 'ed25519' });
  });

  it('pin 2027-1, when they do, as an acceptable hybrid key', async () => {
    const entry = BUILT_IN_KEYS.find((k) => k.kid === '2027-1');
    if (!entry) return; // not pinned yet: the owner makes the key offline
    expect(entry.alg).toBe('mldsa65-ed25519');
    expect(keysFromEnv(`2027-1:${entry.alg}:${entry.publicKey}`)).toEqual([entry]);
    expect(await isAcceptableCompositePublicKey(new Uint8Array(Buffer.from(entry.publicKey, 'base64')))).toBe(true);
  });

  it('are all usable for their algorithm, hybrid ones acceptable too', async () => {
    for (const key of BUILT_IN_KEYS) {
      expect(keysFromEnv(`${key.kid}:${key.alg}:${key.publicKey}`), key.kid).toEqual([key]);
      if (key.alg === 'mldsa65-ed25519') {
        expect(await isAcceptableCompositePublicKey(new Uint8Array(Buffer.from(key.publicKey, 'base64'))), key.kid).toBe(true);
      }
    }
  });
});

describe('keysFromEnv with algorithms', () => {
  it('takes kid:alg:key, kid:key as Ed25519, and leaves out any other algorithm', () => {
    const ed = signer.key.publicKey;
    expect(keysFromEnv(`a:ed25519:${ed},b:${ed}`)).toEqual([
      { kid: 'a', alg: 'ed25519', publicKey: ed },
      { kid: 'b', alg: 'ed25519', publicKey: ed },
    ]);
    // Never read as Ed25519: an unknown algorithm, or an Ed25519 key named as a hybrid one.
    expect(keysFromEnv(`c:ecdsa:${ed},d:mldsa65-ed25519:${ed},e:x:y:${ed}`)).toEqual([]);
  });

  it('names only the built-in key ids for the licence server, never keys from the environment', () => {
    vi.stubEnv('BULWARK_LICENSE_PUBLIC_KEYS', `dev:${signer.key.publicKey}`);
    try {
      expect(keysFromEnv()).toHaveLength(1);
      expect(trustedKeyIds()).toEqual(BUILT_IN_KEYS.map((k) => k.kid));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('takes a hybrid key only as canonical base64', async () => {
    const hybrid = await makeHybridSigner('dev-pq');
    // 1984 bytes leave 4 unused bits in the last base64 character, before the padding.
    const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const key = hybrid.key.publicKey;
    const body = key.replace(/=+$/, '');
    const loose = body.slice(0, -1) + ALPHABET.charAt(ALPHABET.indexOf(body.at(-1) as string) | 1) + key.slice(body.length);
    expect(Buffer.from(loose, 'base64')).toEqual(Buffer.from(key, 'base64'));
    expect(keysFromEnv(`dev-pq:mldsa65-ed25519:${key}`)).toHaveLength(1);
    expect(keysFromEnv(`dev-pq:mldsa65-ed25519:${loose}`)).toEqual([]);
    const text = await signLicenseV2(hybrid);
    expect(await verifyLicense(text, { builtIn: [{ ...hybrid.key, publicKey: loose }], extra: [] })).toEqual({ ok: false, reason: 'signature' });
  });
});
