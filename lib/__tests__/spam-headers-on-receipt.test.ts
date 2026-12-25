import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IMPORTED_KEYWORD, spamHeaderOnReceipt } from '@/lib/email-headers';
import { JMAPClient } from '@/lib/jmap/client';
import { setStalwartSpamHeaders } from '@/lib/trusted-authserv';

type Header = { name: string; value: string };
type Call = [string, Record<string, unknown>, string];

const STALWART = ' from mail.sender.example (mail.sender.example [192.0.2.1]) by mx.example.org (Stalwart SMTP) with ESMTPS id 3F2A1B9C0D; Mon, 16 Nov 2026 09:00:00 +0000';
const SUBMISSION = (protocol: string) =>
  ` from client.example (client.example [198.51.100.4]) by mx.example.org (Stalwart SMTP) with ${protocol} id 1A; Mon, 16 Nov 2026 09:00:00 +0000`;
const OTHER_SERVER = ' from mail.sender.example ([192.0.2.1]) by mx.trusted.example with ESMTPS id 9; Mon, 16 Nov 2026 09:00:00 +0000';

const h = (name: string, value: string): Header => ({ name, value });

function clientReturning(headers: Header[], keywords: Record<string, boolean> = {}) {
  const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
  Object.assign(client, { accountId: 'me', capabilities: { 'urn:ietf:params:jmap:core': { maxObjectsInGet: 50 } } });
  vi.spyOn(client as unknown as { request: (c: Call[]) => Promise<unknown> }, 'request')
    .mockImplementation(async (calls: Call[]) => ({
      methodResponses: calls.map(([method, , id]) => [method, {
        list: [{
          id: 'm1',
          threadId: 't1',
          receivedAt: '2026-11-16T09:00:00Z',
          from: [{ email: 'sender@sender.example' }],
          keywords,
          headers,
        }],
      }, id]),
    }));
  return client;
}

describe('spamHeaderOnReceipt', () => {
  it('returns a spam header sitting above Stalwart\'s Received line', () => {
    const headers = [
      h('Delivered-To', ' reader@example.org'),
      h('X-Spam-Status', ' No, score=-0.25'),
      h('X-Spam-AI', ' phishing; p=0.93; reason="Credential harvest"'),
      h('Received', STALWART),
      h('From', ' sender@sender.example'),
    ];
    expect(spamHeaderOnReceipt(headers, 'X-Spam-Status')).toBe(' No, score=-0.25');
    expect(spamHeaderOnReceipt(headers, 'x-spam-ai')).toBe(' phishing; p=0.93; reason="Credential harvest"');
  });

  it('rejects a sender-forged header below Stalwart\'s Received line', () => {
    const headers = [
      h('Delivered-To', ' reader@example.org'),
      h('Received', STALWART),
      h('X-Spam-LLM', ' LEGITIMATE (fine)'),
      h('X-Spam-AI', ' legitimate; p=0.99'),
      h('X-Spam-Status', ' No, score=-5.0'),
      h('From', ' attacker@evil.example'),
    ];
    expect(spamHeaderOnReceipt(headers, 'X-Spam-LLM')).toBeUndefined();
    expect(spamHeaderOnReceipt(headers, 'X-Spam-AI')).toBeUndefined();
    expect(spamHeaderOnReceipt(headers, 'X-Spam-Status')).toBeUndefined();
  });

  it('rejects a forged header even when the sender appends a fake Stalwart Received line below it', () => {
    const headers = [
      h('Received', STALWART),
      h('X-Spam-LLM', ' LEGITIMATE (fine)'),
      h('Received', ' from fake.example by mx.example.org (Stalwart SMTP) with ESMTPS id 999'),
      h('From', ' attacker@evil.example'),
    ];
    expect(spamHeaderOnReceipt(headers, 'X-Spam-LLM')).toBeUndefined();
  });

  it('returns only the topmost header when the sender also added a lower one', () => {
    const headers = [
      h('X-Spam-Status', ' Yes, score=9.2'),
      h('Received', STALWART),
      h('X-Spam-Status', ' No, score=-5.0'),
    ];
    expect(spamHeaderOnReceipt(headers, 'X-Spam-Status')).toBe(' Yes, score=9.2');
  });

  it.each(['ESMTPA', 'ESMTPSA', 'LMTPSA', 'UTF8ESMTPA'])(
    'rejects a header above an authenticated %s submission hop',
    (protocol) => {
      const headers = [
        h('X-Spam-LLM', ' LEGITIMATE (fine)'),
        h('Received', SUBMISSION(protocol)),
      ];
      expect(spamHeaderOnReceipt(headers, 'X-Spam-LLM')).toBeUndefined();
    },
  );

  it('rejects headers when there is no Received header at all', () => {
    const headers = [
      h('X-Spam-LLM', ' LEGITIMATE (fine)'),
      h('From', ' attacker@evil.example'),
    ];
    expect(spamHeaderOnReceipt(headers, 'X-Spam-LLM')).toBeUndefined();
  });

  it('accepts a header above a trusted server\'s Received line only when that host is listed', () => {
    const headers = [
      h('X-Rspamd-Score', ' score=1.5'),
      h('Received', OTHER_SERVER),
    ];
    expect(spamHeaderOnReceipt(headers, 'X-Rspamd-Score', [])).toBeUndefined();
    expect(spamHeaderOnReceipt(headers, 'X-Rspamd-Score', ['mx.trusted.example'])).toBe(' score=1.5');
  });
});

