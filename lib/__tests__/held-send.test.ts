import { describe, expect, it } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { addEcho, countsWithEarlierHold, isUndoWindow, mergeEchoes, nextSendTime, raiseThreadCount, scheduledShownTotal, sentEcho, settleSent, withoutHeldSend } from '../held-send';

const mb = (role: string, totalEmails: number, extra: Partial<Mailbox> = {}) =>
  ({ id: role, name: role, role, totalEmails, unreadEmails: 0, ...extra }) as Mailbox;
const now = Date.parse('2026-11-04T10:00:00Z');
const soon = new Date(now + 5000).toISOString();

describe('withoutHeldSend', () => {
  it('shows Sent and Scheduled as they were before a send in its Undo window', () => {
    const view = withoutHeldSend([mb('inbox', 146), mb('sent', 52)], 1, { sendAt: soon, countsBefore: { sent: 51, scheduled: 0 } }, now);
    expect(view.scheduledTotal).toBe(0);
    expect(view.mailboxes.find((m) => m.role === 'sent')!.totalEmails).toBe(51);
    expect(view.mailboxes.find((m) => m.role === 'inbox')!.totalEmails).toBe(146);
  });

  it('shows a count that fell meanwhile as it is', () => {
    const view = withoutHeldSend([mb('sent', 49)], 0, { sendAt: soon, countsBefore: { sent: 51, scheduled: 1 } }, now);
    expect(view.mailboxes[0].totalEmails).toBe(49);
    expect(view.scheduledTotal).toBe(0);
  });

  it('counts a mail scheduled for later at once', () => {
    const tomorrow = new Date(now + 86_400_000).toISOString();
    const view = withoutHeldSend([mb('sent', 52)], 1, { sendAt: tomorrow, countsBefore: { sent: 51, scheduled: 0 } }, now);
    expect(view.scheduledTotal).toBe(1);
    expect(view.mailboxes[0].totalEmails).toBe(52);
  });

  it('leaves a shared Sent folder alone', () => {
    const view = withoutHeldSend([mb('sent', 9, { isShared: true })], 0, { sendAt: soon, countsBefore: { sent: 5, scheduled: 0 } }, now);
    expect(view.mailboxes[0].totalEmails).toBe(9);
  });
});

// Two sends in their Undo windows at once: the second's counts showed the
// first as sent and scheduled while it could still be undone (#2130).
describe('a second send while the first waits for Undo', () => {
  const first = { sendAt: soon, countsBefore: { sent: 51, scheduled: 0 } };
  const later = new Date(now + 9000).toISOString();

  it('keeps the counts from before the first', () => {
    const counts = countsWithEarlierHold({ sent: 52, scheduled: 1 }, first, now);
    expect(counts).toEqual({ sent: 51, scheduled: 0, heldBefore: [soon] });
    const both = withoutHeldSend([mb('sent', 53)], 2, { sendAt: later, countsBefore: counts }, now);
    expect(both.mailboxes[0].totalEmails).toBe(51);
    expect(both.scheduledTotal).toBe(0);
  });

  it('counts the first in Sent once it went, while the second still waits', () => {
    const counts = countsWithEarlierHold({ sent: 52, scheduled: 1 }, first, now);
    const view = withoutHeldSend([mb('sent', 53)], 1, { sendAt: later, countsBefore: counts }, now + 6000);
    expect(view.mailboxes[0].totalEmails).toBe(52);
  });

  it('takes the counts as they are with nothing else waiting, or after it went', () => {
    expect(countsWithEarlierHold({ sent: 52, scheduled: 1 }, null, now)).toEqual({ sent: 52, scheduled: 1 });
    expect(countsWithEarlierHold({ sent: 52, scheduled: 1 }, first, now + 6000)).toEqual({ sent: 52, scheduled: 1 });
  });

  it("leaves Sent alone for another login's send", () => {
    expect(countsWithEarlierHold({ sent: undefined, scheduled: 1 }, first, now)).toEqual({ sent: undefined, scheduled: 0 });
  });
});

describe('isUndoWindow', () => {
  it('is two minutes at most', () => {
    expect(isUndoWindow(soon, now)).toBe(true);
    expect(isUndoWindow(new Date(now + 121_000).toISOString(), now)).toBe(false);
    expect(isUndoWindow(undefined, now)).toBe(false);
  });
});

