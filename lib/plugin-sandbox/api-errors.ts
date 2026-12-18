/**
 * How a failed api call crosses the sandbox bridge. The sandbox gets a plain
 * Error (`instanceof` does not cross), so outcomes a plugin has to tell apart
 * carry a `name` and a `code` it can check:
 *
 * - SendUnconfirmedError / SEND_UNCONFIRMED_CODE: a raw send
 *   (api.jmap.sendRaw, api.jmap.submitRaw) whose answer was lost. The message
 *   may have gone out; don't send it again. A second raw send of the same
 *   message is refused the same way until the server shows it didn't arrive.
 * - TranslateError with one of TRANSLATE_ERROR_CODES (api.translate.text):
 *   `not_configured` (no translation service on this server: "ask your
 *   administrator"), `rate_limited`, `too_long`, `empty`, `timeout`, `failed`.
 * - UserActionRequiredError / `user_action_required` (api.ui.openPanel,
 *   togglePanel, openDialog on a phone): it would cover the whole screen and
 *   the user didn't just act on the plugin (user-actions.ts).
 */

export const SEND_UNCONFIRMED_CODE = 'send_unconfirmed';

export const TRANSLATE_ERROR_CODES = ['not_configured', 'rate_limited', 'too_long', 'empty', 'timeout', 'failed'] as const;
export type TranslateErrorCode = (typeof TRANSLATE_ERROR_CODES)[number];

/** The codes each error name may carry; the first is the one it gets by default. */
const CODES: Record<string, readonly string[]> = {
  SendUnconfirmedError: [SEND_UNCONFIRMED_CODE],
  TranslateError: TRANSLATE_ERROR_CODES,
  UserActionRequiredError: ['user_action_required'],
};

/** An api.translate failure the plugin tells apart by `code`. */
export class TranslateError extends Error {
  readonly code: TranslateErrorCode;
  constructor(code: TranslateErrorCode, message: string) {
    super(message);
    this.name = 'TranslateError';
    this.code = code;
  }
}

/** Api calls that send mail: a timeout waiting for them leaves the send unconfirmed. */
const SENDING_METHODS = new Set(['jmap.sendRaw', 'jmap.submitRaw']);

export interface ApiErrorFields {
  error: string;
  errorName?: string;
  errorCode?: string;
}

/** What the host posts for an api call that threw `err`. */
export function apiErrorFields(err: unknown): ApiErrorFields {
  const name = err instanceof Error ? err.name : undefined;
  const codes = name && Object.prototype.hasOwnProperty.call(CODES, name) ? CODES[name] : undefined;
  if (codes) {
    const own = (err as Error & { code?: unknown }).code;
    const code = typeof own === 'string' && codes.includes(own) ? own : codes[0];
    return { error: (err as Error).toString(), errorName: name, errorCode: code };
  }
  return { error: (err as Error)?.message ?? String(err) };
}

function namedError(message: string, name?: string, code?: string): Error {
  const error = new Error(message);
  if (name && code && Object.prototype.hasOwnProperty.call(CODES, name) && CODES[name].includes(code)) {
    error.name = name;
    (error as Error & { code?: string }).code = code;
  }
  return error;
}

/** The Error the sandbox rejects an api call with, from what the host posted. */
export function apiErrorFromHost(fields: Partial<ApiErrorFields>): Error {
  return namedError(fields.error ?? 'api error', fields.errorName, fields.errorCode);
}

/** The Error for an api call the host didn't answer within `timeoutMs`. */
export function apiTimeoutError(method: string, timeoutMs: number): Error {
  const message = `API call ${method} timed out after ${Math.round(timeoutMs / 1000)}s`;
  // The host may still be sending: the message may go out.
  return SENDING_METHODS.has(method)
    ? namedError(message, 'SendUnconfirmedError', SEND_UNCONFIRMED_CODE)
    : namedError(message);
}
