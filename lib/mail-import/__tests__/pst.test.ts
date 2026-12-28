// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import PostalMime from 'postal-mime';
import { PSTFile } from 'pst-extractor';
import { walkPst, type PstItem } from '@/lib/mail-import/pst/items';
import { buildMime, encodeHeaderText, keptHeaders, type PstMailData } from '@/lib/mail-import/pst/mime';
import { itemKind, pstFolders, readPstMessage } from '@/lib/mail-import/pst/extract';
import { registerPstFile, openSync, readSync } from '@/lib/mail-import/pst/shims/fs';
import { unzipSync } from '@/lib/mail-import/pst/shims/zlib';
import { deflateSync } from 'node:zlib';

// Aspose's Outlook.pst (MIT, see fixtures/Outlook.pst.LICENSE).
const FIXTURE = path.join(__dirname, 'fixtures', 'Outlook.pst');

function readAll(): PstItem[] {
  const pst = new PSTFile(fs.readFileSync(FIXTURE));
  const { items, total } = walkPst(pst, { skipBefore: 0, maxMessageBytes: 50_000_000, boundarySeed: 'test' });
  const out = [...items];
  expect(total).toBe(out.length);
  return out;
}

const parse = (mime: Uint8Array) => PostalMime.parse(Buffer.from(mime));

describe('PST import (Outlook.pst fixture)', () => {
  const items = readAll();
  const messages = items.filter((i): i is Extract<PstItem, { kind: 'message' }> => i.kind === 'message');

  it('reads the mail of the IPM subtree, not the search folders, and counts contacts and calendar items', () => {
    expect(messages).toHaveLength(14);
    const skipped = items.filter((i) => i.kind === 'skipped').map((i) => (i as { reason: string }).reason).sort();
    expect(skipped).toEqual(['calendar', 'contact']);
    const folders = [...new Set(messages.map((m) => m.folder.join('/')))].sort();
    expect(folders).toEqual(['Inbox', 'Sent Items']);
  });

  it('keeps the read state and counts embedded messages it cannot read', () => {
    expect(messages.filter((m) => m.keywords.$seen)).toHaveLength(12);
    const unread = messages.filter((m) => !m.keywords.$seen).map((m) => m.label).sort();
    expect(unread).toEqual(['message 1', 'message 2']);
    expect(messages.reduce((n, m) => n + m.embeddedSkipped, 0)).toBe(4);
    expect(messages.reduce((n, m) => n + m.attachmentsSkipped, 0)).toBe(0);
  });

  it('builds a received message from its original headers with a fresh MIME body', async () => {
    const m = messages.find((x) => x.label === 'Multiple attachments' && x.folder[0] === 'Inbox')!;
    const text = new TextDecoder().decode(m.mime);
    expect(text).toMatch(/^Return-Path: saqib\.razzaq@xp\.local\r\n/);
    expect(text).toContain('Received: from xp');
    // The original multipart boundary is gone; ours names the new structure.
    expect(text.match(/^Content-Type:/gim)?.[0]).toBeTruthy();
    expect(text).toContain('boundary="=_bulwark_test_');
    const parsed = await parse(m.mime);
    expect(parsed.subject).toBe('Multiple attachments');
    expect(parsed.from?.address).toBe('saqib.razzaq@xp.local');
    expect(parsed.attachments.map((a) => [a.filename, a.mimeType]).sort()).toEqual([
      ['Blue hills.jpg', 'image/jpeg'], ['Sunset.jpg', 'image/jpeg'], ['text file.txt', 'text/plain'],
    ]);
    const sunset = parsed.attachments.find((a) => a.filename === 'Sunset.jpg')!;
    expect((sunset.content as ArrayBuffer).byteLength).toBe(71189);
    expect(m.receivedAt).toBe('2011-06-21T23:51:07Z');
  });

  it('puts cid images in multipart/related with their Content-ID', async () => {
    const m = messages.find((x) => x.label === 'HTML body' && x.folder[0] === 'Inbox')!;
    const parsed = await parse(m.mime);
    expect(parsed.html).toContain('cid:image001.png@01CC3097.BF0BAC70');
    const inline = parsed.attachments.filter((a) => a.contentId);
    expect(inline).toHaveLength(12);
    expect(inline[0].contentId).toBe('<image001.png@01CC3097.BF0BAC70>');
    expect(new TextDecoder().decode(m.mime)).toContain('multipart/related');
  });

  it('builds a sent message without headers from its properties', async () => {
    const m = messages.find((x) => x.label === 'Multiple attachments' && x.folder[0] === 'Sent Items')!;
    const parsed = await parse(m.mime);
    expect(parsed.from?.address).toBe('saqib.razzaq@xp.local');
    expect(parsed.to?.[0]?.address).toBe('saqib.razzaq@xp.local');
    expect(parsed.date).toBe('2011-06-21T23:51:07.000Z');
    expect(parsed.text?.trim().length).toBeGreaterThan(0);
    expect(parsed.html).toBeTruthy();
    // No mimeTag in the PST: the type comes from the file name.
    expect(parsed.attachments.find((a) => a.filename === 'Sunset.jpg')?.mimeType).toBe('image/jpeg');
  });

  it('reports items before the resume point without building them', () => {
    const pst = new PSTFile(fs.readFileSync(FIXTURE));
    const again = [...walkPst(pst, { skipBefore: 5, maxMessageBytes: 50_000_000 }).items];
    expect(again.slice(0, 5).every((i) => i.kind === 'skipped' && i.reason === 'resumed')).toBe(true);
    expect(again.slice(5).map((i) => i.index)).toEqual(items.slice(5).map((i) => i.index));
  });

  it('skips messages larger than the server takes', () => {
    const pst = new PSTFile(fs.readFileSync(FIXTURE));
    const small = [...walkPst(pst, { skipBefore: 0, maxMessageBytes: 20_000 }).items];
    expect(small.some((i) => i.kind === 'skipped' && i.reason === 'too_large')).toBe(true);
  });
});

