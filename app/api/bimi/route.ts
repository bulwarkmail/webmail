import { NextRequest, NextResponse } from 'next/server';
import { configManager } from '@/lib/admin/config-manager';
import { isNoThirdPartyTrafficOn, thirdPartyRefusal } from '@/lib/admin/third-party-mode';
import { bimiResolver, normalizeBimiDomain, type BimiAnswer, type BimiIndicator } from '@/lib/bimi/lookup';
import type { BimiInfo } from '@/lib/bimi/types';
import { lookupLease, NO_STORE, NOT_NOW_PNG, senderIconAccess } from '@/lib/sender-icon-access';

/**
 * BIMI sender logos. GET ?domain=<From domain> answers the logo as a PNG, or
 * the same 1x1 transparent PNG /api/favicon sends when there is none (the
 * avatar falls through on naturalWidth <= 1), or NOT_NOW_PNG when it couldn't
 * be looked up now. With &format=json it answers what backs the logo, for the
 * verified badge in the message view.
 *
 * Ask only for messages that passed DMARC for that domain (see
 * brandIndicatorDomain in lib/email-headers.ts): the logo says who the domain
 * is, not that a given message came from it.
 *
 * For a From domain below an organisational one (news.brand.example), the
 * organisational domain is looked up in its place. `exact=1` says the
 * message's remote content may load, so the From domain itself may be asked;
 * whoever asked that way gets that answer without `exact` as well, for as
 * long as it is kept (lib/bimi/lookup.ts). `known=1` changes nothing here: it
 * gives the browser's cache an address of its own for that case
 * (lib/brand-lookup.ts).
 *
 * For the webmail's own signed-in pages, and the logo itself for the mobile
 * app (lib/sender-icon-access.ts), so answers may be kept by the client but
 * never by a cache shared by users.
 */

const TRANSPARENT_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=',
  'base64',
);

const IMAGE_HEADERS = {
  'Content-Type': 'image/png',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
};

// Short enough that switching "Require a mark certificate" reaches browsers
// the same day.
const LOGO_MAX_AGE = 6 * 60 * 60;
const MISSING_MAX_AGE = 60 * 60;

async function requireCertificate(): Promise<boolean> {
  await configManager.ensureLoaded();
  return configManager.get<boolean>('bimiRequireCertificate', false) === true;
}

function info(indicator: BimiIndicator | null, deferred: boolean): BimiInfo {
  if (!indicator) return deferred ? { status: 'none', notNow: true } : { status: 'none' };
  const { status, markType, organization, issuer, domain } = indicator;
  return { status, markType, organization, issuer, domain };
}

export async function GET(request: NextRequest) {
  // The lookups reach the sender's DNS and whatever hosts its record names.
  if (await isNoThirdPartyTrafficOn()) return thirdPartyRefusal('Brand logos');
  const access = await senderIconAccess(request, 'bimi');
  if ('refusal' in access) return access.refusal;

  const domain = normalizeBimiDomain(request.nextUrl.searchParams.get('domain'));
  const asJson = request.nextUrl.searchParams.get('format') === 'json';
  const exact = request.nextUrl.searchParams.get('exact') === '1';
  // What backs a logo is for the signed-in message view; the app shows the logo only.
  if (asJson && access.caller.sessionless) {
    return new NextResponse(null, { status: 401, headers: NO_STORE });
  }
  if (!domain) {
    return new NextResponse(null, { status: 400, headers: NO_STORE });
  }

  const lease = lookupLease(access.caller, 'bimi');
  let answer: BimiAnswer;
  try {
    answer = await bimiResolver().answer(
      domain, () => lease.take(), access.caller.sessionless && access.caller.owners[0], () => lease.release(),
      { exact, askers: access.caller.owners },
    );
  } finally {
    await lease.release();
  }
  let indicator = answer.indicator;
  if (indicator && indicator.status !== 'verified' && await requireCertificate()) indicator = null;
  // Not now (too many lookups running, this caller's budget or running
  // lookups are used up, or the drawing was busy): the next request asks again.
  const cacheControl = (maxAge: number) => (answer.deferred ? NO_STORE['Cache-Control'] : `private, max-age=${maxAge}`);

  if (asJson) {
    return NextResponse.json(info(indicator, answer.deferred), {
      headers: { 'Cache-Control': cacheControl(indicator ? LOGO_MAX_AGE : MISSING_MAX_AGE) },
    });
  }
  if (!indicator) {
    // The app knows the 1x1 placeholder only.
    const placeholder = answer.deferred && !access.caller.sessionless ? NOT_NOW_PNG : TRANSPARENT_PNG;
    return new NextResponse(new Uint8Array(placeholder), {
      headers: { ...IMAGE_HEADERS, 'Cache-Control': cacheControl(MISSING_MAX_AGE), 'X-Bulwark-Bimi': 'missing' },
    });
  }
  return new NextResponse(new Uint8Array(indicator.png), {
    headers: { ...IMAGE_HEADERS, 'Cache-Control': cacheControl(LOGO_MAX_AGE), 'X-Bulwark-Bimi': indicator.status },
  });
}
