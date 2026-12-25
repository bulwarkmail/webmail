import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { buildMdnMessage } from '@/lib/mdn';

// buildMdnMessage pulls in Date / Date.now / Math.random for the Date header,
// Message-ID and MIME boundary. Pin all three so the output is reproducible.
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-05-28T14:23:00Z'));
  vi.spyOn(Math, 'random').mockReturnValue(0.5); // (0.5).toString(36).slice(2) === 'i'
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const base = {
  to: 'sender@other.com',
  fromEmail: 'me@example.com',
  originalSubject: 'Hello',
  originalMessageId: 'orig@other.com',
};

describe('buildMdnMessage — structure', () => {
  it('emits the expected headers and a manual disposition by default', () => {
    const msg = buildMdnMessage(base);
    expect(msg).toContain('Date: Thu, 28 May 2026 14:23:00 +0000'); // rfc5322 UTC
    expect(msg).toMatch(/^From: me@example\.com$/m);
    expect(msg).toMatch(/^To: sender@other\.com$/m);
    expect(msg).toMatch(/^Subject: Read: Hello$/m); // default subject
    expect(msg).toMatch(/^Message-ID: <mdn\.[0-9a-z]+\.i@example\.com>$/m); // random token = 'i'
    expect(msg).toMatch(/^In-Reply-To: <orig@other\.com>$/m);
    expect(msg).toContain('Original-Message-ID: <orig@other.com>');
    expect(msg).toContain('Disposition: manual-action/MDN-sent-manually; displayed');
    expect(msg).toContain('Final-Recipient: rfc822;me@example.com');
    expect(msg).not.toContain('Original-Recipient:');
    expect(msg).toContain('Reporting-UA: example.com; Bulwark Webmail');
  });

  it('uses CRLF line endings everywhere', () => {
    const msg = buildMdnMessage(base);
    expect(msg).toContain('\r\n');
    expect(msg).not.toMatch(/[^\r]\n/); // no bare LF
  });

  it('marks an automatic action when automatic:true', () => {
    expect(buildMdnMessage({ ...base, automatic: true })).toContain(
      'Disposition: automatic-action/MDN-sent-automatically; displayed',
    );
  });
});

describe('buildMdnMessage — header encoding & normalisation', () => {
  it('RFC2047-encodes non-ASCII From name and Subject', () => {
    const msg = buildMdnMessage({ ...base, fromName: 'Müller', subject: 'Übersicht' });
    expect(msg).toMatch(/^From: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <me@example\.com>$/m);
    expect(msg).toMatch(/^Subject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/m);
  });

  it('splits a long non-ASCII subject into encoded words on folded lines', () => {
    const subject = '日本語'.repeat(130);
    const msg = buildMdnMessage({ ...base, subject });
    const header = /^Subject: ((?:.*\r\n )*.*)\r\n/m.exec(msg)![1];
    const words = header.split('\r\n ');
    expect(words.every((word) => /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/.test(word) && word.length <= 75)).toBe(true);
    expect(words.map((word) => Buffer.from(word.slice(10, -2), 'base64').toString('utf8')).join('')).toBe(subject);
  });

  it('normalises Message-ID from a string[] and adds missing angle brackets', () => {
    expect(buildMdnMessage({ ...base, originalMessageId: ['arr@x.com'] })).toMatch(
      /^In-Reply-To: <arr@x\.com>$/m,
    );
    expect(buildMdnMessage({ ...base, originalMessageId: 'bare@x.com' })).toContain(
      'Original-Message-ID: <bare@x.com>',
    );
  });

  it('omits In-Reply-To / Original-Message-ID when no original id is given', () => {
    const msg = buildMdnMessage({ to: base.to, fromEmail: base.fromEmail });
    expect(msg).not.toContain('In-Reply-To:');
    expect(msg).not.toContain('Original-Message-ID:');
  });

  it('adds Original-Recipient and uses it as Final-Recipient when supplied', () => {
    const msg = buildMdnMessage({ ...base, originalRecipient: 'alias@example.com' });
    expect(msg).toContain('Original-Recipient: rfc822;alias@example.com');
    expect(msg).toContain('Final-Recipient: rfc822;alias@example.com');
  });

  it('falls back to the localhost domain when fromEmail has no @', () => {
    const msg = buildMdnMessage({ to: base.to, fromEmail: 'invalid' });
    expect(msg).toMatch(/^Message-ID: <mdn\.[0-9a-z]+\.i@localhost>$/m);
    expect(msg).toContain('Reporting-UA: localhost; Bulwark Webmail');
  });
});

