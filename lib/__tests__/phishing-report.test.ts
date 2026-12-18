import { describe, expect, it, vi } from 'vitest';
import type { Email, Identity } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import {
  PHISHING_KEYWORD,
  isReportable,
  phishingReportSetup,
  reportSubject,
  sendPhishingReport,
} from '../phishing-report';
import { turnOffLinks } from '../phishing-links';
import { buildArfParts, buildArfReportBlob, rawEncoding } from '../phishing-report-arf';

// Report phishing: one report per message, the original attached by its
// blobId (no upload), no copy in Sent, the blob copied over for a message
// of another account, and which messages can be reported at all.

const me: Identity = { id: 'id-me', name: 'Alice', email: 'alice@example.org' } as Identity;
const email = {
  id: 'e1', blobId: 'blob-1', threadId: 't1', size: 2048, subject: 'Your parcel',
  receivedAt: '2026-10-01T10:00:00Z', keywords: {}, mailboxIds: { inbox: true },
  from: [{ email: 'bad@phish.example' }],
} as unknown as Email;

function fakeClient(over: Partial<Record<string, unknown>> = {}) {
  const client = {
    getIdentities: vi.fn(async () => [me]),
    getUsername: () => 'alice@example.org',
    getAccountId: () => 'acc-own',
    resolveSendAccountId: vi.fn(async () => 'acc-own'),
    copyBlobs: vi.fn(async () => ({ 'blob-1': 'blob-copied' })),
    sendEmail: vi.fn(async () => ({ scheduled: false })),
    submitRawEmail: vi.fn(async () => ({ scheduled: false })),
    ...over,
  };
  return client as typeof client & IJMAPClient;
}

const setup = { address: 'soc@example.org', format: 'forward' as const };

describe('the forwarded report', () => {
  it('attaches the original by blobId, to the admin address, with "Phishing:" and no Sent copy', async () => {
    const client = fakeClient();
    await sendPhishingReport(email, { client, sourceAccountId: 'acc-own', setup });
    expect(client.sendEmail).toHaveBeenCalledTimes(1);
    const args = client.sendEmail.mock.calls[0] as unknown[];
    expect(args[0]).toEqual(['soc@example.org']);
    expect(args[1]).toBe('Phishing: Your parcel');
    expect(String(args[2])).toContain('Reported as phishing by Alice <alice@example.org> with Bulwark');
    expect(args[5]).toBe('id-me');
    const attachments = args[10] as Array<Record<string, unknown>>;
    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toMatchObject({ blobId: 'blob-1', type: 'message/rfc822', size: 2048, disposition: 'attachment' });
    expect(String(attachments[0].name)).toMatch(/\.eml$/);
    expect(args[15]).toEqual({ noSentCopy: true });
    expect(client.copyBlobs).not.toHaveBeenCalled();
    expect(client.submitRawEmail).not.toHaveBeenCalled();
  });

  it('copies the blob first when the message is in another account (a group mailbox)', async () => {
    const client = fakeClient();
    await sendPhishingReport(email, { client, sourceAccountId: 'acc-group', setup });
    expect(client.copyBlobs).toHaveBeenCalledWith('acc-group', ['blob-1'], 'acc-own');
    const attachments = (client.sendEmail.mock.calls[0] as unknown[])[10] as Array<{ blobId: string }>;
    expect(attachments[0].blobId).toBe('blob-copied');
  });

  it('sends nothing when the copy fails', async () => {
    const client = fakeClient({ copyBlobs: vi.fn(async () => ({})) });
    await expect(sendPhishingReport(email, { client, sourceAccountId: 'acc-group', setup })).rejects.toThrow();
    expect(client.sendEmail).not.toHaveBeenCalled();
  });

  it('names an empty subject plainly', () => {
    expect(reportSubject('')).toBe('Phishing');
    expect(reportSubject('a\r\nBcc: x@evil.example')).toBe('Phishing: a Bcc: x@evil.example');
  });
});