describe('buildMime', () => {
  const base: PstMailData = { subject: 'Prüfung', to: [{ name: 'Jörg', email: 'j@example.org' }], cc: [], bcc: [{ email: 'b@example.org' }], attachments: [] };

  it('writes the day without a leading zero, so mail imported by an earlier version is known again', () => {
    const mime = new TextDecoder().decode(buildMime({ ...base, text: 'x', date: new Date('2026-05-01T08:09:10Z') }));
    expect(mime).toContain('Date: Fri, 1 May 2026 08:09:10 +0000');
  });

  it('encodes non-ASCII subjects, names and file names', async () => {
    const mime = buildMime({ ...base, text: 'Grüße', date: new Date('2020-01-02T03:04:05Z'), attachments: [{ filename: 'Bericht ä.pdf', mimeType: 'application/pdf', data: new Uint8Array([1, 2, 3]) }] });
    const text = new TextDecoder().decode(mime);
    // 7-bit: every character is ASCII.
    expect([...text].every((c) => c.charCodeAt(0) < 128)).toBe(true);
    const parsed = await parse(mime);
    expect(parsed.subject).toBe('Prüfung');
    expect(parsed.to?.[0]).toMatchObject({ name: 'Jörg', address: 'j@example.org' });
    expect(parsed.bcc?.[0]?.address).toBe('b@example.org');
    expect(parsed.text?.trim()).toBe('Grüße');
    expect(parsed.attachments[0].filename).toBe('Bericht ä.pdf');
    expect(parsed.date).toBe('2020-01-02T03:04:05.000Z');
  });

  it('keeps a file name that looks like a parameter', async () => {
    const parsed = await parse(buildMime({ ...base, text: 'x', attachments: [{ filename: 'Report; name list.pdf', mimeType: 'application/pdf', data: new Uint8Array([1]) }] }));
    expect(parsed.attachments[0].filename).toBe('Report; name list.pdf');
  });

  it('keeps a picture inline whose content id is stored in angle brackets', async () => {
    const parsed = await parse(buildMime({ ...base, html: '<img src="cid:logo@x">', attachments: [{ filename: 'logo.png', mimeType: 'image/png', contentId: '<logo@x>', data: new Uint8Array([1]) }] }));
    expect(parsed.attachments[0]).toMatchObject({ contentId: '<logo@x>', disposition: 'inline' });
  });

  it('attaches an RTF-only body as message.rtf', async () => {
    const parsed = await parse(buildMime({ ...base, text: '\r\n\r\n', rtf: '{\\rtf1 hi}' }));
    expect(parsed.attachments.map((a) => a.filename)).toEqual(['message.rtf']);
  });

  it('drops the MIME fields of kept headers and keeps the rest', () => {
    const { text, names } = keptHeaders('From: a@example.org\r\nContent-Type: multipart/mixed;\r\n\tboundary="old"\r\nSubject: hi\r\n there\r\nMIME-Version: 1.0\r\n');
    expect(text).toBe('From: a@example.org\r\nSubject: hi\r\n there');
    expect([...names]).toEqual(['from', 'subject']);
  });

  it('splits long encoded words between characters', () => {
    const encoded = encodeHeaderText('ü'.repeat(40));
    for (const word of encoded.split('\r\n ')) expect(word.length).toBeLessThanOrEqual(75);
  });
});

