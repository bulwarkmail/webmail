import { NextResponse } from 'next/server';
import { withoutCaching } from '@/lib/api/no-store';
import { logger } from '@/lib/logger';
import { loggableError } from '@/lib/oauth/answer-summary';

/**
 * The catch-all of a route: log `error` under `message` and answer 500,
 * without the error's details. The log gets the error's message, except a
 * JSON parser's, which quotes the text it read (a body with a password in
 * it, a stored record with tokens).
 */
export function internalServerError(message: string, error: unknown, init?: { headers?: HeadersInit }): NextResponse {
  logger.error(message, { error: loggableError(error) });
  return withoutCaching(NextResponse.json({ error: 'Internal server error' }, { status: 500, ...init }));
}

/** An error code or text with its status, and what else the page needs to know about it. */
export function jsonError(error: string, status: number, extra?: Record<string, unknown>): NextResponse {
  return withoutCaching(NextResponse.json({ error, ...extra }, { status }));
}

/** The 401 for a request without the signed-in user's credentials. */
export function notAuthenticated(init?: { headers?: HeadersInit }): NextResponse {
  return withoutCaching(NextResponse.json({ error: 'Not authenticated' }, { status: 401, ...init }));
}

/** The 503 for a request whose login the mail server couldn't confirm, where that is needed. */
export function mailServerUnavailable(): NextResponse {
  return withoutCaching(NextResponse.json({ error: 'Mail server unavailable' }, { status: 503 }));
}

/** The 400 for a body that must be JSON and isn't. */
export function invalidJsonBody(): NextResponse {
  return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
}
