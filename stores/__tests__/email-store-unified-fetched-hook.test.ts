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
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import type { Email } from '@/lib/jmap/types';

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
