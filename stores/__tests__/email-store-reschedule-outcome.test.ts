import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { holdSend, resetHeldSends } from '@/lib/outgoing/held-registry';
import { RescheduleDroppedError } from '@/lib/jmap/reschedule-error';
import { SendUnconfirmedError } from '@/lib/jmap/email-submission';

// "Send now" and Reschedule of a send in its Undo window: what waits with the
// send (the answered flag, Archive after replying, the plugin notice) may run
// only when the message goes. When the reschedule left the message unsent, or
// nobody knows what the server did, none of it may follow.

function makeClient(outcome: unknown): IJMAPClient {
  return {
    getAccountId: () => 'acc-me',
    rescheduleEmailSubmission: vi.fn().mockRejectedValue(outcome),
    getScheduledEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0, totalByAccount: {}, nextPosition: 0 }),
  } as unknown as IJMAPClient;
}

describe('a reschedule of a held send that fails', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useEmailStore.setState({ scheduledEmails: [], pendingUndoSend: null });
  });
  afterEach(() => {
    resetHeldSends();
    vi.useRealTimers();
  });

  async function rescheduleHeld(outcome: unknown) {
    const client = makeClient(outcome);
    const sendAt = new Date(Date.now() + 5000).toISOString();
    const answer = vi.fn().mockResolvedValue(undefined);
    const announce = vi.fn();
    expect(holdSend(client, { scheduled: true, emailSubmissionId: 's1', sendAt } as never, { answer, announce })).toBe(true);
    useEmailStore.setState({ pendingUndoSend: { submissionId: 's1', emailId: 'e1', identityId: 'i1', sendAt, isSmime: false } });

    const error = await useEmailStore.getState()
      .rescheduleScheduledEmail(client, 's1', 'e1', 'i1', new Date(Date.now() + 1000).toISOString())
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(60_000);
    return { error, answer, announce };
  }

  it.each([
    ['nothing replaced the canceled original', new RescheduleDroppedError('lost', true)],
    ['the answer to the replacement was lost', new SendUnconfirmedError()],
  ])('runs nothing that waits for the send when %s', async (_, outcome) => {
    const { error, answer, announce } = await rescheduleHeld(outcome);

    expect(error).toBe(outcome);
    expect(answer).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
    expect(useEmailStore.getState().pendingUndoSend).toBeNull();
  });

  it('keeps the send held when the reschedule failed before changing anything', async () => {
    const { answer, announce } = await rescheduleHeld(new Error('Failed to cancel scheduled send'));

    expect(answer).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith('s1');
    expect(useEmailStore.getState().pendingUndoSend).toMatchObject({ submissionId: 's1' });
  });
});
