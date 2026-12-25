import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import { resolveSelectedEmails } from '@/stores/email/source-batches';
import { useAuthStore } from '../auth-store';
import { mergeRetainedRows } from '@/stores/email/retained-rows';
import { emailKeyFor, threadKeyFor } from '@/lib/thread-utils';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useSettingsStore } from '@/stores/settings-store';

/**
 * Batch actions over a selection that holds a namesake: the same email id in
 * two accounts of the unified view. Each action must reach the account of the
 * row that was ticked, through that account's client, and leave the other
 * account's message alone.
 */
const twin = (account: string, overrides: Partial<Email> = {}): Email => ({
  id: 'eiaaaabc', threadId: 'taaaabc', blobId: `blob-${account}`,
  mailboxIds: { [`inbox-${account}`]: true }, keywords: {},
  from: [{ email: `someone@${account}` }], to: [], subject: account,
  receivedAt: '2026-09-19T08:00:00Z', size: 42, preview: '', hasAttachment: false,
  sourceClientAccountId: account, sourceAccountId: account,
  ...overrides,
} as unknown as Email);

const mailbox = (overrides: Partial<Mailbox>): Mailbox => ({
  id: 'inbox', name: 'Inbox', sortOrder: 0,
  totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
  myRights: {
    mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true,
    maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
  },
  isSubscribed: true, isShared: false,
  ...overrides,
} as Mailbox);

const makeClient = (mailboxes: Mailbox[]) => ({
  batchDeleteEmails: vi.fn().mockResolvedValue(undefined),
  batchMoveEmails: vi.fn().mockResolvedValue(undefined),
  batchMarkAsRead: vi.fn().mockResolvedValue(undefined),
  getMailboxes: vi.fn().mockResolvedValue(mailboxes),
}) as unknown as IJMAPClient & Record<string, ReturnType<typeof vi.fn>>;

const a = twin('account-a');
const b = twin('account-b');
let clientA: ReturnType<typeof makeClient>;
let clientB: ReturnType<typeof makeClient>;

beforeEach(() => {
  useSettingsStore.setState({ deleteAction: 'trash' } as never);
  const trashA = mailbox({ id: 'trash-a', name: 'Trash', role: 'trash', accountId: 'account-a' });
  const trashB = mailbox({ id: 'trash-b', name: 'Trash', role: 'trash', accountId: 'account-b' });
  clientA = makeClient([trashA]);
  clientB = makeClient([trashB]);
  useAuthStore.setState({
    activeAccountId: 'account-a',
    client: clientA,
    getClientForAccount: (id: string) =>
      (id === 'account-a' ? clientA : id === 'account-b' ? clientB : undefined) as never,
  } as never);
  useEmailStore.setState({
    isUnifiedView: true,
    selectedMailbox: '',
    selectedKeyword: null,
    emails: [a, b],
    threadEmailsCache: new Map(),
    selectedEmailKeys: new Set(),
    lastSelectedEmailKey: null,
    mailboxes: [],
    accountMailboxes: {
      'account-a': [trashA],
      'account-b': [trashB],
    },
    error: null,
  });
});

