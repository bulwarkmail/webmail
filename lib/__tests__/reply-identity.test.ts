import { describe, expect, it } from 'vitest';
import { deliveryAddresses, findComposeIdentityId, findDraftIdentityId, findReplyIdentityId, pickAutoFrom, resolveComposeAccountEmail, resolveReplyFrom, resolveSharedMailboxEmail } from '../reply-identity';
import type { Identity } from '../jmap/types';

const identities: Identity[] = [
  {
    id: 'primary',
    name: 'Harry Primary',
    email: 'harry@primary.com',
    mayDelete: false,
  },
  {
    id: 'secondary',
    name: 'Harry Secondary',
    email: 'harry@secondary.com',
    mayDelete: false,
  },
];

describe('findDraftIdentityId', () => {
  // Two identities on the SAME address, differing only by display name — the
  // reopen-draft regression: an email-only match picks the default, not the one
  // the draft was written with.
  const sameAddress: Identity[] = [
    { id: 'default', name: 'Harry Primary', email: 'harry@primary.com', mayDelete: false },
    { id: 'team', name: 'Harry Team', email: 'harry@primary.com', mayDelete: false },
  ];

  it('restores the exact identity by name when several share an address', () => {
    expect(findDraftIdentityId(sameAddress, { name: 'Harry Team', email: 'harry@primary.com' })).toBe('team');
    expect(findDraftIdentityId(sameAddress, { name: 'Harry Primary', email: 'harry@primary.com' })).toBe('default');
  });

  it('matches by email (normalized) when the name is absent or unique', () => {
    expect(findDraftIdentityId(identities, { email: 'HARRY@Secondary.com' })).toBe('secondary');
    expect(findDraftIdentityId(identities, { name: 'Whatever', email: 'harry@secondary.com' })).toBe('secondary');
  });

  it('falls back to the +tag-stripped base address', () => {
    expect(findDraftIdentityId(identities, { email: 'harry+promo@secondary.com' })).toBe('secondary');
  });

  it('returns null when nothing matches or there is no From', () => {
    expect(findDraftIdentityId(identities, { email: 'nobody@elsewhere.com' })).toBeNull();
    expect(findDraftIdentityId(identities, null)).toBeNull();
    expect(findDraftIdentityId([], { email: 'harry@primary.com' })).toBeNull();
  });
});

describe('findReplyIdentityId', () => {
  it('matches case-insensitively across recipients', () => {
    const selected = findReplyIdentityId(identities, {
      cc: [{ email: 'HARRY@PRIMARY.COM' }],
    });

    expect(selected).toBe('primary');
  });

  it('falls back to sub-address matching when needed', () => {
    const selected = findReplyIdentityId(identities, {
      to: [{ email: 'harry+news@secondary.com' }],
    });

    expect(selected).toBe('secondary');
  });

  it('returns null when no reply recipient matches an identity', () => {
    const selected = findReplyIdentityId(identities, {
      to: [{ email: 'other@example.com' }],
    });

    expect(selected).toBeNull();
  });

  // The shared-mailbox shape: the team address in To, the member's own address
  // in Cc. Scanning identities rather than recipients would answer with the
  // member, because sortIdentities puts the login's own address first - i.e.
  // exactly the "it replied as me again" complaint.
  const shared: Identity[] = [
    { id: 'owner', name: 'Owner', email: 'owner@example.com', mayDelete: false },
    { id: 'team', name: 'Team', email: 'team@example.com', mayDelete: false },
  ];

  it('prefers a To recipient over a Cc one, whatever order the identities are in', () => {
    const selected = findReplyIdentityId(shared, {
      to: [{ email: 'team@example.com' }],
      cc: [{ email: 'owner@example.com' }],
    });

    expect(selected).toBe('team');
  });

  it('ranks a Bcc identity below the address in To', () => {
    const withArchive: Identity[] = [
      { id: 'archive', name: 'Archive', email: 'archive@example.com', mayDelete: false },
      { id: 'team', name: 'Team', email: 'team@example.com', mayDelete: false },
    ];

    const selected = findReplyIdentityId(withArchive, {
      to: [{ email: 'team@example.com' }],
      bcc: [{ email: 'archive@example.com' }],
    });

    expect(selected).toBe('team');
  });

  it('takes an exact match anywhere over a sub-address match in To', () => {
    const selected = findReplyIdentityId(identities, {
      to: [{ email: 'harry+news@primary.com' }],
      cc: [{ email: 'harry@secondary.com' }],
    });

    expect(selected).toBe('secondary');
  });

  // A `+tag` identifies who the address was given to, so a delivery to an
  // unknown tag must not answer with a sibling's tag and disclose it.
  it('prefers the untagged identity over a differently-tagged sibling', () => {
    const tagged: Identity[] = [
      { id: 'eu', name: 'Sales EU', email: 'sales+eu@example.com', mayDelete: false },
      { id: 'sales', name: 'Sales', email: 'sales@example.com', mayDelete: false },
    ];

    const selected = findReplyIdentityId(tagged, {
      to: [{ email: 'sales+us@example.com' }],
    });

    expect(selected).toBe('sales');
  });
});

