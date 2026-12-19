import { describe, expect, it, vi } from 'vitest';
import type { Attachment as PostalMimeAttachment } from 'postal-mime';
import { parseAuthenticationResults } from '@/lib/email-headers';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Email } from '@/lib/jmap/types';
import {
  compareWithInstalledLicense,
  findBulwarkLicenseAttachment,
  isBulwarkLicenseSender,
  parseLicensePreview,
  readLicenseAttachmentText,
  type LicenseAttachmentCandidate,
} from '@/lib/license-mail';
import { MAX_LICENSE_TEXT_LENGTH } from '@/lib/license/types';
import { PHISHING_KEYWORD } from '@/lib/phishing-report';

function toBase64Url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function makeLicenseText(
  payload: Record<string, unknown>,
  { prefix = 'BWL1', kid = '2026-1', sig = 'sig123', comments = [] as string[] } = {},
): string {
  const line = `${prefix}.${kid}.${toBase64Url(JSON.stringify(payload))}.${sig}`;
  return [...comments, line, ''].join('\n');
}

const VALID_PAYLOAD = {
  v: 1,
  id: 'lic_RglcHAf78zLSs1iA',
  customer: 'Junge Presse Niedersachsen e.V.',
  plan: 'standard',
  seats: 200,
  hosts: ['mail.deinejpn.de'],
  entitlements: ['advisories', 'lts', 'support'],
  issuedAt: '2026-12-19T16:41:00.000Z',
  validFrom: '2026-12-19T00:00:00.000Z',
  validUntil: '2028-01-02T00:00:00.000Z',
};

function makeEmail(over: Partial<Email> = {}): Email {
  return {
    id: 'm1',
    blobId: 'b1',
    threadId: 't1',
    mailboxIds: { inbox: true },
    keywords: { $seen: true },
    from: [{ name: 'Bulwark', email: 'noreply@bulwarkmail.org' }],
    to: [{ email: 'technik@deinejpn.de' }],
    subject: 'Ihre Bulwark-Lizenz',
    receivedAt: '2026-12-19T16:41:00Z',
    preview: 'Vielen Dank',
    hasAttachment: true,
    size: 1024,
    ...over,
  } as unknown as Email;
}

const PASS_AR = parseAuthenticationResults([
  'mx.deinejpn.de; spf=pass smtp.mailfrom=bulwarkmail.org; dkim=pass header.d=bulwarkmail.org; dmarc=pass header.from=bulwarkmail.org',
]);
const FAIL_AR = parseAuthenticationResults([
  'mx.deinejpn.de; spf=fail smtp.mailfrom=evil.example; dkim=fail header.d=evil.example; dmarc=fail header.from=bulwarkmail.org',
]);
const UNVERIFIED_AR = parseAuthenticationResults([
  'mx.deinejpn.de; spf=none smtp.mailfrom=bulwarkmail.org; dkim=none; dmarc=none header.from=bulwarkmail.org',
]);