describe('which messages can be reported', () => {
  it('not your own mail, drafts, scheduled mail, or a message reported already', () => {
    expect(isReportable(email, 'inbox')).toBe(true);
    expect(isReportable(email, 'junk')).toBe(true);
    for (const role of ['sent', 'drafts', 'scheduled']) expect(isReportable(email, role)).toBe(false);
    expect(isReportable({ ...email, keywords: { $draft: true } }, 'inbox')).toBe(false);
    expect(isReportable({ ...email, isScheduled: true }, 'inbox')).toBe(false);
    expect(isReportable({ ...email, blobId: '' }, 'inbox')).toBe(false);
    expect(isReportable({ ...email, keywords: { [PHISHING_KEYWORD]: true } }, 'junk')).toBe(false);
  });

  it('only while the admin set an address', () => {
    expect(phishingReportSetup(DEFAULT_POLICY)).toBeNull();
    const on = { ...DEFAULT_POLICY, organisation: { ...DEFAULT_ORGANISATION_POLICY, phishingReport: { address: 'soc@example.org', format: 'arf' as const } } };
    expect(phishingReportSetup(on)).toEqual({ address: 'soc@example.org', format: 'arf' });
  });
});

describe('links of a reported message', () => {
  it('are turned off: no address, not reachable by Tab, and say so', () => {
    const html = '<p>Hi <a href="https://phish.example/login" target="_blank" rel="noopener">log in</a> <map><area href="https://x.example" alt="x"></map></p>';
    const out = turnOffLinks(html, { title: 'link turned off', note: '(link turned off)' });
    expect(out).not.toContain('href=');
    expect(out).not.toContain('phish.example');
    expect(out).toContain('data-link-off');
    expect(out).toContain('(link turned off)');
    const doc = new DOMParser().parseFromString(out, 'text/html');
    expect(doc.querySelectorAll('a[href], area[href]')).toHaveLength(0);
  });
});

// The ARF report (RFC 5965): multipart/report with report-type
// feedback-report, a text part, message/feedback-report with
// Feedback-Type: fraud, User-Agent and Version: 1, and the original whole
// as message/rfc822; submitted raw without a Sent copy.

const arfEmail = {
  id: 'e1', blobId: 'blob-1', size: 40, headers: { 'Delivered-To': 'alice@example.org' }, subject: 'Konto gesperrt – jetzt prüfen', receivedAt: '2026-10-01T10:00:00Z',
  from: [{ email: 'bad@phish.example' }], keywords: {}, mailboxIds: { inbox: true },
} as unknown as Email;
const ORIGINAL = 'From: bad@phish.example\r\nSubject: x\r\n\r\nclick here\r\n';

