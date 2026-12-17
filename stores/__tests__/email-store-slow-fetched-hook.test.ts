import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A slow plugin's onEmailsFetched doesn't hold a list: the rows show after
// LIST_HOOK_BUDGET_MS at most, and the plugins' rows replace them when the
// chain is done. The chain keeps its order: each handler works on what the
// one before made.

const { fetchUnifiedMock } = vi.hoisted(() => ({ fetchUnifiedMock: vi.fn() }));
vi.mock('@/lib/unified-mailbox', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/unified-mailbox')>();
  return { ...actual, fetchUnifiedEmails: fetchUnifiedMock };
});

import { useEmailStore } from '../email-store';
import { useSettingsStore } from '../settings-store';
import { LIST_HOOK_BUDGET_MS } from '../email/scheduled';
import { beginEmailListRequest } from '../email/list-requests';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import type { Email } from '@/lib/jmap/types';

const makeEmail = (id: string): Email => ({
  id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: {}, subject: id,
  receivedAt: '2026-08-13T10:00:00Z', from: [], to: [], preview: '', hasAttachment: false, size: 1,
  sourceClientAccountId: 'login-a', sourceAccountId: 'a',
}) as unknown as Email;
const page = (...ids: string[]) => ({ emails: ids.map(makeEmail), hasMore: false, total: ids.length, errors: new Map() });
const subjects = () => useEmailStore.getState().emails.map((e) => e.subject);

let release!: () => void;
beforeEach(() => {
  vi.clearAllMocks();
  useSettingsStore.setState({ emailsPerPage: 25 });
  useEmailStore.setState({ emails: [], isUnifiedView: false, unifiedRole: null, crossView: null, isLoadingMore: false });
  // A fast plugin first, then one that takes as long as the test says.
  emailHooks.onEmailsFetched.register('fast', ((emails: Email[]) => emails.map((e) => ({ ...e, subject: `${e.subject} +fast` }))) as never);
  emailHooks.onEmailsFetched.register('slow', ((emails: Email[]) => new Promise((resolve) => {
    release = () => resolve(emails.filter((e) => e.id !== 'hidden').map((e) => ({ ...e, subject: `${e.subject} +slow` })));
  })) as never);
});
afterEach(() => clearAllHooks());

describe('a slow onEmailsFetched', () => {
  it('shows the rows within the budget, as the plugins done by then made them', async () => {
    fetchUnifiedMock.mockResolvedValue(page('a', 'hidden'));
    const t0 = Date.now();
    await useEmailStore.getState().fetchUnifiedEmails([], 'inbox');
    expect(Date.now() - t0).toBeLessThan(LIST_HOOK_BUDGET_MS + 1000);
    expect(subjects()).toEqual(['a +fast', 'hidden +fast']);
  });

  it("puts the chain's rows in place when it is done, the slow plugin working on the fast one's", async () => {
    fetchUnifiedMock.mockResolvedValue(page('a', 'hidden'));
    await useEmailStore.getState().fetchUnifiedEmails([], 'inbox');
    release();
    await vi.waitFor(() => expect(subjects()).toEqual(['a +fast +slow']));
  });

  // The Scheduled folder waited for the whole chain, however long it took.
  it('holds the Scheduled folder no longer than the others', async () => {
    const scheduled = (id: string) => ({ ...makeEmail(id), scheduledSendAt: '2026-12-24T08:00:00Z', emailSubmissionId: `s-${id}`, scheduledIdentityId: 'i', scheduledUndoStatus: 'pending', isScheduled: true, isSmimeScheduled: false });
    const client = {
      getAccountId: () => 'a',
      getScheduledEmails: vi.fn(async () => ({ emails: [scheduled('a'), scheduled('hidden')], total: 2, hasMore: false, nextPosition: 2, totalByAccount: {} })),
    };
    useEmailStore.setState({ undoHolds: new Map(), scheduledEmails: [] } as never);
    const scheduledSubjects = () => useEmailStore.getState().scheduledEmails.map((e) => e.subject);
    const t0 = Date.now();
    await useEmailStore.getState().fetchScheduledEmails(client as never);
    expect(Date.now() - t0).toBeLessThan(LIST_HOOK_BUDGET_MS + 1000);
    expect(scheduledSubjects()).toEqual(['a +fast', 'hidden +fast']);
    release();
    await vi.waitFor(() => expect(scheduledSubjects()).toEqual(['a +fast +slow']));
  });

  // The answer is for the list it was asked about: one the user left (and
  // perhaps came back to) gets its rows from the next fetch.
  it('drops the late rows once the user went to another list', async () => {
    fetchUnifiedMock.mockResolvedValue(page('a', 'hidden'));
    await useEmailStore.getState().fetchUnifiedEmails([], 'inbox');
    beginEmailListRequest();
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(subjects()).toEqual(['a +fast', 'hidden +fast']);
  });

  it('leaves a row alone that changed since it was shown', async () => {
    fetchUnifiedMock.mockResolvedValue(page('a', 'b'));
    await useEmailStore.getState().fetchUnifiedEmails([], 'inbox');
    // The server says something new about b before the plugin is done.
    useEmailStore.setState((s) => ({ emails: s.emails.map((e) => (e.id === 'b' ? { ...e, subject: 'b (newer)' } : e)) }));
    release();
    await vi.waitFor(() => expect(subjects()).toContain('a +fast +slow'));
    expect(subjects()).toEqual(['a +fast +slow', 'b (newer)']);
  });
});