describe('findComposeIdentityId', () => {
  it('matches the identity of the active mailbox', () => {
    expect(findComposeIdentityId(identities, 'harry@secondary.com')).toBe('secondary');
  });

  it('matches case-insensitively', () => {
    expect(findComposeIdentityId(identities, 'HARRY@PRIMARY.COM')).toBe('primary');
  });

  it('strips +tag before matching', () => {
    expect(findComposeIdentityId(identities, 'harry+news@secondary.com')).toBe('secondary');
  });

  it('returns null when the active mailbox has no matching identity', () => {
    expect(findComposeIdentityId(identities, 'other@example.com')).toBeNull();
  });

  it('returns null when no active mailbox email is given', () => {
    expect(findComposeIdentityId(identities, undefined)).toBeNull();
    expect(findComposeIdentityId(identities, '')).toBeNull();
  });
});

describe('resolveReplyFrom', () => {
  it('strips +tag before matching identities', () => {
    expect(resolveReplyFrom(identities, { to: [{ email: 'harry+news@primary.com' }] }))
      .toEqual({ identityId: 'primary' });
  });

  it('surfaces catch-all override when recipient is on an identity domain but not an identity', () => {
    const result = resolveReplyFrom(identities, {
      to: [{ email: 'stripe@primary.com', name: 'Stripe' }],
    });
    expect(result).toEqual({
      identityId: 'primary',
      overrideEmail: 'stripe@primary.com',
      overrideName: 'Stripe',
    });
  });

  it('prefers identity match over catch-all override when both appear', () => {
    const result = resolveReplyFrom(identities, {
      to: [{ email: 'harry@primary.com' }, { email: 'stripe@primary.com' }],
    });
    expect(result).toEqual({ identityId: 'primary' });
  });

  // #1000: a domain whose extra addresses are distribution lists, not
  // catch-all aliases. Exact mode keeps the identity matching but never
  // surfaces a From override.
  it('returns null instead of a catch-all override in exact mode', () => {
    expect(resolveReplyFrom(identities, { to: [{ email: 'stripe@primary.com', name: 'Stripe' }] }, 'exact'))
      .toBeNull();
  });

  it('still matches configured identities (exact and +tag) in exact mode', () => {
    expect(resolveReplyFrom(identities, { to: [{ email: 'harry@secondary.com' }] }, 'exact'))
      .toEqual({ identityId: 'secondary' });
    expect(resolveReplyFrom(identities, { to: [{ email: 'harry+news@primary.com' }] }, 'exact'))
      .toEqual({ identityId: 'primary' });
  });

  it('returns null when recipients are on foreign domains', () => {
    expect(resolveReplyFrom(identities, { to: [{ email: 'nobody@elsewhere.com' }] }))
      .toBeNull();
  });

  // #1353: a GitHub notification is addressed to the repo, and the catch-all
  // alias it was delivered to only shows up in Delivered-To.
  const github = { to: [{ email: 'repo@noreply.github.com', name: 'owner/repo' }] };

  it('takes the delivery address as catch-all override when To/Cc/Bcc have none', () => {
    expect(resolveReplyFrom(identities, { ...github, deliveredTo: ['github@primary.com'] })).toEqual({
      identityId: 'primary',
      overrideEmail: 'github@primary.com',
      overrideName: undefined,
    });
  });

  it('matches a delivery address that is an identity', () => {
    expect(resolveReplyFrom(identities, { ...github, deliveredTo: ['harry@secondary.com'] }, 'exact'))
      .toEqual({ identityId: 'secondary' });
  });

  it('keeps a catch-all address in To ahead of the mailbox it was delivered to', () => {
    expect(resolveReplyFrom(identities, {
      to: [{ email: 'sales@primary.com', name: 'Sales' }],
      deliveredTo: ['harry@primary.com'],
    })).toEqual({ identityId: 'primary', overrideEmail: 'sales@primary.com', overrideName: 'Sales' });
  });

  it('never makes a delivery address an override in exact mode', () => {
    expect(resolveReplyFrom(identities, { ...github, deliveredTo: ['github@primary.com'] }, 'exact'))
      .toBeNull();
  });

  it('ignores delivery addresses on foreign domains', () => {
    expect(resolveReplyFrom(identities, { ...github, deliveredTo: ['me@gmail.com'] })).toBeNull();
  });
});

