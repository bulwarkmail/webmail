import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Every list the unified and cross views load passes the plugins'
// onEmailsFetched, as a folder's list does.

const { fetchCrossViewMock, fetchUnifiedMock } = vi.hoisted(() => ({
  fetchCrossViewMock: vi.fn(),
  fetchUnifiedMock: vi.fn(),
}));

vi.mock('@/lib/unified-mailbox', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/unified-mailbox')>();
  return { ...actual, fetchCrossViewEmails: fetchCrossViewMock, fetchUnifiedEmails: fetchUnifiedMock };
});

import { useEmailStore } from '../email-store';
import { useSettingsStore } from '../settings-store';
import { useAuthStore } from '../auth-store';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import type { Email, Mailbox } from '@/lib/jmap/types';

const makeEmail = (id: string): Email => ({
  id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: {}, subject: id,
  receivedAt: '2026-08-13T10:00:00Z', from: [], to: [], preview: '', hasAttachment: false, size: 1,
  sourceClientAccountId: 'login-a', sourceAccountId: 'a',
}) as unknown as Email;

const page = (...ids: string[]) => ({ emails: ids.map(makeEmail), hasMore: true, total: 10, errors: new Map() });

beforeEach(() => {
  vi.clearAllMocks();
  useSettingsStore.setState({ emailsPerPage: 25 });
  useEmailStore.setState({ emails: [], isUnifiedView: false, unifiedRole: null, crossView: null, isLoadingMore: false });
  emailHooks.onEmailsFetched.register('t', ((emails: Email[]) =>
    emails.map((e) => ({ ...e, subject: `${e.subject} (seen by plugin)` }))) as never);
});

afterEach(() => clearAllHooks());

const subjects = () => useEmailStore.getState().emails.map((e) => e.subject);

describe('onEmailsFetched in the unified and cross views', () => {
  it('runs for the unified view', async () => {
    fetchUnifiedMock.mockResolvedValue(page('u1'));
    await useEmailStore.getState().fetchUnifiedEmails([], 'inbox');
    expect(subjects()).toEqual(['u1 (seen by plugin)']);
  });

  it('runs for the next unified page', async () => {
    fetchUnifiedMock.mockResolvedValueOnce(page('u1')).mockResolvedValueOnce(page('u2'));
    await useEmailStore.getState().fetchUnifiedEmails([], 'inbox');
    await useEmailStore.getState().loadMoreUnifiedEmails([]);
    expect(subjects()).toEqual(['u1 (seen by plugin)', 'u2 (seen by plugin)']);
  });

  it('runs for a cross view', async () => {
    fetchCrossViewMock.mockResolvedValue(page('c1'));
    await useEmailStore.getState().fetchCrossView([], 'unread');
    expect(subjects()).toEqual(['c1 (seen by plugin)']);
  });

  it('runs for a refresh of the view', async () => {
    fetchUnifiedMock.mockResolvedValue(page('u1'));
    await useEmailStore.getState().fetchUnifiedEmails([], 'inbox');
    useEmailStore.setState({ selectedMailbox: '__unified_inbox__' });
    fetchUnifiedMock.mockResolvedValue(page('u1', 'u0'));
    await useEmailStore.getState().refreshCurrentMailbox({} as never);
    expect(subjects()).toEqual(['u1 (seen by plugin)', 'u0 (seen by plugin)']);
  });
});

describe('another account’s message with a listed id', () => {
  const fromB = (id: string) => ({ ...makeEmail(id), sourceClientAccountId: 'login-b', sourceAccountId: 'b' }) as Email;
  const ids = () => useEmailStore.getState().emails.map((e) => `${e.sourceClientAccountId}:${e.id}`);

  it('is a row of its own on the next unified page', async () => {
    fetchUnifiedMock.mockResolvedValueOnce(page('u1')).mockResolvedValueOnce({ ...page(), emails: [fromB('u1')] });
    await useEmailStore.getState().fetchUnifiedEmails([], 'inbox');
    await useEmailStore.getState().loadMoreUnifiedEmails([]);
    expect(ids()).toEqual(['login-a:u1', 'login-b:u1']);
  });

  it('is a row of its own when the list loads more', async () => {
    fetchUnifiedMock.mockResolvedValueOnce(page('u1')).mockResolvedValueOnce({ ...page(), emails: [fromB('u1')] });
    await useEmailStore.getState().fetchUnifiedEmails([], 'inbox');
    await useEmailStore.getState().loadMoreEmails({} as never);
    expect(ids()).toEqual(['login-a:u1', 'login-b:u1']);
  });
});

