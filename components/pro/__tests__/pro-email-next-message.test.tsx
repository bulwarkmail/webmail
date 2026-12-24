import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';

// "Next" in a message's tab emptied the whole pane until the next message had loaded.

type ViewerProps = { email: { id: string; subject: string } | null; isLoading: boolean; mvConversation?: { id: string }[]; mvConversationPending?: boolean; emptyPaneContent?: React.ReactNode; onDelete: () => Promise<void>; onToggleStar: () => Promise<void>; onReply: () => void };
const viewer = vi.hoisted(() => ({ props: null as unknown, seen: [] as string[] }));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: (props: ViewerProps) => {
    viewer.props = props;
    if (!props.email && !props.isLoading) return <>{props.emptyPaneContent}</>;
    viewer.seen.push(props.email && !props.isLoading && !props.mvConversationPending ? props.email.id : 'nothing');
    return null;
  },
}));
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key, useLocale: () => 'en' }));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('@/stores/toast-store', () => ({ toast: { error: toastError, success: () => {} } }));
vi.mock('@/lib/mail-removal-confirm', () => ({ confirmMailRemoval: async () => true }));
vi.mock('@/lib/popout/moved-undo', () => ({ offerMoveUndo: async () => {} }));
vi.mock('@/components/pro/pro-compose-tab-body', () => ({ ProComposeTabBody: () => null }));
vi.mock('@/components/mail/reply-dock', () => ({ ReplyDock: () => null }));

import type { Email } from '@/lib/jmap/types';
import { forgetEmailPrefetches } from '@/lib/email-prefetch';
import { noteListOfTab } from '@/stores/email/tab-lists';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useProTabStore, type ProEmailTabData, type ProTab } from '@/stores/pro-tab-store';
import { ProEmailTabBody } from '../pro-email-tab-body';

const mail = (id: string): Email => ({
  id, threadId: `t-${id}`, subject: `Subject ${id}`, receivedAt: '2026-12-01T10:00:00Z', keywords: { $seen: true }, mailboxIds: { in: true },
  from: [{ email: 'sam@example.org' }], to: [], preview: '', hasAttachment: false, size: 1,
  bodyValues: { 1: { value: 'Hi' } }, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [], attachments: [],
}) as unknown as Email;

const answers = new Map<string, { resolve: (email: Email | null) => void; reject: (error: Error) => void }>();
const client = {
  getAccountId: () => 'own', getUsername: () => 'a@example.org', getServerUrl: () => 'https://mail.example',
  getEmail: vi.fn((id: string) => new Promise<Email | null>((resolve, reject) => { answers.set(id, { resolve, reject }); })),
  getThread: vi.fn(async (id: string) => ({ id, emailIds: id === 't-b' ? ['b0', 'b'] : [id] })),
  getSomeEmails: vi.fn(async (ids: string[]) => ids.map(mail)),
  getMailboxes: vi.fn(async () => []), getEmailFields: vi.fn(async () => []), supportsFiles: () => false,
};
const answer = (id: string, email: Email | null = mail(id)) => act(async () => { answers.get(id)!.resolve(email); });
const toTab = (email: Email): ProEmailTabData => ({ accountId: '', clientAccountId: 'login-a', emailId: email.id, mailboxId: 'in', title: email.subject ?? '' });
const shown = () => viewer.props as ViewerProps;
const tab = () => useProTabStore.getState().tabs.find((candidate) => candidate.id === 'tab');
const original = { auth: useAuthStore.getState(), email: useEmailStore.getState(), tabs: useProTabStore.getState() };
const deleteEmail = vi.fn(async (..._args: unknown[]) => true);
const toggleStar = vi.fn(async (..._args: unknown[]) => true);

function Tab() {
  const data = useProTabStore((s) => s.tabs.find((candidate) => candidate.id === 'tab')?.emailData);
  return data ? <ProEmailTabBody tabId="tab" data={data} /> : null;
}
const next = () => act(async () => { (viewer.props as { onNavigateNext: () => void }).onNavigateNext(); });

