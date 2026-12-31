import { describe, it, expect } from 'vitest';
import { eventFields } from '../global-search/providers/calendar';
import { contactToView, emailSummary, emailToReadView, eventToView, fileToView, taskToView } from '../plugin-projection';
import type { CalendarEvent, CalendarTask, ContactCard, Email, FileNode } from '../jmap/types';
import { resourceToView, type FileResource } from '@/stores/file-store';

describe('plugin projections', () => {
  it('writes contact dates without a year as --MM-DD', () => {
    const view = contactToView({
      id: 'c1', addressBookIds: { ab: true },
      name: { components: [{ kind: 'given', value: 'Ana' }, { kind: 'surname', value: 'Silva' }] },
      anniversaries: {
        a: { kind: 'birth', date: { '@type': 'PartialDate', month: 2, day: 29 } as never },
        b: { kind: 'wedding', date: { '@type': 'PartialDate', year: 2010, month: 6, day: 5 } as never },
      },
    } as unknown as ContactCard);

    expect(view.fullName).toBe('Ana Silva');
    expect(view.anniversaries).toEqual([
      { kind: 'birth', date: '--02-29' },
      { kind: 'wedding', date: '2010-06-05' },
    ]);
  });

  it('leaves the unknown parts of a contact date out', () => {
    const view = contactToView({
      id: 'c1', addressBookIds: { ab: true },
      anniversaries: Object.fromEntries([{ year: 2010 }, { year: 2010, month: 6 }, { month: 6 }, {}]
        .map((date, i) => [`d${i}`, { kind: 'wedding', date: { '@type': 'PartialDate', ...date } }])),
    } as unknown as ContactCard);
    expect(view.anniversaries.map((a) => a.date)).toEqual(['2010', '2010-06', '--06', '']);
  });

  it('leaves the body out of an email summary', () => {
    const summary = emailSummary({
      id: 'm1', threadId: 't', mailboxIds: { inbox: true, old: false }, keywords: { $seen: true },
      from: [{ email: 'a@x' }], to: [], subject: 'S', receivedAt: 'r', preview: 'p', hasAttachment: false, size: 9,
      bodyValues: { 1: { value: 'secret body' } },
    } as unknown as Email);

    expect(summary.mailboxIds).toEqual(['inbox']);
    expect(JSON.stringify(summary)).not.toContain('secret body');
  });

  it("names the account of a merged view's row, which shares its id with others", () => {
    const row = { id: 'm1', threadId: 't', mailboxIds: {}, keywords: {}, sourceClientAccountId: 'login1', sourceAccountId: 'grp' } as unknown as Email;
    expect(emailSummary(row).accountId).toBe('grp');
    expect(emailToReadView(row).accountId).toBe('grp');
    expect(emailSummary({ ...row, sourceAccountId: undefined })).not.toHaveProperty('accountId');
  });

  it('gives the address of a guest another program wrote, which has no email of its own', () => {
    const guest = { name: 'Ben', calendarAddress: 'mailto:ben@example.org', roles: { attendee: true }, participationStatus: 'accepted' };
    const event = { id: 'e', uid: 'u', calendarIds: { c: true }, participants: { b: guest } } as unknown as CalendarEvent;
    expect(eventToView(event).participants).toEqual([{ name: 'Ben', email: 'ben@example.org', role: 'attendee', status: 'accepted' }]);
    expect(eventFields(event)).toContain('ben@example.org');
  });

  it("gives an event's meeting link as the app shows it, for event buttons that depend on it", () => {
    const base = { id: 'e', uid: 'u', calendarIds: { c: true } };
    expect(eventToView({ ...base, virtualLocations: { v: { uri: 'https://meet.example.com/standup' } } } as unknown as CalendarEvent).virtualLocation).toBe('https://meet.example.com/standup');
    expect(eventToView({ ...base, locations: { l: { name: 'Online: https://meet.jit.si/standup' } } } as unknown as CalendarEvent).virtualLocation).toBe('https://meet.jit.si/standup');
    expect(eventToView(base as unknown as CalendarEvent).virtualLocation).toBe('');
  });

  it('marks recurring events and completed tasks', () => {
    expect(eventToView({ id: 'e', uid: 'u', calendarIds: { c: true }, recurrenceRules: [{ frequency: 'yearly' }] } as unknown as CalendarEvent).isRecurring).toBe(true);
    expect(taskToView({ id: 't', uid: 'u', calendarIds: {}, progress: 'completed' } as unknown as CalendarTask).isComplete).toBe(true);
  });

  it("gives an event's privacy, public when the event has none", () => {
    const event = { id: 'e', uid: 'u', calendarIds: { c: true } } as unknown as CalendarEvent;
    expect(eventToView({ ...event, privacy: 'secret' }).privacy).toBe('secret');
    expect(eventToView(event).privacy).toBe('public');
  });

  it("leaves a task's links to stored files out, since a link view always has an href", () => {
    const view = taskToView({
      id: 't', uid: 'u', calendarIds: {}, progress: 'needs-action',
      links: {
        web: { '@type': 'Link', href: 'https://example.org/spec', rel: null, title: null, contentType: null },
        file: { '@type': 'Link', blobId: 'b1', rel: 'enclosure', title: 'notes.txt', contentType: 'text/plain' },
      },
    } as unknown as CalendarTask);
    expect(Object.keys(view.links)).toEqual(['web']);
  });
});