describe('buildArfParts', () => {
  it('has the three parts and the required feedback fields', () => {
    const { head, tail } = buildArfParts({ email: arfEmail, reporter: me, to: 'abuse@example.org', encoding: '7bit', recipient: 'alice@example.org', now: new Date('2026-11-01T08:00:00Z') });
    expect(head).toMatch(/^Date: Sun, 01 Nov 2026 08:00:00 \+0000\r\n/);
    expect(head).toContain('From: Alice <alice@example.org>\r\n');
    expect(head).toContain('To: abuse@example.org\r\n');
    // Non-ASCII subject as an encoded word, after "Phishing:".
    expect(head).toMatch(/\r\nSubject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=\r\n/);
    const subject = /Subject: =\?UTF-8\?B\?([^?]+)\?=/.exec(head)![1];
    expect(new TextDecoder().decode(Uint8Array.from(atob(subject), (c) => c.charCodeAt(0)))).toBe('Phishing: Konto gesperrt – jetzt prüfen');
    expect(head).toContain('Content-Type: multipart/report; report-type=feedback-report;');
    const boundary = /boundary="([^"]+)"/.exec(head)![1];
    expect(head.split(`--${boundary}\r\n`)).toHaveLength(4);
    expect(head).toContain('Content-Type: message/feedback-report\r\n');
    expect(head).toContain('\r\nFeedback-Type: fraud\r\n');
    expect(head).toMatch(/\r\nUser-Agent: Bulwark\/\S+\r\n/);
    expect(head).toContain('\r\nVersion: 1\r\n');
    expect(head).toContain('\r\nArrival-Date: Thu, 01 Oct 2026 10:00:00 +0000\r\n');
    expect(head).toContain('\r\nOriginal-Rcpt-To: alice@example.org\r\n');
    expect(head).toContain('\r\nReported-Domain: phish.example\r\n');
    expect(head).toMatch(/Content-Type: message\/rfc822\r\n[\s\S]*Content-Transfer-Encoding: 7bit\r\n\r\n$/);
    expect(tail).toBe(`\r\n--${boundary}--\r\n`);
  });

  it('names the address the message was delivered to, and leaves the field out when unknown', () => {
    const { head } = buildArfParts({ email: arfEmail, reporter: me, to: 'abuse@example.org', encoding: '7bit' });
    expect(head).not.toContain('Original-Rcpt-To');
  });

  it('says binary for bare line breaks or long lines, 8bit for 8-bit bytes, never base64', () => {
    const enc = (text: string) => rawEncoding(new TextEncoder().encode(text));
    expect(enc('a\r\nb\r\n')).toBe('7bit');
    expect(enc('Grüße\r\n')).toBe('8bit');
    expect(enc('a\nb')).toBe('binary');
    expect(enc('a\rb')).toBe('binary');
    expect(enc(`${'x'.repeat(999)}\r\n`)).toBe('binary');
    expect(enc('a\u0000b')).toBe('binary');
  });

  it('marks an 8-bit original as 8bit, never base64', () => {
    const { head } = buildArfParts({ email: arfEmail, reporter: me, to: 'abuse@example.org', encoding: '8bit' });
    expect(head).toMatch(/Content-Transfer-Encoding: 8bit\r\n\r\n$/);
  });
});

describe('an ARF report', () => {
  it('carries the original byte for byte and is submitted raw, from the original account', async () => {
    const client = {
      getMaxSizeUpload: () => 50_000_000,
      getIdentities: vi.fn(async () => [me]),
      getUsername: () => 'alice@example.org',
      getAccountId: () => 'acc-own',
      fetchBlobArrayBuffer: vi.fn(async () => new TextEncoder().encode(ORIGINAL).buffer),
      submitRawEmail: vi.fn(async (..._args: unknown[]) => ({ scheduled: false })),
      sendEmail: vi.fn(),
    };
    await sendPhishingReport(arfEmail, {
      client: client as unknown as IJMAPClient,
      sourceAccountId: 'acc-group',
      setup: { address: 'abuse@example.org', format: 'arf' },
      buildArf: buildArfReportBlob,
    });
    expect(client.fetchBlobArrayBuffer).toHaveBeenCalledWith('blob-1', 'message.eml', 'message/rfc822', 'acc-group');
    expect(client.sendEmail).not.toHaveBeenCalled();
    const [blob, identityId, delayed, envelope] = client.submitRawEmail.mock.calls[0] as [Blob, string, unknown, string[]];
    expect(identityId).toBe('id-me');
    expect(delayed).toBeUndefined();
    expect(envelope).toEqual(['abuse@example.org']);
    const text = await blob.text();
    const boundary = /boundary="([^"]+)"/.exec(text)![1];
    expect(text).toContain(`message/rfc822\r\nContent-Disposition: attachment; filename="reported-message.eml"\r\nContent-Transfer-Encoding: 7bit\r\n\r\n${ORIGINAL}--${boundary}--\r\n`);
  });
});

describe('a message too big for an ARF report', () => {
  it('is refused before it is downloaded', async () => {
    const client = { getMaxSizeUpload: () => 1000, fetchBlobArrayBuffer: vi.fn() };
    await expect(buildArfReportBlob({
      client: client as unknown as IJMAPClient, email: { ...arfEmail, size: 5000 } as Email, sourceAccountId: 'a', reporter: me, to: 'abuse@example.org',
    })).rejects.toThrow(/too big/);
    expect(client.fetchBlobArrayBuffer).not.toHaveBeenCalled();
  });
});
