import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAuth } from '@/lib/admin/session';
import { logger } from '@/lib/logger';
import { errorMessage } from '@/lib/error-message';
import { storedDataUnavailableResponse } from '@/lib/stored-data-errors';
import { readRunLog } from '@/lib/updater/files';
import { LOG_ID_PATTERN } from '@/lib/updater/validate';

/**
 * GET /api/admin/updater/log?id=<run id>
 * The log the update agent wrote for one run, as plain text (its last
 * 256 KiB). Only ids of the agent's own form are looked up.
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdminAuth(request);
    if ('error' in auth) return auth.error;
    const id = request.nextUrl.searchParams.get('id') ?? '';
    if (!LOG_ID_PATTERN.test(id)) return NextResponse.json({ error: 'invalid id' }, { status: 400 });
    const text = await readRunLog(id);
    if (text === null) return NextResponse.json({ error: 'no log for this run' }, { status: 404 });
    return new NextResponse(text, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    logger.error('updater log GET error', { error: errorMessage(err) });
    const unavailable = storedDataUnavailableResponse(err, { 'Cache-Control': 'no-store' });
    if (unavailable) return unavailable;
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}