describe('a page that waits on a slow plugin', () => {
  let release: (() => void) | undefined;
  const slowPlugin = () => {
    release = undefined;
    emailHooks.onEmailsFetched.register('slow', ((emails: Email[]) =>
      new Promise((r) => { release = () => r(emails); })) as never);
  };
  const ids = () => useEmailStore.getState().emails.map((e) => e.id);

  it('lists a row a refresh brought meanwhile once (unified page)', async () => {
    fetchUnifiedMock.mockResolvedValueOnce(page('u1')).mockResolvedValueOnce(page('u2'));
    await useEmailStore.getState().fetchUnifiedEmails([], 'inbox');
    slowPlugin();
    const more = useEmailStore.getState().loadMoreUnifiedEmails([]);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    useEmailStore.setState({ emails: [...useEmailStore.getState().emails, makeEmail('u2')] });
    release!();
    await more;
    expect(ids()).toEqual(['u1', 'u2']);
  });

  it('keeps what a refresh brought meanwhile (list in a unified view)', async () => {
    fetchUnifiedMock.mockResolvedValueOnce(page('u1')).mockResolvedValueOnce(page('u2'));
    await useEmailStore.getState().fetchUnifiedEmails([], 'inbox');
    slowPlugin();
    const more = useEmailStore.getState().loadMoreEmails({} as never);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    useEmailStore.setState({ emails: [...useEmailStore.getState().emails, makeEmail('u9'), makeEmail('u2')] });
    release!();
    await more;
    expect(ids()).toEqual(['u1', 'u9', 'u2']);
  });

  it('keeps a row deleted meanwhile out of a folder', async () => {
    const plain = (id: string) => ({ ...makeEmail(id), sourceClientAccountId: undefined, sourceAccountId: undefined }) as Email;
    const client = {
      getAccountId: () => 'me',
      getEmails: vi.fn().mockResolvedValue({ emails: [plain('e3')], hasMore: false, total: 3 }),
      getThreads: vi.fn().mockResolvedValue([]),
    };
    useAuthStore.setState({ activeAccountId: 'login-a', client, getClientForAccount: () => client } as never);
    useEmailStore.setState({
      selectedMailbox: 'inbox', mailboxes: [{ id: 'inbox', name: 'Inbox', role: 'inbox' } as Mailbox],
      emails: [plain('e1'), plain('e2')], hasMoreEmails: true, totalEmails: 3,
      searchQuery: '', selectedKeyword: null, viewingAccountId: null, retainedInViewIds: new Set(), unreadSection: null,
    });
    slowPlugin();
    const more = useEmailStore.getState().loadMoreEmails(client as never);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    // The user deletes e1 while the plugin works on the page.
    useEmailStore.setState({ emails: useEmailStore.getState().emails.filter((e) => e.id !== 'e1') });
    release!();
    await more;
    expect(ids()).toEqual(['e2', 'e3']);
  });
});

describe('a unified page that arrives after the user left the view', () => {
  it('is not added to the folder opened meanwhile', async () => {
    fetchUnifiedMock.mockResolvedValueOnce(page('u1'));
    await useEmailStore.getState().fetchUnifiedEmails([], 'inbox');
    let answer!: (value: unknown) => void;
    fetchUnifiedMock.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    const more = useEmailStore.getState().loadMoreUnifiedEmails([]);
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
    // The user opens a folder of their own.
    useEmailStore.getState().exitUnifiedView();
    useEmailStore.setState({ selectedMailbox: 'inbox', emails: [makeEmail('f1')] });
    answer(page('u2'));
    await more;
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['f1']);
  });
});
