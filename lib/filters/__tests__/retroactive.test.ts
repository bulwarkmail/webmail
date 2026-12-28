import { describe, it, expect } from 'vitest';
import type { FilterAction, FilterCondition, FilterRule } from '@/lib/jmap/sieve-types';
import {
  planRetroactive,
  retroactiveSupport,
  retroProperties,
  retroQueryFilter,
  ruleMatches,
  sieveMatches,
  toRetroMessage,
  type RetroMessage,
} from '../retroactive';

function rule(conditions: FilterCondition[], actions: FilterAction[] = [{ type: 'move', value: 'News', mailboxId: 'news' }], overrides: Partial<FilterRule> = {}): FilterRule {
  return { id: 'r', name: 'R', enabled: true, matchType: 'all', conditions, actions, stopProcessing: true, ...overrides };
}

function message(overrides: Partial<RetroMessage> & { fromAddress?: string; fromName?: string } = {}): RetroMessage {
  const { fromAddress = 'anna@acme.com', fromName = 'Anna', ...rest } = overrides;
  return {
    id: 'm1',
    mailboxIds: { inbox: true },
    keywords: {},
    from: [{ name: fromName, email: fromAddress }],
    to: [{ name: 'Me', email: 'me@example.org' }],
    cc: [],
    headers: {
      from: [`${fromName} <${fromAddress}>`],
      subject: ['Weekly report'],
    },
    ...rest,
  };
}

const sender = (value: string | string[]) => rule([{ field: 'from', comparator: 'address_is', value }]);
const domain = (value: string) => rule([{ field: 'from', comparator: 'domain_is', value }]);

describe('ruleMatches: exact sender', () => {
  it('matches the address whatever its case and display name', () => {
    expect(ruleMatches(sender('anna@acme.com'), message({ fromAddress: 'Anna@ACME.com' }))).toBe(true);
  });

  it('does not match joanna@acme.com for anna@acme.com', () => {
    expect(ruleMatches(sender('anna@acme.com'), message({ fromAddress: 'joanna@acme.com' }))).toBe(false);
  });

  it('matches any sender of the list', () => {
    const r = sender(['bob@acme.com', 'anna@acme.com']);
    expect(ruleMatches(r, message())).toBe(true);
    expect(ruleMatches(r, message({ fromAddress: 'carol@acme.com' }))).toBe(false);
  });
});

describe('ruleMatches: domain', () => {
  it('matches the exact domain', () => {
    expect(ruleMatches(domain('acme.com'), message({ fromAddress: 'anna@ACME.COM' }))).toBe(true);
  });

  it('matches neither acme.com.evil nor sub.acme.com (subdomains do not match)', () => {
    expect(ruleMatches(domain('acme.com'), message({ fromAddress: 'anna@acme.com.evil' }))).toBe(false);
    expect(ruleMatches(domain('acme.com'), message({ fromAddress: 'anna@sub.acme.com' }))).toBe(false);
    expect(ruleMatches(domain('acme.com'), message({ fromAddress: 'anna@notacme.com' }))).toBe(false);
  });
});