describe('findReplyIdentityId with delivery addresses', () => {
  it('falls back to the delivery address when To/Cc/Bcc have no identity', () => {
    expect(findReplyIdentityId(identities, {
      to: [{ email: 'list@lists.example.org' }],
      deliveredTo: ['harry+lists@secondary.com'],
    })).toBe('secondary');
  });

  it('prefers an identity in To over the delivery address', () => {
    expect(findReplyIdentityId(identities, {
      to: [{ email: 'harry@secondary.com' }],
      deliveredTo: ['harry@primary.com'],
    })).toBe('secondary');
  });
});

describe('deliveryAddresses', () => {
  it('reads the delivery headers in priority order, case-insensitively, without duplicates', () => {
    expect(deliveryAddresses({
      'X-Original-To': ' alias@primary.com',
      'delivered-to': [' github@primary.com', ' harry@gmail.com'],
      'X-Delivered-to': '<GitHub@primary.com>',
      'X-Original-Delivered-To': 'mailing list list@lists.example.org',
      Subject: 'not@an-address.com',
    })).toEqual(['github@primary.com', 'harry@gmail.com', 'alias@primary.com', 'list@lists.example.org']);
  });

  it('finds an address between other words and signs', () => {
    expect(deliveryAddresses({ 'Delivered-To': 'mailto:ann+news@primary.com;' })).toEqual(['ann+news@primary.com']);
    expect(deliveryAddresses({ 'Delivered-To': 'x@,bob@primary.com.' })).toEqual(['bob@primary.com']);
    expect(deliveryAddresses({ 'Delivered-To': '"Ann" < ann@primary.com >' })).toEqual(['ann@primary.com']);
  });

  it('returns nothing when there are no headers or no address in them', () => {
    expect(deliveryAddresses(undefined)).toEqual([]);
    expect(deliveryAddresses({ 'Delivered-To': 'nobody' })).toEqual([]);
  });
});

describe('resolveComposeAccountEmail', () => {
  // Selecting a shared/group folder in the "Shared" sidebar does not move the
  // active account, so the composer used to preselect the reaching login's
  // primary identity and start every new message as the wrong sender.
  const mailboxes = [
    { id: 'a-inbox' },
    { id: 'owner-x:x-inbox', isShared: true, accountName: 'team@shared.example' },
    { id: 'owner-y:y-inbox', isShared: true, accountName: 'Support Team' },
  ];

  it('uses the shared folder owner address when a shared folder is selected', () => {
    expect(resolveComposeAccountEmail(mailboxes, 'owner-x:x-inbox', 'me@primary.example'))
      .toBe('team@shared.example');
  });

  it('keeps the active account address for an own folder', () => {
    expect(resolveComposeAccountEmail(mailboxes, 'a-inbox', 'me@primary.example'))
      .toBe('me@primary.example');
  });

  it('falls back to the active account when the account name is not an address', () => {
    // RFC 8620 suggests the address for Account.name, but a server may put a
    // human label there; that must not become a From address.
    expect(resolveComposeAccountEmail(mailboxes, 'owner-y:y-inbox', 'me@primary.example'))
      .toBe('me@primary.example');
  });

  it('handles an unknown or empty selection', () => {
    expect(resolveComposeAccountEmail(mailboxes, 'nope', 'me@primary.example')).toBe('me@primary.example');
    expect(resolveComposeAccountEmail(mailboxes, null, 'me@primary.example')).toBe('me@primary.example');
    expect(resolveComposeAccountEmail(mailboxes, 'owner-x:x-inbox', null)).toBe('team@shared.example');
    expect(resolveComposeAccountEmail(mailboxes, 'a-inbox', null)).toBeUndefined();
  });

  it('preselects the shared identity end-to-end (the reported repro)', () => {
    // Shared folder selected -> resolved address -> matching send-as identity.
    const identities: Identity[] = [
      { id: 'primary', name: 'D R', email: 'me@primary.example', mayDelete: false },
      { id: 'shared', name: 'D R', email: 'team@shared.example', mayDelete: false },
    ];
    const address = resolveComposeAccountEmail(mailboxes, 'owner-x:x-inbox', 'me@primary.example');
    expect(findComposeIdentityId(identities, address)).toBe('shared');

    // Same call on an own folder keeps the primary identity.
    const own = resolveComposeAccountEmail(mailboxes, 'a-inbox', 'me@primary.example');
    expect(findComposeIdentityId(identities, own)).toBe('primary');
  });
});

