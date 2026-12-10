import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import { useAuthStore } from '../auth-store';
import { useSettingsStore } from '../settings-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllStores } from '@/lib/account-state-manager';
import { emailKeyFor } from '@/lib/thread-utils';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// An action of login A whose answer arrives after the switch to login B
// starts no fetch through A's client: A's folders and mail never reach B's
// sidebar and list, where the same ids name other things.

function folder(id: string, role: string | undefined, name = id): Mailbox {
  return {
    id, name, role, sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true },
    isSubscribed: true, isShared: false,
  } as Mailbox;
}

function row(id: string, extra: Partial<Email> = {}): Email {
  return { id, threadId: `t-${id}`, subject: id, receivedAt: '2026-10-01T00:00:00Z', keywords: {}, mailboxIds: { inbox: true }, from: [], to: [], preview: '', size: 1, hasAttachment: false, ...extra } as Email;
}

type Client = IJMAPClient;
const mk = (c: Client) => c as unknown as Record<string, ReturnType<typeof vi.fn>>;

function makeClient(tag: string): Client {
  return {
    getAccountId: () => 'me', getServerUrl: () => 'https://mail.example',
    getAccountCapability: () => undefined,
    keepsServerTextOrder: () => false,
    getDraftThreads: vi.fn().mockResolvedValue(undefined),
    createMailbox: vi.fn().mockResolvedValue({ id: 'new' }),
    updateMailbox: vi.fn().mockResolvedValue(undefined),
    getAllMailboxes: vi.fn().mockResolvedValue([folder('inbox', 'inbox', `${tag}-Inbox`), folder('junk', 'junk', `${tag}-Junk`)]),
    getMailboxes: vi.fn().mockResolvedValue([folder('inbox', 'inbox', `${tag}-Inbox`), folder('archive', 'archive', `${tag}-Archive`)]),
    undoSpam: vi.fn().mockResolvedValue(undefined),
    batchMoveEmails: vi.fn().mockResolvedValue(undefined),
    batchArchiveEmails: vi.fn().mockResolvedValue(undefined),
    batchUpdateKeywords: vi.fn().mockResolvedValue(undefined),
    toggleStar: vi.fn().mockResolvedValue(undefined),
    cancelEmailSubmission: vi.fn().mockResolvedValue(undefined),
    deleteEmail: vi.fn().mockResolvedValue(undefined),
    getEmails: vi.fn().mockResolvedValue({ emails: [row(`${tag}-mail`)], hasMore: false, total: 1 }),
    getScheduledEmails: vi.fn().mockResolvedValue({ emails: [], total: 0, hasMore: false, nextPosition: 0 }),
    getTagCounts: vi.fn().mockResolvedValue({}),
    getThreads: vi.fn().mockResolvedValue([]),
    getQuota: vi.fn().mockResolvedValue(null),
    pruneEmailSubmissions: vi.fn().mockResolvedValue(undefined),
  } as unknown as Client;
}

let a: Client;
let b: Client;

beforeEach(() => {
  a = makeClient('A');
  b = makeClient('B');
  useAuthStore.setState({
    activeAccountId: 'login-a', client: a,
    getClientForAccount: (id: string) => (id === 'login-a' ? a : id === 'login-b' ? b : undefined),
    getAllConnectedClients: () => new Map([['login-a', a], ['login-b', b]]),
  } as never);
  useSettingsStore.setState({ emailsPerPage: 25, emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] } as never);
  useEmailStore.setState({
    isUnifiedView: false, unifiedRole: null, crossView: null, viewingAccountId: null, selectedKeyword: null,
    isScheduledView: false, selectedMailbox: 'junk', searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    emails: [row('x')], mailboxes: [folder('inbox', 'inbox', 'A-Inbox'), folder('junk', 'junk', 'A-Junk'), folder('archive', 'archive', 'A-Archive')],
    spamUndoCache: new Map(), selectedEmailKeys: new Set(), listOrder: [],
  });
  // The login on screen fetches through its own client: A's is recognised as A's.
  void useEmailStore.getState().fetchQuota(a);
});

