import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getClientIP } from '@/lib/admin/session';
import { configManager } from '@/lib/admin/config-manager';
import { strictDeviceSubject } from '@/lib/admin/server-device-policy';
import { resolvePolicy, sanitizeScopes } from '@/lib/admin/policy-scopes';
import { SchedulingError } from './scheduling-error';
import { readBodyCapped } from '@/lib/security/capped-body';
import { addressLimitKey } from '@/lib/security/ip-ranges';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { getStore } from '@/lib/shared-store';
import { getStalwartCredentials } from '@/lib/stalwart/credentials';
import { storedName } from '@/lib/auth/stored-name';

const headers = { 'Cache-Control': 'no-store' };
const fail = (status: number) => NextResponse.json({ error: 'Scheduling request unavailable' }, { headers, status });

type Operation = (owner: string, input: Record<string, unknown>, guestKey: string | undefined, version: string) => Promise<object>;

/** `setting` is the admin setting that turns the feature on (Admin > Settings > Scheduling, or its environment variable). */
export async function schedulingRequest(request: NextRequest, setting: 'meetingPollsEnabled' | 'bookingPagesEnabled', namespace: string, operate: Operation) {
  const denied = rejectCrossOriginRequest(request);
  if (denied) return denied;
  try {
    await configManager.ensureLoaded();
    if (!configManager.get<boolean>(setting, false)) return fail(404);
    const limit = await getStore().counters.reserve([
      { key: namespace + ':' + addressLimitKey(getClientIP(request)), max: 180, windowMs: 60000 },
    ]);
    if (!limit.ok) return fail(429);
    const bytes = await readBodyCapped(request, 32768);
    if (!bytes) return fail(413);
    const body = JSON.parse(new TextDecoder().decode(bytes));
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400);
    const policy = configManager.getPolicy();
    // Suspend invitations when calendar rules change. Revalidate through
    // the organizer's signed-in session without retaining their group list.
    const version = createHash('sha256').update(JSON.stringify([
      policy.features?.calendarEnabled,
      ...sanitizeScopes(policy.scopes).filter(s => s.policy.features?.calendarEnabled !== undefined)
        .map(s => [s.match, s.policy.features?.calendarEnabled]),
    ])).digest('hex');
    if ('key' in body || 'owner' in body) {
      if (typeof body.key !== 'string' || typeof body.owner !== 'string' || !/^[a-f0-9]{48}$/.test(body.key)) return fail(404);
      if (namespace === 'booking-pages' && (body.action === 'request' || body.action === 'move')) {
        const requests = await getStore().counters.reserve([
          { key: 'booking-' + body.action + ':' + addressLimitKey(getClientIP(request)), max: body.action === 'request' ? 5 : 10, windowMs: 3600000 },
        ]);
        if (!requests.ok) return fail(429);
      }
      return NextResponse.json(await operate(body.owner, body, body.key, version), { headers });
    }
    const creds = await getStalwartCredentials(request);
    if (!creds?.trusted || !creds.accountName ||
        request.headers.get('X-JMAP-Cookie-Slot') !== String(creds.slot)) return fail(403);
    const subject = await strictDeviceSubject(creds);
    if (!subject) return fail(503);
    if (!resolvePolicy(policy, subject).policy.features.calendarEnabled) return fail(403);
    const stored = await storedName(creds, request);
    if (stored === 'unavailable') return fail(503);
    if (!stored) return fail(403);
    // The owner is in the links guests hold, so a name the sign-in proved stays as it is.
    const name = stored.renamed ? stored.name : creds.accountName;
    const owner = createHash('sha256').update(JSON.stringify([creds.serverUrl, name])).digest('hex');
    return NextResponse.json({ owner, ...await operate(owner, body, undefined, version) }, { headers });
  } catch (error) {
    return fail(error instanceof SchedulingError ? error.status : error instanceof SyntaxError ? 400 : 503);
  }
}
