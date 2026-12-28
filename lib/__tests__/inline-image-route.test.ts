import { NextRequest, NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DisallowedUrlError } from '@/lib/security/url-guard';

// POST /api/inline-image (#2060): a signature's picture, for the composer to
// attach. The session, the counters and the network are mocked.

const state = {
  signedIn: true,
  secret: true,
  noThirdParty: false,
  leaseOk: true,
  released: 0,
  upstream: [] as Array<Response | Error | ((signal: AbortSignal) => Promise<Response>)>,
  calls: [] as string[],
};

vi.mock('@/lib/admin/third-party-mode', () => ({
  isNoThirdPartyTrafficOn: async () => state.noThirdParty,
  thirdPartyRefusal: () => NextResponse.json({ code: 'no-third-party-traffic' }, { status: 403 }),
}));
vi.mock('@/lib/auth/session-secret', () => ({ hasSessionSecret: () => state.secret }));
vi.mock('@/lib/sender-icon-access', () => ({
  NO_STORE: { 'Cache-Control': 'no-store' },
  senderIconAccess: async () => (state.signedIn
    ? { caller: { owners: ['o'], sessionless: false } }
    : { refusal: new NextResponse(null, { status: 401 }) }),
  lookupLease: () => ({ take: async () => state.leaseOk, release: async () => { state.released++; } }),
}));
vi.mock('@/lib/security/url-guard', async (original) => ({
  ...(await original<typeof import('@/lib/security/url-guard')>()),
  fetchPublicUrl: async (url: string, { signal }: { signal: AbortSignal }) => {
    state.calls.push(url);
    const next = state.upstream.shift();
    if (!next) throw new Error('no upstream answer queued');
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(signal) : next;
  },
}));

const { POST } = await import('@/app/api/inline-image/route');

const LOGO = 'https://www.example.com/logo.png';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

const post = (body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) => POST(new NextRequest('https://mail.example.com/api/inline-image', {
  method: 'POST', signal,
  headers: { 'content-type': 'application/json', origin: 'https://mail.example.com', host: 'mail.example.com', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
}));

beforeEach(() => Object.assign(state, { signedIn: true, secret: true, noThirdParty: false, leaseOk: true, released: 0, upstream: [], calls: [] }));
afterEach(() => vi.useRealTimers());

describe('POST /api/inline-image', () => {
  it('returns the picture with the type its bytes say', async () => {
    state.upstream.push(new Response(PNG, { headers: { 'content-type': 'text/html', 'set-cookie': 'a=1' } }));
    const res = await post({ url: LOGO });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    expect(state.released).toBe(1);
  });

  it('stops reading a picture when the composer closes', async () => {
    const client = new AbortController();
    let stopped = false;
    state.upstream.push(async (signal) => {
      client.abort();
      stopped = signal.aborted;
      return new Response(null, { status: 500 });
    });
    await post({ url: LOGO }, {}, client.signal);
    expect(stopped).toBe(true);
    expect(state.released).toBe(1);
  });

  it('asks the next caller to wait while all picture fetches are busy', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const slow = async () => { await pending; return new Response(PNG); };
    state.upstream.push(...Array(128).fill(slow));
    const running = Array.from({ length: 128 }, () => post({ url: LOGO }));
    try {
      await vi.waitFor(() => expect(state.calls).toHaveLength(128));
      const busy = await post({ url: LOGO });
      expect(busy.status).toBe(503);
      expect(Number(busy.headers.get('retry-after'))).toBeGreaterThan(0);
    } finally {
      finish();
      await Promise.all(running);
    }
    state.upstream.push(new Response(PNG));
    expect((await post({ url: LOGO })).status).toBe(200);
  });

  it('asks the caller to wait until there is room for another picture', async () => {
    const picture = new Uint8Array(1024 * 1024);
    picture.set(PNG);
    state.upstream.push(...Array.from({ length: 9 }, () => new Response(picture)));
    const held = await Promise.all(Array.from({ length: 8 }, () => post({ url: LOGO })));
    try {
      const busy = await post({ url: LOGO });
      expect(busy.status).toBe(503);
      expect(Number(busy.headers.get('retry-after'))).toBeGreaterThan(0);
    } finally {
      await Promise.all(held.map((response) => response.body?.cancel()));
    }
  });

  it.each([
    ['nobody is signed in', { signedIn: false }, 401],
    ['sessions can not be told apart', { secret: false }, 404],
    ['the server contacts no outside host', { noThirdParty: true }, 403],
    ['the mailbox has used up its fetches', { leaseOk: false }, 429],
  ])('fetches nothing when %s', async (_name, change, status) => {
    Object.assign(state, change);
    expect((await post({ url: LOGO })).status).toBe(status);
    expect(state.calls).toEqual([]);
  });

  it('refuses a request from another site', async () => {
    expect((await post({ url: LOGO }, { origin: 'https://evil.example' })).status).toBe(403);
    expect(state.calls).toEqual([]);
  });

  it.each([undefined, 42, 'logo.png', 'http://www.example.com/logo.png', 'data:image/png;base64,AAAA'])('refuses %s as an address', async (url) => {
    expect((await post({ url })).status).toBe(400);
    expect(state.calls).toEqual([]);
  });

  it('refuses a body that is no JSON', async () => {
    expect((await post('{')).status).toBe(400);
  });

  it('follows a redirect, also a relative one', async () => {
    state.upstream.push(redirect('/img/logo.png'), new Response(PNG));
    expect((await post({ url: LOGO })).status).toBe(200);
    expect(state.calls).toEqual([LOGO, 'https://www.example.com/img/logo.png']);
  });

  it('does not follow a redirect to plain http', async () => {
    state.upstream.push(redirect('http://www.example.com/logo.png'));
    expect((await post({ url: LOGO })).status).toBe(502);
    expect(state.calls).toEqual([LOGO]);
  });

  it('gives up on an address inside the network and on endless redirects', async () => {
    state.upstream.push(new DisallowedUrlError('https://10.0.0.5/logo.png'));
    expect((await post({ url: 'https://10.0.0.5/logo.png' })).status).toBe(502);
    state.upstream.push(...Array.from({ length: 10 }, () => redirect('/again')));
    expect((await post({ url: LOGO })).status).toBe(502);
    expect(state.calls).toHaveLength(7);
    expect(state.released).toBe(2);
  });

  it.each([
    ['SVG', '<svg xmlns="http://www.w3.org/2000/svg"></svg>'],
    ['a page', '<!doctype html><p>Not found'],
    ['BMP, which mail clients do not all show', `BM${'\0'.repeat(40)}`],
  ])('refuses %s', async (_name, content) => {
    state.upstream.push(new Response(content, { headers: { 'content-type': 'image/png' } }));
    expect((await post({ url: LOGO })).status).toBe(415);
  });

  it('refuses a picture over 1 MB, announced or not', async () => {
    const large = new Uint8Array(1024 * 1024 + 1);
    large.set(PNG);
    state.upstream.push(new Response(large));
    expect((await post({ url: LOGO })).status).toBe(413);
    state.upstream.push(new Response(PNG, { headers: { 'content-length': String(large.length) } }));
    expect((await post({ url: LOGO })).status).toBe(413);
  });
});
