// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { undoDelayUntil } from '../outgoing/undo-delay';
import { emailHooks, clearAllHooks } from '../plugin-hooks';
import { takeHeldSend, releaseHeldSend } from '../outgoing/held-registry';
import { announceSent, resetAnnouncedSends } from '../plugin-after-send';

const message = { to: ['bob@example.com'], cc: [], bcc: [], subject: 'Hi' };

beforeEach(() => {
  vi.useFakeTimers();
  clearAllHooks();
  resetAnnouncedSends();
});
afterEach(() => vi.useRealTimers());

describe('announceSent for a send held back for undo', () => {
  const held = () => ({ scheduled: true, emailId: 'e1', emailSubmissionId: 's1', sendAt: new Date(Date.now() + 10_000).toISOString() });

  it('holds a composer Undo delay but reports a user schedule immediately', () => {
    const sent = vi.fn();
    emailHooks.onAfterEmailSend.register('t', sent);
    announceSent(held(), { ...message, delayedUntil: undoDelayUntil(10) });
    expect(sent).not.toHaveBeenCalled();
    takeHeldSend(undefined, { submissionId: 's1' });
    vi.advanceTimersByTime(20_000);
    expect(sent).not.toHaveBeenCalled();
    const planned = held();
    announceSent(planned, { ...message, delayedUntil: planned.sendAt });
    expect(sent).toHaveBeenCalledWith(expect.objectContaining({ scheduledFor: planned.sendAt }));
  });

  it('releases only the Undo notice for the account that sent it', () => {
    const sent = vi.fn();
    emailHooks.onAfterEmailSend.register('t', sent);
    for (const id of ['one', 'two']) {
      announceSent({ ...held(), submissionAccountId: id, emailAccountId: id }, { ...message, delayedUntil: undoDelayUntil(10) });
    }
    takeHeldSend(undefined, { submissionId: 's1', submissionAccountId: 'one' });
    vi.advanceTimersByTime(10_000);
    expect(sent).toHaveBeenCalledOnce();
    expect(sent).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'two', scheduledFor: null }));
  });

  it('reports when the hold runs out', () => {
    const sent = vi.fn();
    emailHooks.onAfterEmailSend.register('t', sent);
    announceSent(held(), message);
    vi.advanceTimersByTime(9_000);
    expect(sent).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(sent).toHaveBeenCalledWith({ emailId: 'e1', accountId: null, submissionId: 's1', ...message, scheduledFor: null, composerId: null });
  });

  it('reports at once on "Send now"', () => {
    const sent = vi.fn();
    emailHooks.onAfterEmailSend.register('t', sent);
    announceSent(held(), message);
    releaseHeldSend(undefined, { submissionId: 's1' });
    expect(sent).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(20_000);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('never reports an undone send', () => {
    const sent = vi.fn();
    emailHooks.onAfterEmailSend.register('t', sent);
    announceSent(held(), message);
    takeHeldSend(undefined, { submissionId: 's1' });
    vi.advanceTimersByTime(20_000);
    expect(sent).not.toHaveBeenCalled();
  });
});

describe('announceSent names the message and the composer', () => {
  it("gives the account the message lies in and the sending composer's id", () => {
    const sent = vi.fn();
    emailHooks.onAfterEmailSend.register('t', sent);
    announceSent(
      { scheduled: false, emailId: 'e9', emailAccountId: 'group', emailSubmissionId: 's9' },
      { ...message, composerId: 'composer-1' },
    );
    expect(sent).toHaveBeenCalledWith(expect.objectContaining({ emailId: 'e9', accountId: 'group', composerId: 'composer-1' }));
  });
});