describe('emailToReadView attachments', () => {
  it('lists attachments with the blob id email.getAttachment takes, and marks inline images', () => {
    const view = emailToReadView({
      id: 'e1', threadId: 't1', mailboxIds: {}, keywords: {}, receivedAt: '2026-10-14T00:00:00Z', hasAttachment: true,
      attachments: [
        { partId: '2', blobId: 'b-pdf', name: 'invoice.pdf', type: 'application/pdf', size: 1234, disposition: 'attachment' },
        { partId: '3', blobId: 'b-img', name: 'logo.png', type: 'image/png', size: 99, cid: 'logo@x' },
        { partId: '4', name: 'broken' },
        { partId: '5', blobId: 'b-photo', name: 'photo.jpg', type: 'image/jpeg', size: 50, disposition: 'attachment', cid: 'f_m1abc' },
      ],
    } as never);

    expect(view.attachments).toEqual([
      { blobId: 'b-pdf', name: 'invoice.pdf', type: 'application/pdf', size: 1234, inline: false },
      { blobId: 'b-img', name: 'logo.png', type: 'image/png', size: 99, inline: true, cid: 'logo@x' },
      { blobId: 'b-photo', name: 'photo.jpg', type: 'image/jpeg', size: 50, inline: false, cid: 'f_m1abc' },
    ]);
  });
});

describe('emailToReadView text', () => {
  // RFC 8621 lists the text/html part under textBody when there is no
  // text/plain alternative.
  const htmlOnly = (html: string) => ({
    id: 'e1', threadId: 't1', mailboxIds: {}, keywords: {}, receivedAt: '2026-10-14T00:00:00Z',
    textBody: [{ partId: '1', type: 'text/html' }],
    htmlBody: [{ partId: '1', type: 'text/html' }],
    bodyValues: { 1: { value: html } },
  }) as unknown as Email;

  it('gives plugins the words of an HTML-only mail, not its source', () => {
    const view = emailToReadView(htmlOnly(
      '<table style="width:100%"><tr><td><style>.x{color:red}</style><p>Hello Ana,</p><p>Tom &amp; Jerry say &amp;lt;hi&amp;gt;</p></td></tr></table>',
    ));

    expect(view.text).toBe('Hello Ana,\n\nTom & Jerry say &lt;hi&gt;');
  });

  it('keeps a text/plain body as it is', () => {
    const view = emailToReadView({
      ...htmlOnly('<p>ignored</p>'),
      textBody: [{ partId: '2', type: 'text/plain' }],
      htmlBody: [{ partId: '1', type: 'text/html' }],
      bodyValues: { 1: { value: '<p>ignored</p>' }, 2: { value: 'a <b> is literal\nline two' } },
    } as unknown as Email);

    expect(view.text).toBe('a <b> is literal\nline two');
  });
});

describe('fileToView', () => {
  // Folder or file by fileNodeKind: Stalwart 1.0's symlinks have no blob
  // but are no folders, and an old blob-backed file marked "d" (#379) is a file.
  it('tells folders from files by the node kind', () => {
    const base = { parentId: null, size: 3, created: '', modified: '2026-01-01T00:00:00Z' };
    const view = (n: Partial<FileNode>) => fileToView({ ...base, id: 'n', name: 'x', type: 'text/plain', blobId: 'b', ...n } as FileNode, '/');
    expect(view({ nodeType: 'symlink', blobId: null, type: '' }).type).toBe('file');
    expect(view({ type: 'd', blobId: 'b-marker' }).type).toBe('file');
    expect(view({ nodeType: 'directory', blobId: null, type: '' })).toMatchObject({ type: 'directory', mimeType: '' });
    // 0.16 before 0.16.6: no nodeType, no blob, a folder.
    expect(view({ blobId: null, type: 'd' }).type).toBe('directory');
    expect(view({}).type).toBe('file');
  });
});

// The Files view's items reach plugins through the same projection: a 1.0
// symlink there has no blob, and was handed to plugins as a folder.
describe('resourceToView', () => {
  it('hands a symlink over as a file, a folder as a folder', () => {
    const base = { id: 'x', parentId: null, name: 'x', contentLength: 0, contentType: '', lastModified: '', blobId: null } as unknown as FileResource;
    expect(resourceToView({ ...base, isDirectory: false, isSymlink: true }, '/').type).toBe('file');
    expect(resourceToView({ ...base, isDirectory: true }, '/').type).toBe('directory');
  });
});
