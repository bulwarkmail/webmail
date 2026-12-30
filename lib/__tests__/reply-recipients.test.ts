import { describe, it, expect } from 'vitest';
import { buildReplyRecipients, isSelfSent, ownReplyAddresses, replyAllReachesMore, selfSentAddresses } from '@/lib/reply-recipients';

const OWN = ['me@example.com', 'info@example.com'];

const emails = (list: { email?: string }[]) => list.map((r) => r.email);

describe('buildReplyRecipients', () => {
  describe('received message', () => {
    const received = {
      from: [{ email: 'bob@other.com', name: 'Bob' }],
      to: [{ email: 'me@example.com' }, { email: 'carol@other.com' }],
      cc: [{ email: 'dave@other.com' }],
    };

    it('replies to the sender', () => {
      const { to, cc } = buildReplyRecipients(received, 'reply', OWN);
      expect(emails(to)).toEqual(['bob@other.com']);
      expect(cc).toEqual([]);
    });

    it('prefers the Reply-To header over From', () => {
      const { to } = buildReplyRecipients(
        { ...received, replyToAddresses: [{ email: 'list@other.com' }] },
        'reply',
        OWN,
      );
      expect(emails(to)).toEqual(['list@other.com']);
    });

    it('reply-all keeps the other recipients and drops our own address', () => {
      const { to, cc } = buildReplyRecipients(received, 'replyAll', OWN);
      expect(emails(to)).toEqual(['bob@other.com', 'carol@other.com']);
      expect(emails(cc)).toEqual(['dave@other.com']);
    });

    it('reply-all drops our own address even with +tag sub-addressing', () => {
      const { to } = buildReplyRecipients(
        { ...received, to: [{ email: 'me+newsletter@example.com' }, { email: 'carol@other.com' }] },
        'replyAll',
        OWN,
      );
      expect(emails(to)).toEqual(['bob@other.com', 'carol@other.com']);
    });
  });

  describe('a group the user is a member of (#2514)', () => {
    const TEAM = 'team@example.com';
    const OWN_WITH_GROUP = ['me@example.com', 'info@example.com', TEAM];
    const withGroup = {
      from: [{ email: 'bob@other.com', name: 'Bob' }],
      to: [{ email: 'me@example.com' }, { email: 'carol@other.com' }],
      cc: [{ email: TEAM, name: 'Team' }],
    };

    it('reply-all keeps the group address in Cc', () => {
      const { to, cc } = buildReplyRecipients(withGroup, 'replyAll', OWN_WITH_GROUP, OWN_WITH_GROUP, [TEAM]);
      expect(emails(to)).toEqual(['bob@other.com', 'carol@other.com']);
      expect(cc).toEqual([{ email: TEAM, name: 'Team' }]);
    });

    it('reply-all still drops the user own identities', () => {
      const { to, cc } = buildReplyRecipients({
        ...withGroup,
        to: [{ email: 'me@example.com' }, { email: 'info@example.com' }, { email: 'carol@other.com' }],
        cc: [{ email: 'Me+tag@example.com' }, { email: TEAM }],
      }, 'replyAll', OWN_WITH_GROUP, OWN_WITH_GROUP, [TEAM]);
      expect(emails(to)).toEqual(['bob@other.com', 'carol@other.com']);
      expect(emails(cc)).toEqual([TEAM]);
    });

    it('reply-all keeps the group in To when the original addressed it there', () => {
      const { to, cc } = buildReplyRecipients({
        ...withGroup,
        to: [{ email: 'me@example.com' }, { email: TEAM }],
        cc: [],
      }, 'replyAll', OWN_WITH_GROUP, OWN_WITH_GROUP, [TEAM]);
      expect(emails(to)).toEqual(['bob@other.com', TEAM]);
      expect(cc).toEqual([]);
    });

    it('leaves an identity that is not a group out of reply-all', () => {
      const { cc } = buildReplyRecipients(withGroup, 'replyAll', OWN_WITH_GROUP, OWN_WITH_GROUP, []);
      expect(cc).toEqual([]);
    });

    it('reply still goes only to the sender', () => {
      const { to, cc } = buildReplyRecipients(withGroup, 'reply', OWN_WITH_GROUP, OWN_WITH_GROUP, [TEAM]);
      expect(emails(to)).toEqual(['bob@other.com']);
      expect(cc).toEqual([]);
    });

    it('a message the group sent still counts as self-sent', () => {
      const { to, cc } = buildReplyRecipients({
        from: [{ email: TEAM }],
        to: [{ email: 'bob@other.com' }],
        cc: [{ email: 'me@example.com' }],
      }, 'replyAll', OWN_WITH_GROUP, OWN_WITH_GROUP, [TEAM]);
      expect(emails(to)).toEqual(['bob@other.com']);
      expect(emails(cc)).toEqual(['me@example.com']);
    });
  });

  it('has every address once, first in To, then in Cc', () => {
    const { to, cc } = buildReplyRecipients({
      from: [{ email: 'bob@other.com' }],
      replyToAddresses: [{ email: 'list@other.com' }],
      to: [{ email: 'List@Other.com' }, { email: 'carol@other.com' }],
      cc: [{ email: 'carol@other.com' }, { email: 'dave@other.com' }, { email: 'Dave@other.com' }],
    }, 'replyAll', OWN);
    expect(emails(to)).toEqual(['list@other.com', 'carol@other.com']);
    expect(emails(cc)).toEqual(['dave@other.com']);
  });

  describe('self-sent message (#703)', () => {
    const sent = {
      from: [{ email: 'me@example.com', name: 'Me' }],
      to: [{ email: 'bob@other.com', name: 'Bob' }],
      cc: [{ email: 'carol@other.com' }],
    };

    it('replies to the original recipient, not to ourselves', () => {
      const { to, cc } = buildReplyRecipients(sent, 'reply', OWN);
      expect(emails(to)).toEqual(['bob@other.com']);
      expect(cc).toEqual([]);
    });

    it('reply-all restores the original To and Cc', () => {
      const { to, cc } = buildReplyRecipients(sent, 'replyAll', OWN);
      expect(emails(to)).toEqual(['bob@other.com']);
      expect(emails(cc)).toEqual(['carol@other.com']);
    });

    it('recognises the sending identity through +tag sub-addressing', () => {
      const { to } = buildReplyRecipients(
        { ...sent, from: [{ email: 'me+project@example.com' }] },
        'reply',
        OWN,
      );
      expect(emails(to)).toEqual(['bob@other.com']);
    });

    it('ignores our own Reply-To header so the reply leaves our mailbox', () => {
      const { to } = buildReplyRecipients(
        { ...sent, replyToAddresses: [{ email: 'info@example.com' }] },
        'reply',
        OWN,
      );
      expect(emails(to)).toEqual(['bob@other.com']);
    });

    it('honours an EXTERNAL Reply-To even on a self-sent message (#776)', () => {
      // Contact-form / helpdesk pattern: the mail arrives From our own address
      // (so it looks self-sent) but Reply-To carries the real correspondent.
      // The reply must reach them, not loop back to our own To.
      const { to } = buildReplyRecipients(
        { ...sent, to: [{ email: 'me@example.com' }], replyToAddresses: [{ email: 'customer@external.com' }] },
        'reply',
        OWN,
      );
      expect(emails(to)).toEqual(['customer@external.com']);
    });

    it('reply-all with an external Reply-To routes To to the Reply-To (#776)', () => {
      const { to } = buildReplyRecipients(
        { ...sent, replyToAddresses: [{ email: 'customer@external.com' }] },
        'replyAll',
        OWN,
      );
      // Reply-To leads; the other original recipients (bob) are still included,
      // our own address dropped.
      expect(emails(to)).toEqual(['customer@external.com', 'bob@other.com']);
    });

    it('keeps a self-addressed recipient we chose ourselves', () => {
      const { to } = buildReplyRecipients(
        { ...sent, to: [{ email: 'info@example.com' }] },
        'reply',
        OWN,
      );
      expect(emails(to)).toEqual(['info@example.com']);
    });

    it('falls back to the sender when there is no visible recipient (Bcc-only)', () => {
      const { to } = buildReplyRecipients({ ...sent, to: [], cc: [] }, 'reply', OWN);
      expect(emails(to)).toEqual(['me@example.com']);
    });

    it('keeps the display names of the original recipients', () => {
      const { to } = buildReplyRecipients(sent, 'reply', OWN);
      expect(to[0]).toEqual({ email: 'bob@other.com', name: 'Bob' });
    });
  });

  describe('message from another connected account', () => {
    // Two accounts connected: book@ sent this to mail@, and we reply from mail@.
    const ALL = ['mail@hotel.example', 'book@hotel.example'];
    const THIS_ACCOUNT = ['mail@hotel.example'];
    const fromOtherAccount = {
      from: [{ email: 'book@hotel.example', name: 'Booking' }],
      to: [{ email: 'mail@hotel.example' }, { email: 'guest@other.com' }],
      cc: [{ email: 'book@hotel.example' }],
    };

    it('replies to the other account, not back to ourselves', () => {
      const { to, cc } = buildReplyRecipients(fromOtherAccount, 'reply', ALL, THIS_ACCOUNT);
      expect(emails(to)).toEqual(['book@hotel.example']);
      expect(cc).toEqual([]);
    });

    it('reply-all still drops every connected account from the other recipients', () => {
      const { to, cc } = buildReplyRecipients(fromOtherAccount, 'replyAll', ALL, THIS_ACCOUNT);
      expect(emails(to)).toEqual(['book@hotel.example', 'guest@other.com']);
      expect(cc).toEqual([]);
    });

    it('still continues the thread for a message this account sent', () => {
      const ownSent = { ...fromOtherAccount, from: [{ email: 'mail@hotel.example' }], to: [{ email: 'guest@other.com' }] };
      const { to } = buildReplyRecipients(ownSent, 'reply', ALL, THIS_ACCOUNT);
      expect(emails(to)).toEqual(['guest@other.com']);
    });

    it('without selfSentEmails every connected account counts as self (single-account behaviour)', () => {
      const { to } = buildReplyRecipients(fromOtherAccount, 'reply', ALL);
      expect(emails(to)).toEqual(['mail@hotel.example', 'guest@other.com']);
    });
  });

  it('returns nothing without a source message', () => {
    expect(buildReplyRecipients(undefined, 'replyAll', OWN)).toEqual({ to: [], cc: [] });
  });

  it('treats a message as foreign when no identity matches', () => {
    expect(isSelfSent({ from: [{ email: 'bob@other.com' }] }, OWN)).toBe(false);
    expect(isSelfSent({ from: [{ email: 'ME@Example.com ' }] }, OWN)).toBe(true);
    expect(isSelfSent({ from: [] }, OWN)).toBe(false);
    expect(isSelfSent(undefined, OWN)).toBe(false);
  });
});

