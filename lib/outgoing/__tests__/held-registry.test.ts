import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { holdSend, replaceHeldSend, resetHeldSends, releaseHeldSend, takeHeldSend } from '../held-registry';
import { announceSent, resetAnnouncedSends } from '@/lib/plugin-after-send';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { HELD_ANSWER_SETTLE_MS, resetHeldAnswers, resumeHeldAnswers } from '../held-answers';

describe('a held send', () => {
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
});

describe('a held answer', () => {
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
});
