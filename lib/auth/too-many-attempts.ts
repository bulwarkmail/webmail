import { NextResponse } from 'next/server';
import { LOGIN_BUDGET_RETRY_AFTER_SECONDS } from '@/lib/auth/verify-budget';

/**
 * 429 for a sign-in after too many tries: this server's own limit, or the mail
 * server's (Stalwart, a legacy-proxy) with the Retry-After it sent. Without
 * one there is none here either, and the page names no time.
 */
export function tooManyAttempts(retryAfter: string | null | undefined = String(LOGIN_BUDGET_RETRY_AFTER_SECONDS)): NextResponse {
  return NextResponse.json(
    { error: 'too_many_attempts' },
    { status: 429, headers: { 'Cache-Control': 'no-store', ...(retryAfter ? { 'Retry-After': retryAfter } : {}) } },
  );
}
