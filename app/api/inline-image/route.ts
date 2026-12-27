import { NextRequest, NextResponse } from 'next/server';
import { isNoThirdPartyTrafficOn, thirdPartyRefusal } from '@/lib/admin/third-party-mode';
import { readJsonBodyCapped } from '@/lib/api/json-body';
import { hasSessionSecret } from '@/lib/auth/session-secret';
import { readBodyCapped } from '@/lib/security/capped-body';
import { createHeldBodyBudget, type HeldBody } from '@/lib/security/held-bodies';
import { fetchPicture, sniffImageType } from '@/lib/security/remote-picture';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { lookupLease, NO_STORE, senderIconAccess } from '@/lib/sender-icon-access';

/**
 * POST /api/inline-image { url } - a picture of the user's signature, for the
 * composer to attach as an inline part (#2060). The browser can't read the
 * bytes of a picture on another site.
 *
 * - Signed-in webmail pages only, counted per mailbox (lib/sender-icon-access.ts);
 *   off without SESSION_SECRET, where sessions can't be told apart.
 * - https only, redirects included: on a plain hop anyone on the way could
 *   swap the picture that goes out in the user's mail.
 * - Only PNG, JPEG, GIF and WebP come back, which mail clients show, told by
 *   their bytes whatever the remote server says they are.
 */

const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 10_000;
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; Bulwark Webmail signature images)',
  Accept: 'image/png,image/jpeg,image/gif,image/webp',
};
const MAIL_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const imageBudget = createHeldBodyBudget(() => ({ bytesPerOwner: 8 * MAX_BYTES, bytesInAll: 32 * MAX_BYTES }));

const refusal = (status: number) => new NextResponse(null, { status, headers: NO_STORE });

export async function POST(request: NextRequest) {
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  if (!hasSessionSecret()) return refusal(404);
  if (await isNoThirdPartyTrafficOn()) return thirdPartyRefusal('Signature images');

  const access = await senderIconAccess(request, 'inline-image');
  if ('refusal' in access) return refusal(access.refusal.status);

  const body = await readJsonBodyCapped(request, 16 * 1024);
  const url = (body as { url?: unknown } | null)?.url;
  if (typeof url !== 'string' || !URL.canParse(url) || new URL(url).protocol !== 'https:') return refusal(400);

  const lease = lookupLease(access.caller, 'inline-image');
  if (!(await lease.take())) return refusal(429);
  const held: HeldBody | null = imageBudget.take(access.caller.owners[0]);
  let sending = false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchPicture(url, HEADERS, controller.signal, { httpsOnly: true });
    if (!res) return refusal(502);
    const image = await readBodyCapped(res, MAX_BYTES, controller, held ?? undefined);
    if (!image) return refusal(413);
    const bytes = new Uint8Array(image);
    const type = sniffImageType(bytes);
    if (!type || !MAIL_IMAGE_TYPES.has(type)) return refusal(415);
    sending = true;
    return new NextResponse(held?.respond(bytes) ?? bytes, {
      headers: {
        ...NO_STORE,
        'Content-Type': type,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  } catch {
    return refusal(502);
  } finally {
    clearTimeout(timer);
    if (!sending) held?.release();
    await lease.release();
  }
}
