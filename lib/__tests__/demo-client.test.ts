import { afterEach, describe, expect, it, vi } from 'vitest';
import { DemoJMAPClient } from '@/lib/demo/demo-client';
import { computeReplyThreadingHeaders } from '@/lib/email-threading';
import { DEMO_KEYWORDS } from '@/lib/demo/fixtures/keywords';
import { buildJMAPFilter, DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { getEmailTagIds } from '@/lib/thread-utils';
import { isSameMessage } from '@/lib/draft-source';
import { quickReplyDraftPlace, saveQuickReplyDraft } from '@/lib/outgoing/quick-reply-envelope';

// Global search sends several text parts to CalendarEvent/query as an AND
// (see calendarFilterFor). The demo client has to follow the operator: read
// as a flat filter, the AND has no text and would match every event.
describe('DemoJMAPClient calendar search', () => {
  it('evaluates an AND of a quoted phrase and a prefix', async () => {
    const client = new DemoJMAPClient();
    const events = await client.queryAllCalendarEvents({
      operator: 'AND',
      conditions: [{ text: '"lunch with"' }, { text: 'sar*' }],
    });
    expect(events.map((e) => e.title)).toEqual(['Lunch with Sarah: prototype v3']);
  });

  it('matches nothing when one part is missing', async () => {
    const client = new DemoJMAPClient();
    const events = await client.queryAllCalendarEvents({
      operator: 'AND',
      conditions: [{ text: '"lunch with"' }, { text: 'standup' }],
    });
    expect(events).toEqual([]);
  });

  it('still reads a flat text condition', async () => {
    const client = new DemoJMAPClient();
    const events = await client.queryAllCalendarEvents({ text: 'standup' });
    expect(events.map((e) => e.title)).toEqual(['Beacon standup']);
  });
});

// Export as .eml, View source and Forward as attachment need the message's
// raw blob. The demo has no server to keep one, so it builds the .eml from
// the message; without a blob id those entries were greyed out in the demo.
describe('DemoJMAPClient raw messages', () => {
  it('gives every fixture message a blob that holds its .eml', async () => {
    const client = new DemoJMAPClient();
    const { emails } = await client.getEmails(undefined, undefined, 500);
    expect(emails.length).toBeGreaterThan(0);
    expect(emails.every((e) => !!e.blobId)).toBe(true);

    const email = emails.find((e) => e.from?.[0]?.name && e.subject)!;
    const blob = await client.fetchBlob(email.blobId!);
    expect(blob.type).toBe('message/rfc822');
    const eml = await blob.text();
    expect(eml).toContain(`Subject: ${email.subject}`);
    expect(eml).toContain(`<${email.from![0].email}>`);
    expect(eml).toContain('MIME-Version: 1.0');
    // Headers and body are split by an empty line.
    expect(eml).toMatch(/\r\n\r\n/);
  });

  it('gives a saved draft a blob too', async () => {
    const client = new DemoJMAPClient();
    const id = await client.createDraft(['a@example.com'], 'Draft for export', 'Body text');
    const draft = await client.getEmail(id);
    expect(draft?.blobId).toBeTruthy();
    expect(await (await client.fetchBlob(draft!.blobId!)).text()).toContain('Subject: Draft for export');
  });

  it('knows a quick reply saved as a draft again, so Open opens it', async () => {
    const client = new DemoJMAPClient();
    const { emails: [email] } = await client.getEmails(undefined, undefined, 1);
    const id = await saveQuickReplyDraft({ client, email, identities: await client.getIdentities(), body: 'On it.', replyPrefix: 'Re:' });
    const { accountId, blobId } = quickReplyDraftPlace(client, id)!;
    expect(isSameMessage({ id, blobId }, (await client.getEmail(id, accountId))!)).toBe(true);
  });
});

// A server sends a new object on every fetch. The app stamps the scheduled
// send onto the message it opens; with the demo's own object, a cancelled
// send kept its Scheduled badge in Drafts.
describe('DemoJMAPClient getEmail', () => {
  it('returns a copy that the caller may change', async () => {
    const client = new DemoJMAPClient();
    const { emails } = await client.getEmails(undefined, undefined, 1);
    const opened = (await client.getEmail(emails[0].id))!;
    opened.isScheduled = true;
    opened.scheduledSendAt = '2030-01-01T08:00:00Z';
    const again = (await client.getEmail(emails[0].id))!;
    expect(again.isScheduled).toBeUndefined();
    expect(again.scheduledSendAt).toBeUndefined();
    const { emails: listed } = await client.getEmails(undefined, undefined, 500);
    expect(listed.find((e) => e.id === emails[0].id)!.isScheduled).toBeUndefined();
  });
});

// A move, its Undo and a restore from the trash are all parentId updates;
// none of them may make a file look edited.
describe('DemoJMAPClient attachment download', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('keeps the file URL until the click task is over', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:demo');
    const revoke = vi.fn();
    URL.revokeObjectURL = revoke;
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await new DemoJMAPClient().downloadBlob('no-such-blob', 'plan.pdf');
    expect(clicked).toHaveBeenCalledOnce();
    expect(revoke).not.toHaveBeenCalled();
  });
});

describe('DemoJMAPClient files', () => {
  it('keeps a file\'s Modified time when it is moved or renamed', async () => {
    const client = new DemoJMAPClient();
    const folder = await client.createFileDirectory('Target', null);
    const nodes = await client.listAllFileNodes();
    const original = nodes.find((n) => n.blobId != null && n.modified)!;
    const before = original.modified;

    await client.updateFileNodes({ [original.id]: { parentId: folder.id } });
    await client.updateFileNode(original.id, { name: 'renamed.txt' });

    const after = (await client.getFileNodes([original.id]))[0];
    expect(after.parentId).toBe(folder.id);
    expect(after.name).toBe('renamed.txt');
    expect(after.modified).toBe(before);
  });
});

