import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';

// "Report phishing" on a message that is open in its own Pro tab (an own
// message of the active login, which the tab leaves unstamped) while the Mail
// tab lists the team mailbox's Inbox, which holds a message with the same id.
// The report is about the tab's message and the move to Junk is that
// message's: the team's message stays where it is.

const sent = vi.hoisted(() => ({ reports: [] as Array<{ sourceAccountId: string }> }));
vi.mock('@/lib/phishing-report', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/phishing-report')>()),
  phishingReportSetup: () => ({ address: 'abuse@example.org', format: 'forward' }),
  sendPhishingReport: vi.fn(async (_email: unknown, ctx: { sourceAccountId: string }) => { sent.reports.push({ sourceAccountId: ctx.sourceAccountId }); }),
}));

import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { stampProSource } from '@/components/pro/pro-email-view';
import { reportEmailsAsPhishing, undoPhishingReports } from '@/lib/phishing-report-flow';
import { bumpStoreEpoch } from '@/lib/store-epoch';
import { askedAbout } from '@/stores/email/asked-view';
import { createTabEmailStore } from '@/stores/email/tab-store';
import { usePhishingReportStore } from '@/stores/phishing-report-store';

const OWN = 'ee';
const TEAM = 'ed';
const ID = 'eaaaaab';

function folder(id: string, role: string, accountId: string, shared: boolean): Mailbox {
  return {
    id: shared ? `${accountId}:${id}` : id, originalId: shared ? id : undefined, name: role, role, accountId, isShared: shared,
    sortOrder: 0, totalEmails: 1, unreadEmails: 1, totalThreads: 1, unreadThreads: 1, isSubscribed: true,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true },
  } as unknown as Mailbox;
}
const MAILBOXES = [
  folder('a', 'inbox', OWN, false), folder('c', 'junk', OWN, false),
  folder('a', 'inbox', TEAM, true), folder('c', 'junk', TEAM, true),
];
const message = (subject: string, mailboxId: string) => ({
  id: ID, blobId: `blob-${subject}`, threadId: 't', subject, receivedAt: '2026-11-11T10:00:00Z', keywords: {}, mailboxIds: { [mailboxId]: true },
} as unknown as Email);

const initial = { auth: useAuthStore.getState(), email: useEmailStore.getState(), settings: useSettingsStore.getState() };