describe('pickAutoFrom', () => {
  const base = {
    composeIdentities: identities,
    sourceIdentities: identities,
    fromOtherAccount: false,
    original: {},
    autoSelectReplyIdentity: true,
    matchMode: 'domain' as const,
  };

  it('starts a new message from the identity of the mailbox it was started in', () => {
    expect(pickAutoFrom({ ...base, mode: 'compose', composeFromAccountEmail: 'harry@secondary.com', composerLoginEmail: 'harry@primary.com' }))
      .toEqual({ kind: 'compose', identityId: 'secondary' });
  });

  it("leaves a new message from the login's own mailbox to the default identity", () => {
    expect(pickAutoFrom({ ...base, mode: 'compose', composeFromAccountEmail: 'Harry@Primary.com', composerLoginEmail: 'harry@primary.com' }))
      .toEqual({ kind: 'none' });
    expect(pickAutoFrom({ ...base, mode: 'compose', composeFromAccountEmail: 'harry@secondary.com', autoSelectReplyIdentity: false }))
      .toEqual({ kind: 'none' });
  });

  it('answers from the identity a message was sent to, and keeps sending as the sender of an own message', () => {
    expect(pickAutoFrom({ ...base, mode: 'reply', original: { from: [{ email: 'bob@x.org' }], to: [{ email: 'harry@secondary.com' }] } }))
      .toEqual({ kind: 'identity', identityId: 'secondary' });
    expect(pickAutoFrom({ ...base, mode: 'reply', original: { from: [{ email: 'harry@secondary.com' }], to: [{ email: 'harry@primary.com' }] } }))
      .toEqual({ kind: 'identity', identityId: 'secondary' });
  });

  it('writes a catch-all address into From for a reply, never for a forward or in exact mode', () => {
    const original = { from: [{ email: 'bob@x.org' }], to: [{ email: 'sales@primary.com', name: 'Sales' }] };
    expect(pickAutoFrom({ ...base, mode: 'reply', original }))
      .toEqual({ kind: 'identity', identityId: 'primary', override: { email: 'sales@primary.com', name: 'Sales' } });
    expect(pickAutoFrom({ ...base, mode: 'forward', original })).toEqual({ kind: 'default' });
    expect(pickAutoFrom({ ...base, mode: 'reply', original, matchMode: 'exact' })).toEqual({ kind: 'default' });
  });

  it("waits for another account's identities, then falls back to its login identity", () => {
    const original = { from: [{ email: 'bob@x.org' }], to: [{ email: 'list@else.org' }] };
    expect(pickAutoFrom({ ...base, mode: 'reply', original, fromOtherAccount: true, sourceIdentities: [] })).toEqual({ kind: 'none' });
    expect(pickAutoFrom({ ...base, mode: 'reply', original, fromOtherAccount: true, sourceLoginEmail: 'harry@secondary.com' }))
      .toEqual({ kind: 'identity', identityId: 'secondary' });
  });

  // #2525: a message to a team mailbox is answered as the team, even when the
  // user's personal address is in To and the team in Cc.
  it('answers from the shared mailbox when the user is in To and the mailbox in Cc (#2525)', () => {
    const original = {
      from: [{ email: 'bob@x.org' }],
      to: [{ email: 'harry@primary.com' }],
      cc: [{ email: 'harry@secondary.com' }],
    };
    expect(pickAutoFrom({
      ...base,
      mode: 'reply',
      original,
      selfSentEmails: ['harry@secondary.com'],
      sharedMailboxEmail: 'harry@secondary.com',
    })).toEqual({ kind: 'identity', identityId: 'secondary' });
    // Without a send-as identity for the shared mailbox, the old match stays.
    expect(pickAutoFrom({
      ...base,
      mode: 'reply',
      original: { ...original, cc: [{ email: 'team@other.example' }] },
      selfSentEmails: ['team@other.example'],
      sharedMailboxEmail: 'team@other.example',
    })).toEqual({ kind: 'identity', identityId: 'primary' });
  });

  it('in a shared mailbox, answers a message to its alias from the alias and one only to the user from the user', () => {
    const sales: Identity = { id: 'sales', name: 'Sales', email: 'sales@secondary.com', mayDelete: false };
    const inTeam = (to: string) => pickAutoFrom({
      ...base,
      mode: 'reply',
      composeIdentities: [...identities, sales],
      sourceIdentities: [...identities, sales],
      original: { from: [{ email: 'bob@x.org' }], to: [{ email: to }] },
      selfSentEmails: ['harry@secondary.com'],
      sharedMailboxEmail: 'harry@secondary.com',
    });
    expect(inTeam('sales@secondary.com')).toEqual({ kind: 'identity', identityId: 'sales' });
    expect(inTeam('harry@primary.com')).toEqual({ kind: 'identity', identityId: 'primary' });
    // Neither address is named: a list, or the mailbox in Bcc.
    expect(inTeam('list@else.org')).toEqual({ kind: 'identity', identityId: 'secondary' });
  });

  // #2194: message sent by the user's personal address to a shared mailbox and
  // opened in that shared mailbox replies from the shared mailbox, not as self-sent.
  it('treats personal-to-shared message in a shared mailbox as incoming to the shared mailbox (#2194)', () => {
    const original = { from: [{ email: 'harry@primary.com' }], to: [{ email: 'harry@secondary.com' }] };
    expect(pickAutoFrom({
      ...base,
      mode: 'reply',
      original,
      selfSentEmails: ['harry@secondary.com'],
      sharedMailboxEmail: 'harry@secondary.com',
    })).toEqual({ kind: 'identity', identityId: 'secondary' });
    // Replying to a message sent FROM the shared mailbox itself stays self-sent.
    expect(pickAutoFrom({
      ...base,
      mode: 'reply',
      original: { from: [{ email: 'harry@secondary.com' }], to: [{ email: 'bob@x.org' }] },
      selfSentEmails: ['harry@secondary.com'],
      sharedMailboxEmail: 'harry@secondary.com',
    })).toEqual({ kind: 'identity', identityId: 'secondary' });
  });
});

