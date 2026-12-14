import { describe, expect, it } from 'vitest';
import { findOwnResponseDates, type OwnResponseCandidate } from '@/lib/own-responses';

const message = { messageId: ['abc@example.org'] as unknown as string };
const ownEmails = ['me@example.org'];

const sent = (extra: Partial<OwnResponseCandidate>): OwnResponseCandidate => ({
  from: [{ name: 'Me', email: 'me@example.org' }],
  receivedAt: '2026-11-04T14:30:05Z',
  sentAt: '2026-11-04T14:30:00Z',
  subject: 'Re: Budget',
  inReplyTo: ['abc@example.org'],
  references: ['abc@example.org'],
  keywords: { $seen: true },
  ...extra,
});

describe('findOwnResponseDates', () => {
  it('dates a reply by the sentAt of the own message whose In-Reply-To names the message', () => {
    expect(findOwnResponseDates(message, [sent({ inReplyTo: ['<abc@example.org>'] })], ownEmails))
      .toEqual({ repliedAt: '2026-11-04T14:30:00Z', forwardedAt: null });
  });

  it('takes the newest of several replies', () => {
    const candidates = [
      sent({ sentAt: '2026-11-05T09:00:00Z' }),
      sent({ sentAt: '2026-11-04T14:30:00Z' }),
    ];
    expect(findOwnResponseDates(message, candidates, ownEmails).repliedAt).toBe('2026-11-05T09:00:00Z');
  });

  it('counts a message with a forward prefix as a forward, also when only References closes with the message', () => {
    const forward = sent({ subject: 'WG: Budget', inReplyTo: undefined, references: ['older@example.org', 'abc@example.org'] });
    expect(findOwnResponseDates(message, [forward], ownEmails))
      .toEqual({ repliedAt: null, forwardedAt: '2026-11-04T14:30:00Z' });
  });

  it('leaves out an answer to a later message of the conversation, which only lists this one further up its References', () => {
    const laterReply = sent({ inReplyTo: ['later@example.org'], references: ['abc@example.org', 'later@example.org'] });
    expect(findOwnResponseDates(message, [laterReply], ownEmails).repliedAt).toBeNull();
  });

  it('leaves out answers from other people and the user\'s unsent drafts', () => {
    const candidates = [
      sent({ from: [{ name: 'Ana', email: 'ana@example.org' }] }),
      sent({ keywords: { $draft: true } }),
    ];
    expect(findOwnResponseDates(message, candidates, ownEmails)).toEqual({ repliedAt: null, forwardedAt: null });
  });

  it('falls back to receivedAt for a message without a Date header', () => {
    expect(findOwnResponseDates(message, [sent({ sentAt: undefined })], ownEmails).repliedAt).toBe('2026-11-04T14:30:05Z');
  });

  it('finds nothing for a message without a Message-ID', () => {
    expect(findOwnResponseDates({ messageId: undefined }, [sent({})], ownEmails)).toEqual({ repliedAt: null, forwardedAt: null });
  });
});