beforeEach(async () => {
  vi.clearAllMocks();
  answers.clear();
  forgetEmailPrefetches();
  const emails = ['a', 'b', 'c'].map(mail);
  useAuthStore.setState({ activeAccountId: 'login-a', client: client as never, isAuthenticated: true, getClientForAccount: ((id: string) => (id === 'login-a' ? client : undefined)) as never });
  useEmailStore.setState({
    mailboxes: [{ id: 'in', originalId: 'in', name: 'Inbox', role: 'inbox', accountId: 'own', isShared: false }] as never,
    selectedMailbox: 'in', emails, listRows: null, selectedEmail: null, accountMailboxes: {}, deleteEmail, toggleStar,
  } as never);
  useProTabStore.setState({ tabs: [{ id: 'tab', kind: 'email', title: 'a', closeable: true, paneId: 'main', emailData: toTab(emails[0]) } as ProTab] });
  noteListOfTab('tab', useEmailStore as never, false, toTab);
  render(<Tab />);
  await waitFor(() => expect(answers.has('a')).toBe(true));
  await answer('a');
  await waitFor(() => expect(shown().email?.id).toBe('a'));
  viewer.seen.length = 0;
});
afterEach(() => {
  cleanup();
  useAuthStore.setState(original.auth);
  useEmailStore.setState(original.email);
  useProTabStore.setState(original.tabs);
});

describe('the next message in a tab', () => {
  it('takes the place of the last one in one go, with its conversation', async () => {
    await next();
    expect(shown().email?.id).toBe('a');
    await answer('b');
    await waitFor(() => expect(shown().email?.id).toBe('b'));
    expect(shown().mvConversation?.map((email) => email.id)).toEqual(['b0', 'b']);
    expect(viewer.seen).not.toContain('nothing');
  });

  it('is not what the buttons act on before it is on screen', async () => {
    let deleted: (done: boolean) => void = () => {};
    deleteEmail.mockImplementationOnce(() => new Promise<boolean>((resolve) => { deleted = resolve; }));
    await next();
    await act(async () => { await shown().onToggleStar(); });
    expect(toggleStar.mock.calls[0][1]).toBe('a');
    act(() => { void shown().onDelete(); });
    await waitFor(() => expect(deleteEmail).toHaveBeenCalled());
    expect(deleteEmail.mock.calls[0][1]).toBe('a');
    await answer('b');
    await waitFor(() => expect(shown().email?.id).toBe('b'));
    // The deleted one has left the tab already: the tab stays.
    await act(async () => { deleted(true); });
    expect(tab()?.emailData?.emailId).toBe('b');
  });

  it('gives way to a reply to the one on screen', async () => {
    await next();
    await act(async () => { shown().onReply(); });
    expect(tab()).toMatchObject({ emailData: { emailId: 'a' }, composeData: { sourceEmailId: 'a' } });
    await answer('b');
    expect(shown().email?.id).toBe('a');
  });

  it('is the last one asked for, whatever comes later', async () => {
    await next();
    await next();
    await waitFor(() => expect(answers.has('c')).toBe(true));
    await answer('c');
    await waitFor(() => expect(shown().email?.id).toBe('c'));
    await answer('b');
    expect(shown().email?.id).toBe('c');
    expect(tab()).toMatchObject({ title: 'Subject c', emailData: { emailId: 'c' } });
  });

  it('leaves the last one readable when it cannot be loaded, and says so', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    await next();
    await act(async () => { answers.get('b')!.reject(new Error('502')); });
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('reader_failed'));
    expect(shown().email?.id).toBe('a');
    expect(tab()?.emailData?.emailId).toBe('a');
    quiet.mockRestore();
  });

  it('is passed over when it is gone from the server', async () => {
    await next();
    await answer('b', null);
    await waitFor(() => expect(tab()?.emailData?.emailId).toBe('c'));
    expect(toastError).not.toHaveBeenCalled();
  });

  it('says so when the first one cannot be loaded, and Retry asks again', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    cleanup();
    answers.clear();
    forgetEmailPrefetches();
    useProTabStore.setState({ tabs: [{ ...tab()!, emailData: toTab(mail('x')) }] });
    render(<Tab />);
    await waitFor(() => expect(answers.has('x')).toBe(true));
    await act(async () => { answers.get('x')!.reject(new Error('502')); });
    expect(await screen.findByText('reader_failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'retry' }));
    await waitFor(() => expect(client.getEmail.mock.calls.filter(([id]) => id === 'x')).toHaveLength(2));
    await answer('x');
    await waitFor(() => expect(shown().email?.id).toBe('x'));
    quiet.mockRestore();
  });
});