/** Login B takes over the stores, with folders and a list of its own. */
function switchToB() {
  clearAllStores();
  useAuthStore.setState({ activeAccountId: 'login-b', client: b } as never);
  useEmailStore.setState({ emails: [row('B-mail')], mailboxes: [folder('inbox', 'inbox', 'B-Inbox')], selectedMailbox: 'inbox' });
}

/** Holds `method` of A until released, starts `action`, switches to B, then lets A answer. */
async function answerAfterSwitch(method: string, action: () => Promise<unknown>, answer?: unknown) {
  let finish!: (value: unknown) => void;
  mk(a)[method].mockImplementation(() => new Promise((r) => { finish = r; }));
  const done = action();
  await vi.waitFor(() => expect(mk(a)[method]).toHaveBeenCalled());
  const askedBefore = { mailboxes: mk(a).getAllMailboxes.mock.calls.length + mk(a).getMailboxes.mock.calls.length, emails: mk(a).getEmails.mock.calls.length, scheduled: mk(a).getScheduledEmails.mock.calls.length, tags: mk(a).getTagCounts.mock.calls.length };
  switchToB();
  finish(answer);
  await done.catch(() => {});
  await new Promise((r) => setTimeout(r, 20));
  return askedBefore;
}

function expectNothingOfAOnScreen() {
  const s = useEmailStore.getState();
  expect({ emails: s.emails.map((e) => e.id), boxes: s.mailboxes.map((m) => m.name) }).toEqual({ emails: ['B-mail'], boxes: ['B-Inbox'] });
}

describe('fetches an action of the previous login starts after an account switch', () => {
  it('folder create: A’s folder list is not re-read into B', async () => {
    const before = await answerAfterSwitch('createMailbox', () => useEmailStore.getState().createMailbox(a, 'Work'), { id: 'new' });
    expect(mk(a).getAllMailboxes.mock.calls.length + mk(a).getMailboxes.mock.calls.length).toBe(before.mailboxes);
    expectNothingOfAOnScreen();
  });

  it('folder move: A’s folder list is not re-read into B', async () => {
    useEmailStore.setState({ mailboxes: [folder('inbox', 'inbox', 'A-Inbox'), folder('work', undefined, 'A-Work')] });
    const before = await answerAfterSwitch('updateMailbox', () => useEmailStore.getState().moveMailbox(a, 'work', 'inbox'));
    expect(mk(a).getAllMailboxes.mock.calls.length + mk(a).getMailboxes.mock.calls.length).toBe(before.mailboxes);
    expectNothingOfAOnScreen();
  });

  it('not spam: A’s list and folders are not loaded into B', async () => {
    const before = await answerAfterSwitch('undoSpam', () => useEmailStore.getState().undoSpam(a, 'x'));
    expect(mk(a).getEmails.mock.calls.length).toBe(before.emails);
    expectNothingOfAOnScreen();
  });

  it('batch move: A’s list is not reloaded into B', async () => {
    useEmailStore.setState({ selectedMailbox: 'inbox', emails: [row('x')], selectedEmailKeys: new Set([emailKeyFor(row('x'))]), mailboxes: [folder('inbox', 'inbox', 'A-Inbox'), folder('archive', 'archive', 'A-Archive')] });
    const before = await answerAfterSwitch('batchMoveEmails', () => useEmailStore.getState().batchMoveToMailbox(a, 'archive'));
    expect(mk(a).getEmails.mock.calls.length).toBe(before.emails);
    expectNothingOfAOnScreen();
  });

  it('scheduled send cancelled: A’s scheduled list is not read into B', async () => {
    const before = await answerAfterSwitch('cancelEmailSubmission', () => useEmailStore.getState().cancelScheduledEmail(a, 'sub-1'));
    expect(mk(a).getScheduledEmails.mock.calls.length).toBe(before.scheduled);
  });

  it('batch tag: A’s tag counts are not read into B', async () => {
    useEmailStore.setState({ selectedMailbox: 'inbox', emails: [row('x')], selectedEmailKeys: new Set([emailKeyFor(row('x'))]) });
    const before = await answerAfterSwitch('batchUpdateKeywords', () => useEmailStore.getState().batchSetTag(a, 'work', true));
    expect(mk(a).getTagCounts.mock.calls.length).toBe(before.tags);
  });

  it('aggregate archive: A’s folder list is not re-read into B', async () => {
    const stamped = row('x', { sourceClientAccountId: 'login-a', sourceAccountId: 'me' });
    useEmailStore.setState({
      isUnifiedView: true, unifiedRole: 'inbox', selectedMailbox: '__unified_inbox__',
      emails: [stamped], selectedEmailKeys: new Set([emailKeyFor(stamped)]),
      accountMailboxes: { 'login-a|me': [folder('inbox', 'inbox', 'A-Inbox'), folder('archive', 'archive', 'A-Archive')] },
    });
    mk(a).getMailboxes.mockResolvedValue([
      { ...folder('inbox', 'inbox', 'A-Inbox'), accountId: 'me' },
      { ...folder('archive', 'archive', 'A-Archive'), accountId: 'me' },
    ]);
    const before = await answerAfterSwitch('batchArchiveEmails', () => useEmailStore.getState().batchArchive(a));
    expect(mk(a).getMailboxes.mock.calls.length + mk(a).getAllMailboxes.mock.calls.length).toBe(before.mailboxes);
    expectNothingOfAOnScreen();
  });
});

