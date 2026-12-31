import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { requestPhishingReport } from '@/hooks/use-phishing-report';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { createTabEmailStore } from '@/stores/email/tab-store';
import { usePhishingReportStore } from '@/stores/phishing-report-store';
import { useToastStore } from '@/stores/toast-store';
import { PhishingReportHost } from '../phishing-report-host';

// "Report phishing?" is about messages of the list it was asked in, and goes with it.

const send = vi.hoisted(() => vi.fn());
vi.mock('@/lib/phishing-report', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/phishing-report')>()),
  phishingReportSetup: () => ({ address: 'abuse@example.org', format: 'forward' }), isReportable: () => true, sendPhishingReport: send,
}));

const folder = (id: string, role: string, over: Partial<Mailbox> = {}) => ({ id, name: id, role, accountId: 'own', totalEmails: 1, unreadEmails: 0, ...over }) as unknown as Mailbox;
const folders = [folder('inbox', 'inbox'), folder('junk', 'junk'), folder('work', 'none')];
const message = (id: string) => ({ id, threadId: id, subject: id, keywords: {}, mailboxIds: { inbox: true } }) as unknown as Email;
const authAtStart = useAuthStore.getState();
const mailAtStart = useEmailStore.getState();
let client: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  send.mockReset().mockResolvedValue(undefined);
  useToastStore.setState({ toasts: [] });
  client = { getAccountId: vi.fn(() => 'own'), markAsSpam: vi.fn().mockResolvedValue(undefined), undoSpam: vi.fn().mockResolvedValue(undefined) };
  useAuthStore.setState({ activeAccountId: 'carol', client: client as never, getClientForAccount: (() => client) as never });
  useEmailStore.setState({
    mailboxes: folders, accountMailboxes: { dave: folders }, viewingAccountId: null, selectedMailbox: 'inbox',
    emails: [message('a'), message('b')], selectedEmail: null, selectedEmailKeys: new Set(), spamUndoCache: new Map(),
  });
});
afterEach(() => {
  act(() => usePhishingReportStore.setState({ pending: null, busy: false, opener: null, reported: {} }));
  useAuthStore.setState(authAtStart, true);
  useEmailStore.setState(mailAtStart, true);
});

const ask = () => act(() => requestPhishingReport(useEmailStore.getState, useEmailStore.getState().emails));
const isAsked = () => screen.queryByTestId('phishing-report-dialog') !== null;

describe('"Report phishing?"', () => {
  it.each([
    ['another folder', () => useEmailStore.getState().selectMailbox('work')],
    ['a folder of another login', () => useEmailStore.getState().selectAccountMailbox('dave', 'inbox')],
  ])('goes with its list when %s is opened', (_what, open) => {
    render(<PhishingReportHost />);
    ask();
    expect(isAsked()).toBe(true);
    act(() => { open(); });
    expect(isAsked()).toBe(false);
  });

  it('is not asked at all when the list has changed before the dialog was there', () => {
    ask();
    act(() => { useEmailStore.getState().selectMailbox('work'); });
    render(<PhishingReportHost />);
    expect(isAsked()).toBe(false);
  });

  it('stays when the list is read again', () => {
    render(<PhishingReportHost />);
    ask();
    act(() => { useEmailStore.setState({ emails: [message('c'), ...useEmailStore.getState().emails] }); });
    expect(isAsked()).toBe(true);
  });

  it('goes with the list of the folder tab that asked', () => {
    const tab = createTabEmailStore(useEmailStore, { login: 'carol', mailboxId: 'inbox' });
    tab.store.setState({ emails: [message('a')] });
    render(<PhishingReportHost />);
    act(() => requestPhishingReport(tab.store.getState, tab.store.getState().emails));
    act(() => { useEmailStore.getState().selectMailbox('work'); });
    expect(isAsked()).toBe(true);
    act(() => { tab.store.getState().selectMailbox('work'); });
    expect(isAsked()).toBe(false);
  });

  it('goes by the list of the folder tab that asked, and so does its Undo', async () => {
    const team = { accountId: 'team', isShared: true };
    useEmailStore.setState({ mailboxes: [...folders, folder('team:inbox', 'inbox', { ...team, originalId: 'inbox' }), folder('team:junk', 'junk', { ...team, originalId: 'junk' })] });
    const tab = createTabEmailStore(useEmailStore, { login: 'carol', mailboxId: 'team:inbox' });
    tab.store.setState({ emails: [{ ...message('a'), mailboxIds: { 'team:inbox': true } }] });
    render(<PhishingReportHost />);
    act(() => requestPhishingReport(tab.store.getState, tab.store.getState().emails));
    await act(async () => { fireEvent.click(screen.getByTestId('phishing-report-confirm')); });
    expect(send.mock.calls.map(([, from]) => from.sourceAccountId)).toEqual(['team']);
    expect(client.markAsSpam.mock.calls.map(([id, account]) => [id, account])).toEqual([['a', 'team']]);
    expect([useEmailStore.getState().emails.length, tab.store.getState().emails.length]).toEqual([2, 0]);

    await act(async () => { useToastStore.getState().toasts.find((toast) => toast.action)!.action!.onClick(); });
    expect(client.undoSpam.mock.calls.map(([id, to, account]) => [id, to, account])).toEqual([['a', 'inbox', 'team']]);
  });

  it('stops for the rest once another folder is shown, and finishes the one it sent', async () => {
    send.mockImplementationOnce(async () => {
      useEmailStore.getState().selectAccountMailbox('dave', 'inbox');
      useEmailStore.setState({ emails: [message('a'), message('b')] });
    });
    render(<PhishingReportHost />);
    ask();
    await act(async () => { fireEvent.click(screen.getByTestId('phishing-report-confirm')); });
    expect(send).toHaveBeenCalledTimes(1);
    expect(client.markAsSpam.mock.calls.map(([id]) => id)).toEqual(['a']);
    expect(useEmailStore.getState().emails).toHaveLength(2);
  });
});
