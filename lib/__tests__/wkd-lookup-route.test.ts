import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

// ── module mocks (hoisted) ───────────────────────────────────────────────────
vi.mock('next/server', () => {
  class NextResponse {
    status: number;
    headers: Headers;
    body: unknown;
    constructor(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
      this.body = body;
      this.status = init?.status ?? 200;
      this.headers = new Headers(init?.headers);
    }
    static json(data: unknown, init?: { status?: number }) {
      const res = new NextResponse(data, init);
      return Object.assign(res, { json: async () => data });
    }
  }
  return { NextResponse, NextRequest: class {} };
});
vi.mock('@/lib/stalwart/credentials', () => ({ getLiveStalwartCredentials: vi.fn() }));
vi.mock('@/lib/admin/third-party-mode', () => ({
  isNoThirdPartyTrafficOn: vi.fn(),
  thirdPartyRefusal: vi.fn(() => ({ status: 403, headers: new Headers() })),
}));

const guardedFetch = vi.fn();
vi.mock('@/lib/security/url-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/security/url-guard')>();
  return {
    ...actual,
    fetchPublicUrl: (...args: unknown[]) => guardedFetch(...args),
  };
});

import { POST } from '@/app/api/wkd-lookup/route';
import { getLiveStalwartCredentials } from '@/lib/stalwart/credentials';
import { isNoThirdPartyTrafficOn } from '@/lib/admin/third-party-mode';
import { DisallowedUrlError } from '@/lib/security/url-guard';

const mockCreds = getLiveStalwartCredentials as unknown as Mock;
const mockThirdPartyOff = isNoThirdPartyTrafficOn as unknown as Mock;

type RouteResponse = { status: number; headers: Headers; body: unknown; json?: () => Promise<unknown> };

function makeReq(body: unknown): Parameters<typeof POST>[0] {
  return { method: 'POST', headers: new Headers(), json: async () => body } as unknown as Parameters<typeof POST>[0];
}

// Any 32 characters of the z-base-32 alphabet are a well-formed WKD hash.
const HASH = 'ybndrfg8ejkmcpqxot1uwisza345h769';
const valid = { domain: 'example.org', hash: HASH, localPart: 'alice', variant: 1 };

const post = async (body: unknown) => (await POST(makeReq(body))) as unknown as RouteResponse;

function key(status = 200, headers: Record<string, string> = {}) {
  // Binary OpenPGP public-key packet header (tag 6) followed by filler.
  return new Response(new Uint8Array([0x99, 0x01, 0x0d, 0x04, 0x00]), { status, headers });
}