describe('pstFolders without an IPM subtree entry (OST files)', () => {
  let node = 0;
  const folder = (displayName: string, children: unknown[] = [], containerClass = '') => ({
    displayName, containerClass, descriptorNodeId: ++node, hasSubfolders: children.length > 0, getSubFolders: () => children,
  });
  it('reads IPM_SUBTREE as the top and leaves search and system folders out', () => {
    const pst = {
      getMessageStore: () => ({ getBinaryItem: () => null }),
      getRootFolder: () => folder('', [
        folder('Root - Mailbox', [
          folder('IPM_SUBTREE', [folder('Inbox', [folder('Projects')]), folder('Calendar', [], 'IPF.Appointment')]),
          folder('Finder', [folder('Saved search')]),
          folder('Freebusy Data'),
        ]),
        folder('Search Root', [folder('All Messages')]),
      ]),
    };
    const out = [...pstFolders(pst)].map((f) => `${f.path.join('/')}${f.mail ? '' : ' (not mail)'}`);
    expect(out).toEqual(['', '', '', 'Inbox', 'Inbox/Projects', 'Calendar (not mail)']);
  });
});

describe('PST special folders', () => {
  it('knows Sent Items and Deleted Items from the store\'s entry IDs, whatever their names', () => {
    const roles = Object.fromEntries([...pstFolders(new PSTFile(fs.readFileSync(FIXTURE)))].map((r) => [r.path.join('/'), r.topRole]));
    expect(roles['Sent Items']).toBe('sent');
    expect(roles['Deleted Items']).toBe('trash');
    expect(roles['Inbox']).toBeUndefined();
  });

  it('gives every message the role of its top folder', () => {
    const items = [...walkPst(new PSTFile(fs.readFileSync(FIXTURE)), { skipBefore: 0, maxMessageBytes: 50_000_000 }).items];
    const sent = items.filter((i) => i.kind === 'message' && i.folder[0] === 'Sent Items');
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((i) => i.kind === 'message' && i.folderRole === 'sent')).toBe(true);
  });
});

