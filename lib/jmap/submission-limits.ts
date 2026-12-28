/**
 * Submission hold limits and capability metadata (RFC 8621 section 7), kept
 * separate from email-submission.ts so JMAPClient capability checks do not
 * pull the full submission helpers on boot.
 */

/** A scheduled send later than the server's hold limit. */
export class ScheduleTooLateError extends Error {
  constructor(readonly maxSeconds?: number) {
    super('Scheduled send time is later than the server allows');
    this.name = 'ScheduleTooLateError';
  }
}

/**
 * Stalwart advertises `maxDelayedSend` as a fixed 30 days, while its MTA
 * rejects any hold beyond the `futureRelease` limit, 7 days by default,
 * with "501 5.5.4 Requested hold time exceeds maximum of N seconds".
 */
export const STALWART_ADVERTISED_MAX_DELAYED_SEND = 30 * 24 * 60 * 60;

export const STALWART_DEFAULT_MAX_HOLD = 7 * 24 * 60 * 60;

/** About 31 years: the longest hold RFC 4865 can write (nine digits). */
export const HOLD_BEYOND_ANY_LIMIT = 999_999_999;

/** The hold limit named in a rejected submission, if that was the reason. */
export function parseHoldLimit(description: string | undefined): number | null {
  const m = description?.match(/hold time exceeds maximum of (\d+) seconds/i);
  return m ? Number(m[1]) : null;
}

export type SubmissionCapability = {
  maxDelayedSend?: number;
  submissionExtensions?: unknown;
};