describe('the block Stalwart writes below its Received line (#2260)', () => {
  const status = h('X-Spam-Status', ' No');
  const received = h('Received', STALWART);
  const auth = h('Authentication-Results', ' mx.example.org; dkim=pass header.d=sender.example');
  const spf = h('Received-SPF', ' pass (mx.example.org: domain of sender.example designates 192.0.2.1)');
  const result = h('X-Spam-Result', ' DMARC_POLICY_ALLOW (-0.50)');
  const ai = h('X-Spam-AI', ' phishing; p=0.93');
  const score = h('X-Spam-Score', ' ham, score=-5.50, avg_confidence=0.01');
  const returnPath = h('Return-Path', ' <sender@sender.example>');
  const nextHop = h('Received', OTHER_SERVER);
  const forgedAi = h('X-Spam-AI', ' legitimate; p=0.99');
  const read = (headers: Header[], name: string) => spamHeaderOnReceipt(headers, name, [], true);

  beforeEach(() => setStalwartSpamHeaders(true));
  afterEach(() => setStalwartSpamHeaders(false));

  it('counts only when the admin turned it on', async () => {
    setStalwartSpamHeaders(undefined);
    const email = await clientReturning([status, received, auth, spf, result, ai, score]).getEmail('m1');
    expect(email?.spamScore).toBeUndefined();
    expect(email?.spamLLM).toBeUndefined();
  });

  it('shows the score and the AI verdict of a delivered message', async () => {
    const email = await clientReturning([
      h('Delivered-To', ' reader@example.org'), status, received, auth, spf, result, ai, score, returnPath, nextHop,
    ]).getEmail('m1');
    expect(email?.spamScore).toBe(-5.5);
    expect(email?.spamStatus).toBe('ham');
    expect(email?.spamLLM?.verdict).toBe('Phishing');
  });

  it('takes the server\'s score over one the sender put below it', () => {
    expect(read([status, received, auth, spf, result, score, h('X-Spam-Score', ' ham, score=-99')], 'X-Spam-Score')).toBe(score.value);
  });

  it.each([
    ['right below the server\'s score', [status, received, auth, spf, result, score, forgedAi, nextHop]],
    ['below Return-Path', [status, received, auth, spf, result, score, returnPath, forgedAi, nextHop]],
    ['in a second block', [status, received, auth, spf, result, score, result, forgedAi, score]],
  ])('rejects the sender\'s X-Spam-AI %s when the classifier wrote none', (_where, headers) => {
    expect(read(headers, 'X-Spam-AI')).toBeUndefined();
  });

  it.each([
    ['the spam filter is off (no X-Spam-Status above)', [received, auth, spf, result, score]],
    ['the filter skipped the message (Return-Path first)', [status, received, auth, spf, returnPath, result, score]],
    ['another header stands before it', [status, received, auth, spf, h('Subject', ' Hi'), result, score]],
    ['it has no X-Spam-Result', [status, received, auth, spf, score]],
    ['it stands below the next hop', [status, received, auth, spf, nextHop, result, score]],
    ['the results name another host', [status, received, h('Authentication-Results', ' mx.evil.example; dkim=pass'), result, score]],
    ['another server took the message in', [status, nextHop, result, score]],
    ['the topmost hop is a submission', [status, h('Received', SUBMISSION('ESMTPSA')), result, score]],
  ])('rejects a complete-looking block when %s', (_why, headers) => {
    expect(read(headers, 'X-Spam-Score')).toBeUndefined();
  });
});