describe('PST safety', () => {
  const stream = (length: number) => ({ length, readCompletely: vi.fn() });
  const message = (attachments: unknown[]) => ({
    subject: 'big', numberOfAttachments: attachments.length, getAttachment: (i: number) => attachments[i], numberOfRecipients: 0,
  });

  it('skips a message whose attachments are too big before reading any of them', () => {
    const big = stream(900_000_000);
    const read = readPstMessage(message([{ attachMethod: 1, fileInputStream: big, filename: 'a.iso' }]), 50_000_000);
    expect(read.tooLarge).toBe(true);
    expect(big.readCompletely).not.toHaveBeenCalled();
  });

  it('keeps the names of a sender and recipients stored without an SMTP address', async () => {
    const people = [
      { displayName: 'Jörg Müller', emailAddress: '/O=EXCH/CN=RECIPIENTS/CN=JMUELLER', recipientType: 1 },
      { displayName: '山田', emailAddress: '', recipientType: 1 },
      { displayName: 'Ann', smtpAddress: 'ann@example.org', recipientType: 2 },
      { displayName: '', emailAddress: '', recipientType: 1 },
    ];
    const read = readPstMessage({ ...message([]), senderName: 'Eva Sender', senderAddrtype: 'EX', numberOfRecipients: people.length, getRecipient: (i: number) => people[i] });
    const parsed = await parse(buildMime(read.mail));
    expect(parsed.from).toMatchObject({ name: 'Eva Sender', address: 'eva-sender@unknown.invalid' });
    expect(parsed.to).toMatchObject([{ name: 'Jörg Müller', address: 'jorg-muller@unknown.invalid' }, { name: '山田', address: '5c717530@unknown.invalid' }]);
    expect(parsed.cc).toMatchObject([{ name: 'Ann', address: 'ann@example.org' }]);
  });

  it('counts attachments it cannot read and keeps the others', () => {
    const broken = { length: 3, readCompletely: () => { throw new Error('broken block'); } };
    const read = readPstMessage({
      ...message([
        { attachMethod: 1, fileInputStream: broken, filename: 'a.txt' },
        { attachMethod: 1, get fileInputStream() { throw new Error('broken node'); }, filename: 'b.txt' },
        { attachMethod: 1, fileInputStream: stream(2), filename: 'c.txt' },
      ]),
    });
    expect(read.unreadableAttachments).toBe(2);
    expect(read.mail.attachments.map((a) => a.filename)).toEqual(['c.txt']);
  });

  it('counts a message it cannot take apart as unreadable, not as an item that is no mail', () => {
    let n = 0;
    const folder = {
      contentCount: 1, containerClass: 'IPF.Note', displayName: 'Inbox', hasSubfolders: false,
      getNextChild: () => (n++ === 0 ? { messageClass: 'IPM.Note', subject: 'broken', get numberOfAttachments() { throw new Error('broken block'); } } : null),
    };
    const pst = { getRootFolder: () => folder, getMessageStore: () => ({ getBinaryItem: () => null }) };
    expect([...walkPst(pst, { skipBefore: 0, maxMessageBytes: 1e9 }).items]).toEqual([{ kind: 'skipped', index: 0, reason: 'unreadable', label: 'broken' }]);
  });

  it('counts what is left of a folder after a broken item as unreadable', () => {
    let n = 0;
    const folder = {
      displayName: 'Inbox', containerClass: 'IPF.Note', descriptorNodeId: 9, hasSubfolders: false, contentCount: 5,
      getNextChild: () => { if (++n > 2) throw new Error('broken block'); return { messageClass: 'IPM.Contact', subject: `c${n}` }; },
    };
    const pst = {
      getMessageStore: () => ({ getBinaryItem: () => null }),
      getRootFolder: () => ({ displayName: '', descriptorNodeId: 1, hasSubfolders: true, getSubFolders: () => [folder] }),
    };
    const items = [...walkPst(pst, { skipBefore: 0, maxMessageBytes: 1e9 }).items];
    expect(items.map((i) => (i.kind === 'skipped' ? i.reason : 'message'))).toEqual(['contact', 'contact', 'unreadable', 'unreadable', 'unreadable']);
    expect(items.map((i) => i.index)).toEqual([0, 1, 2, 3, 4]);
  });

  it('keeps line breaks and spaces out of the ids it writes into headers', () => {
    const text = new TextDecoder().decode(buildMime({
      subject: 's', to: [], cc: [], bcc: [], text: 'x',
      messageId: '<a@b>\r\nBcc: victim@example.org', inReplyTo: 'c@d',
      html: '<img src="cid:img1">',
      attachments: [{ filename: 'i.png', mimeType: 'image/png', contentId: 'img1', data: new Uint8Array([1]) }],
    }));
    expect(text).not.toMatch(/^Bcc:/m);
    expect(text).not.toMatch(/^Message-ID:/m);
    expect(text).toMatch(/^In-Reply-To: <c@d>\r$/m);
    const evil = new TextDecoder().decode(buildMime({
      subject: 's', to: [], cc: [], bcc: [], text: 'x', html: '<img src="cid:x>\r\nX-Evil: 1">',
      attachments: [{ filename: 'i.png', mimeType: 'image/png', contentId: 'x>\r\nX-Evil: 1', data: new Uint8Array([1]) }],
    }));
    expect(evil).not.toMatch(/^X-Evil:/m);
  });
});

