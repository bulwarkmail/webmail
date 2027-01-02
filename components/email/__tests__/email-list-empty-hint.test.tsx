import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { JMAPClient } from '@/lib/jmap/client';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { useToastStore } from '@/stores/toast-store';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { emailKeyFor } from '@/lib/thread-utils';
import { EmailList } from '../email-list';

// Usability test 2026-11-04, mail-14: the Spam folder's banner said "empty the
// Junk folder", the server's name, while the sidebar calls it Spam.

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key),
  useLocale: () => 'en',
  useFormatter: () => ({
    dateTime: (d: Date | string) => String(d),
    relativeTime: (d: Date | string) => String(d),
    number: (n: number) => String(n),
  }),
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-email-drag', () => ({ useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }) }));
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ stalwartFeaturesEnabled: false, isLoading: false }) }));

const initialEmail = useEmailStore.getState();
const initialAuth = useAuthStore.getState();

function mailbox(id: string, name: string, role: string): Mailbox {
  return { id, name, role, accountId: 'c', totalEmails: 1, unreadEmails: 0, totalThreads: 1, unreadThreads: 0,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true } } as Mailbox;
}

function LiveEmailList() {
  const emails = useEmailStore(state => state.emails);
  return <EmailList emails={emails} />;
}

function show(selected: string, withRefusedMessage = false) {
  const emails = [{ id: 'm1', threadId: 't1', blobId: 'b1', mailboxIds: { [selected]: true }, keywords: {}, subject: 'Hello',
    receivedAt: '2026-10-01T00:00:00Z', from: [{ email: 'someone@example.org' }], size: 1, hasAttachment: false } as Email];
  const refused = withRefusedMessage
    ? { ...emails[0], id: 'kept', threadId: 'kept', subject: 'Kept message', keywords: { $seen: true } }
    : null;
  if (refused) emails.push(refused);
  const trash = mailbox('trash', 'Deleted Items', 'trash');
  if (refused) Object.assign(trash, { totalEmails: 2, unreadEmails: 1, totalThreads: 2, unreadThreads: 1 });
  useEmailStore.setState({
    emails,
    selectedEmail: refused,
    mailboxes: [mailbox('junk', 'Junk', 'junk'), trash],
    selectedMailbox: selected,
    totalEmails: emails.length,
  });
  render(<LiveEmailList />);
  return trash;
}

beforeEach(() => {
  const client = JMAPClient.withBearer('https://list.example.invalid', 'synthetic', 'someone@example.org');
  Object.assign(client, { apiUrl: 'https://list.example.invalid/jmap', accountId: 'c' });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ methodResponses: [] }))));
  useAuthStore.setState({ activeAccountId: 'acc', client, getClientForAccount: () => client } as never);
  useEmailStore.setState(initialEmail, true);
});

afterEach(() => {
  useAuthStore.setState(initialAuth, true);
  vi.unstubAllGlobals();
});

describe('EmailList empty-folder banner', () => {
  it('names Spam as the sidebar does', () => {
    show('junk');
    expect(screen.getByText('empty_hint {"folder":"mailboxes.spam"}')).toBeTruthy();
    expect(screen.queryByText(/Junk/)).toBeNull();
  });

  it('names Trash as the sidebar does', () => {
    show('trash');
    expect(screen.getByText('empty_hint {"folder":"mailboxes.trash"}')).toBeTruthy();
  });
});

// mail-p3-5: the banner's button said "Empty folder" while the folder menu
// said "Empty Trash"; now both say "Empty Trash" / "Empty Spam".
describe('EmailList empty-folder button', () => {
  it('says Empty Trash in Trash', () => {
    show('trash');
    expect(screen.getByRole('button', { name: 'mail_p2_folders.empty_trash' })).toBeTruthy();
    expect(screen.queryByText('empty_folder.button')).toBeNull();
  });

  it('says Empty Spam in Spam', () => {
    show('junk');
    expect(screen.getByRole('button', { name: 'mail_p2_folders.empty_spam' })).toBeTruthy();
  });
});