describe('ruleMatches: header comparators, as Sieve reads them', () => {
  it('contains on the raw header text, which is why address_is exists', () => {
    const r = rule([{ field: 'from', comparator: 'contains', value: 'anna@acme.com' }]);
    expect(ruleMatches(r, message({ fromAddress: 'joanna@acme.com' }))).toBe(true);
  });

  it('matches List-Id with contains, and not when the header is missing', () => {
    const r = rule([{ field: 'header', headerName: 'List-Id', comparator: 'contains', value: 'news.acme.com' }]);
    expect(ruleMatches(r, message({ headers: { 'list-id': ['Acme news <news.acme.com>'] } }))).toBe(true);
    expect(ruleMatches(r, message())).toBe(false);
  });

  it('negations hold when the header is missing', () => {
    const r = rule([{ field: 'header', headerName: 'X-Tag', comparator: 'not_contains', value: 'x' }]);
    expect(ruleMatches(r, message())).toBe(true);
    expect(ruleMatches(r, message({ headers: { 'x-tag': ['has x'] } }))).toBe(false);
  });

  it('folds ASCII only (i;ascii-casemap)', () => {
    const r = rule([{ field: 'subject', comparator: 'is', value: 'ärger' }]);
    expect(ruleMatches(r, message({ headers: { subject: ['Ärger'] } }))).toBe(false);
    expect(ruleMatches(r, message({ headers: { subject: ['äRGER'] } }))).toBe(true);
    const ascii = rule([{ field: 'subject', comparator: 'is', value: 'WEEKLY REPORT' }]);
    expect(ruleMatches(ascii, message())).toBe(true);
  });

  it('reads starts_with, ends_with and matches as globs', () => {
    expect(ruleMatches(rule([{ field: 'subject', comparator: 'starts_with', value: 'weekly' }]), message())).toBe(true);
    expect(ruleMatches(rule([{ field: 'subject', comparator: 'ends_with', value: 'REPORT' }]), message())).toBe(true);
    expect(ruleMatches(rule([{ field: 'subject', comparator: 'matches', value: 'W?ekly*' }]), message())).toBe(true);
    expect(ruleMatches(rule([{ field: 'subject', comparator: 'matches', value: 'report' }]), message())).toBe(false);
  });

  it('takes ? and * in "starts with" and "ends with" as typed', () => {
    const ends = rule([{ field: 'subject', comparator: 'ends_with', value: '?' }]);
    expect(ruleMatches(ends, message())).toBe(false);
    expect(ruleMatches(ends, message({ headers: { subject: ['Lunch?'] } }))).toBe(true);
    const starts = rule([{ field: 'subject', comparator: 'starts_with', value: '*' }]);
    expect(ruleMatches(starts, message())).toBe(false);
  });

  it('combines conditions by the match type', () => {
    const conditions: FilterCondition[] = [
      { field: 'from', comparator: 'address_is', value: 'anna@acme.com' },
      { field: 'subject', comparator: 'contains', value: 'invoice' },
    ];
    expect(ruleMatches(rule(conditions), message())).toBe(false);
    expect(ruleMatches(rule(conditions, undefined, { matchType: 'any' }), message())).toBe(true);
  });

  it('matches a message moved out of Spam, which keeps its $junk keyword', () => {
    expect(ruleMatches(sender('anna@acme.com'), message({ keywords: { $junk: true } }))).toBe(true);
  });
});

describe('ruleMatches: a part of the address (address_contains)', () => {
  const part = (value: string | string[], field: 'from' | 'to' | 'cc' = 'from') =>
    rule([{ field, comparator: 'address_contains', value }]);

  it('looks at the address, not the display name', () => {
    const r = part('example');
    expect(ruleMatches(r, message({ fromName: 'Sender', fromAddress: 'news@EXAMPLE.org' }))).toBe(true);
    expect(ruleMatches(r, message({ fromName: 'Example Support', fromAddress: 'help@test.invalid' }))).toBe(false);
  });

  it('matches any value of the list, on To and Cc as well', () => {
    expect(ruleMatches(part(['nobody', 'me@'], 'to'), message())).toBe(true);
    expect(ruleMatches(part('me@', 'cc'), message())).toBe(false);
  });
});

describe('sieveMatches', () => {
  it('handles wildcards and escapes', () => {
    expect(sieveMatches('a*c', 'abbbc')).toBe(true);
    expect(sieveMatches('a?c', 'abc')).toBe(true);
    expect(sieveMatches('a?c', 'ac')).toBe(false);
    expect(sieveMatches('a\\*c', 'a*c')).toBe(true);
    expect(sieveMatches('a\\*c', 'abc')).toBe(false);
    expect(sieveMatches('(x).[y]', '(x).[y]')).toBe(true);
  });
});

