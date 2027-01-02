import { jmapErrorType } from '@/lib/jmap/core/errors';

type WebPushStep = 'blocked' | 'not-granted' | 'relay' | 'relay-no-encryption' | 'verification-timeout' | 'teardown';

/** A step that failed for a reason the user can act on. The message stays for logs. */
export class WebPushStepError extends Error {
  constructor(public readonly step: WebPushStep, message: string) {
    super(message);
    this.name = 'WebPushStepError';
  }
}

export type WebPushErrorKey =
  | 'error_blocked' | 'error_not_granted' | 'error_relay' | 'error_relay_no_encryption'
  | 'error_verification_timeout' | 'error_teardown'
  | 'error_forbidden' | 'error_over_quota' | 'error_push_service';

const STEP_MESSAGES: Record<WebPushStep, WebPushErrorKey> = {
  blocked: 'error_blocked',
  'not-granted': 'error_not_granted',
  relay: 'error_relay',
  'relay-no-encryption': 'error_relay_no_encryption',
  'verification-timeout': 'error_verification_timeout',
  teardown: 'error_teardown',
};

/**
 * Chromium browsers reject pushManager.subscribe() with
 * `AbortError: Registration failed - push service error` (or `... push service
 * not available`) when the browser itself can't reach its push service. Brave
 * does this by default until "Use Google services for push messaging" is on,
 * and a VPN, firewall or DNS filter that blocks Google's push servers does it
 * in Chrome. Nothing on the mail server or the relay can fix that.
 */
function isBrowserPushServiceFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  return name === 'AbortError' && typeof message === 'string' && /push service/i.test(message);
}

/** The key under settings.notifications.push that says what went wrong, if any does. */
export function webPushErrorKey(error: unknown): WebPushErrorKey | null {
  if (error instanceof WebPushStepError) return STEP_MESSAGES[error.step];
  if (isBrowserPushServiceFailure(error)) return 'error_push_service';
  const type = jmapErrorType(error);
  if (type === 'forbidden') return 'error_forbidden';
  if (type === 'overQuota') return 'error_over_quota';
  return null;
}
