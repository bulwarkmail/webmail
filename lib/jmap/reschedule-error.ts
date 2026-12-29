/**
 * The original submission could not be read well enough to replace it safely
 * (missing send time or envelope). Nothing was changed.
 */
export class RescheduleReadError extends Error {
  constructor(message = 'Could not read the original scheduled send') {
    super(message);
    this.name = 'RescheduleReadError';
  }
}

/**
 * A reschedule canceled the original submission, could not create the
 * replacement, and put the original back. The message still goes out at its
 * old time, under a new submission id. `reason` is why the replacement
 * failed.
 */
export class RescheduleRestoredError extends Error {
  constructor(message: string, readonly restoredSubmissionId: string, readonly restoredSendAt?: string, readonly reason?: unknown) {
    super(message);
    this.name = 'RescheduleRestoredError';
  }
}

/**
 * A reschedule canceled the original submission and no submission for the
 * message exists any more: it is not sent and not scheduled. `inDrafts` says
 * whether the copy was put back in Drafts; when false it is still in Sent.
 * `reason` is why the replacement failed.
 */
export class RescheduleDroppedError extends Error {
  constructor(message: string, readonly inDrafts: boolean, readonly reason?: unknown) {
    super(`Reschedule failed and the message is no longer scheduled: ${message}`);
    this.name = 'RescheduleDroppedError';
  }
}
