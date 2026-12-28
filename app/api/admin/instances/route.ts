import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAuth } from '@/lib/admin/session';
import { getStore } from '@/lib/shared-store';
import { noStore } from '@/lib/api/no-store';

/** Instances that checked in this recently count as running. */
const RECENT_MS = 60_000;

/**
 * GET /api/admin/instances
 * Which store this deployment uses and how many instances checked in during
 * the last minute (#1066), for the line on the admin overview. The store's
 * address never carries its password.
 */
export const GET = noStore(async function GET(request: NextRequest) {
  const auth = await requireAdminAuth(request);
  if ('error' in auth) return auth.error;

  const store = getStore();
  const { mode, location } = store.status();
  if (mode === 'local') {
    return NextResponse.json({ mode, location, instances: 1 });
  }
  try {
    const replicas = await store.replicas.recent(RECENT_MS);
    return NextResponse.json({ mode, location, instances: replicas.length });
  } catch {
    return NextResponse.json({ mode, location, instances: null, error: 'unavailable' });
  }
});