// #803: identities load after the app starts, so a composer opened before
// they arrive had no own addresses and reply-all kept the user in To.
describe('ownReplyAddresses', () => {
  const received = {
    from: [{ email: 'bob@other.com' }],
    to: [{ email: 'me@example.com' }, { email: 'carol@other.com' }],
    cc: [{ email: 'Me@Example.com' }],
  };

  it('drops our own address on reply-all before identities have loaded', () => {
    const own = ownReplyAddresses([], ['me@example.com', 'me']);
    const { to, cc } = buildReplyRecipients(received, 'replyAll', own);
    expect(emails(to)).toEqual(['bob@other.com', 'carol@other.com']);
    expect(cc).toEqual([]);
  });

  it('merges identities with the account addresses, once each', () => {
    expect(ownReplyAddresses(['me@example.com', undefined, ''], ['ME@example.com ', 'info@example.com']))
      .toEqual(['me@example.com', 'info@example.com']);
  });

  it('skips a login name without a domain', () => {
    expect(ownReplyAddresses([], ['linus', null, undefined])).toEqual([]);
  });
});

describe('selfSentAddresses (#2699)', () => {
  it('keeps the personal addresses and leaves delegated group identities out', () => {
    expect(selfSentAddresses(
      ['me@example.com', 'info@example.com', 'team@example.com'],
      { groupEmails: ['team@example.com'] },
    )).toEqual(['me@example.com', 'info@example.com']);
  });

  it('is the shared mailbox address alone inside that mailbox (#2194)', () => {
    expect(selfSentAddresses(
      ['me@example.com', 'team@example.com'],
      { sharedMailboxEmail: 'team@example.com', groupEmails: [] },
    )).toEqual(['team@example.com']);
  });

  it('keeps every address without delegated group identities', () => {
    expect(selfSentAddresses(['me@example.com', 'info@example.com'])).toEqual(['me@example.com', 'info@example.com']);
  });
});

describe('replyAllReachesMore', () => {
  const own = ['me@example.com'];
  it('is false for a message only we got, also when it lists us twice', () => {
    expect(replyAllReachesMore({ from: [{ email: 'bob@other.com' }], to: [{ email: 'me@example.com' }], cc: [{ email: 'Me@example.com' }] }, own)).toBe(false);
  });
  it('is true once somebody else got it', () => {
    expect(replyAllReachesMore({ from: [{ email: 'bob@other.com' }], to: [{ email: 'me@example.com' }], cc: [{ email: 'carol@other.com' }] }, own)).toBe(true);
  });
  it('is true when the only other recipient is a group the user belongs to (#2514)', () => {
    const withGroup = [...own, 'team@example.com'];
    const source = { from: [{ email: 'bob@other.com' }], to: [{ email: 'me@example.com' }], cc: [{ email: 'team@example.com' }] };
    expect(replyAllReachesMore(source, withGroup)).toBe(false);
    expect(replyAllReachesMore(source, withGroup, ['team@example.com'])).toBe(true);
  });
});