it('reports a partially refused Empty Trash and lets the user retry the remaining mail', async () => {
  const trash = show('trash', true);
  const remaining = new Set(['m1', 'kept']);
  const destroy = vi.fn((ids: string[]) => {
    const accepted = remaining.has('m1') ? ['m1'] : ids;
    accepted.forEach(id => remaining.delete(id));
    return [
      ['Email/set', { destroyed: accepted, notDestroyed: remaining.size ? { kept: { type: 'forbidden' } } : null }, '0'],
    ];
  });
  vi.mocked(fetch).mockImplementation(async (_url, init) => {
    const { methodCalls } = JSON.parse(String(init?.body));
    const method = methodCalls[0][0];
    if (method === 'Email/query') {
      const ids = [...remaining];
      return Response.json({ methodResponses: [
        ['Email/query', { ids }, '0'],
        ['Email/get', { state: 's1', list: ids.map(id => ({ id, mailboxIds: { trash: true } })), notFound: [] }, '1'],
      ] });
    }
    if (method === 'Email/set') {
      return Response.json({ methodResponses: destroy(methodCalls[0][1].destroy ?? []) });
    }
    return Response.json({ methodResponses: [
      ['Mailbox/get', { list: [{ ...trash, totalEmails: remaining.size, unreadEmails: 0, totalThreads: remaining.size, unreadThreads: 0 }] }, '0'],
    ] });
  });

  const emptyTrash = 'mail_p2_folders.empty_trash';
  const confirm = () => {
    fireEvent.click(screen.getByRole('button', { name: emptyTrash }));
    fireEvent.click(within(screen.getByRole('group', { name: /empty_trash_confirm/ })).getByRole('button', { name: 'mail_p2_folders.empty_folder_delete' }));
  };
  useToastStore.getState().clearToasts();
  try {
    confirm();
    await waitFor(() => expect(destroy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(useEmailStore.getState().isLoading).toBe(false));
    expect([...remaining]).toEqual(['kept']);
    expect(useEmailStore.getState().emails.map(email => email.id)).toEqual(['kept']);
    expect(useEmailStore.getState().selectedEmail?.id).toBe('kept');
    expect(useEmailStore.getState().mailboxes[1]).toMatchObject({ totalEmails: 1, unreadEmails: 0 });
    expect(useToastStore.getState().toasts).toMatchObject([{ type: 'error', title: 'mailbox_context_menu.toast_error_empty' }]);

    await waitFor(() => expect(screen.getByRole('button', { name: emptyTrash })).toBeEnabled());
    confirm();
    await waitFor(() => expect(useEmailStore.getState().emails).toEqual([]));
    expect(destroy).toHaveBeenCalledTimes(2);
    expect(remaining.size).toBe(0);
  } finally {
    useToastStore.getState().clearToasts();
  }
});

describe('Empty Trash count in multi-account and large Trash folders (#2214)', () => {
  it('uses the viewed account Trash count instead of the primary account Trash count', () => {
    const primaryTrash = { ...mailbox('d', 'Trash', 'trash'), totalEmails: 2, unreadEmails: 0, totalThreads: 2 };
    const secondaryTrash = { ...mailbox('d', 'Trash', 'trash'), totalEmails: 5000, unreadEmails: 5000, totalThreads: 5000 };
    const secondaryEmail = {
      id: 'm-sec-1', threadId: 't-sec-1', blobId: 'b1', mailboxIds: { d: true }, keywords: {}, subject: 'Alert',
      receivedAt: '2026-10-01T00:00:00Z', from: [{ email: 'alerts@example.org' }], size: 1, hasAttachment: false,
    } as Email;
    useEmailStore.setState({
      emails: [secondaryEmail],
      mailboxes: [primaryTrash],
      accountMailboxes: { 'acc-2': [secondaryTrash] },
      viewingAccountId: 'acc-2',
      selectedMailbox: 'd',
      totalEmails: 5432,
    });
    render(<LiveEmailList />);

    fireEvent.click(screen.getByRole('button', { name: 'mail_p2_folders.empty_trash' }));
    const dialog = screen.getByRole('group', { name: /empty_trash_confirm/ });
    expect(dialog.textContent).toContain('mail_p2_folders.empty_trash_confirm {"count":5432}');
    expect(dialog.textContent).not.toContain('"count":2');
  });

  it('uses viewed account Mailbox.totalEmails when Email/query total is smaller (collapsed threads)', () => {
    const primaryTrash = { ...mailbox('d', 'Trash', 'trash'), totalEmails: 2, unreadEmails: 0, totalThreads: 2 };
    const secondaryTrash = { ...mailbox('d', 'Trash', 'trash'), totalEmails: 5000, unreadEmails: 0, totalThreads: 1200 };
    const secondaryEmail = {
      id: 'm-sec-1', threadId: 't-sec-1', blobId: 'b1', mailboxIds: { d: true }, keywords: {}, subject: 'Alert',
      receivedAt: '2026-10-01T00:00:00Z', from: [{ email: 'alerts@example.org' }], size: 1, hasAttachment: false,
    } as Email;
    useEmailStore.setState({
      emails: [secondaryEmail],
      mailboxes: [primaryTrash],
      accountMailboxes: { 'acc-2': [secondaryTrash] },
      viewingAccountId: 'acc-2',
      selectedMailbox: 'd',
      totalEmails: 1200,
    });
    render(<LiveEmailList />);

    fireEvent.click(screen.getByRole('button', { name: 'mail_p2_folders.empty_trash' }));
    const dialog = screen.getByRole('group', { name: /empty_trash_confirm/ });
    expect(dialog.textContent).toContain('mail_p2_folders.empty_trash_confirm {"count":5000}');
  });
});

describe('the select-all banner in another login\'s folder (#2280)', () => {
  it('names the viewed folder and its total, not the folder with the same id in the main account', () => {
    const other = { ...mailbox('p', 'Crexi', ''), totalEmails: 900, totalThreads: 744 };
    const viewed = { ...mailbox('p', 'Logs', ''), totalEmails: 2893, totalThreads: 2893 };
    const email = { id: 'm1', threadId: 't1', blobId: 'b1', mailboxIds: { p: true }, keywords: {}, subject: 'Log',
      receivedAt: '2026-10-01T00:00:00Z', from: [{ email: 'logs@example.org' }], size: 1, hasAttachment: false } as Email;
    useEmailStore.setState({
      emails: [email], mailboxes: [other], accountMailboxes: { 'acc-2': [viewed] }, viewingAccountId: 'acc-2',
      selectedMailbox: 'p', totalEmails: 2893, hasMoreEmails: true, selectedEmailKeys: new Set([emailKeyFor(email)]),
    });
    render(<LiveEmailList />);
    expect(screen.getByText(/select_all_in_folder/).textContent).toContain('{"count":2893,"folder":"Logs"}');
  });
});
