// @vitest-environment node
// Licences the licensing service's signer made (bulwarkmail/licensing,
// tests/licence-vectors.test.ts), checked by this verifier. The file is a
// byte-for-byte copy of the licensing service's tests/fixtures file;
// lib/pqc/__tests__/licensing-copy.test.ts holds its hash.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILT_IN_KEYS, isBwl1CutoffDate, verifyLicense, type TrustedKey } from '../key';

interface Vectors {
  keys: TrustedKey[];
  pinnedHybridKeys: TrustedKey[];
  bwl1Cutoff: { valid: string[]; invalid: string[] };
  licences: { name: string; text: string; expect: { ok: true; kid: string; payload: unknown } | { ok: false; reason: string } }[];
}

const vectors = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'licence-signing.vectors.json'), 'utf8')) as Vectors;

describe('what both repos must agree on', () => {
  it('pins the same hybrid keys as the licensing service (its HYBRID_PUBLIC_KEYS)', () => {
    expect(BUILT_IN_KEYS.filter((k) => k.alg === 'mldsa65-ed25519')).toEqual(vectors.pinnedHybridKeys);
  });

  it('reads the BWL1 cut-off date the same way', () => {
    for (const day of vectors.bwl1Cutoff.valid) expect(isBwl1CutoffDate(day), day).toBe(true);
    for (const day of vectors.bwl1Cutoff.invalid) expect(isBwl1CutoffDate(day), day).toBe(false);
  });
});

describe('licences from the licensing service', () => {
  it('cover both formats', () => {
    expect(vectors.keys.map((k) => k.alg)).toEqual(['ed25519', 'mldsa65-ed25519']);
    expect(vectors.licences.some((l) => l.expect.ok && l.text.startsWith('BWL2.'))).toBe(true);
  });

  it.each(vectors.licences.map((l) => [l.name, l] as const))('%s', async (_name, licence) => {
    // The test keys as built-in keys: the way the real 2027-1 key will be pinned.
    const result = await verifyLicense(licence.text, { builtIn: vectors.keys, extra: [] });
    if (licence.expect.ok) expect(result).toEqual({ ok: true, kid: licence.expect.kid, license: licence.expect.payload, testKey: false });
    else expect(result).toEqual(licence.expect);
  });

  it('are refused under a hybrid key the webmail only has from the environment as another key id', async () => {
    const v2 = vectors.licences.find((l) => l.name === 'BWL2')!;
    expect(await verifyLicense(v2.text, { builtIn: [], extra: [{ ...vectors.keys[1], kid: 'dev-pq' }] })).toEqual({ ok: false, reason: 'needs-update' });
    expect(await verifyLicense(v2.text, { builtIn: [], extra: [vectors.keys[1]] })).toMatchObject({ ok: true, testKey: true });
  });
});
