import { describe, expect, it, vi } from 'vitest';
import { DemoJMAPClient } from '../demo-client';
import { SUPPORT_ACCOUNT_ID } from '../fixtures/mailboxes';
import { DEFAULT_MAILBOX_RIGHTS } from '@/lib/jmap/types';

describe('the in-memory demo client', () => {
  it('keeps grants on the same folders that the mail client creates', async () => {
    const client = new DemoJMAPClient();
    const [principal] = await client.getPrincipals();
    const folder = await client.createMailbox('Shared project');
    await client.setMailboxShare(folder.id, principal.id, DEFAULT_MAILBOX_RIGHTS);
    const { targets } = await client.getShareTargets();
    expect(targets.find(t => t.id === folder.id)?.shareWith).toEqual({ [principal.id]: DEFAULT_MAILBOX_RIGHTS });
    await client.setMailboxShare(folder.id, principal.id, null);
    expect(await client.getMailboxShareWith(folder.id)).toBeNull();
    expect(await new DemoJMAPClient('personal').getPrincipals()).toEqual([]);
  });

  it('keeps personal and shared entries separate and reports changes to the current listener', async () => {
    const client = new DemoJMAPClient();
    const listener = vi.fn();
    client.onStateChange(listener);
    await client.setBulwarkMetadata(SUPPORT_ACCOUNT_ID, 'project', { open: true });
    const { newState } = await client.patchBulwarkMetadata(SUPPORT_ACCOUNT_ID, 'project', [{ path: ['open'], value: false }]);
    expect(listener).toHaveBeenLastCalledWith({
      '@type': 'StateChange', changed: { [SUPPORT_ACCOUNT_ID]: { Mailbox: newState } },
    });
    expect(await client.getBulwarkMetadata(SUPPORT_ACCOUNT_ID)).toMatchObject({ project: { open: false } });
    expect(await client.getBulwarkMetadata(SUPPORT_ACCOUNT_ID, { private: true })).not.toHaveProperty('project');
  });

  it('restores a message once, updates counts and emits the email and folder states', async () => {
    const client = new DemoJMAPClient();
    const inbox = async () => (await client.getMailboxes()).find(m => m.role === 'inbox')!.totalEmails;
    const before = await inbox();
    const [id] = (await client.queryArchivedItemIds()).ids;
    const listener = vi.fn();
    client.onStateChange(listener);
    expect(await client.restoreArchivedItems([id, id])).toEqual([
      { id, ok: true }, { id, ok: false, error: 'notFound', type: 'notFound' },
    ]);
    expect(await inbox()).toBe(before + 1);
    expect(listener).toHaveBeenCalledWith({
      '@type': 'StateChange', changed: { [client.getAccountId()]: { Email: expect.any(String), Mailbox: expect.any(String) } },
    });
  });

  it('keeps a scheduled message accessible after cancellation', async () => {
    const client = new DemoJMAPClient();
    const when = '2040-01-01T10:00:00Z';
    const sent = await client.sendRawEmail(undefined, undefined, undefined, undefined, when);
    const pending = async () => (await client.getScheduledEmails()).emails.find(e => e.id === sent.emailId);
    expect(await pending()).toMatchObject({ scheduledSendAt: when, isSmimeScheduled: true });
    await client.cancelEmailSubmission(sent.emailSubmissionId!);
    expect(await pending()).toBeUndefined();
    expect(await client.getEmail(sent.emailId!)).toMatchObject({ subject: 'S/MIME message' });
  });

  it('reads the new script body after editing and keeps only one active script', async () => {
    const client = new DemoJMAPClient();
    const script = await client.createSieveScript('New rules', 'keep;', true);
    await client.updateSieveScript(script.id, 'stop;');
    const active = (await client.getSieveScripts()).filter(s => s.isActive);
    expect(active.map(s => s.id)).toEqual([script.id]);
    expect(await client.getSieveScriptContent(active[0].blobId)).toBe('stop;');
  });

  it('uses the same address book and calendar in lists and individual reads', async () => {
    const client = new DemoJMAPClient();
    const book = await client.createAddressBook('Workshop');
    const contact = await client.createContact({ addressBookIds: { [book.id]: true } });
    expect(await client.getContacts(book.id)).toContainEqual(await client.getContact(contact.id));
    const calendar = await client.createCalendar({ name: 'Milestones' });
    const task = await client.createCalendarTask({ title: 'Review', calendarIds: { [calendar.id]: true } });
    expect(await client.getCalendarTasks([calendar.id])).toContainEqual(await client.getCalendarTask(task.id));
  });
});
