/**
 * Credentials between windows: X-Wing when both windows have it, P-256 when
 * one of them runs the build from before
 * (scripts/perf-guard/fixtures/sealed-before-xwing.ts is that code,
 * unchanged), in both directions.
 */

import { describe, expect, it, vi } from 'vitest';
import * as before from '@/scripts/perf-guard/fixtures/sealed-before-xwing';
import { createSessionOpener, sealFor, type SealedAnswer, type SessionRequestKey } from '../sealed';

const CREDENTIALS = { activeAccountId: 'alice', sessions: [{ accountId: 'alice', authHeader: 'Bearer very-secret-token' }] };

/** What crosses a BroadcastChannel: a structured clone. */
function overTheChannel<T>(value: T): T {
  return structuredClone(value);
}

describe('both windows on this build', () => {
  it('the request offers X-Wing next to P-256, and the answer is X-Wing', async () => {
    const asker = await createSessionOpener();
    const request = overTheChannel(asker.publicKey);
    expect(request.kty).toBe('EC');
    expect(request.crv).toBe('P-256');
    expect(request.offers).toHaveLength(1);
    expect(request.offers![0].alg).toBe('xwing');
    expect(atob(request.offers![0].publicKey).length).toBe(1216);

    const answer = overTheChannel((await sealFor(request, CREDENTIALS))!);
    expect(answer).toMatchObject({ v: 2, alg: 'xwing' });
    expect(JSON.stringify(answer)).not.toContain('very-secret-token');
    expect(await asker.open(answer)).toEqual(CREDENTIALS);
  });

  it('another window\'s request can\'t open the answer', async () => {
    const asker = await createSessionOpener();
    const listener = await createSessionOpener();
    const answer = (await sealFor(asker.publicKey, CREDENTIALS))!;
    await expect(listener.open(answer)).rejects.toBeDefined();
  });

  it('an X-Wing answer relabelled as P-256 doesn\'t open', async () => {
    const asker = await createSessionOpener();
    const answer = await sealFor(asker.publicKey, CREDENTIALS) as unknown as Record<string, unknown>;
    await expect(asker.open({ ...answer, alg: 'p256-aesgcm' } as unknown as SealedAnswer)).rejects.toBeDefined();
    const { v: _v, ...noVersion } = answer;
    await expect(asker.open({ ...noVersion, alg: 'p256-aesgcm' } as unknown as SealedAnswer)).rejects.toBeDefined();
  });

  it('a request whose X-Wing offer was stripped or spoilt gets a P-256 answer it still opens', async () => {
    const asker = await createSessionOpener();
    const { offers: _offers, ...stripped } = asker.publicKey;
    const plain = (await sealFor(stripped, CREDENTIALS))!;
    expect(plain).toMatchObject({ alg: 'p256-aesgcm' });
    expect(await asker.open(plain)).toEqual(CREDENTIALS);
    const spoilt: SessionRequestKey = { ...asker.publicKey, offers: [{ alg: 'xwing', publicKey: 'short' }] };
    expect(await sealFor(spoilt, CREDENTIALS)).toMatchObject({ alg: 'p256-aesgcm' });
  });

  it('a request with a malformed P-256 key and no usable X-Wing offer gets null, not a throw', async () => {
    const asker = await createSessionOpener();
    const broken = { ...asker.publicKey, x: 'not a coordinate', offers: [{ alg: 'xwing', publicKey: 'short' }] } as SessionRequestKey;
    expect(await sealFor(broken, CREDENTIALS)).toBeNull();
    const { offers: _offers, ...noOffer } = broken;
    expect(await sealFor({ ...noOffer, kty: 'nonsense' } as SessionRequestKey, CREDENTIALS)).toBeNull();
  });
});

describe('an X-Wing offer the answering window can\'t use', () => {
  it('gets a P-256 answer the asking window opens: wrong decoded length, or a key ML-KEM refuses', async () => {
    const asker = await createSessionOpener();
    // 1624 characters like a real offer, but 1218 bytes.
    const tooLong = btoa(String.fromCharCode(...new Uint8Array(1218).fill(7)));
    expect(tooLong.length).toBe(asker.publicKey.offers![0].publicKey.length);
    // 1216 bytes whose ML-KEM half fails the modulus check of FIPS 203 section 7.2.
    const refused = btoa(String.fromCharCode(...new Uint8Array(1216).fill(0xff)));
    for (const publicKey of [tooLong, refused]) {
      const answer = (await sealFor({ ...asker.publicKey, offers: [{ alg: 'xwing', publicKey }] }, CREDENTIALS))!;
      expect(answer).toMatchObject({ alg: 'p256-aesgcm' });
      expect(await asker.open(answer)).toEqual(CREDENTIALS);
    }
  });
});

describe('lib/pqc can\'t load in the answering window', () => {
  it('the answer is P-256, which the asking window opens', async () => {
    const asker = await createSessionOpener();
    vi.resetModules();
    vi.doMock('@/lib/pqc/seal', () => {
      throw new Error('Loading chunk failed');
    });
    try {
      const answering = await import('../sealed');
      const answer = (await answering.sealFor(asker.publicKey, CREDENTIALS))!;
      expect(answer).toMatchObject({ alg: 'p256-aesgcm' });
      expect(await asker.open(answer)).toEqual(CREDENTIALS);
    } finally {
      vi.doUnmock('@/lib/pqc/seal');
      vi.resetModules();
    }
  });
});

describe('a window opened before the deploy asks, one opened after it answers', () => {
  it('the answer is P-256, and the older window opens it', async () => {
    const asker = await before.createSessionOpener();
    const answer = overTheChannel((await sealFor(overTheChannel(asker.publicKey), CREDENTIALS))!);
    expect((answer as { v?: number }).v).toBeUndefined();
    expect(await asker.open(answer as before.SealedAnswer)).toEqual(CREDENTIALS);
  });
});

describe('a window opened after the deploy asks, one opened before it answers', () => {
  it('the older window reads the P-256 key past the offer, and this window opens its answer', async () => {
    const asker = await createSessionOpener();
    // The older build passes the whole key, offer and all, to importKey('jwk', …).
    const answer = overTheChannel(await before.sealFor(overTheChannel(asker.publicKey), CREDENTIALS));
    expect(await asker.open(answer)).toEqual(CREDENTIALS);
  });
});
