import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getClientIP } from '@/lib/admin/session';
import { checkInDevice, DEVICE_ID_RE, DEVICE_SECRET_RE, REGISTER_PER_HOUR, registerDevice, TooManyDevicesError } from '@/lib/devices/registry';
import { addressLimitKey } from '@/lib/security/ip-ranges';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { getStore } from '@/lib/shared-store';
import { getLiveStalwartCredentials } from '@/lib/stalwart/credentials';
import { storedName } from '@/lib/auth/stored-name';
import { isInstanceServer } from '@/lib/auth/instance-details';
import { isStoreUnavailable } from '@/lib/stored-data-errors';
import { internalServerError, notAuthenticated } from '@/lib/api/responses';
import { noStore } from '@/lib/api/no-store';

const MAX_BODY_BYTES = 2048;
// Per address: a whole office can sit behind one, checking in as it starts up.
const PER_MINUTE = 300;

function cleanText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[^\x20-\x7e]/g, '').trim().slice(0, 64);
}

/**
 * POST /api/devices
 *
 * With `{ id, secret }`: a device checks in and hears whether a wipe waits for
 * it. No session needed, and nothing goes to the mail server: a device whose
 * password was revoked still has to learn about its wipe.
 *
 * Without them: a new device registers for the signed-in account in the sealed
 * context cookie (the slot header picks which). That needs a live session
 * cookie, so a browser that restarted registers once its session is restored.
 */
export const POST = noStore(async function POST(request: NextRequest) {
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;

  const limit = await getStore().counters.reserve([
    { key: `device-checkin:${addressLimitKey(getClientIP(request))}`, max: PER_MINUTE, windowMs: 60_000 },
  ]).catch(() => ({ ok: true }));
  if (!limit.ok) return NextResponse.json({ error: 'rate limited' }, { status: 429 });

  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return NextResponse.json({ error: 'too large' }, { status: 413 });
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: 'bad request' }, { status: 400 });
    }
    const info = { platform: cleanText(body?.platform), appVersion: cleanText(body?.appVersion) };

    if (body?.id !== undefined || body?.secret !== undefined) {
      if (typeof body.id !== 'string' || !DEVICE_ID_RE.test(body.id) || typeof body.secret !== 'string' || !DEVICE_SECRET_RE.test(body.secret)) {
        return NextResponse.json({ error: 'unknown_device' }, { status: 404 });
      }
      const device = await checkInDevice(body.id, body.secret, info);
      if (!device) return NextResponse.json({ error: 'unknown_device' }, { status: 404 });
      if (device.wipe) return NextResponse.json({ wipe: { requestedAt: device.wipe.requestedAt } });
      // Its data went already. A device still holding this row starts over.
      return NextResponse.json(device.wipedAt ? { wipe: null, wiped: true } : { wipe: null });
    }

    const creds = await getLiveStalwartCredentials(request);
    if (!creds) return notAuthenticated();
    // The list is of the organisation's devices: none for an account at a server the user typed.
    if (!creds.trusted && !(await isInstanceServer(creds.serverUrl))) return NextResponse.json({ wipe: null });
    const stored = await storedName(creds, request);
    if (stored === 'unavailable') {
      return NextResponse.json({ error: 'Temporarily unavailable' }, { status: 503, headers: { 'Retry-After': '30' } });
    }
    if (!stored) return NextResponse.json({ wipe: null });
    // Per account, not per address: one hour-long counter per signed-in
    // account, so nobody can fill the counter store by changing addresses.
    const account = createHash('sha256').update(`${creds.serverUrl}\n${stored.name}`).digest('base64url');
    const newRows = await getStore().counters.reserve([
      { key: `device-register:${account}`, max: REGISTER_PER_HOUR, windowMs: 60 * 60 * 1000 },
    ]).catch(() => ({ ok: true }));
    if (!newRows.ok) return NextResponse.json({ error: 'rate limited' }, { status: 429 });
    const created = await registerDevice(stored.name, creds.serverUrl, info);
    // The device checks the row is for the account it asked for, by the name it signed in with.
    return NextResponse.json({ ...created, user: creds.username, wipe: null });
  } catch (error) {
    if (error instanceof TooManyDevicesError) {
      return NextResponse.json({ error: 'too_many_devices' }, { status: 429 });
    }
    if (isStoreUnavailable(error)) {
      return NextResponse.json({ error: 'Temporarily unavailable' }, { status: 503, headers: { 'Retry-After': '30' } });
    }
    return internalServerError('device check-in', error);
  }
});