describe('isBulwarkLicenseSender', () => {
  it('accepts exact domain, subdomains, uppercase, and trailing dot', () => {
    expect(isBulwarkLicenseSender(makeEmail())).toBe(true);
    expect(isBulwarkLicenseSender(makeEmail({ from: [{ email: 'noreply@license.bulwarkmail.org' }] }))).toBe(true);
    expect(isBulwarkLicenseSender(makeEmail({ from: [{ email: 'NoReply@BULWARKMAIL.ORG.' }] }))).toBe(true);
  });

  it('accepts verified authentication results and omitted authentication results', () => {
    expect(isBulwarkLicenseSender(makeEmail({ authenticationResults: PASS_AR }))).toBe(true);
    expect(isBulwarkLicenseSender(makeEmail({ authenticationResults: undefined }))).toBe(true);
  });

  it('rejects failed or unverified authentication results', () => {
    expect(isBulwarkLicenseSender(makeEmail({ authenticationResults: FAIL_AR }))).toBe(false);
    expect(isBulwarkLicenseSender(makeEmail({ authenticationResults: UNVERIFIED_AR }))).toBe(false);
  });

  it('rejects non-bulwarkmail domains and lookalikes', () => {
    expect(isBulwarkLicenseSender(makeEmail({ from: [{ email: 'noreply@evil-bulwarkmail.org' }] }))).toBe(false);
    expect(isBulwarkLicenseSender(makeEmail({ from: [{ email: 'noreply@bulwarkmail.org.evil.com' }] }))).toBe(false);
    expect(isBulwarkLicenseSender(makeEmail({ from: [{ email: 'noreply@example.org' }] }))).toBe(false);
  });

  it('rejects missing/multiple senders, drafts, scheduled messages, and phishing messages', () => {
    expect(isBulwarkLicenseSender(null)).toBe(false);
    expect(isBulwarkLicenseSender(makeEmail({ from: [] }))).toBe(false);
    expect(isBulwarkLicenseSender(makeEmail({
      from: [{ email: 'noreply@bulwarkmail.org' }, { email: 'other@bulwarkmail.org' }],
    }))).toBe(false);
    expect(isBulwarkLicenseSender(makeEmail({ keywords: { $draft: true } }))).toBe(false);
    expect(isBulwarkLicenseSender(makeEmail({ isScheduled: true }))).toBe(false);
    expect(isBulwarkLicenseSender(makeEmail({ keywords: { [PHISHING_KEYWORD]: true } }))).toBe(false);
  });
});

describe('findBulwarkLicenseAttachment', () => {
  it('finds the first readable .lic attachment within size bounds', () => {
    const other: LicenseAttachmentCandidate = { name: 'invoice.pdf', size: 1000, blobId: 'b-pdf' };
    const lic: LicenseAttachmentCandidate = { name: ' bulwark-lic_RglcHAf78z.LIC ', size: 720, blobId: 'b-lic' };
    const second: LicenseAttachmentCandidate = { name: 'backup.lic', size: 720, blobId: 'b-lic-2' };
    expect(findBulwarkLicenseAttachment(makeEmail(), [other, lic, second])).toBe(lic);
  });

  it('rejects non-.lic files, bare .lic, empty, oversized, and unreadable attachments', () => {
    expect(findBulwarkLicenseAttachment(makeEmail(), [
      { name: 'bulwark.lic.txt', size: 100, blobId: 'b1' },
      { name: '.lic', size: 100, blobId: 'b2' },
      { name: 'empty.lic', size: 0, blobId: 'b3' },
      { name: 'huge.lic', size: MAX_LICENSE_TEXT_LENGTH + 1, blobId: 'b4' },
      { name: 'missing.lic', size: 100 },
    ])).toBeNull();
  });

  it('accepts exact max size and decoded/tnef attachment sources', () => {
    const atMax: LicenseAttachmentCandidate = { name: 'ok.lic', size: MAX_LICENSE_TEXT_LENGTH, blobId: 'b-max' };
    expect(findBulwarkLicenseAttachment(makeEmail(), [atMax])).toBe(atMax);

    const decoded: LicenseAttachmentCandidate = {
      name: 'smime.lic',
      size: 500,
      decryptedAttachment: { filename: 'smime.lic', mimeType: 'text/plain', content: 'abc' } as PostalMimeAttachment,
    };
    expect(findBulwarkLicenseAttachment(makeEmail(), [decoded])).toBe(decoded);

    const tnef: LicenseAttachmentCandidate = { name: 'tnef.lic', size: 500, tnefData: new Uint8Array([65]) };
    expect(findBulwarkLicenseAttachment(makeEmail(), [tnef])).toBe(tnef);

    const wrappedDecoded: LicenseAttachmentCandidate = {
      name: 'conv.lic',
      size: 500,
      decoded: { tnefData: new Uint8Array([65]) },
    };
    expect(findBulwarkLicenseAttachment(makeEmail(), [wrappedDecoded])).toBe(wrappedDecoded);
  });

  it('returns null when the sender is not valid', () => {
    expect(findBulwarkLicenseAttachment(
      makeEmail({ authenticationResults: FAIL_AR }),
      [{ name: 'bulwark.lic', size: 720, blobId: 'b-lic' }],
    )).toBeNull();
  });
});

