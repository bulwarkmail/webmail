import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAuth } from '@/lib/admin/session';
import { configManager } from '@/lib/admin/config-manager';
import { readAdminGroupsClaim } from '@/lib/admin/admin-groups';
import { providerGroups } from '@/lib/admin/provider-groups';
import { getStalwartCredentials } from '@/lib/stalwart/credentials';
import { logger } from '@/lib/logger';

/**
 * GET /api/admin/groups - the groups the identity provider reports for the
 * mail account signed in to this webmail in the admin's browser, so the
 * admin can see what to enter under admin groups (and that the claim arrives
 * at all) before relying on it.
 *
 * `groups` is null when the provider gave no answer for that sign-in, and
 * empty when it answered without the claim.
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdminAuth(request);
    if ('error' in auth) return auth.error;

    await configManager.ensureLoaded();
    const claim = readAdminGroupsClaim(configManager.get<unknown>('adminGroupsClaim', ''));
    const creds = await getStalwartCredentials(request);
    // A server the user typed is never asked: the token would go to its provider.
    if (!creds || !creds.trusted) {
      return NextResponse.json({ claim, signedIn: false }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const groups = await providerGroups(creds, claim);
    return NextResponse.json(
      { claim, signedIn: true, account: creds.accountName, groups },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    logger.error('Admin groups error', { error: error instanceof Error ? error.message : 'Unknown error' });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