describe('batch actions with a namesake in another account', () => {
  it('permanently deletes only the ticked account copy', async () => {
    useEmailStore.getState().toggleEmailSelection(b);
    useSettingsStore.setState({ deleteAction: 'permanent' } as never);
    await useEmailStore.getState().batchDelete(clientA);

    expect(clientB.batchDeleteEmails).toHaveBeenCalledWith(['eiaaaabc'], 'account-b');
    expect(clientA.batchDeleteEmails).not.toHaveBeenCalled();
    expect(useEmailStore.getState().emails.map(e => e.sourceAccountId)).toEqual(['account-a']);
  });

  it('moves only the ticked account copy to its own trash', async () => {
    useEmailStore.getState().toggleEmailSelection(b);
    await useEmailStore.getState().batchDelete(clientA);

    expect(clientB.batchMoveEmails).toHaveBeenCalledWith(['eiaaaabc'], 'trash-b', 'account-b', false);
    expect(clientA.batchMoveEmails).not.toHaveBeenCalled();
    expect(useEmailStore.getState().emails.map(e => e.sourceAccountId)).toEqual(['account-a']);
  });

  it('keeps the namesake whose account has no trash when the other one moved', async () => {
    vi.mocked(clientA.getMailboxes).mockResolvedValue([]);
    useEmailStore.setState({
      accountMailboxes: {
        'account-a': [],
        'account-b': [mailbox({ id: 'trash-b', name: 'Trash', role: 'trash', accountId: 'account-b' })],
      },
    });
    useEmailStore.getState().selectAllEmails();
    await useEmailStore.getState().batchDelete(clientA);

    expect(clientB.batchMoveEmails).toHaveBeenCalledTimes(1);
    expect(clientA.batchMoveEmails).not.toHaveBeenCalled();
    const state = useEmailStore.getState();
    expect(state.emails.map(e => e.sourceAccountId)).toEqual(['account-a']);
    expect(state.error).toMatch(/trash folder missing/);
  });

  it('marks only the ticked account copy read', async () => {
    useEmailStore.getState().toggleEmailSelection(b);
    await useEmailStore.getState().batchMarkAsRead(clientA, true);

    expect(clientB.batchMarkAsRead).toHaveBeenCalledWith(['eiaaaabc'], true, 'account-b');
    expect(clientA.batchMarkAsRead).not.toHaveBeenCalled();
    const [rowA, rowB] = useEmailStore.getState().emails;
    expect(rowA.keywords.$seen).toBeUndefined();
    expect(rowB.keywords.$seen).toBe(true);
  });

  it('marks a folder read without the messages of a folder with the same id elsewhere', async () => {
    const inbox = (account: string) => twin(account, { mailboxIds: { inbox: true } });
    Object.assign(clientA, { getAccountId: () => 'account-a', markMailboxAsRead: vi.fn().mockResolvedValue(1), getTagCounts: vi.fn().mockResolvedValue({}) });
    useEmailStore.setState({ emails: [inbox('account-a'), inbox('account-b')], mailboxes: [mailbox({ role: 'inbox', accountId: 'account-a' })] });
    await useEmailStore.getState().markMailboxAsRead(clientA, 'inbox');
    expect(useEmailStore.getState().emails.map((e) => e.keywords.$seen)).toEqual([true, undefined]);
  });

  it('copies the ticked account copy from its own account', async () => {
    const crossAccountMoveEmails = vi.fn().mockResolvedValue(undefined);
    useEmailStore.setState({ crossAccountMoveEmails });
    await useEmailStore.getState().copyEmailsToAccount([b], 'account-c', 'dest');

    expect(crossAccountMoveEmails).toHaveBeenCalledTimes(1);
    const [bySource, , , , sourceJmap] = crossAccountMoveEmails.mock.calls[0];
    expect([...bySource]).toEqual([['account-b', ['eiaaaabc']]]);
    expect(sourceJmap).toBe('account-b');
  });
});