describe('resolveSharedMailboxEmail (#2194)', () => {
  const mailboxes = [
    { id: 'inbox', isShared: false, accountId: 'own', accountName: 'user@example.com' },
    { id: 'sent', isShared: false, accountId: 'own', accountName: 'user@example.com' },
    { id: 'grp:inbox', isShared: true, accountId: 'grp', accountName: 'group@example.com' },
  ];

  it('returns shared owner email from sourceAccountId, mailboxIds, or selected shared mailbox', () => {
    expect(resolveSharedMailboxEmail(mailboxes, { email: { sourceAccountId: 'grp' }, selectedMailbox: 'inbox' }))
      .toBe('group@example.com');
    expect(resolveSharedMailboxEmail(mailboxes, { email: { mailboxIds: { 'grp:inbox': true } }, selectedMailbox: 'inbox' }))
      .toBe('group@example.com');
    expect(resolveSharedMailboxEmail(mailboxes, { selectedMailbox: 'grp:inbox' }))
      .toBe('group@example.com');
  });

  it('leaves the open folder out for a message known to be elsewhere', () => {
    expect(resolveSharedMailboxEmail(mailboxes, { selectedMailbox: 'grp:inbox', email: { mailboxIds: { inbox: true } } })).toBeUndefined();
    expect(resolveSharedMailboxEmail(mailboxes, { selectedMailbox: 'grp:inbox', email: { sourceAccountId: 'own' } })).toBeUndefined();
  });

  it('returns undefined for personal folders like personal Sent', () => {
    expect(resolveSharedMailboxEmail(mailboxes, { selectedMailbox: 'sent', email: { mailboxIds: { sent: true } } }))
      .toBeUndefined();
  });
});
