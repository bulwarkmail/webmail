import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { holdSend, replaceHeldSend, resetHeldSends } from '../held-registry';
import { announceSent, resetAnnouncedSends } from '@/lib/plugin-after-send';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';

// A send in its Undo window waits with what follows it: the answered flag,
// Archive after replying and the plugins' onAfterEmailSend. Moved to a later
// time it is a scheduled send, and a scheduled send is reported at once,
// with scheduledFor (lib/plugin-after-send.ts), and flagged at once (#985).

const client = { getAccountId: () => 'acc' } as unknown as IJMAPClient;
const MINUTE = 60_000;

describe('a held send that is rescheduled', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    resetHeldSends();
    resetAnnouncedSends();
    clearAllHooks();
    vi.useRealTimers();
  });

  function hold() {
    const answer = vi.fn(async () => {});
    const sendAt = new Date(Date.now() + 10_000).toISOString();
    expect(holdSend(client, { scheduled: true, emailSubmissionId: 's1', sendAt } as never, { answer })).toBe(true);
    return answer;
  }

  it('is reported and flagged at once, with its time, when it now goes after the Undo window', async () => {
    const told = vi.fn();
    emailHooks.onAfterEmailSend.register('p', told);
    const sendAt = new Date(Date.now() + 10_000).toISOString();
    announceSent({ scheduled: true, emailSubmissionId: 's1', sendAt, emailId: 'e1' } as never, { to: ['bob@example.org'], cc: [], bcc: [], subject: 'Hi' }, client);
    const answer = hold();
    const later = new Date(Date.now() + 120 * MINUTE).toISOString();

    replaceHeldSend(client, { submissionId: 's1' }, 's2', later);
    await vi.advanceTimersByTimeAsync(0);

    expect(answer).toHaveBeenCalledTimes(1);
    expect(told).toHaveBeenCalledWith(expect.objectContaining({ submissionId: 's2', scheduledFor: later }));
    await vi.advanceTimersByTimeAsync(130 * MINUTE);
    expect(answer).toHaveBeenCalledTimes(1);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('keeps waiting when it still goes within the Undo window', async () => {
    const answer = hold();
    const soon = new Date(Date.now() + 1000).toISOString();

    replaceHeldSend(client, { submissionId: 's1' }, 's2', soon);
    await vi.advanceTimersByTimeAsync(0);
    expect(answer).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(answer).toHaveBeenCalledTimes(1);
  });
});
