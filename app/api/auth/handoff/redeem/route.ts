import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import {
  isHandoffCode,
  isHandoffCodeVerifier,
  redeemHandoff,
  reserveHandoffRedeem,
} from '@/lib/auth/handoff-store';
import type { BudgetAttempt } from '@/lib/auth/verify-budget';
import { loginClientAddress } from '@/lib/auth/client-address';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { isStoreUnavailable, storeUnavailableResponse } from '@/lib/auth/store-unavailable';
import { internalServerError } from '@/lib/api/responses';
import { readJsonBody } from '@/lib/api/json-body';
import { phoneSignInRefused, primarySignInRequired } from '@/lib/auth/extra-account';
import { noStore } from '@/lib/api/no-store';

// The mobile app's side of the browser sign-in hand-off. It POSTs the code
// from its callback link with the PKCE verifier behind the challenge it sent
// to the login page, and gets the sign-in the browser parked for it: the
// same fields older builds read from the link's fragment
// (lib/auth/handoff-store.ts, bulwarkmail.org/docs/development/mobile-handoff).
//
// The code and verifier are the only credentials, so this route is
// unauthenticated (the app has no webmail cookies). Every failure is a 400
// and spends the code: invalid_code (never issued or already used),
// expired_code, invalid_verifier; invalid_request for a malformed body. A
// sign-in to a server that is only an extra account, parked before the
// routes that park it refused one, is a 403 primary_sign_in_required.

export const POST = noStore(async function POST(request: NextRequest) {
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  let attempt: BudgetAttempt | null = null;
  try {
    attempt = await reserveHandoffRedeem(loginClientAddress(request));
    if (!attempt) {
      return NextResponse.json({ error: 'too_many_requests' }, { status: 429 });
    }

    const body = await readJsonBody(request);
    const code = body?.code;
    const verifier = body?.code_verifier;
    if (!isHandoffCode(code)) {
      await attempt.fail();
      return NextResponse.json({ error: 'invalid_request' }, { status: 400 });
    }
    if (!isHandoffCodeVerifier(verifier)) {
      // Still spend the code: a malformed verifier is a wrong one.
      await redeemHandoff(code, '');
      await attempt.fail();
      return NextResponse.json({ error: 'invalid_verifier' }, { status: 400 });
    }

    const result = await redeemHandoff(code, verifier);
    if (!result.ok) {
      const error = result.reason === 'verifier_mismatch' ? 'invalid_verifier' : `${result.reason}_code`;
      logger.warn('Mobile hand-off redeem refused', { reason: result.reason });
      await attempt.fail();
      return NextResponse.json({ error }, { status: 400 });
    }

    // The desktop app's sign-in has its own redeem, which writes cookies from these fields.
    if (result.bundle.flow === 'desktop-password' || result.bundle.flow === 'desktop-tokens') {
      await attempt.fail();
      return NextResponse.json({ error: 'invalid_code' }, { status: 400 });
    }

    if (await phoneSignInRefused({ serverUrl: result.bundle.server_url })) {
      logger.warn('Mobile hand-off redeem refused', { reason: 'extra_account_only' });
      await attempt.fail();
      return primarySignInRequired();
    }

    await attempt.refund();
    logger.info('Mobile hand-off redeemed', { flow: result.bundle.flow });
    return NextResponse.json({ ...result.bundle, state: result.state });
  } catch (error) {
    if (isStoreUnavailable(error)) {
      // Nothing was redeemed: the attempt doesn't count.
      if (attempt) await attempt.refund();
      return storeUnavailableResponse();
    }
    if (attempt) await attempt.fail();
    return internalServerError('Mobile hand-off redeem error', error);
  }
});