describe('retroactiveSupport', () => {
  it('allows move, copy, mark read, star and tag on header conditions', () => {
    expect(retroactiveSupport(rule([{ field: 'from', comparator: 'address_is', value: 'a@b.c' }], [
      { type: 'mark_read' }, { type: 'star' }, { type: 'add_label', value: 'work' },
      { type: 'copy', value: 'A', mailboxId: 'a' }, { type: 'move', value: 'B', mailboxId: 'b' }, { type: 'stop' },
    ])).ok).toBe(true);
  });

  it('never runs forward, redirect, reject or discard on old mail', () => {
    for (const action of [
      { type: 'forward', value: 'x@y.z' },
      { type: 'reject', value: 'no' },
      { type: 'discard' },
    ] as FilterAction[]) {
      const r = rule([{ field: 'from', comparator: 'address_is', value: 'anna@acme.com' }], [{ type: 'mark_read' }, action]);
      expect(retroactiveSupport(r)).toEqual({ ok: false, reason: 'action' });
      expect(planRetroactive(r, [message()])).toEqual({ ids: [], steps: [] });
    }
  });

  it('never runs a rule with a period on old mail', () => {
    for (const period of [{ activeFrom: '2026-10-05T06:00:00.000Z' }, { activeUntil: '2026-10-16T16:00:00.000Z' }]) {
      const r = rule([{ field: 'from', comparator: 'address_is', value: 'anna@acme.com' }], [{ type: 'mark_read' }], period);
      expect(retroactiveSupport(r)).toEqual({ ok: false, reason: 'period' });
      expect(planRetroactive(r, [message()])).toEqual({ ids: [], steps: [] });
    }
  });

  it('refuses conditions it cannot evaluate like Sieve', () => {
    for (const condition of [
      { field: 'body', comparator: 'contains', value: 'x' },
      { field: 'size', comparator: 'greater_than', value: '100K' },
      { field: 'attachment', comparator: 'has_any', value: '' },
      { field: 'attachment', comparator: 'has_type', value: 'pdf' },
    ] as FilterCondition[]) {
      expect(retroactiveSupport(rule([condition]))).toEqual({ ok: false, reason: 'condition' });
    }
  });

  it('never runs a rule for all messages on old mail', () => {
    // It would act on everything in the folder, a "delete" on the whole inbox.
    const all = rule([{ field: 'all', comparator: 'any', value: '' }], [{ type: 'mark_read' }]);
    expect(retroactiveSupport(all)).toEqual({ ok: false, reason: 'condition' });
    expect(planRetroactive(all, [message()])).toEqual({ ids: [], steps: [] });
  });

  it('refuses a folder known only by its path, and keep', () => {
    expect(retroactiveSupport(rule([{ field: 'from', comparator: 'address_is', value: 'a@b.c' }], [{ type: 'move', value: 'News' }])).ok).toBe(false);
    expect(retroactiveSupport(rule([{ field: 'from', comparator: 'address_is', value: 'a@b.c' }], [{ type: 'keep' }])).ok).toBe(false);
  });
});

describe('planRetroactive', () => {
  const messages = [
    message({ id: 'inbox-unread' }),
    message({ id: 'already-there', mailboxIds: { news: true, inbox: true } }),
    message({ id: 'read', keywords: { $seen: true } }),
    message({ id: 'other', fromAddress: 'joanna@acme.com' }),
  ];

  it('moves what matches, leaving what is already in the target', () => {
    const plan = planRetroactive(sender('anna@acme.com'), messages);
    expect(plan.steps).toEqual([{ kind: 'move', ids: ['inbox-unread', 'read'], mailboxId: 'news' }]);
    expect(plan.ids.sort()).toEqual(['inbox-unread', 'read']);
  });

  it('counts only messages a step changes', () => {
    const plan = planRetroactive(rule([{ field: 'from', comparator: 'address_is', value: 'anna@acme.com' }], [{ type: 'mark_read' }]), messages);
    expect(plan.steps).toEqual([{ kind: 'mark_read', ids: ['inbox-unread', 'already-there'] }]);
    expect(plan.ids).toEqual(['inbox-unread', 'already-there']);
  });

  it('sets flags first and moves before adding copies', () => {
    const plan = planRetroactive(rule([{ field: 'from', comparator: 'address_is', value: 'anna@acme.com' }], [
      { type: 'copy', value: 'A', mailboxId: 'archive' },
      { type: 'move', value: 'News', mailboxId: 'news' },
      { type: 'add_label', value: 'work' },
      { type: 'star' },
    ]), [message()]);
    expect(plan.steps.map(s => s.kind)).toEqual(['keyword', 'keyword', 'move', 'copy']);
    expect(plan.steps[0]).toEqual({ kind: 'keyword', ids: ['m1'], keyword: '$label:work' });
    expect(plan.steps[1]).toEqual({ kind: 'keyword', ids: ['m1'], keyword: '$flagged' });
    expect(plan.steps[3]).toEqual({ kind: 'copy', ids: ['m1'], mailboxId: 'archive' });
  });
});

