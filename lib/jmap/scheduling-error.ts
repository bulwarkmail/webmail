/**
 * The server refused the change because of the iTIP messages it would send
 * (Stalwart fails the whole CalendarEvent/set with `forbidden`
 * when the account may not send scheduling messages). The same change
 * without `sendSchedulingMessages` can still be saved.
 */
export class SchedulingDeniedError extends Error {
  /** `offerWithout`: a drag, a delete or a change to a series may offer to go on without telling anybody. */
  constructor(readonly reason: string, readonly offerWithout = false) {
    super(reason);
    this.name = 'SchedulingDeniedError';
  }
}
