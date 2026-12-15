import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { holdSend, releaseHeldSend, resetHeldSends, takeHeldSend } from '../held-registry';
import { HELD_ANSWER_SETTLE_MS, resetHeldAnswers, resumeHeldAnswers } from '../held-answers';

// A reload of the main window during a reply's Undo window lost the answered
// flag that waited for it (#2130).

const answer = { emailId: 'orig-1', keyword: '$answered' as const, login: 'login-a' };
const sendClient = { getAccountId: () => 'acc' } as unknown as IJMAPClient;

function hold(seconds = 10) {
  const sendAt = new Date(Date.now() + seconds * 1000).toISOString();
  holdSend(sendClient, { scheduled: true, emailSubmissionId: 'sub-1', sendAt, emailId: 'sent-1' } as never, {
    answer: vi.fn(async () => {}),
    answerFor: { answer, sent: { emailId: 'sent-1', login: 'login-a' } },
  });
  return sendAt;
}

/** What survives a reload: storage, not the timers of the page. */
function reload() {
  const kept = sessionStorage.getItem('bulwark.heldAnswers');
  resetHeldSends();
  if (kept) sessionStorage.setItem('bulwark.heldAnswers', kept);
}

describe('the answered flag after a reload during Undo', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
  });
  afterEach(() => {
    resetHeldSends();
    resetHeldAnswers();
    vi.useRealTimers();
  });

  function resume(keywords: Record<string, boolean> | null) {
    const getEmailFields = vi.fn(async () => (keywords ? [{ id: 'sent-1', keywords }] : []));
    const mark = vi.fn(async () => {});
    resumeHeldAnswers({ clientFor: () => ({ getEmailFields }) as unknown as IJMAPClient, mark });
    return { getEmailFields, mark };
  }

  it('is set once the reply went', async () => {
    hold();
    sessionStorageSnapshot();
    reload();
    const { mark, getEmailFields } = resume({ $seen: true });
    await vi.advanceTimersByTimeAsync(9000);
    expect(mark).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000 + HELD_ANSWER_SETTLE_MS);
    expect(getEmailFields).toHaveBeenCalledWith(['sent-1'], ['keywords'], undefined);
    expect(mark).toHaveBeenCalledWith(answer);
  });

  it('is not set when the reply came back to Drafts', async () => {
    hold();
    reload();
    const { mark } = resume({ $draft: true });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(mark).not.toHaveBeenCalled();
  });

  it('is not kept once the page itself set it, or the send was undone', async () => {
    hold();
    releaseHeldSend(sendClient, { submissionId: 'sub-1' });
    expect(sessionStorage.length).toBe(0);
    hold();
    takeHeldSend(sendClient, { submissionId: 'sub-1' });
    expect(sessionStorage.length).toBe(0);
  });
});

function sessionStorageSnapshot() {
  expect(sessionStorage.getItem('bulwark.heldAnswers')).toContain('orig-1');
}