describe('retroQueryFilter', () => {
  it('narrows exact senders with the JMAP from filter, one per value', () => {
    expect(retroQueryFilter(sender(['anna@acme.com', 'bob@acme.com']), 'inbox')).toEqual({
      operator: 'AND',
      conditions: [
        { inMailbox: 'inbox' },
        { operator: 'OR', conditions: [{ from: 'anna@acme.com' }, { from: 'bob@acme.com' }] },
      ],
    });
  });

  it('leaves header conditions to the client, since the header filter finds nothing on Stalwart', () => {
    const r = rule([{ field: 'header', headerName: 'List-Id', comparator: 'contains', value: 'news.acme.com' }]);
    expect(retroQueryFilter(r, 'inbox')).toEqual({ inMailbox: 'inbox' });
    const both = rule([
      { field: 'from', comparator: 'address_is', value: 'anna@acme.com' },
      { field: 'header', headerName: 'List-Id', comparator: 'contains', value: 'news.acme.com' },
    ]);
    expect(retroQueryFilter(both, 'inbox')).toEqual({ operator: 'AND', conditions: [{ inMailbox: 'inbox' }, { from: 'anna@acme.com' }] });
  });

  it('does not narrow a part of an address, which the from filter could miss', () => {
    const r = rule([{ field: 'from', comparator: 'address_contains', value: 'example' }]);
    expect(retroQueryFilter(r, 'inbox')).toEqual({ inMailbox: 'inbox' });
    expect(retroProperties(r)).toEqual(['mailboxIds', 'keywords', 'from']);
    expect(retroactiveSupport({ ...r, actions: [{ type: 'mark_read' }] }).ok).toBe(true);
  });

  it('does not narrow by full-text search where it could miss a Sieve substring', () => {
    const r = rule([{ field: 'subject', comparator: 'contains', value: 'voice' }]);
    expect(retroQueryFilter(r, 'inbox')).toEqual({ inMailbox: 'inbox' });
    const either = rule([
      { field: 'from', comparator: 'address_is', value: 'anna@acme.com' },
      { field: 'subject', comparator: 'contains', value: 'x' },
    ], undefined, { matchType: 'any' });
    expect(retroQueryFilter(either, 'inbox')).toEqual({ inMailbox: 'inbox' });
  });
});