describe('Report phishing from a Pro message tab while another account\'s folder lists the same id', () => {
  let client: { getAccountId: () => string; getServerUrl: () => string; markAsSpam: ReturnType<typeof vi.fn>; undoSpam: ReturnType<typeof vi.fn>; getSharedAccounts: () => unknown[] };

  beforeEach(() => {
    sent.reports.length = 0;
    usePhishingReportStore.setState({ reported: {} });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    client = {
      getAccountId: () => OWN, getServerUrl: () => 'https://work.example',
      markAsSpam: vi.fn().mockResolvedValue(undefined), undoSpam: vi.fn().mockResolvedValue(undefined), getSharedAccounts: () => [],
    };
    useAuthStore.setState({
      isAuthenticated: true, activeAccountId: 'login-a', client: client as never,
      getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
      getAllConnectedClients: () => new Map([['login-a', client]]) as never,
    } as never);
    useSettingsStore.setState({ deleteAction: 'trash' } as never);
    // The Mail tab behind the message tab: the team's Inbox, rows unstamped.
    useEmailStore.setState({
      viewingAccountId: null, selectedMailbox: `${TEAM}:a`, isUnifiedView: false, selectedKeyword: null, searchQuery: '',
      mailboxes: MAILBOXES, accountMailboxes: {},
      emails: [message('TEAM customer order', `${TEAM}:a`)], selectedEmail: null, selectedEmailKeys: new Set(),
      processingReadStatus: new Set(), threadEmailsCache: new Map(), expandedThreadIds: new Set(), spamUndoCache: new Map(),
    } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState(initial.auth);
    useEmailStore.setState(initial.email);
    useSettingsStore.setState(initial.settings);
  });

  it('keeps to the listed messages it was asked about', async () => {
    const { sendPhishingReport } = await import('@/lib/phishing-report');
    const asked = [message('OWN one', 'a'), { ...message('OWN two', 'a'), id: 'eaaaaac' }];
    const team = useEmailStore.getState().emails;
    useEmailStore.setState({ selectedMailbox: 'a', emails: asked });
    vi.mocked(sendPhishingReport).mockImplementationOnce(async (_email, ctx) => {
      sent.reports.push({ sourceAccountId: ctx.sourceAccountId! });
      useEmailStore.getState().selectMailbox(`${TEAM}:a`);
      useEmailStore.setState({ emails: team });
    });
    await reportEmailsAsPhishing(useEmailStore.getState, asked);
    expect(sent.reports).toEqual([{ sourceAccountId: OWN }, { sourceAccountId: OWN }]);
    expect(client.markAsSpam.mock.calls.map(([id, account]) => [id, account])).toEqual([[ID, undefined], ['eaaaaac', undefined]]);
    expect(useEmailStore.getState().emails).toEqual(team);
  });

  it('goes by the store of the tab that asked, and so does its Undo', async () => {
    useEmailStore.setState({ selectedMailbox: 'a', emails: [message('OWN private note', 'a')] });
    const tab = createTabEmailStore(useEmailStore, { login: 'login-a', mailboxId: `${TEAM}:a` });
    const asked = message('TEAM customer order', `${TEAM}:a`);
    tab.store.setState({ emails: [asked] });
    const outcome = await reportEmailsAsPhishing(useEmailStore.getState, [asked], askedAbout(tab.store.getState, [asked]));
    expect(client.markAsSpam.mock.calls.map(([id, account]) => [id, account])).toEqual([[ID, TEAM]]);
    expect([useEmailStore.getState().emails.length, tab.store.getState().emails.length]).toEqual([1, 0]);

    expect(await undoPhishingReports(outcome)).toBe(1);
    expect(client.undoSpam.mock.calls.map(([id, folderId, account]) => [id, folderId, account])).toEqual([[ID, 'a', TEAM]]);
  });

  it('undoes in the login it was in, whichever is browsed by then', async () => {
    const asked = [message('OWN one', 'a')];
    useEmailStore.setState({ selectedMailbox: 'a', emails: asked });
    const outcome = await reportEmailsAsPhishing(useEmailStore.getState, asked);
    const other = { ...client, undoSpam: vi.fn() };
    useAuthStore.setState({ getClientForAccount: ((id: string) => (id === 'login-a' ? client : other)) as never });
    useEmailStore.getState().selectAccountMailbox('login-b', 'a');
    expect(await undoPhishingReports(outcome)).toBe(1);
    expect(client.undoSpam.mock.calls.map(([id, folderId, account]) => [id, folderId, account])).toEqual([[ID, 'a', undefined]]);
    expect(other.undoSpam).not.toHaveBeenCalled();
  });

  it('stops for the rest when the login changes, and finishes the one it sent', async () => {
    const { sendPhishingReport } = await import('@/lib/phishing-report');
    const asked = [message('OWN one', 'a'), { ...message('OWN two', 'a'), id: 'eaaaaac' }];
    useEmailStore.setState({ selectedMailbox: 'a', emails: asked });
    const next = { ...client, markAsSpam: vi.fn(), undoSpam: vi.fn() };
    vi.mocked(sendPhishingReport).mockClear();
    vi.mocked(sendPhishingReport).mockImplementationOnce(async () => {
      bumpStoreEpoch();
      useAuthStore.setState({ activeAccountId: 'login-b', client: next as never });
    });
    const outcome = await reportEmailsAsPhishing(useEmailStore.getState, asked);
    expect([outcome.reported.length, outcome.failed.length, outcome.moved.length]).toEqual([1, 1, 1]);
    expect(sendPhishingReport).toHaveBeenCalledTimes(1);
    expect(client.markAsSpam.mock.calls.map(([id, account]) => [id, account])).toEqual([[ID, undefined]]);
    expect(usePhishingReportStore.getState().reported).toEqual({});

    await undoPhishingReports(outcome);
    expect(client.undoSpam.mock.calls.map(([id, folderId, account]) => [id, folderId, account])).toEqual([[ID, 'a', undefined]]);
    expect(next.markAsSpam).not.toHaveBeenCalled();
    expect(next.undoSpam).not.toHaveBeenCalled();
  });

  it('counts an unconfirmed report separately and leaves the message in place', async () => {
    const { sendPhishingReport } = await import('@/lib/phishing-report');
    const { SendUnconfirmedError } = await import('@/lib/jmap/email-submission');
    vi.mocked(sendPhishingReport).mockRejectedValueOnce(new SendUnconfirmedError());
    const email = stampProSource(message('OWN private note', 'a'), { client: client as never, accountId: OWN }, 'login-a');
    expect(await reportEmailsAsPhishing(useEmailStore.getState, [email])).toMatchObject({ unconfirmed: [email], failed: [], reported: [], moved: [] });
    expect(client.markAsSpam).not.toHaveBeenCalled();
  });

  it('reports and moves the own message, not the team message', async () => {
    // What the tab holds: read through the active login from its own account.
    const tabEmail = stampProSource(message('OWN private note', 'a'), { client: client as never, accountId: OWN }, 'login-a');
    await reportEmailsAsPhishing(useEmailStore.getState, [tabEmail]);

    expect({
      // The account the report's copy of the message is taken from.
      reportedFrom: sent.reports.map((report) => report.sourceAccountId),
      // The account of the move to Junk (undefined: the login's own).
      movedIn: client.markAsSpam.mock.calls.map((call: unknown[]) => call[1] ?? OWN),
      // The Mail tab's list.
      listed: useEmailStore.getState().emails.map((e) => e.subject),
    }).toEqual({ reportedFrom: [OWN], movedIn: [OWN], listed: ['TEAM customer order'] });
  });
});
