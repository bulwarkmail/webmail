import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { verifyCurrentAdminSession } from '@/lib/admin/session';
import { ADMIN_SESSION_COOKIE } from '@/lib/admin/types';

/**
 * GET /api/admin/session - whether this browser has an open admin session.
 *
 * Answers `{ open: boolean }` and nothing else: not who signed in, how, or
 * since when. A plugin asks through api.admin.hasSession() to decide
 * whether to offer its page in the admin area (a key the administrator has
 * to change); the mail user is not the admin, so nothing else tells it.
 *
 * It reads the caller's own cookie and changes nothing: an expired or
 * signed-out cookie stays where it is, no Stalwart login opens a session, and
 * a shared store that can't be reached reads as "no".
 */
export async function GET(request?: Request) {
  const answer = (open: boolean) => NextResponse.json({ open }, { headers: { 'Cache-Control': 'no-store' } });
  try {
    const token = (await cookies()).get(ADMIN_SESSION_COOKIE)?.value;
    if (!token) return answer(false);
    return answer((await verifyCurrentAdminSession(token, false, request)) !== null);
  } catch {
    return answer(false);
  }
}