describe('itemKind', () => {
  it('sorts Outlook message classes', () => {
    expect(itemKind('IPM.Note')).toBe('mail');
    expect(itemKind('IPM.Note.SMIME.MultipartSigned')).toBe('mail');
    expect(itemKind('REPORT.IPM.Note.NDR')).toBe('mail');
    expect(itemKind('IPM.Contact')).toBe('contact');
    expect(itemKind('IPM.Schedule.Meeting.Request')).toBe('calendar');
    expect(itemKind('IPM.StickyNote')).toBe('other');
  });
});

describe('the worker\'s File-backed fs', () => {
  it('reads any range across its 64 KB pages', () => {
    const bytes = fs.readFileSync(FIXTURE);
    (globalThis as { FileReaderSync?: unknown }).FileReaderSync = class {
      readAsArrayBuffer(blob: { bytes: Uint8Array }) { return new Uint8Array(blob.bytes).buffer; }
    };
    const file = { size: bytes.length, slice: (a: number, b: number) => ({ bytes: bytes.subarray(a, b) }) };
    registerPstFile('t.pst', file as unknown as Blob);
    const fd = openSync('t.pst');
    for (const [pos, len] of [[0, 4], [65530, 20], [131072, 1], [200000, 150000], [bytes.length - 3, 10]]) {
      const out = new Uint8Array(len);
      const n = readSync(fd, out, 0, len, pos);
      expect(n).toBe(Math.min(len, bytes.length - pos));
      expect(Buffer.from(out.subarray(0, n)).equals(bytes.subarray(pos, pos + n))).toBe(true);
    }
  });
});

describe('damaged or oversized PST content', () => {
  it('stops unpacking a compressed block at the limit', () => {
    const block = deflateSync(Buffer.alloc(100_000));
    expect(unzipSync(block, 100_000)).toHaveLength(100_000);
    expect(() => unzipSync(block, 50_000)).toThrow(RangeError);
  });

  it('reports a message whose only body is an oversized RTF as too large', () => {
    const header = Buffer.alloc(16);
    header.writeUInt32LE(128 * 1024 * 1024, 4);
    const decode = vi.fn(() => 'rtf');
    const message = readPstMessage({
      pstTableItems: new Map([[0x1009, { data: header }]]),
      get bodyRTF() { return decode(); },
      getRecipient: () => null,
    }, 1_000_000);
    expect(message.tooLarge).toBe(true);
    expect(decode).not.toHaveBeenCalled();
  });

  it('reports an attachment too large to unpack as too large, after one attempt at most', () => {
    const open = vi.fn(() => unzipSync(deflateSync(Buffer.alloc(100_000)), 50_000));
    const read = (filesize: number) => readPstMessage({
      numberOfAttachments: 1,
      getAttachment: () => ({ filesize, get fileInputStream() { return open(); } }),
      getRecipient: () => null,
    }, 1_000_000);

    expect(read(1000).tooLarge).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    expect(read(2_000_000).tooLarge).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('reads each folder once when the file lists one below itself', () => {
    const folder = (id: number, children: () => unknown[]) => ({ descriptorNodeId: id, displayName: `f${id}`, containerClass: 'IPF.Note', hasSubfolders: true, getSubFolders: children });
    const a: unknown = folder(1, () => [b]);
    const b: unknown = folder(2, () => [a]);
    const root = folder(0, () => [a]);
    const paths = [...pstFolders({ getRootFolder: () => root, getMessageStore: () => ({}) })].map((f) => f.path.join('/'));
    expect(paths).toEqual(['', 'f1', 'f1/f2']);
  });
});