describe('retroProperties and toRetroMessage', () => {
  it('asks for the parsed address or the decoded header each condition needs', () => {
    const r = rule([
      { field: 'from', comparator: 'address_is', value: 'a@b.c' },
      { field: 'subject', comparator: 'contains', value: 'x' },
      { field: 'header', headerName: 'List-Id', comparator: 'contains', value: 'y' },
    ]);
    expect(retroProperties(r)).toEqual([
      'mailboxIds', 'keywords', 'from',
      'header:Subject:asText:all', 'header:Subject:all',
      'header:List-Id:asText:all', 'header:List-Id:all',
    ]);
  });

  it('reads address headers in the Addresses form, which Stalwart accepts', () => {
    const r = rule([
      { field: 'from', comparator: 'contains', value: 'acme.com' },
      { field: 'header', headerName: 'Reply-To', comparator: 'contains', value: 'Anna' },
    ]);
    expect(retroProperties(r)).toEqual([
      'mailboxIds', 'keywords', 'header:From:asAddresses:all', 'header:Reply-To:asAddresses:all',
    ]);
    const message = toRetroMessage({
      id: 'e1',
      'header:From:asAddresses:all': [[{ name: 'Anna', email: 'anna@acme.com' }, { name: null, email: 'b@acme.com' }]],
      'header:Reply-To:asAddresses:all': [[{ name: 'Anna', email: 'anna@acme.com' }]],
    });
    expect(message.headers.from).toEqual(['Anna <anna@acme.com>, b@acme.com']);
    expect(ruleMatches(r, message)).toBe(true);
  });

  it('reads headers without a Text form in the Raw form only, which Stalwart 1.0 accepts (#1710)', () => {
    const rawOnly = [
      'List-Unsubscribe', 'List-Help', 'List-Subscribe', 'List-Post', 'List-Owner', 'List-Archive',
      'Message-ID', 'In-Reply-To', 'References', 'Date', 'Resent-Date', 'Resent-Message-ID',
      'Return-Path', 'Received', 'list-unsubscribe',
    ];
    for (const name of rawOnly) {
      const r = rule([{ field: 'header', headerName: name, comparator: 'matches', value: '*' }]);
      expect(retroProperties(r), name).toEqual(['mailboxIds', 'keywords', `header:${name}:all`]);
    }
    // Headers RFC 8621 allows as text keep the decoded form.
    for (const name of ['Subject', 'Comments', 'Keywords', 'List-Id', 'X-Spam-Flag', 'Content-Type']) {
      const r = rule([{ field: 'header', headerName: name, comparator: 'contains', value: 'x' }]);
      expect(retroProperties(r), name).toContain(`header:${name}:asText:all`);
    }
  });

  it('matches a raw-only header unfolded and trimmed, like the Sieve rule', () => {
    const r = rule([{ field: 'header', headerName: 'List-Unsubscribe', comparator: 'starts_with', value: '<https://example.net/' }]);
    const message = toRetroMessage({
      id: 'e1',
      'header:List-Unsubscribe:all': ['\r\n <https://example.net/unsubscribe>, <mailto:unsubscribe@example.net>'],
    });
    expect(message.headers['list-unsubscribe']).toEqual(['<https://example.net/unsubscribe>, <mailto:unsubscribe@example.net>']);
    expect(ruleMatches(r, message)).toBe(true);
    const any = rule([{ field: 'header', headerName: 'List-Unsubscribe', comparator: 'matches', value: '*' }]);
    expect(ruleMatches(any, message)).toBe(true);
    expect(ruleMatches(any, toRetroMessage({ id: 'e2', 'header:List-Unsubscribe:all': [] }))).toBe(false);
  });

  it('falls back to the raw header where the server has no text form (Stalwart and List-Id)', () => {
    const message = toRetroMessage({
      id: 'e1',
      'header:List-Id:asText:all': [null],
      'header:List-Id:all': [' Rules live list\r\n <rules-live.example.org>'],
    });
    expect(message.headers['list-id']).toEqual(['Rules live list <rules-live.example.org>']);
    const r = rule([{ field: 'header', headerName: 'List-Id', comparator: 'contains', value: 'rules-live.example.org' }]);
    expect(ruleMatches(r, message)).toBe(true);
  });

  it('maps an Email/get record', () => {
    expect(toRetroMessage({
      id: 'e1',
      mailboxIds: { inbox: true },
      keywords: { $seen: true },
      from: [{ name: 'A', email: 'a@b.c' }],
      'header:List-Id:asText:all': ['x <y>'],
      'header:Subject:asText:all': null,
    })).toEqual({
      id: 'e1',
      mailboxIds: { inbox: true },
      keywords: { $seen: true },
      from: [{ name: 'A', email: 'a@b.c' }],
      to: undefined,
      cc: undefined,
      headers: { 'list-id': ['x <y>'], subject: [] },
    });
  });
});
