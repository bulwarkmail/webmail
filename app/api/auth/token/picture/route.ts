import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { idTokenCookieName } from '@/lib/oauth/end-session';
import { idTokenPicture } from '@/lib/oauth/id-token-picture';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';

/**
 * GET /api/auth/token/picture?slot=N - the profile photo the identity
 * provider gave in the slot's id token, or null (#2118).
 *
 * Under /api/auth/token because the id-token cookie is scoped to that path
 * (lib/oauth/end-session.ts). Only reads it: no request goes anywhere, and
 * a slot signed in without a provider, or one whose id token didn't fit the
 * cookie, answers null.
 */
export async function GET(request: NextRequest) {
  const slot = Number(request.nextUrl.searchParams.get('slot') ?? '0');
  if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_ACCOUNT_SLOTS) {
    return NextResponse.json({ error: 'Invalid slot' }, { status: 400 });
  }
  const cookieStore = await cookies();
  const picture = idTokenPicture(cookieStore.get(idTokenCookieName(slot))?.value);
  return NextResponse.json({ picture }, { headers: { 'Cache-Control': 'no-store' } });
}