describe('echoes of sent replies', () => {
  const server = [{ id: 'a' }, { id: 'b' }] as Email[];
  const echo = sentEcho({ emailId: 'c', threadId: 't', to: ['sam@example.org'], subject: 'Re: x', text: 'Thanks', fromEmail: 'me@example.org' });

  it('is read, carries its text and the server id', () => {
    expect(echo.id).toBe('c');
    expect(echo.keywords.$seen).toBe(true);
    expect(Object.values(echo.bodyValues!)[0].value).toBe('Thanks');
    expect(echo.sentEcho).toBe(true);
  });

  it('is added once', () => {
    expect(addEcho(addEcho(server, echo), echo).map((e) => e.id)).toEqual(['a', 'b', 'c']);
  });

  it('gives way to the server copy, and stays while the server lacks it', () => {
    expect(mergeEchoes([...server, { id: 'c' } as Email], [...server, echo]).map((e) => (e.sentEcho ? 'echo' : e.id))).toEqual(['a', 'b', 'c']);
    expect(mergeEchoes(server, [...server, echo]).map((e) => (e.sentEcho ? 'echo' : e.id))).toEqual(['a', 'b', 'echo']);
  });

  it('keeps the body of a message already unfolded', () => {
    const loaded = { id: 'a', keywords: {}, mailboxIds: { inbox: true }, bodyValues: { 1: { value: 'Hi' } } } as unknown as Email;
    const listed = { id: 'a', keywords: { $seen: true }, mailboxIds: { archive: true } } as unknown as Email;
    const [merged] = mergeEchoes([listed], [loaded]);
    expect(merged.bodyValues).toEqual(loaded.bodyValues);
    expect(merged.keywords).toEqual({ $seen: true });
    expect(merged.mailboxIds).toEqual({ archive: true });
  });
});

describe('settleSent', () => {
  it('drops the waiting mark once the send time passed, keeps later ones', () => {
    const past = { id: 'a', isScheduled: true, scheduledSendAt: new Date(now - 1000).toISOString() } as Email;
    const later = { id: 'b', isScheduled: true, scheduledSendAt: new Date(now + 60_000).toISOString() } as Email;
    const [a, b] = settleSent([past, later], now);
    expect(a.isScheduled).toBe(false);
    expect(b.isScheduled).toBe(true);
  });
});

// mail-p3 (p2-1 left over): for about 15 s after "Sent" the reply's card
// carried a scheduled clock, Scheduled counted 1, and the list row kept the
// old message count.

const at = (ms: number) => new Date(now + ms).toISOString();

describe('the server copy of a reply just sent', () => {
  const echo = sentEcho({ emailId: 'c', threadId: 't', to: ['sam@example.org'], subject: 'Re: x', text: 'Thanks' });
  const held = { id: 'c', isScheduled: true, scheduledSendAt: at(8000), scheduledUndoStatus: 'pending' } as Email;

  it('takes the echo\'s place without a scheduled clock', () => {
    const [merged] = mergeEchoes([held], [echo], now);
    expect(merged.sentEcho).toBeFalsy();
    expect(merged.isScheduled).toBe(false);
    expect(merged.scheduledSendAt).toBeUndefined();
  });

  it('stays without one on the next read, while the server still holds it', () => {
    const [first] = mergeEchoes([held], [echo], now);
    const [second] = mergeEchoes([held], [first], now + 2000);
    expect(second.isScheduled).toBe(false);
  });

  it('keeps the scheduled badge when a picked time is seconds away', () => {
    const scheduled = sentEcho({ emailId: 'c', threadId: 't', to: [], subject: 'Re: x', text: 'Hi', scheduledSendAt: at(8000) });
    expect(mergeEchoes([held], [scheduled], now)[0].isScheduled).toBe(true);
    expect(scheduled.scheduledSendAt).toBe(at(8000));
  });

  it('leaves a message really scheduled for later as it is', () => {
    const later = { id: 'd', isScheduled: true, scheduledSendAt: at(3 * 3600_000) } as Email;
    expect(mergeEchoes([later], [later], now)[0].isScheduled).toBe(true);
    // Also when it was on screen unscheduled a moment before: it isn't a held send.
    expect(mergeEchoes([later], [{ id: 'd' } as Email], now)[0].isScheduled).toBe(true);
  });
});

describe('scheduledShownTotal', () => {
  it('leaves out sends whose time has come', () => {
    const sends = [{ sendAt: at(-2000), undoStatus: 'pending' }, { sendAt: at(3600_000), undoStatus: 'pending' }];
    expect(scheduledShownTotal(2, sends, now)).toBe(1);
    expect(scheduledShownTotal(2, sends, now - 5000)).toBe(2);
    expect(scheduledShownTotal(0, sends, now)).toBe(0);
  });

  it('finds the next send time to look again at', () => {
    expect(nextSendTime([{ sendAt: at(-1) }, { sendAt: at(9000) }, { sendAt: at(5000) }], now)).toBe(now + 5000);
    expect(nextSendTime([{ sendAt: at(-1) }], now)).toBeNull();
  });
});

describe('raiseThreadCount', () => {
  it('raises a row\'s count to what the conversation holds, never lowers it', () => {
    const counts = new Map([['t', 4]]);
    expect(raiseThreadCount(counts, 't', 5)!.get('t')).toBe(5);
    expect(raiseThreadCount(counts, 't', 3)).toBeNull();
    expect(raiseThreadCount(counts, 'u', 2)!.get('u')).toBe(2);
  });
});