describe('a conversation with a namesake in another account', () => {
  const member = (account: string) => twin(account, { id: 'member' });

  it('moves only its own rows', async () => {
    const archive = mailbox({ id: 'archive-a', role: 'archive', accountId: 'account-a' });
    const inbox = mailbox({ id: 'inbox-account-a', role: 'inbox', accountId: 'account-a' });
    Object.assign(clientA, {
      getThread: vi.fn(async () => ({ id: a.threadId, emailIds: [a.id, 'member'] })),
      getEmailFields: vi.fn(async (ids: string[]) => ids.map((id) => ({ id, mailboxIds: a.mailboxIds, keywords: {} }))),
    });
    useEmailStore.setState({
      emails: [a, member('account-a'), b, member('account-b')], unifiedRole: 'inbox',
      mailboxes: [inbox, archive], selectedEmail: b, selectedEmailKeys: new Set([emailKeyFor(b)]),
    });
    await useEmailStore.getState().moveThreadToMailbox(clientA, a.id, 'archive-a', emailKeyFor(a));

    expect(clientA.batchMoveEmails).toHaveBeenCalledTimes(1);
    const state = useEmailStore.getState();
    expect(state.emails).toEqual([b, member('account-b')]);
    expect(state.selectedEmail).toBe(b);
    expect([...state.selectedEmailKeys]).toEqual([emailKeyFor(b)]);
  });

  it('is read on its own', async () => {
    useEmailStore.setState({ selectedEmail: b });
    await useEmailStore.getState().markThreadAsRead(clientA, threadKeyFor(a));
    const state = useEmailStore.getState();
    expect(state.emails.map((e) => e.keywords.$seen)).toEqual([true, undefined]);
    expect(state.selectedEmail?.keywords.$seen).toBeUndefined();
  });

  it('keeps its row read in the Unread view, beside the other one that is still listed', () => {
    const read = { ...a, keywords: { $seen: true } };
    expect(mergeRetainedRows([read, b], [b], new Set([emailKeyFor(a)]))).toEqual([read, b]);
  });
});

describe('selection reaching expanded thread members', () => {
  const row = { ...a, id: 'row', threadId: 'thr' } as Email;
  const member = { ...a, id: 'member', threadId: 'thr' } as Email;

  it('resolves a ticked member that is not a list row, once', () => {
    const state = {
      emails: [row],
      threadEmailsCache: new Map([['k', [row, member]]]),
      selectedEmailKeys: new Set([emailKeyFor(row), emailKeyFor(member)]),
    };
    expect(resolveSelectedEmails(state).map(e => e.id)).toEqual(['row', 'member']);
  });

  it('deletes a ticked member that lives outside the list', async () => {
    useEmailStore.setState({
      emails: [row],
      threadEmailsCache: new Map([['account-a/account-a:thr', [row, member]]]),
      selectedEmailKeys: new Set([emailKeyFor(member)]),
    });
    useSettingsStore.setState({ deleteAction: 'permanent' } as never);
    await useEmailStore.getState().batchDelete(clientA);

    expect(clientA.batchDeleteEmails).toHaveBeenCalledWith(['member'], 'account-a');
  });

  it('tags such a member, and takes the tag off again', async () => {
    const cached = () => useEmailStore.getState().threadEmailsCache.get('account-a/account-a:thr')![1].keywords;
    const batchUpdateKeywords = vi.fn().mockResolvedValue(undefined);
    Object.assign(clientA, { batchUpdateKeywords, getTagCounts: vi.fn().mockResolvedValue({}) });
    useEmailStore.setState({
      emails: [row],
      threadEmailsCache: new Map([['account-a/account-a:thr', [row, member]]]),
      selectedEmailKeys: new Set([emailKeyFor(member)]),
    });
    await useEmailStore.getState().batchSetTag(clientA, 'work', true);
    expect(cached()).toEqual({ '$label:work': true });
    await useEmailStore.getState().batchSetTag(clientA, 'work', false);
    expect(batchUpdateKeywords).toHaveBeenCalledTimes(2);
    expect(cached()).toEqual({});
  });

  it('shows such a member as read once its folder is marked read', async () => {
    Object.assign(clientA, { getAccountId: () => 'account-a', markMailboxAsRead: vi.fn().mockResolvedValue(1), getTagCounts: vi.fn().mockResolvedValue({}) });
    useEmailStore.setState({
      emails: [row], mailboxes: [mailbox({ id: 'inbox-account-a', role: 'inbox', accountId: 'account-a' })],
      threadEmailsCache: new Map([['account-a/account-a:thr', [row, member]]]),
    });
    await useEmailStore.getState().markMailboxAsRead(clientA, 'inbox-account-a');
    expect(useEmailStore.getState().threadEmailsCache.get('account-a/account-a:thr')!.map((e) => e.keywords.$seen)).toEqual([true, true]);
  });
});