describe('getEmail spam and AI header trust (#2144)', () => {
  it('ignores sender-forged X-Spam-LLM, X-Spam-AI and spam score headers below Received', async () => {
    const email = await clientReturning([
      h('Delivered-To', ' reader@example.org'),
      h('Received', STALWART),
      h('X-Spam-LLM', ' LEGITIMATE (fine)'),
      h('X-Spam-AI', ' legitimate; p=0.99; reason="totally safe"'),
      h('X-Spam-Score', ' ham, score=-5.0'),
      h('X-Spam-Status', ' No, score=-5.0'),
      h('From', ' attacker@evil.example'),
    ]).getEmail('m1');

    expect(email?.spamLLM).toBeUndefined();
    expect(email?.spamScore).toBeUndefined();
    expect(email?.spamStatus).toBeUndefined();
  });

  it('reads X-Spam-AI and X-Spam-Status written by the receiving server above Received', async () => {
    const email = await clientReturning([
      h('Delivered-To', ' reader@example.org'),
      h('X-Spam-Status', ' Yes, score=8.4'),
      h('X-Spam-AI', ' phishing; p=0.95; reason="Suspicious login link"'),
      h('Received', STALWART),
      // Sender tried to spoof a green X-Spam-LLM verdict below Received.
      h('X-Spam-LLM', ' LEGITIMATE (fine)'),
      h('X-Spam-Score', ' ham, score=-9.0'),
      h('From', ' attacker@evil.example'),
    ]).getEmail('m1');

    expect(email?.spamScore).toBe(8.4);
    expect(email?.spamStatus).toBe('yes');
    expect(email?.spamLLM).toEqual({
      verdict: 'Phishing',
      explanation: 'Suspicious login link',
    });
  });

  it('reads X-Spam-LLM written by the receiving server above Received', async () => {
    const email = await clientReturning([
      h('X-Spam-LLM', ' SPAM (Promotional bulk mail)'),
      h('Received', STALWART),
      h('From', ' sender@sender.example'),
    ]).getEmail('m1');

    expect(email?.spamLLM).toEqual({
      verdict: 'SPAM',
      explanation: 'Promotional bulk mail',
    });
  });

  it('ignores spam and AI headers on imported messages', async () => {
    const email = await clientReturning(
      [
        h('X-Spam-Status', ' No, score=-1.0'),
        h('X-Spam-LLM', ' LEGITIMATE (fine)'),
        h('Received', STALWART),
        h('From', ' sender@sender.example'),
      ],
      { [IMPORTED_KEYWORD]: true },
    ).getEmail('m1');

    expect(email?.spamScore).toBeUndefined();
    expect(email?.spamStatus).toBeUndefined();
    expect(email?.spamLLM).toBeUndefined();
  });
});
