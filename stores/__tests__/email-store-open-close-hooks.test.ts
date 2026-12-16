import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import { useAuthStore } from '../auth-store';
import { useSettingsStore } from '../settings-store';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { flushOpenAnnouncement } from '../email/slices/selection';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

const email = (id: string) => ({
  id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: {}, subject: `Subject ${id}`,
  from: [{ name: 'Bob', email: 'bob@example.org' }], to: [], receivedAt: '2026-10-01T00:00:00Z',
  preview: 'p', size: 1, hasAttachment: false, blobId: 'raw-blob',
} as unknown as Email);
const full = (id: string) => ({
  ...email(id),
  textBody: [{ partId: '1', type: 'text/plain' }],
  bodyValues: { 1: { value: `body ${id}`, isTruncated: false, isEncodingProblem: false } },
} as unknown as Email);

beforeEach(() => {
  clearAllHooks();
  useEmailStore.setState({ selectedEmail: null });
});

describe('message open and close hooks', () => {
  it('hands plugins plain views, not the store object', () => {
    const opened = vi.fn();
    const closed = vi.fn();
    emailHooks.onEmailOpen.register('t', opened);
    emailHooks.onEmailClose.register('t', closed);

    useEmailStore.getState().selectEmail(email('a'));
    flushOpenAnnouncement();
    useEmailStore.getState().selectEmail(email('b'));
    flushOpenAnnouncement();

    expect(opened).toHaveBeenCalledTimes(2);
    expect(opened.mock.calls[0][0]).toMatchObject({ id: 'a', subject: 'Subject a', from: [{ name: 'Bob', email: 'bob@example.org' }] });
    expect(opened.mock.calls[0][0]).not.toHaveProperty('blobId');
    expect(closed).toHaveBeenCalledWith({ emailId: 'a' });
  });

  // The view went to every plugin with the hook (a copy each, on the page's
  // thread) in the click's own task, before the reader drew the body: with
  // all official plugins the body came 90-130 ms later on a desktop.
  it('tells plugins after the body has been drawn, not in the click', async () => {
    const opened = vi.fn();
    emailHooks.onEmailOpen.register('t', opened);
    useEmailStore.getState().selectEmail(full('a'));
    expect(opened).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    expect(opened.mock.calls[0][0]).toMatchObject({ id: 'a', text: 'body a' });
  });

  it('tells plugins nothing of a message closed before it was drawn', async () => {
    const opened = vi.fn();
    const closed = vi.fn();
    emailHooks.onEmailOpen.register('t', opened);
    emailHooks.onEmailClose.register('t', closed);
    useEmailStore.getState().selectEmail(full('a'));
    useEmailStore.getState().selectEmail(full('b'));
    await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(opened.mock.calls.map(([view]) => (view as { id: string }).id)).toEqual(['b']);
    expect(closed).not.toHaveBeenCalled();
  });
});

describe('the next message after a move (#1975)', () => {
  const folder = (id: string, role: string) => ({
    id, name: role, role, sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0, isSubscribed: true,
  } as Mailbox);
  let client: IJMAPClient;
  let heard: string[];

  beforeEach(() => {
    client = {
      getAccountId: () => 'me',
      moveEmail: vi.fn().mockResolvedValue(undefined),
      moveToTrash: vi.fn().mockResolvedValue(undefined),
      getEmail: vi.fn(async (id: string) => full(id)),
    } as unknown as IJMAPClient;
    useAuthStore.setState({ activeAccountId: 'acct', getClientForAccount: () => client as never } as never);
    useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);
    useEmailStore.setState({
      mailboxes: [folder('inbox', 'inbox'), folder('archive', 'archive'), folder('trash', 'trash')],
      accountMailboxes: {}, viewingAccountId: null, selectedMailbox: 'inbox', selectedKeyword: null,
      isUnifiedView: false, unifiedRole: null, crossView: null, searchQuery: '', searchMailboxId: 'inbox',
      emails: [email('a'), email('b')], selectedEmail: full('a'), selectedEmailKeys: new Set(),
      threadEmailsCache: new Map(), processingReadStatus: new Set(), error: null,
    } as never);
    heard = [];
    emailHooks.onEmailOpen.register('t', ((view: { id: string }) => { heard.push(`open ${view.id}`); }) as never);
    emailHooks.onEmailClose.register('t', ((event: { emailId: string }) => { heard.push(`close ${event.emailId}`); }) as never);
    // 'a' was drawn: the plugins heard it open.
    flushOpenAnnouncement();
    heard.length = 0;
  });

  it('closes the moved message and opens the next one once it arrives', async () => {
    await useEmailStore.getState().moveToMailbox(client, 'a', 'archive');
    expect(useEmailStore.getState().selectedEmail?.id).toBe('b');
    // The next row is in the reader, its message still on its way.
    expect(heard).toEqual(['close a']);

    await useEmailStore.getState().fetchEmailContent(client, 'b');
    flushOpenAnnouncement();
    expect(heard).toEqual(['close a', 'open b']);
  });

  it('closes a deleted message with nothing left to open', async () => {
    useEmailStore.setState({ emails: [email('a')] });
    await useEmailStore.getState().deleteEmail(client, 'a');
    expect(useEmailStore.getState().selectedEmail).toBeNull();
    expect(heard).toEqual(['close a']);
  });
});
