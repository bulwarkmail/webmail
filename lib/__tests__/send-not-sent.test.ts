import { describe, expect, it } from 'vitest';
import { RequestNotSentError, RequestTimeoutError } from '@/lib/jmap/core/errors';
import { isNetworkFailure } from '@/lib/jmap/core/interceptor';
import { SendUnconfirmedError, requestNeverRan, submissionFailure } from '@/lib/jmap/email-submission';

// A send that waited too long for a free connection to the server never left
// the client: it isn't "may have gone out", as one that timed out on the wire is.
describe('a send that never got a connection', () => {
  it('counts as never run, and fails as itself', () => {
    const error = new RequestNotSentError(30_000);
    expect(requestNeverRan(error)).toBe(true);
    expect(submissionFailure(error)).toBe(error);
    expect(isNetworkFailure(error)).toBe(false);
  });

  it('leaves a timeout on the wire as unconfirmed', () => {
    const error = new RequestTimeoutError(30_000);
    expect(requestNeverRan(error)).toBe(false);
    expect(submissionFailure(error)).toBeInstanceOf(SendUnconfirmedError);
  });
});