describe('what outlives an account switch', () => {
  const pending = { submissionId: 's1', sendAt: '2026-12-11T10:00:00Z', isSmime: false };

  it('a reschedule that answers after a switch moves the Undo to the new submission', async () => {
    useEmailStore.setState({ pendingUndoSend: pending });
    mk(a).rescheduleEmailSubmission = vi.fn();
    await answerAfterSwitch('rescheduleEmailSubmission',
      () => useEmailStore.getState().rescheduleScheduledEmail(a, 's1', 'e1', 'id-1', '2026-12-11T12:00:00Z'),
      { emailSubmissionId: 's2', sendAt: '2026-12-11T12:00:00Z' });
    expect(useEmailStore.getState().pendingUndoSend).toMatchObject({ submissionId: 's2', sendAt: '2026-12-11T12:00:00Z' });
  });

  it('a cancel that answers after a switch ends the Undo of the cancelled send', async () => {
    useEmailStore.setState({ pendingUndoSend: pending });
    await answerAfterSwitch('cancelEmailSubmission', () => useEmailStore.getState().cancelScheduledEmail(a, 's1'));
    expect(useEmailStore.getState().pendingUndoSend).toBeNull();
  });

  it('emptying the unified Trash zeroes the previous login’s folder in its own list after a switch', async () => {
    mk(a).emptyMailbox = vi.fn();
    const trash = { ...folder('trash', 'trash', 'A-Trash'), totalEmails: 4 };
    const account = { accountId: 'login-a', accountLabel: 'A', client: a, mailboxes: [trash], clientAccountId: 'login-a', jmapAccountId: 'me', isShared: false };
    useEmailStore.setState({ mailboxes: [trash], accountMailboxes: { 'login-a': [trash] } });
    await answerAfterSwitch('emptyMailbox', () => useEmailStore.getState().emptyUnifiedMailbox([account] as never, 'trash'), 4);
    const s = useEmailStore.getState();
    expect(s.accountMailboxes['login-a'][0].totalEmails).toBe(0);
    expect(s.mailboxes.map((m) => m.name)).toEqual(['B-Inbox']);
  });
});