describe('buildMdnMessage — body', () => {
  it('base64-encodes the human-readable part wrapped at 76 columns', () => {
    const msg = buildMdnMessage({ ...base, humanText: 'A'.repeat(100) });
    const lines = msg.split('\r\n');
    // A 100-char ASCII body → 136 base64 chars → a 76-char line + a 60-char line.
    expect(lines.some((l) => l.length === 76 && /^[A-Za-z0-9+/]+$/.test(l))).toBe(true);
    expect(lines.every((l) => !/^[A-Za-z0-9+/]+={0,2}$/.test(l) || l.length <= 76)).toBe(true);
  });
});

// GHSA-w38p-hpqv-g89c: every value that lands in a header of the read receipt
// originates with the sender of the message being answered, and Stalwart hands
// it back already RFC 2047-decoded. A bare CRLF smuggled inside an encoded-word
// used to be interpolated verbatim into the Subject: line, letting the sender
// append From/Reply-To/Content-Type headers and a body to a message the
// victim's own account files into Sent and submits.

const injectionBase = {
  to: 'sender@other.com',
  fromEmail: 'me@example.com',
  originalMessageId: 'orig@other.com',
};

// The decoded subject from the advisory's proof of concept.
const INJECTED_SUBJECT =
  'Invoice\r\nFrom: IT Helpdesk <helpdesk@corp.example>\r\nReply-To: attacker@evil.test\r\n' +
  'Content-Type: text/html; charset=utf-8\r\n\r\n<html><body><h1>Forged</h1></body></html><!--';

/** Header block (everything before the first blank line) split into lines. */
function headerLines(msg: string): string[] {
  const end = msg.indexOf('\r\n\r\n');
  return msg.slice(0, end).split('\r\n');
}

/** Everything after the top-level header block. */
function body(msg: string): string {
  return msg.slice(msg.indexOf('\r\n\r\n') + 4);
}

function countHeader(lines: string[], name: string): number {
  const re = new RegExp(`^${name}:`, 'i');
  return lines.filter((l) => re.test(l)).length;
}