describe('parseLicensePreview', () => {
  it('parses BWL1 and BWL2 licences with comments and UTF-8 characters', () => {
    const bwl1 = makeLicenseText(VALID_PAYLOAD, {
      comments: ['# Bulwark licence', '# Customer copy'],
    });
    expect(parseLicensePreview(bwl1)).toEqual({
      format: 'BWL1',
      id: VALID_PAYLOAD.id,
      customer: VALID_PAYLOAD.customer,
      plan: VALID_PAYLOAD.plan,
      seats: VALID_PAYLOAD.seats,
      hosts: VALID_PAYLOAD.hosts,
      issuedAt: VALID_PAYLOAD.issuedAt,
      validUntil: VALID_PAYLOAD.validUntil,
    });

    const bwl2 = makeLicenseText(
      { ...VALID_PAYLOAD, customer: 'Gr\u00fc\u00dfe GmbH \u202e(Test)\u202c', seats: null },
      { prefix: 'BWL2', kid: '2027-1' },
    );
    expect(parseLicensePreview(bwl2)).toEqual({
      format: 'BWL2',
      id: VALID_PAYLOAD.id,
      customer: 'Gr\u00fc\u00dfe GmbH (Test)',
      plan: 'standard',
      seats: null,
      hosts: ['mail.deinejpn.de'],
      issuedAt: VALID_PAYLOAD.issuedAt,
      validUntil: VALID_PAYLOAD.validUntil,
    });
  });

  it('returns format-only preview for future BWL formats', () => {
    expect(parseLicensePreview('BWL3.2030-1.payload.sig')).toEqual({
      format: 'BWL3',
      id: null,
      customer: null,
      plan: null,
      seats: null,
      hosts: [],
      issuedAt: null,
      validUntil: null,
    });
  });

  it('returns null for malformed, invalid, or oversized texts', () => {
    expect(parseLicensePreview('')).toBeNull();
    expect(parseLicensePreview('not-a-licence')).toBeNull();
    expect(parseLicensePreview('BWL1.kid.onlythree')).toBeNull();
    expect(parseLicensePreview('BWL1.kid.!!!.sig')).toBeNull();
    expect(parseLicensePreview(`BWL1.kid.${toBase64Url('not json')}.sig`)).toBeNull();
    expect(parseLicensePreview(makeLicenseText({ ...VALID_PAYLOAD, v: 2 }))).toBeNull();
    expect(parseLicensePreview(makeLicenseText({ ...VALID_PAYLOAD, id: 'bad_id' }))).toBeNull();
    expect(parseLicensePreview(makeLicenseText({ ...VALID_PAYLOAD, customer: '   ' }))).toBeNull();
    expect(parseLicensePreview(makeLicenseText({ ...VALID_PAYLOAD, plan: 'UPPER' }))).toBeNull();
    expect(parseLicensePreview(makeLicenseText({ ...VALID_PAYLOAD, seats: 0 }))).toBeNull();
    expect(parseLicensePreview(makeLicenseText({ ...VALID_PAYLOAD, hosts: [123] }))).toBeNull();
    expect(parseLicensePreview(makeLicenseText({ ...VALID_PAYLOAD, issuedAt: 'not-a-date' }))).toBeNull();
    expect(parseLicensePreview('x'.repeat(MAX_LICENSE_TEXT_LENGTH + 1))).toBeNull();
  });
});

