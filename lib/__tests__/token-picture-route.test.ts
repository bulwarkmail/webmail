// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { idTokenPicture } from '@/lib/oauth/id-token-picture';

// #2118: the OpenID `picture` claim of the slot's id token, for the avatar of
// the signed-in account.

const hoisted = vi.hoisted(() => ({ cookies: new Map<string, string>() }));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (hoisted.cookies.has(name) ? { name, value: hoisted.cookies.get(name)! } : undefined),
  }),
}));

import { GET } from '@/app/api/auth/token/picture/route';

function idToken(claims: Record<string, unknown>): string {
  return `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
}

function get(query: string) {
  return GET(new NextRequest(`https://mail.example.com/api/auth/token/picture${query}`));
}

beforeEach(() => {
  hoisted.cookies.clear();
});

describe('idTokenPicture', () => {
  it('reads an https picture', () => {
    expect(idTokenPicture(idToken({ sub: 'u1', picture: 'https://id.example.com/me.jpg' }))).toBe('https://id.example.com/me.jpg');
  });

  it.each([
    ['an http URL', 'http://id.example.com/me.jpg'],
    ['a data: URL', 'data:image/png;base64,AAAA'],
    ['a javascript: URL', 'javascript:alert(1)'],
    ['no URL', 'me.jpg'],
    ['no string', 42],
  ])('refuses %s', (_label, picture) => {
    expect(idTokenPicture(idToken({ sub: 'u1', picture }))).toBeNull();
  });

  it('answers null without a picture or a JWT', () => {
    expect(idTokenPicture(idToken({ sub: 'u1' }))).toBeNull();
    expect(idTokenPicture('not-a-jwt')).toBeNull();
    expect(idTokenPicture(undefined)).toBeNull();
  });
});

describe('GET /api/auth/token/picture', () => {
  it("answers the picture in the slot's id token", async () => {
    hoisted.cookies.set('jmap_idt', idToken({ picture: 'https://id.example.com/zero.jpg' }));
    hoisted.cookies.set('jmap_idt_2', idToken({ picture: 'https://id.example.com/two.jpg' }));
    const res = await get('?slot=2');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ picture: 'https://id.example.com/two.jpg' });
  });

  it('answers null for a slot without an id token', async () => {
    const res = await get('?slot=1');
    expect(await res.json()).toEqual({ picture: null });
  });

  it.each(['?slot=-1', '?slot=99', '?slot=1.5', '?slot=x'])('refuses %s', async (query) => {
    const res = await get(query);
    expect(res.status).toBe(400);
  });
});