describe('POST /api/wkd-lookup', () => {
  beforeEach(() => {
    mockCreds.mockReset();
    mockThirdPartyOff.mockReset();
    guardedFetch.mockReset();
    mockCreds.mockResolvedValue({ serverUrl: 'https://mail.example.com', authHeader: 'Basic x', username: 'u' });
    mockThirdPartyOff.mockResolvedValue(false);
  });

  it('rejects unauthenticated callers before touching the network', async () => {
    mockCreds.mockResolvedValue(null);
    const res = await post(valid);
    expect(res.status).toBe(401);
    expect(guardedFetch).not.toHaveBeenCalled();
  });

  it('refuses in the no-third-party mode without touching the network', async () => {
    mockThirdPartyOff.mockResolvedValue(true);
    const res = await post(valid);
    expect(res.status).toBe(403);
    expect(guardedFetch).not.toHaveBeenCalled();
  });

  describe('input validation', () => {
    it.each([
      ['a domain carrying a path', { ...valid, domain: 'evil.example/x?' }],
      ['a domain carrying a port', { ...valid, domain: 'evil.example:8080' }],
      ['a domain without a dot', { ...valid, domain: 'localhost' }],
      ['an oversized domain', { ...valid, domain: `${'a'.repeat(250)}.org` }],
      ['a hash of the wrong length', { ...valid, hash: HASH.slice(1) }],
      ['a hash outside z-base-32', { ...valid, hash: '../'.repeat(10) + 'ab' }],
      ['an empty local part', { ...valid, localPart: '' }],
      ['an oversized local part', { ...valid, localPart: 'a'.repeat(257) }],
      ['a variant out of range', { ...valid, variant: 3 }],
      ['a non-numeric variant', { ...valid, variant: '1' }],
      ['a missing field', { domain: 'example.org' }],
    ])('returns 400 for %s', async (_label, body) => {
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(guardedFetch).not.toHaveBeenCalled();
    });

    it('returns 400 for a body that is not JSON', async () => {
      const req = { method: 'POST', headers: new Headers(), json: async () => { throw new Error('bad json'); } } as unknown as Parameters<typeof POST>[0];
      expect((await POST(req) as unknown as RouteResponse).status).toBe(400);
    });
  });

  it('builds the three WKD layouts from the variant, never from a client URL', async () => {
    guardedFetch.mockImplementation(async () => key());
    await post({ ...valid, variant: 0 });
    await post({ ...valid, variant: 1 });
    await post({ ...valid, variant: 2 });
    expect(guardedFetch.mock.calls.map((c) => c[0])).toEqual([
      `https://openpgpkey.example.org/.well-known/openpgpkey/example.org/hu/${HASH}?l=alice`,
      `https://example.org/.well-known/openpgpkey/hu/${HASH}?l=alice`,
      `https://openpgpkey.example.org/.well-known/openpgpkey/hu/${HASH}?l=alice`,
    ]);
  });

  it('percent-encodes the local part into the query', async () => {
    guardedFetch.mockResolvedValueOnce(key());
    await post({ ...valid, localPart: 'a+b&c=d' });
    expect(guardedFetch.mock.calls[0][0]).toBe(`https://example.org/.well-known/openpgpkey/hu/${HASH}?l=a%2Bb%26c%3Dd`);
  });

  it('returns the raw key bytes as an octet stream', async () => {
    guardedFetch.mockResolvedValueOnce(key());
    const res = await post(valid);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(Array.from(new Uint8Array(res.body as ArrayBuffer))).toEqual([0x99, 0x01, 0x0d, 0x04, 0x00]);
    expect(guardedFetch).toHaveBeenCalledTimes(1);
  });

  it('passes no private-host exception to the guard: key hosts are public', async () => {
    guardedFetch.mockResolvedValueOnce(key());
    await post(valid);
    // fetch-ical passes allowPrivateHost / allowedPrivateUrls as a third
    // argument; this route must not.
    expect(guardedFetch.mock.calls[0]).toHaveLength(2);
    expect(guardedFetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ headers: expect.objectContaining({ Accept: 'application/pgp-keys' }) }),
    );
  });

  describe('upstream failures', () => {
    it('maps a non-2xx upstream to 404, so the client tries the next layout', async () => {
      guardedFetch.mockResolvedValueOnce(key(404));
      expect((await post(valid)).status).toBe(404);
    });

    it('returns 404 when the guard rejects the URL (internal address)', async () => {
      guardedFetch.mockRejectedValueOnce(new DisallowedUrlError('https://example.org/'));
      expect((await post(valid)).status).toBe(404);
    });

    it('returns 504 on a timeout', async () => {
      guardedFetch.mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      expect((await post(valid)).status).toBe(504);
    });

    it('returns 502 on a network error', async () => {
      guardedFetch.mockRejectedValueOnce(new Error('ECONNRESET'));
      expect((await post(valid)).status).toBe(502);
    });
  });

  describe('redirects', () => {
    it('follows an https redirect through the guard', async () => {
      guardedFetch
        .mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: 'https://keys.example.net/hu/abc' } }))
        .mockResolvedValueOnce(key());
      const res = await post(valid);
      expect(res.status).toBe(200);
      expect(guardedFetch).toHaveBeenCalledTimes(2);
      expect(guardedFetch.mock.calls[1][0]).toBe('https://keys.example.net/hu/abc');
    });

    it('refuses a redirect to plain http', async () => {
      guardedFetch.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'http://example.org/key' } }));
      expect((await post(valid)).status).toBe(404);
      expect(guardedFetch).toHaveBeenCalledTimes(1);
    });

    it('returns 404 when a redirect hop is disallowed', async () => {
      guardedFetch
        .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://10.0.0.5/key' } }))
        .mockRejectedValueOnce(new DisallowedUrlError('https://10.0.0.5/key'));
      expect((await post(valid)).status).toBe(404);
      expect(guardedFetch).toHaveBeenCalledTimes(2);
    });

    it('returns 404 for a redirect without Location', async () => {
      guardedFetch.mockResolvedValueOnce(new Response(null, { status: 302 }));
      expect((await post(valid)).status).toBe(404);
    });

    it('stops after the redirect limit', async () => {
      guardedFetch.mockImplementation(async () => new Response(null, { status: 302, headers: { location: 'https://example.org/loop' } }));
      expect((await post(valid)).status).toBe(404);
      // The initial request plus MAX_REDIRECTS (3) follow-ups.
      expect(guardedFetch).toHaveBeenCalledTimes(4);
    });
  });

  describe('response size limit', () => {
    it('returns 404 for a declared Content-Length above 2 MB', async () => {
      guardedFetch.mockResolvedValueOnce(key(200, { 'content-length': String(3 * 1024 * 1024) }));
      expect((await post(valid)).status).toBe(404);
    });

    it('stops reading a chunked body at the cap instead of buffering it whole', async () => {
      const chunk = new Uint8Array(64 * 1024).fill(1);
      let pulled = 0;
      let cancelled = false;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled++;
          controller.enqueue(chunk);
        },
        cancel() {
          cancelled = true;
        },
      });
      guardedFetch.mockResolvedValueOnce(new Response(body, { status: 200 }));
      expect((await post(valid)).status).toBe(404);
      expect(cancelled).toBe(true);
      // 32 chunks of 64 KiB cross the 2 MiB cap; a few more may be in flight.
      expect(pulled).toBeLessThan(45);
    });
  });
});