describe('compareWithInstalledLicense', () => {
  const preview = parseLicensePreview(makeLicenseText(VALID_PAYLOAD))!;

  it('classifies none, same, older, and different correctly', () => {
    expect(compareWithInstalledLicense(null, preview)).toBe('none');
    expect(compareWithInstalledLicense({ id: VALID_PAYLOAD.id, issuedAt: VALID_PAYLOAD.issuedAt }, preview)).toBe('same');
    expect(compareWithInstalledLicense({ id: VALID_PAYLOAD.id, issuedAt: 'invalid' }, preview)).toBe('same');
    expect(compareWithInstalledLicense({ id: VALID_PAYLOAD.id, issuedAt: '2027-01-01T00:00:00.000Z' }, preview)).toBe('older');
    expect(compareWithInstalledLicense({ id: VALID_PAYLOAD.id, issuedAt: '2026-01-01T00:00:00.000Z' }, preview)).toBe('different');
    expect(compareWithInstalledLicense({ id: 'lic_OtherId12345', issuedAt: VALID_PAYLOAD.issuedAt }, preview)).toBe('different');
    expect(compareWithInstalledLicense({ id: VALID_PAYLOAD.id, issuedAt: VALID_PAYLOAD.issuedAt }, null)).toBe('different');
  });
});

describe('readLicenseAttachmentText', () => {
  it('fetches JMAP blob with the supplied accountId and abort signal', async () => {
    const content = makeLicenseText(VALID_PAYLOAD);
    const fetchBlob = vi.fn().mockResolvedValue(new Blob([content], { type: 'text/plain' }));
    const client = { fetchBlob } as unknown as IJMAPClient;
    const controller = new AbortController();

    const text = await readLicenseAttachmentText(
      { name: 'bulwark.lic', type: 'application/octet-stream', size: content.length, blobId: 'blob-1' },
      client,
      'shared-account-id',
      controller.signal,
    );

    expect(text).toBe(content);
    expect(fetchBlob).toHaveBeenCalledWith(
      'blob-1',
      'bulwark.lic',
      'application/octet-stream',
      'shared-account-id',
      { signal: controller.signal },
    );
  });

  it('reads decryptedAttachment and tnefData sources', async () => {
    const content = makeLicenseText(VALID_PAYLOAD);
    const fromUtf8 = await readLicenseAttachmentText(
      {
        name: 'smime.lic',
        size: content.length,
        decryptedAttachment: { filename: 'smime.lic', mimeType: 'text/plain', content, encoding: 'utf8' } as PostalMimeAttachment,
      },
      null,
      undefined,
    );
    expect(fromUtf8).toBe(content);

    const fromBase64 = await readLicenseAttachmentText(
      {
        name: 'b64.lic',
        size: content.length,
        decoded: {
          decryptedAttachment: {
            filename: 'b64.lic',
            mimeType: 'text/plain',
            content: Buffer.from(content, 'utf8').toString('base64'),
            encoding: 'base64',
          } as PostalMimeAttachment,
        },
      },
      null,
      undefined,
    );
    expect(fromBase64).toBe(content);

    const bytes = new TextEncoder().encode(content);
    const fromTnef = await readLicenseAttachmentText(
      { name: 'tnef.lic', size: bytes.byteLength, tnefData: bytes },
      null,
      undefined,
    );
    expect(fromTnef).toBe(content);
  });

  it('rejects empty, oversized, or missing sources', async () => {
    const huge = 'x'.repeat(MAX_LICENSE_TEXT_LENGTH + 1);
    const fetchBlob = vi.fn().mockResolvedValue(new Blob([huge]));
    const client = { fetchBlob } as unknown as IJMAPClient;

    await expect(readLicenseAttachmentText(
      { name: 'huge.lic', size: 100, blobId: 'b-huge' },
      client,
      undefined,
    )).rejects.toThrow();

    await expect(readLicenseAttachmentText(
      { name: 'empty.lic', size: 0, tnefData: new Uint8Array([]) },
      null,
      undefined,
    )).rejects.toThrow();

    await expect(readLicenseAttachmentText(
      { name: 'missing.lic', size: 100 },
      null,
      undefined,
    )).rejects.toThrow();
  });
});
