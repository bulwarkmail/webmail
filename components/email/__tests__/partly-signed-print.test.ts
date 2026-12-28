import { describe, expect, it } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { hasUnsignedVersion, leavesTextOut, partsInBody } from '@/lib/body-parts';
import { protectOwnParts, ownPart } from '@/lib/own-body-parts';
import { buildMessagePrintFields } from '../message-print-fields';

// A message only partly covered by its signature shows the signed text; what
// it leaves out is said above it in the reader, and on paper.

const part = (partId: string, type: string) => ({ partId, blobId: partId, size: 5, type });
const signed = { type: 'multipart/signed', subParts: [part('2', 'text/plain'), part('3', 'application/pgp-signature')] };
const email = (first: ReturnType<typeof part>[], values: Record<string, string>, structure: object[]) => ({
  id: 'm', threadId: 't', mailboxIds: {}, keywords: {}, size: 1, receivedAt: '2026-12-25T10:00:00Z', hasAttachment: false,
  htmlBody: [...first.filter((p) => p.type === 'text/html' || first.length === 1), part('2', 'text/plain')],
  textBody: [...first.filter((p) => p.type === 'text/plain'), part('2', 'text/plain')],
  bodyStructure: { type: 'multipart/mixed', subParts: [...structure, signed] },
  bodyValues: Object.fromEntries(Object.entries({ ...values, 2: 'OK. Anna' }).map(([id, value]) => [id, { value }])),
}) as unknown as Email;

const print = (message: Email) => buildMessagePrintFields({
  email: message, html: 'OK. Anna', isHtml: false, attachments: [], timeFormat: '24h', noSubject: '', unknownSender: '', partlySigned: 'Part <isn\'t> covered',
}).bodyHtml;

describe('text a signature does not cover', () => {
  const plea = part('1', 'text/plain');

  it('is mentioned above the printed message', () => {
    expect(print(email([plea], { 1: 'Bring the contract' }, [plea]))).toMatch(/Part &lt;isn&#39;t&gt; covered[\s\S]*OK\. Anna/);
    expect(print(email([], {}, []))).toBe('OK. Anna');
  });

  it('is mentioned when only one of the text and the HTML is signed', () => {
    const text = part('t', 'text/plain');
    const html = part('h', 'text/html');
    const alternative = (covered: typeof text, other: typeof text) => ({
      receivedAt: '2026-12-25T10:00:00Z', htmlBody: [html], textBody: [text], bodyValues: { t: { value: 'Pay to A' }, h: { value: '<p>Pay to B</p>' } },
      bodyStructure: { type: 'multipart/alternative', subParts: [{ type: 'multipart/signed', subParts: [covered, part('s', 'application/pkcs7-signature')] }, other] },
    }) as unknown as Email;
    expect(hasUnsignedVersion(alternative(text, html))).toBe(true);
    expect(hasUnsignedVersion(alternative(html, text))).toBe(true);
    expect(hasUnsignedVersion(email([], {}, []))).toBe(false);
    expect(print(alternative(text, html))).toContain('Part &lt;isn&#39;t&gt; covered');
  });

  it('counts as left out when its HTML alternative is blank', () => {
    const blank = part('4', 'text/html');
    const message = email([plea, blank], { 1: 'Bring the contract', 4: ' \n ' }, [{ type: 'multipart/alternative', subParts: [plea, blank] }]);
    expect(leavesTextOut(message)).toBe(true);
    expect(partsInBody(message).apart.map((p) => p.partId)).toContain('1');
  });
});

it('the app\'s own text keeps its reading direction and its links in place, whatever the mail\'s sheets say', () => {
  const { html, css } = protectOwnParts(ownPart('Footer <a href="https://lists.example.org">Unsubscribe</a>'), { padding: '16px' });
  expect(html).toContain('unicode-bidi:plaintext!important');
  expect(css).toMatch(/ a\{[^}]*vertical-align:baseline!important[^}]*pointer-events:auto!important/);
});
