import { OAUTH_ANSWER_MAX_BYTES, readTextCapped } from '@/lib/security/capped-body';
import type { OAuthRequest } from '@/lib/oauth/client-auth';

/**
 * What of a provider's token endpoint answer may go into a log: the OAuth
 * `error` code of an error answer and the names of the fields of any other.
 * Never a value: a token answer holds tokens even when it lacks the one
 * expected, and an error body can repeat what was sent.
 */

/** The `error` code of an OAuth error answer (RFC 6749 section 5.2), or null. */
export function oauthErrorCode(body: string): string | null {
  try {
    const code = (JSON.parse(body) as { error?: unknown }).error;
    return typeof code === 'string' && /^[\w.-]{1,64}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}

/** What an error answer says, all of it fit for a log line. */
export interface Refusal {
  status: number;
  /** The OAuth error code, when the answer has one. */
  error?: string;
  /** For a refused client: how it proved itself, and which ways the provider announces. */
  clientAuth?: OAuthRequest['clientAuth'];
  providerSupports?: OAuthRequest['providerSupports'];
}

/**
 * Read an error answer to `request`. A refused client (`invalid_client`, or
 * 401) is mostly a secret sent the way the provider doesn't take, which the
 * admin fixes with OAUTH_TOKEN_ENDPOINT_AUTH_METHOD, so that is named too.
 */
export async function readRefusal(response: Response, request: OAuthRequest): Promise<Refusal> {
  const { status } = response;
  const { clientAuth, providerSupports } = request;
  const error = oauthErrorCode(await readTextCapped(response, OAUTH_ANSWER_MAX_BYTES).catch(() => ''));
  return {
    status,
    ...(error ? { error } : {}),
    ...(status === 401 || error === 'invalid_client'
      ? {
          clientAuth,
          ...(providerSupports
            ? { providerSupports: typeof providerSupports === 'string' ? providerSupports : providerSupports.slice(0, 20).map((method) => method.slice(0, 64)) }
            : {}),
        }
      : {}),
  };
}

/**
 * What a catch-all logs of an error: its message, except a JSON parser's,
 * which quotes the text it read (a token answer, or a request body that
 * carries a code).
 */
export function loggableError(error: unknown): string {
  if (error instanceof SyntaxError) return 'Not valid JSON';
  return error instanceof Error ? error.message : 'Unknown error';
}

/** The field names of a parsed token answer. */
export function answerFields(answer: unknown): string[] {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return [];
  return Object.keys(answer).slice(0, 20).map((key) => key.slice(0, 64));
}