// A `header` condition used to be ignored, so it matched every message. The
// category tabs' Promotions rule has one, which left the default tab (NOT all
// the other tabs) empty on an Inbox full of mail.
describe('DemoJMAPClient header filter', () => {
  async function inboxOf(client: DemoJMAPClient) {
    return (await client.getMailboxes()).find((m) => m.role === 'inbox')!;
  }

  it('matches only messages that carry the header', async () => {
    const client = new DemoJMAPClient();
    const inbox = await inboxOf(client);
    const all = await client.getEmails(inbox.id, undefined, 500);
    const listed = await client.getEmails(inbox.id, undefined, 500, 0, undefined, false, { header: ['List-Id'] });

    expect(listed.total).toBeGreaterThan(0);
    expect(listed.total).toBeLessThan(all.total);
    for (const e of listed.emails) {
      expect(Object.keys(e.headers ?? {}).map((h) => h.toLowerCase())).toContain('list-id');
    }
  });

  it('compares the value when the condition has one', async () => {
    const client = new DemoJMAPClient();
    const inbox = await inboxOf(client);
    const hit = await client.getEmails(inbox.id, undefined, 500, 0, undefined, false, { header: ['list-id', 'BEACON.meridianlabs'] });
    const miss = await client.getEmails(inbox.id, undefined, 500, 0, undefined, false, { header: ['List-Id', 'no-such-list'] });

    expect(hit.total).toBeGreaterThan(0);
    expect(miss.total).toBe(0);
  });

  it('leaves mail in a default tab that excludes a header rule', async () => {
    const client = new DemoJMAPClient();
    const inbox = await inboxOf(client);
    const primary = await client.getEmails(inbox.id, undefined, 500, 0, undefined, false, {
      operator: 'NOT',
      conditions: [{ operator: 'OR', conditions: [{ from: 'mailchimp' }, { header: ['List-Unsubscribe'] }] }],
    });

    expect(primary.total).toBeGreaterThan(0);
  });
});

// A server threads a reply by In-Reply-To and References. The demo gave every
// sent message a thread of its own, so a (quick) reply said "sent" but never
// showed up in the conversation it answered.
describe('DemoJMAPClient reply threading', () => {
  async function inboxMessage(client: DemoJMAPClient) {
    const inbox = (await client.getMailboxes()).find((m) => m.role === 'inbox')!;
    const { emails } = await client.getEmails(inbox.id);
    return emails.find((e) => e.messageId)!;
  }

  it('puts a sent reply into the thread of the message it answers', async () => {
    const client = new DemoJMAPClient();
    const original = await inboxMessage(client);
    const threading = computeReplyThreadingHeaders(original)!;

    const { emailId } = await client.sendEmail(
      [original.from![0].email], `Re: ${original.subject}`, 'Thanks!',
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      threading.inReplyTo, threading.references,
    );

    const sent = await client.getEmail(emailId!);
    expect(sent?.threadId).toBe(original.threadId);
    expect((await client.getThreadEmails(original.threadId)).map((e) => e.id)).toContain(emailId);
  });

  it('keeps a saved reply draft in the thread too', async () => {
    const client = new DemoJMAPClient();
    const original = await inboxMessage(client);
    const threading = computeReplyThreadingHeaders(original)!;

    const draftId = await client.createDraft(
      [original.from![0].email], `Re: ${original.subject}`, 'Draft',
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      threading.inReplyTo, threading.references,
    );

    const draft = await client.getEmail(draftId);
    expect(draft?.threadId).toBe(original.threadId);
    expect(draft?.inReplyTo).toEqual(threading.inReplyTo);
  });

  it('starts a new thread for a message that answers nothing', async () => {
    const client = new DemoJMAPClient();
    const original = await inboxMessage(client);

    const { emailId } = await client.sendEmail(['a@example.com'], original.subject ?? 'Hello', 'New message');

    const sent = await client.getEmail(emailId!);
    expect(sent?.threadId).toBeTruthy();
    expect(sent?.threadId).not.toBe(original.threadId);
  });
});

// The "No tags" filter is an AND of notKeyword conditions; the demo inbox
// holds tagged mail, so the demo client must honour every one of them.
describe('DemoJMAPClient untagged search', () => {
  it('returns only the inbox mail without a tag', async () => {
    const client = new DemoJMAPClient();
    const inbox = (await client.getMailboxes()).find((m) => m.role === 'inbox')!;
    const all = await client.advancedSearchEmails({ inMailbox: inbox.id }, undefined, 500);
    const tagIds = DEMO_KEYWORDS.map((k) => k.id);
    expect(all.emails.some((e) => getEmailTagIds(e.keywords).length > 0)).toBe(true);

    const filter = buildJMAPFilter('', { ...DEFAULT_SEARCH_FILTERS, untagged: true }, inbox.id, tagIds);
    const { emails } = await client.advancedSearchEmails(filter, undefined, 500);
    expect(emails.length).toBeGreaterThan(0);
    expect(emails.every((e) => getEmailTagIds(e.keywords).length === 0)).toBe(true);
    expect(emails.length).toBe(all.emails.filter((e) => getEmailTagIds(e.keywords).length === 0).length);
  });
});

it('says which folder a message is in, and what that folder is for', async () => {
  const client = new DemoJMAPClient();
  expect(await client.getEmailPlace('demo-email-trash-promo', ['demo-mailbox-trash'])).toEqual({ 'demo-mailbox-trash': 'trash' });
  await client.deleteEmail('demo-email-trash-promo');
  expect(await client.getEmailPlace('demo-email-trash-promo', ['demo-mailbox-trash'])).toBeNull();
});