describe('buildMdnMessage — header injection (GHSA-w38p-hpqv-g89c)', () => {
  it('a CRLF inside the localized subject cannot terminate the Subject: header', () => {
    const msg = buildMdnMessage({ ...injectionBase, subject: `Read: ${INJECTED_SUBJECT}` });
    const lines = headerLines(msg);

    expect(countHeader(lines, 'Subject')).toBe(1);
    expect(countHeader(lines, 'From')).toBe(1);
    expect(countHeader(lines, 'Reply-To')).toBe(0);
    expect(lines.find((l) => /^From:/.test(l))).toBe('From: me@example.com');
    // The only Content-Type in the header block is our multipart/report.
    expect(lines.filter((l) => /^Content-Type:/i.test(l))).toEqual([
      'Content-Type: multipart/report; report-type=disposition-notification;',
    ]);
    // The attacker's HTML never becomes a body part (it stays inert text on the Subject line).
    expect(body(msg)).not.toContain('<h1>Forged</h1>');
    // The subject text survives on one line with the breaks collapsed.
    expect(lines.find((l) => /^Subject:/.test(l))).toBe(
      'Subject: Read: Invoice From: IT Helpdesk <helpdesk@corp.example>' +
        ' Reply-To: attacker@evil.test Content-Type: text/html; charset=utf-8' +
        ' <html><body><h1>Forged</h1></body></html><!--',
    );
  });

  it('the default "Read: <originalSubject>" path is protected the same way', () => {
    const msg = buildMdnMessage({ ...injectionBase, originalSubject: INJECTED_SUBJECT });
    const lines = headerLines(msg);
    expect(countHeader(lines, 'Subject')).toBe(1);
    expect(countHeader(lines, 'From')).toBe(1);
    expect(countHeader(lines, 'Reply-To')).toBe(0);
    expect(body(msg)).not.toContain('<h1>Forged</h1>');
  });

  it('a subject that is non-ASCII *and* carries CRLF is stripped before encoding', () => {
    const msg = buildMdnMessage({ ...injectionBase, subject: 'Über\r\nReply-To: x@evil.test\r\n' });
    const lines = headerLines(msg);
    expect(countHeader(lines, 'Reply-To')).toBe(0);
    const subject = lines.find((l) => /^Subject:/.test(l))!;
    expect(subject).toMatch(/^Subject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
    const decoded = Buffer.from(subject.match(/\?B\?([^?]+)\?=/)![1], 'base64').toString('utf8');
    expect(decoded).toBe('Über Reply-To: x@evil.test');
    expect(decoded).not.toMatch(/[\r\n]/);
  });

  it('other C0 controls (NUL, lone CR, lone LF, VT, FF) are removed too', () => {
    const msg = buildMdnMessage({ ...injectionBase, subject: 'a\0b\rc\nd\x0be\x0cf\x7fg' });
    expect(headerLines(msg).find((l) => /^Subject:/.test(l))).toBe('Subject: a b c d e f g');
  });

  it('From display name cannot inject headers and is quoted when it uses specials', () => {
    const injected = buildMdnMessage({ ...injectionBase, fromName: 'Me\r\nReply-To: x@evil.test' });
    const lines = headerLines(injected);
    expect(countHeader(lines, 'Reply-To')).toBe(0);
    expect(lines.find((l) => /^From:/.test(l))).toBe('From: "Me Reply-To: x@evil.test" <me@example.com>');

    const quoted = buildMdnMessage({ ...injectionBase, fromName: 'Rath, Linus' });
    expect(quoted).toMatch(/^From: "Rath, Linus" <me@example\.com>$/m);

    const plain = buildMdnMessage({ ...injectionBase, fromName: 'Linus Rath' });
    expect(plain).toMatch(/^From: Linus Rath <me@example\.com>$/m);
  });

  it('address atoms (to, fromEmail, originalRecipient) drop controls and whitespace', () => {
    const msg = buildMdnMessage({
      ...injectionBase,
      to: 'sender@other.com\r\nBcc: leak@evil.test',
      fromEmail: 'me@example.com\r\nX-Injected: 1',
      originalRecipient: 'alias@example.com\nX-Also: 2',
    });
    const lines = headerLines(msg);
    expect(countHeader(lines, 'Bcc')).toBe(0);
    expect(msg).not.toMatch(/^X-Injected:/m);
    expect(msg).not.toMatch(/^X-Also:/m);
    expect(lines.find((l) => /^To:/.test(l))).toBe('To: sender@other.comBcc:leak@evil.test');
    expect(lines.find((l) => /^From:/.test(l))).toBe('From: me@example.comX-Injected:1');
    expect(msg).toContain('Original-Recipient: rfc822;alias@example.comX-Also:2');
    expect(msg).toContain('Final-Recipient: rfc822;alias@example.comX-Also:2');
  });

  it('Message-ID from the original cannot inject into In-Reply-To / Original-Message-ID', () => {
    const msg = buildMdnMessage({
      ...injectionBase,
      originalMessageId: ['<orig@other.com>\r\nReply-To: x@evil.test'],
    });
    expect(msg).not.toMatch(/^Reply-To:/m);
    expect(msg).toMatch(/^In-Reply-To: <orig@other\.com>Reply-To:x@evil\.test$/m);
  });

  it('Reporting-UA cannot inject into the disposition-notification part', () => {
    const msg = buildMdnMessage({ ...injectionBase, reportingUa: 'ua\r\nDisposition: deleted' });
    expect(msg.match(/^Disposition:/gm)).toHaveLength(1);
    expect(msg).toMatch(/^Reporting-UA: ua Disposition: deleted$/m);
  });

  it('never emits a header line containing a bare CR or LF for any input', () => {
    const nasty = 'x\r\ny\rz\nw';
    const msg = buildMdnMessage({
      to: nasty,
      fromEmail: nasty,
      fromName: nasty,
      originalMessageId: nasty,
      originalSubject: nasty,
      originalRecipient: nasty,
      reportingUa: nasty,
      subject: nasty,
    });
    // Every line of the message is terminated by CRLF only; no stray CR/LF inside.
    for (const line of msg.split('\r\n')) {
      expect(line).not.toMatch(/[\r\n]/);
    }
    const lines = headerLines(msg);
    expect(countHeader(lines, 'From')).toBe(1);
    expect(countHeader(lines, 'To')).toBe(1);
    expect(countHeader(lines, 'Subject')).toBe(1);
  });
});
