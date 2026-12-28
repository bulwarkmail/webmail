import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { logger } from '@/lib/logger';
import { loggableError } from '@/lib/oauth/answer-summary';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { loginClientAddress } from '@/lib/auth/client-address';
import { isHandoffCodeVerifier } from '@/lib/auth/handoff-store';
import { isStoreUnavailable, storeUnavailableResponse } from '@/lib/auth/store-unavailable';
import type { BudgetAttempt } from '@/lib/auth/verify-budget';
import { isWebAppCode, isWebAppState, redeemWebAppSignIn, reserveWebAppRedeem } from '@/lib/auth/web-app-handoff';
import { writeProviderSignInCookies } from '@/lib/oauth/provider-sign-in-cookies';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { rejectNonJsonBody } from '@/app/api/auth/json-request';
import { readJsonBody } from '@/lib/api/json-body';
import { checkExtraAccountSignIn } from '@/lib/auth/extra-account';
import { noStore } from '@/lib/api/no-store';

function answer(body: Record<string, unknown>, status: number) {
  return NextResponse.json(body, { status });
}

export const POST = noStore(async function POST(request: NextRequest) {
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  const notJson = rejectNonJsonBody(request);
  if (notJson) return notJson;
  let attempt: BudgetAttempt | null = null;
  try {
    attempt = await reserveWebAppRedeem(loginClientAddress(request));
    if (!attempt) return answer({ error: 'too_many_requests' }, 429);

    const body = await readJsonBody(request);
    const { state, code, code_verifier: verifier } = body ?? {};
    const slot = body?.slot === undefined ? 0 : body.slot;
    if (
      !isWebAppState(state)
      || !isWebAppCode(code)
      || !isHandoffCodeVerifier(verifier)
      || typeof slot !== 'number' || !Number.isInteger(slot) || slot < 0 || slot >= MAX_ACCOUNT_SLOTS
    ) {
      await attempt.fail();
      return answer({ error: 'invalid_request' }, 400);
    }

    const result = await redeemWebAppSignIn(state, verifier, code);
    if (!result.ok) {
      logger.warn('Web app hand-off redeem refused', { reason: result.reason });
      if (result.reason === 'not_ready') {
        await attempt.refund();
        return answer({ error: 'not_ready' }, 409);
      }
      await attempt.fail();
      if (result.reason === 'wrong_code') return answer({ error: 'wrong_code', tries_left: result.triesLeft }, 400);
      return answer({ error: result.reason === 'verifier_mismatch' ? 'invalid_verifier' : 'invalid_code' }, 400);
    }

    await attempt.refund();
    const { signIn } = result;
    // These cookies sign this browser in: a server that is only an extra
    // account needs a sign-in to another server here (#1687).
    const extraAccount = await checkExtraAccountSignIn(request, signIn.server_url, '');
    if (!extraAccount.ok) return extraAccount.response;
    writeProviderSignInCookies(await cookies(), slot, {
      accessToken: signIn.access_token,
      refreshToken: signIn.refresh_token,
      idToken: signIn.id_token,
      serverId: signIn.server_id,
      signedInAt: signIn.signed_in_at,
      remember: signIn.remember,
    }, request.nextUrl.basePath);
    logger.info('Web app hand-off redeemed');
    return answer({
      server_url: signIn.server_url,
      access_token: signIn.access_token,
      expires_in: signIn.expires_in,
      signed_in_at: signIn.signed_in_at,
      remember: signIn.remember,
    }, 200);
  } catch (error) {
    if (isStoreUnavailable(error)) {
      if (attempt) await attempt.refund();
      return storeUnavailableResponse();
    }
    if (attempt) await attempt.fail();
    logger.error('Web app hand-off redeem error', { error: loggableError(error) });
    return answer({ error: 'Internal server error' }, 500);
  }
});
