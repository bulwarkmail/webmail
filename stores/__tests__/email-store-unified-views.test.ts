import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '@/stores/email-store';
import { ArchiveMailboxNotFoundError } from '@/stores/email/archive';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { ArchiveEmailsError } from '@/lib/jmap/archive-error';
import { runBatchEmailAction } from '@/lib/email-action-toast';
import { toast } from '@/stores/toast-store';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { emailKeyFor, threadKeyFor } from '@/lib/thread-utils';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { UNIFIED_INBOX, UNIFIED_MAILBOX_IDS, CROSS_ALL, CROSS_UNREAD, CROSS_STARRED } from '@/lib/jmap/types';
import { useAccountStore } from '@/stores/account-store';
import { usePolicyStore } from '@/stores/policy-store';
import { buildUnifiedAccountClients, invalidateUnifiedMailboxes, unifiedScopeOptions } from '@/stores/email/account-clients';
import { LIST_HOOK_BUDGET_MS } from '@/stores/email/scheduled';
import { beginEmailListRequest } from '@/stores/email/list-requests';
import { useMessageListTabsStore } from '@/stores/message-list-tabs-store';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// The unified and cross-account views: bulk archive across owners, loading
// and refreshing their lists, rows kept in view and slow list plugins.

// The views load through lib/unified-mailbox and build their account list in
// stores/email/account-clients. Each block stands in for the loaders it
// controls and leaves the others real.
const unifiedMailbox = vi.hoisted(() => ({
  build: vi.fn(), cross: vi.fn(), unified: vi.fn(),
  actual: null as null | typeof import('@/lib/unified-mailbox'),
  actualClients: null as null | typeof import('@/stores/email/account-clients'),
}));
vi.mock('@/lib/unified-mailbox', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/unified-mailbox')>();
  unifiedMailbox.actual = actual;
  return {
    ...actual,
    fetchCrossViewEmails: unifiedMailbox.cross,
    fetchUnifiedEmails: unifiedMailbox.unified,
  };
});
vi.mock('@/stores/email/account-clients', async (importActual) => {
  const actual = await importActual<typeof import('@/stores/email/account-clients')>();
  unifiedMailbox.actualClients = actual;
  return {
    ...actual,
    buildUnifiedAccountClients: unifiedMailbox.build,
  };
});

/** Replaces the named loaders with bare stand-ins (the account list with an empty one) and restores the rest. */
function standIn(replaced: Array<'build' | 'cross' | 'unified'>) {
  const actual = unifiedMailbox.actual!;
  const actualClients = unifiedMailbox.actualClients!;
  const real = {
    build: actualClients.buildUnifiedAccountClients,
    cross: actual.fetchCrossViewEmails,
    unified: actual.fetchUnifiedEmails,
  };
  for (const name of ['build', 'cross', 'unified'] as const) {
    unifiedMailbox[name].mockReset();
    if (!replaced.includes(name)) unifiedMailbox[name].mockImplementation(real[name] as never);
  }
  if (replaced.includes('build')) unifiedMailbox.build.mockImplementation(async () => []);
}

/** Every block starts from fresh stores, hooks and caches, as a test file of its own would. */
function freshStores() {
  vi.useRealTimers();
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  useMessageListTabsStore.setState(useMessageListTabsStore.getInitialState(), true);
  clearAllHooks();
  forgetFolderLists();
  invalidateUnifiedMailboxes();
  localStorage.clear();
}

describe('bulk archive', () => {
  beforeAll(freshStores);

  const { unified: fetchUnifiedMock, cross: fetchCrossViewMock } = unifiedMailbox;
  beforeAll(() => standIn(['unified', 'cross']));

  const originalRefresh = useEmailStore.getState().refreshCurrentMailbox;

  const mailbox = (owner: string, role: 'inbox' | 'archive', shared = false) => ({
    id: shared ? `${owner}:${role}` : `${owner}-${role}`,
    originalId: shared ? role : undefined,
    accountId: owner, role, name: role,
    isShared: shared,
    myRights: { mayReadItems: true, mayAddItems: true },
  }) as Mailbox;

  const email = (id: string, owner: string, login = 'login-a') => ({
    id, threadId: `thread-${id}`, receivedAt: '2026-09-01T12:00:00Z',
    sourceClientAccountId: login, sourceAccountId: owner,
    mailboxIds: { inbox: true }, keywords: {}, size: 100, hasAttachment: false,
  }) as Email;

  const NO_ARCHIVE = new ArchiveMailboxNotFoundError().message;

  /**
   * A bulk archive that archived some groups resolves and reports the others
   * through `error`, which runBatchEmailAction toasts; it throws only when
   * nothing was archived.
   */
  async function archivedPartly(client: IJMAPClient, error: string | RegExp): Promise<void> {
    expect(await useEmailStore.getState().batchArchive(client)).toBe(true);
    expect(useEmailStore.getState().error).toMatch(error);
  }

  function makeClient(folders: Record<string, Mailbox[]>) {
    return makeClientDouble({
      batchArchiveEmails: vi.fn().mockResolvedValue(undefined),
      // Missing-folder fixtures leave the created Archive out of the reload,
      // exercising upstream's create-then-report-not-found behavior.
      createMailbox: vi.fn().mockResolvedValue({}),
      getMailboxes: vi.fn(async (owner: string) => folders[owner] ?? []),
      getAllMailboxes: vi.fn(async () => Object.values(folders).flat()),
      getAccountId: () => 'primary',
    });
  }

  describe('bulk archive ownership and reconciliation', () => {
    let client: IJMAPClient;
    let folders: Record<string, Mailbox[]>;
    let refresh: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      vi.clearAllMocks();
      clearAllHooks();
      folders = {
        primary: [mailbox('primary', 'inbox'), mailbox('primary', 'archive')],
        shared: [mailbox('shared', 'inbox', true), mailbox('shared', 'archive', true)],
      };
      client = makeClient(folders);
      useAuthStore.setState({
        activeAccountId: 'login-a',
        getClientForAccount: (id: string) => id === 'login-a' ? client as never : undefined,
      });
      useSettingsStore.setState({ archiveMode: 'single' });
      useEmailStore.setState({
        emails: [email('primary-email', 'primary'), email('shared-email', 'shared')],
        selectedEmailKeys: new Set([emailKeyFor(email('primary-email', 'primary')), emailKeyFor(email('shared-email', 'shared'))]),
        selectedEmail: email('primary-email', 'primary'),
        selectedMailbox: '__unified_inbox__', viewingAccountId: null,
        isUnifiedView: true, unifiedRole: 'inbox', crossView: null,
        mailboxes: Object.values(folders).flat(), accountMailboxes: { ...folders },
        unifiedScope: [], error: null, isLoading: false,
        selectedKeyword: null, searchQuery: '', totalEmails: 2,
        threadEmailsCache: new Map(), expandedThreadIds: new Set(), retainedInViewIds: new Set(),
      });
      refresh = vi.spyOn(useEmailStore.getState(), 'refreshCurrentMailbox').mockResolvedValue();
    });

    afterEach(() => {
      clearAllHooks();
      vi.restoreAllMocks();
      useEmailStore.setState({ refreshCurrentMailbox: originalRefresh });
    });

    it('routes primary and shared IDs separately to each owner’s Archive', async () => {
      await useEmailStore.getState().batchArchive(client);

      expect(client.batchArchiveEmails).toHaveBeenCalledTimes(2);
      expect(client.batchArchiveEmails).toHaveBeenCalledWith(
        [{ id: 'primary-email', receivedAt: expect.any(String) }],
        'primary-archive', 'single', expect.any(Array), 'primary',
      );
      expect(client.batchArchiveEmails).toHaveBeenCalledWith(
        [{ id: 'shared-email', receivedAt: expect.any(String) }],
        'archive', 'single', expect.any(Array), 'shared',
      );
      expect(useEmailStore.getState().emails).toEqual([]);
      expect(useEmailStore.getState().selectedEmailKeys.size).toBe(0);
      expect(useEmailStore.getState().selectedEmail).toBeNull();
      expect(refresh).toHaveBeenCalledOnce();
    });

    it('skips prohibited owner Archive creation while reconciling the valid primary group', async () => {
      folders.shared = [mailbox('shared', 'inbox', true)];
      const getAccountCapability = vi.fn((_capability: string, owner?: string) => ({
        mayCreateTopLevelMailbox: owner !== 'shared',
      }));
      Object.assign(client, { getAccountCapability });
      const failed = useEmailStore.getState().emails[1];

      await archivedPartly(client, NO_ARCHIVE);

      expect(getAccountCapability).toHaveBeenCalledWith('urn:ietf:params:jmap:mail', 'shared');
      expect(client.createMailbox).not.toHaveBeenCalled();
      expect(client.batchArchiveEmails).toHaveBeenCalledTimes(1);
      expect(vi.mocked(client.batchArchiveEmails).mock.calls[0][4]).toBe('primary');
      expect(useEmailStore.getState().emails).toEqual([failed]);
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual([emailKeyFor(failed)]);
      expect(refresh).toHaveBeenCalledOnce();
    });

    it('uses an existing Archive despite prohibited top-level creation', async () => {
      const getAccountCapability = vi.fn(() => ({ mayCreateTopLevelMailbox: false }));
      Object.assign(client, { getAccountCapability });
      folders.shared[1].myRights.mayCreateChild = true;
      useSettingsStore.setState({ archiveMode: 'year' });

      await useEmailStore.getState().batchArchive(client);

      expect(client.createMailbox).not.toHaveBeenCalled();
      expect(getAccountCapability).not.toHaveBeenCalled();
      expect(client.batchArchiveEmails).toHaveBeenCalledWith(
        [{ id: 'shared-email', receivedAt: expect.any(String) }], 'archive', 'year',
        expect.arrayContaining([expect.objectContaining({ id: 'archive', myRights: expect.objectContaining({ mayCreateChild: true }) })]), 'shared',
      );
      expect(useEmailStore.getState().selectedEmailKeys.size).toBe(0);
    });

    it('uses the reaching client’s capability for equal owner IDs on different logins', async () => {
      const otherFolders = { primary: [mailbox('primary', 'inbox')] };
      const otherClient = makeClient(otherFolders);
      const deniedCapability = vi.fn(() => ({ mayCreateTopLevelMailbox: false }));
      const allowedCapability = vi.fn(() => ({ mayCreateTopLevelMailbox: true }));
      Object.assign(client, { getAccountCapability: deniedCapability });
      Object.assign(otherClient, { getAccountCapability: allowedCapability });
      folders.primary = [mailbox('primary', 'inbox')];
      vi.mocked(otherClient.createMailbox).mockImplementation(async () => {
        const archive = { ...mailbox('primary', 'archive'), id: 'other-archive' };
        otherFolders.primary.push(archive);
        return archive;
      });
      useAuthStore.setState({
        getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' ? otherClient : undefined) as never,
      });
      const failed = email('failed-email', 'primary');
      useEmailStore.setState({
        emails: [failed, email('other-email', 'primary', 'login-b')],
        selectedEmailKeys: new Set([emailKeyFor(failed), emailKeyFor(email('other-email', 'primary', 'login-b'))]),
      });

      await archivedPartly(client, NO_ARCHIVE);

      expect(deniedCapability).toHaveBeenCalledWith('urn:ietf:params:jmap:mail', 'primary');
      expect(allowedCapability).toHaveBeenCalledWith('urn:ietf:params:jmap:mail', 'primary');
      expect(client.createMailbox).not.toHaveBeenCalled();
      expect(client.batchArchiveEmails).not.toHaveBeenCalled();
      expect(otherClient.createMailbox).toHaveBeenCalledWith('Archive', undefined, 'primary', { role: 'archive' });
      expect(vi.mocked(otherClient.batchArchiveEmails).mock.calls[0][1]).toBe('other-archive');
      expect(useEmailStore.getState().emails).toEqual([failed]);
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual([emailKeyFor(failed)]);
    });

    it.each(['shared owner', 'different login'] as const)('retains a prohibited namesake’s selection, viewer, and thread after partial success: %s', async source => {
      const archived = email('same-email-id', 'primary');
      const failed = source === 'shared owner'
        ? email('same-email-id', 'shared') : email('same-email-id', 'primary', 'login-b');
      const deniedClient = source === 'shared owner' ? client : makeClient({ primary: [mailbox('primary', 'inbox')] });
      const getAccountCapability = vi.fn(() => ({ mayCreateTopLevelMailbox: false }));
      Object.assign(deniedClient, { getAccountCapability });
      if (source === 'shared owner') folders.shared = [mailbox('shared', 'inbox', true)];
      useAuthStore.setState({
        getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' ? deniedClient : undefined) as never,
      });
      useEmailStore.setState({
        emails: [archived, failed], selectedEmail: failed,
        selectedEmailKeys: new Set([emailKeyFor(archived), emailKeyFor(failed)]),
        threadEmailsCache: new Map([[threadKeyFor(archived), [archived]], [threadKeyFor(failed), [failed]]]),
        expandedThreadIds: new Set([threadKeyFor(archived), threadKeyFor(failed)]),
      });

      await archivedPartly(client, NO_ARCHIVE);

      expect(getAccountCapability).toHaveBeenCalledExactlyOnceWith('urn:ietf:params:jmap:mail', failed.sourceAccountId);
      expect(deniedClient.createMailbox).not.toHaveBeenCalled();
      expect(client.batchArchiveEmails).toHaveBeenCalledExactlyOnceWith(
        [{ id: archived.id, receivedAt: archived.receivedAt }], 'primary-archive', 'single', expect.any(Array), 'primary',
      );
      if (source === 'different login') expect(deniedClient.batchArchiveEmails).not.toHaveBeenCalled();
      const state = useEmailStore.getState();
      expect(state.emails).toEqual([failed]);
      expect([...state.selectedEmailKeys]).toEqual([emailKeyFor(failed)]);
      expect(state.selectedEmail).toBe(failed);
      expect([...state.threadEmailsCache]).toEqual([[threadKeyFor(failed), [failed]]]);
      expect([...state.expandedThreadIds]).toEqual([threadKeyFor(failed)]);
      expect(state.error).toMatch(/archive mailbox not found/i);
      expect(refresh).toHaveBeenCalledOnce();
    });

    it('creates each missing owner’s Archive independently', async () => {
      folders.primary = [mailbox('primary', 'inbox')];
      folders.shared = [mailbox('shared', 'inbox', true)];
      vi.mocked(client.createMailbox).mockImplementation(async (_name, _parent, owner) => {
        const archive = mailbox(owner!, 'archive', owner === 'shared');
        folders[owner!].push(archive);
        return archive;
      });

      await useEmailStore.getState().batchArchive(client);

      expect(client.createMailbox).toHaveBeenCalledTimes(2);
      expect(client.createMailbox).toHaveBeenCalledWith('Archive', undefined, 'primary', { role: 'archive' });
      expect(client.createMailbox).toHaveBeenCalledWith('Archive', undefined, 'shared', { role: 'archive' });
      expect(client.batchArchiveEmails).toHaveBeenCalledWith(
        [{ id: 'shared-email', receivedAt: expect.any(String) }], 'archive', 'single', expect.any(Array), 'shared',
      );
      expect(useEmailStore.getState().emails).toEqual([]);
      expect(useEmailStore.getState().accountMailboxes.shared.map(m => m.id)).toContain('shared:archive');
    });

    it('keeps other groups valid when an owner refuses Archive creation', async () => {
      folders.shared = [mailbox('shared', 'inbox', true)];
      vi.mocked(client.createMailbox).mockRejectedValue(new Error('Archive creation forbidden'));

      await archivedPartly(client, 'Archive creation forbidden');

      expect(client.createMailbox).toHaveBeenCalledWith('Archive', undefined, 'shared', { role: 'archive' });
      expect(client.batchArchiveEmails).toHaveBeenCalledTimes(1);
      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['shared-email']);
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual([emailKeyFor(email('shared-email', 'shared'))]);
      expect(refresh).toHaveBeenCalledOnce();
    });

    it('keeps the row selected when the move into a newly created Archive fails', async () => {
      folders.primary = [mailbox('primary', 'inbox')];
      useEmailStore.setState({ emails: [email('primary-email', 'primary')], selectedEmailKeys: new Set([emailKeyFor(email('primary-email', 'primary'))]) });
      vi.mocked(client.createMailbox).mockImplementation(async () => {
        const archive = mailbox('primary', 'archive');
        folders.primary.push(archive);
        return archive;
      });
      vi.mocked(client.batchArchiveEmails).mockRejectedValue(new Error('Email move forbidden'));

      await expect(useEmailStore.getState().batchArchive(client)).rejects.toThrow('Email move forbidden');

      expect(client.createMailbox).toHaveBeenCalledWith('Archive', undefined, 'primary', { role: 'archive' });
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual([emailKeyFor(email('primary-email', 'primary'))]);
      expect(refresh).not.toHaveBeenCalled();
    });

    it('groups stamped and unstamped rows of one owner and clears its stamped viewer', async () => {
      const unstamped = { ...email('own-email', 'primary'), sourceAccountId: undefined, sourceClientAccountId: undefined };
      useEmailStore.setState({
        emails: [unstamped, email('stamped-email', 'primary')],
        selectedEmail: email('own-email', 'primary'),
        selectedEmailKeys: new Set([emailKeyFor(unstamped), emailKeyFor(email('stamped-email', 'primary'))]),
        selectedMailbox: 'primary-inbox', isUnifiedView: false,
      });

      await useEmailStore.getState().batchArchive(client);

      expect(client.batchArchiveEmails).toHaveBeenCalledOnce();
      expect(vi.mocked(client.batchArchiveEmails).mock.calls[0][0].map(e => e.id)).toEqual(['own-email', 'stamped-email']);
      expect(useEmailStore.getState().selectedEmail).toBeNull();
    });

    it('passes bare shared folder and parent IDs for year subfolder reuse', async () => {
      folders.shared.push({ ...mailbox('shared', 'archive', true), id: 'shared:year', originalId: 'year', name: '2026', role: undefined, parentId: 'shared:archive' });
      useEmailStore.setState({
        emails: [email('shared-email', 'shared')], selectedEmailKeys: new Set([emailKeyFor(email('shared-email', 'shared'))]),
      });
      useSettingsStore.setState({ archiveMode: 'year' });

      await useEmailStore.getState().batchArchive(client);

      expect(vi.mocked(client.batchArchiveEmails).mock.calls[0][3]).toContainEqual(
        expect.objectContaining({ id: 'year', parentId: 'archive', accountId: 'shared' }),
      );
    });

    it('removes confirmed pinned retention without changing a failed message’s keywords or thread', async () => {
      const archived = { ...email('accepted', 'primary'), keywords: { $pinned: true } };
      const failed = { ...email('refused', 'primary'), threadId: archived.threadId, keywords: { $pinned: true, $seen: true } };
      useEmailStore.setState({
        emails: [archived, failed], selectedEmail: failed,
        selectedEmailKeys: new Set([emailKeyFor(archived), emailKeyFor(failed)]), retainedInViewIds: new Set([emailKeyFor(archived), emailKeyFor(failed)]),
        threadEmailsCache: new Map([[threadKeyFor(archived), [archived, failed]]]),
        expandedThreadIds: new Set([threadKeyFor(archived)]),
      });
      vi.mocked(client.batchArchiveEmails).mockRejectedValue(new ArchiveEmailsError('forbidden', ['accepted']));

      await archivedPartly(client, 'forbidden');

      expect(useEmailStore.getState().emails).toEqual([failed]);
      expect(useEmailStore.getState().selectedEmail).toBe(failed);
      expect(useEmailStore.getState().threadEmailsCache.get(threadKeyFor(failed))).toEqual([failed]);
      expect(useEmailStore.getState().expandedThreadIds.has(threadKeyFor(failed))).toBe(true);
    });

    it('reconciles an owner request failure while another owner succeeds', async () => {
      vi.mocked(client.batchArchiveEmails).mockImplementation(async (_emails, _dest, _mode, _folders, owner) => {
        if (owner === 'primary') throw new Error('forbidden');
      });

      await archivedPartly(client, 'forbidden');

      expect(client.batchArchiveEmails).toHaveBeenCalledTimes(2);
      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['primary-email']);
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual([emailKeyFor(email('primary-email', 'primary'))]);
      expect(useEmailStore.getState().selectedEmail?.id).toBe('primary-email');
      expect(useEmailStore.getState().error).toBe('forbidden');
      expect(useEmailStore.getState().isLoading).toBe(false);
      expect(refresh).toHaveBeenCalledOnce();
      expect(client.getMailboxes).toHaveBeenCalledWith('shared');
    });
    it('removes only confirmed updates within one owner and reports the failure toast', async () => {
      const failed = email('rejected-email', 'primary');
      useEmailStore.setState({
        emails: [email('primary-email', 'primary'), failed],
        selectedEmailKeys: new Set([emailKeyFor(email('primary-email', 'primary')), emailKeyFor(failed)]),
      });
      vi.mocked(client.batchArchiveEmails).mockRejectedValue(
        new ArchiveEmailsError('Failed to archive emails: notFound', ['primary-email']),
      );
      const errorToast = vi.spyOn(toast, 'error');
      const successToast = vi.spyOn(toast, 'success');

      await runBatchEmailAction(useEmailStore.getState, useEmailStore.setState, () => useEmailStore.getState().batchArchive(client), {
        success: 'archived', error: 'archive failed',
      });

      expect(useEmailStore.getState().emails).toEqual([failed]);
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual([emailKeyFor(failed)]);
      expect(useEmailStore.getState().selectedEmail).toBeNull();
      expect(refresh).toHaveBeenCalledOnce();
      expect(errorToast).toHaveBeenCalledWith('archive failed', 'Failed to archive emails: notFound');
      expect(successToast).not.toHaveBeenCalled();
    });

    it('preserves ordinary single-owner archive', async () => {
      const own = { ...email('own-email', 'primary'), sourceAccountId: undefined, sourceClientAccountId: undefined };
      useEmailStore.setState({
        emails: [own], selectedEmailKeys: new Set([emailKeyFor(own)]),
        isUnifiedView: false, selectedMailbox: 'primary-inbox',
        mailboxes: folders.primary,
      });

      await useEmailStore.getState().batchArchive(client);

      expect(client.batchArchiveEmails).toHaveBeenCalledOnce();
      expect(client.batchArchiveEmails).toHaveBeenCalledWith(
        [{ id: own.id, receivedAt: own.receivedAt }],
        'primary-archive', 'single', folders.primary, 'primary',
      );
      expect(useEmailStore.getState().selectedEmailKeys.size).toBe(0);
      expect(useEmailStore.getState().error).toBeNull();
      expect(refresh).toHaveBeenCalledOnce();
    });

    it('keeps equal account IDs on different authenticated clients separate', async () => {
      const otherFolders = { primary: [mailbox('primary', 'inbox'), { ...mailbox('primary', 'archive'), id: 'other-archive' }] };
      const otherClient = makeClient(otherFolders);
      useAuthStore.setState({
        getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' ? otherClient : undefined) as never,
      });
      useEmailStore.setState({
        emails: [email('primary-email', 'primary'), email('other-email', 'primary', 'login-b')],
        selectedEmailKeys: new Set([emailKeyFor(email('primary-email', 'primary')), emailKeyFor(email('other-email', 'primary', 'login-b'))]),
        // Deliberately ambiguous cache: the client must resolve its own folders.
        accountMailboxes: otherFolders,
      });

      await useEmailStore.getState().batchArchive(client);

      expect(client.batchArchiveEmails).toHaveBeenCalledWith(
        [{ id: 'primary-email', receivedAt: expect.any(String) }],
        'primary-archive', 'single', folders.primary, 'primary',
      );
      expect(otherClient.batchArchiveEmails).toHaveBeenCalledWith(
        [{ id: 'other-email', receivedAt: expect.any(String) }],
        'other-archive', 'single', otherFolders.primary, 'primary',
      );
      expect(refresh).toHaveBeenCalledOnce();
    });

    it.each(['missing Archive', 'rejected request', 'different login'] as const)(
      'preserves the failed owner’s row, selection, viewer, and thread with colliding email IDs: %s',
      async failure => {
        const archived = email('same-email-id', 'primary');
        const failed = failure === 'different login'
          ? email('same-email-id', 'primary', 'login-b')
          : email('same-email-id', 'shared');
        if (failure === 'missing Archive') folders.shared = [mailbox('shared', 'inbox', true)];
        if (failure === 'rejected request') {
          vi.mocked(client.batchArchiveEmails).mockImplementation(async (_emails, _dest, _mode, _folders, owner) => {
            if (owner === 'shared') throw new Error('forbidden');
          });
        }
        if (failure === 'different login') {
          const otherClient = makeClient({ primary: folders.primary });
          vi.mocked(otherClient.batchArchiveEmails).mockRejectedValue(new Error('forbidden'));
          useAuthStore.setState({
            getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' ? otherClient : undefined) as never,
          });
        }
        useEmailStore.setState({
          emails: [archived, failed],
          // Both owners are explicitly selected by their independent keys.
          selectedEmailKeys: new Set([emailKeyFor(archived), emailKeyFor(failed)]),
          selectedEmail: { ...failed, preview: 'Open failed owner’s message' },
          threadEmailsCache: new Map([[threadKeyFor(archived), [archived]], [threadKeyFor(failed), [failed]]]),
          expandedThreadIds: new Set([threadKeyFor(archived), threadKeyFor(failed)]),
        });
        const viewer = useEmailStore.getState().selectedEmail;

        await archivedPartly(client, failure === 'missing Archive' ? NO_ARCHIVE : /forbidden/);

        expect(useEmailStore.getState().emails).toEqual([failed]);
        expect([...useEmailStore.getState().selectedEmailKeys]).toEqual([emailKeyFor(failed)]);
        expect(useEmailStore.getState().selectedEmail).toBe(viewer);
        expect([...useEmailStore.getState().threadEmailsCache.keys()]).toEqual([threadKeyFor(failed)]);
        expect([...useEmailStore.getState().expandedThreadIds]).toEqual([threadKeyFor(failed)]);
        expect(refresh).toHaveBeenCalledOnce();
      },
    );

    it('keeps partial Email/set confirmations scoped to the owner with a colliding ID', async () => {
      const archived = email('same-email-id', 'primary');
      const refused = email('refused-primary-email', 'primary');
      const shared = email('same-email-id', 'shared');
      folders.shared = [mailbox('shared', 'inbox', true)];
      vi.mocked(client.batchArchiveEmails).mockRejectedValue(
        new ArchiveEmailsError('Failed to archive emails: notFound', ['same-email-id']),
      );
      useEmailStore.setState({
        emails: [archived, refused, shared], selectedEmail: { ...shared },
        selectedEmailKeys: new Set([emailKeyFor(archived), emailKeyFor(refused), emailKeyFor(shared)]),
      });

      await archivedPartly(client, /^Failed to archive 2 emails/);

      expect(useEmailStore.getState().emails).toEqual([refused, shared]);
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual([emailKeyFor(refused), emailKeyFor(shared)]);
      expect(useEmailStore.getState().selectedEmail).toEqual(shared);
      expect(refresh).toHaveBeenCalledOnce();
    });

    it('clears the successful owner’s viewer while retaining a colliding failed row’s selection', async () => {
      const archived = email('same-email-id', 'primary');
      const failed = email('same-email-id', 'shared');
      folders.shared = [mailbox('shared', 'inbox', true)];
      useEmailStore.setState({
        emails: [archived, failed], selectedEmail: { ...archived },
        selectedEmailKeys: new Set([emailKeyFor(archived), emailKeyFor(failed)]),
      });

      await archivedPartly(client, NO_ARCHIVE);

      expect(useEmailStore.getState().emails).toEqual([failed]);
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual([emailKeyFor(failed)]);
      expect(useEmailStore.getState().selectedEmail).toBeNull();
    });

    it.each(['unified', 'cross-account'] as const)('retains a colliding failed row and viewer through the actual %s refresh', async view => {
      const archived = email('same-email-id', 'primary');
      const failed = email('same-email-id', 'shared');
      const viewer = { ...failed, preview: 'Open failed owner’s message' };
      folders.shared = [mailbox('shared', 'inbox', true)];
      const loader = view === 'unified' ? fetchUnifiedMock : fetchCrossViewMock;
      loader.mockResolvedValue({ emails: [{ ...failed }], total: 1, hasMore: false, errors: new Map() });
      useEmailStore.setState({
        emails: [archived, failed], selectedEmail: viewer,
        selectedEmailKeys: new Set([emailKeyFor(archived), emailKeyFor(failed)]),
        refreshCurrentMailbox: originalRefresh,
        selectedMailbox: view === 'unified' ? '__unified_inbox__' : '__cross_all__',
        unifiedRole: view === 'unified' ? 'inbox' : null,
        crossView: view === 'cross-account' ? 'all' : null,
      });

      await archivedPartly(client, NO_ARCHIVE);

      expect(loader).toHaveBeenCalledOnce();
      expect(useEmailStore.getState().emails).toEqual([failed]);
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual([emailKeyFor(failed)]);
      expect(useEmailStore.getState().selectedEmail).toBe(viewer);
      expect(useEmailStore.getState().error).toMatch(/archive mailbox not found/i);
    });

    it('does not fall back to the active client for a disconnected stamped owner', async () => {
      useEmailStore.setState({
        emails: [email('primary-email', 'primary'), email('shared-email', 'shared', 'disconnected')],
        selectedEmailKeys: new Set([emailKeyFor(email('primary-email', 'primary')), emailKeyFor(email('shared-email', 'shared', 'disconnected'))]),
      });
      await archivedPartly(client, /not connected/i);
      expect(client.batchArchiveEmails).toHaveBeenCalledTimes(1);
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual([emailKeyFor(email('shared-email', 'shared', 'disconnected'))]);
      expect(refresh).toHaveBeenCalledOnce();
    });

    it('leaves a read-only shared Archive untouched without blocking the primary owner', async () => {
      folders.shared[1].myRights.mayAddItems = false;
      await archivedPartly(client, NO_ARCHIVE);
      expect(client.batchArchiveEmails).toHaveBeenCalledTimes(1);
      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['shared-email']);
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual([emailKeyFor(email('shared-email', 'shared'))]);
    });

    it('keeps all rows and selections when no owner succeeds', async () => {
      vi.mocked(client.batchArchiveEmails).mockRejectedValue(new Error('forbidden'));
      await expect(useEmailStore.getState().batchArchive(client)).rejects.toThrow('forbidden');
      expect(useEmailStore.getState().emails).toHaveLength(2);
      expect(useEmailStore.getState().selectedEmailKeys.size).toBe(2);
      expect(refresh).not.toHaveBeenCalled();
      expect(useEmailStore.getState().isLoading).toBe(false);
    });

    it.each(['shared owner', 'different login'] as const)('archives only the selected namesake: %s', async source => {
      const untouched = email('same-email-id', 'primary');
      const selected = source === 'shared owner'
        ? email('same-email-id', 'shared') : email('same-email-id', 'primary', 'login-b');
      const otherClient = makeClient({ primary: folders.primary });
      useAuthStore.setState({
        getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' ? otherClient : undefined) as never,
      });
      useEmailStore.setState({
        emails: [untouched, selected], selectedEmail: untouched,
        selectedEmailKeys: new Set([emailKeyFor(selected)]),
        threadEmailsCache: new Map([[threadKeyFor(untouched), [untouched]], [threadKeyFor(selected), [selected]]]),
        expandedThreadIds: new Set([threadKeyFor(untouched), threadKeyFor(selected)]),
      });

      expect(await useEmailStore.getState().batchArchive(client)).toBe(true);

      const actionClient = source === 'shared owner' ? client : otherClient;
      expect(actionClient.batchArchiveEmails).toHaveBeenCalledExactlyOnceWith(
        [{ id: selected.id, receivedAt: selected.receivedAt }],
        source === 'shared owner' ? 'archive' : 'primary-archive', 'single', expect.any(Array), selected.sourceAccountId,
      );
      if (source === 'different login') expect(client.batchArchiveEmails).not.toHaveBeenCalled();
      const state = useEmailStore.getState();
      expect(state.emails).toEqual([untouched]);
      expect(state.selectedEmail).toBe(untouched);
      expect(state.selectedEmailKeys.size).toBe(0);
      expect([...state.threadEmailsCache]).toEqual([[threadKeyFor(untouched), [untouched]]]);
      expect([...state.expandedThreadIds]).toEqual([threadKeyFor(untouched)]);
    });

    it('archives a selected expanded-thread member without archiving its unselected row', async () => {
      const row = email('row', 'shared');
      const member = { ...email('member', 'shared'), threadId: row.threadId };
      useEmailStore.setState({
        emails: [row], selectedEmail: member,
        selectedEmailKeys: new Set([emailKeyFor(member)]),
        threadEmailsCache: new Map([[threadKeyFor(row), [row, member]]]),
        expandedThreadIds: new Set([threadKeyFor(row)]),
      });

      await useEmailStore.getState().batchArchive(client);

      expect(client.batchArchiveEmails).toHaveBeenCalledExactlyOnceWith(
        [{ id: member.id, receivedAt: member.receivedAt }], 'archive', 'single', expect.any(Array), 'shared',
      );
      const state = useEmailStore.getState();
      expect(state.emails).toEqual([row]);
      expect(state.selectedEmail).toBeNull();
      expect(state.selectedEmailKeys.size).toBe(0);
      expect(state.threadEmailsCache.get(threadKeyFor(row))).toEqual([row]);
      expect(state.expandedThreadIds.has(threadKeyFor(row))).toBe(true);
    });

    it('retains a failed expanded-thread member through refresh without adding it as a list row', async () => {
      const archived = email('accepted', 'primary');
      const row = email('row', 'shared');
      const member = { ...email('member', 'shared'), threadId: row.threadId, keywords: { $pinned: true } };
      folders.shared = [mailbox('shared', 'inbox', true)];
      useEmailStore.setState({
        emails: [archived, row], selectedEmail: member,
        selectedEmailKeys: new Set([emailKeyFor(archived), emailKeyFor(member)]),
        threadEmailsCache: new Map([[threadKeyFor(row), [row, member]]]),
        expandedThreadIds: new Set([threadKeyFor(row)]),
        refreshCurrentMailbox: vi.fn(async () => {
          useEmailStore.setState({ emails: [row], threadEmailsCache: new Map() });
        }),
      });

      await archivedPartly(client, NO_ARCHIVE);

      const state = useEmailStore.getState();
      expect(state.emails).toEqual([row]);
      expect([...state.selectedEmailKeys]).toEqual([emailKeyFor(member)]);
      expect(state.selectedEmail).toBe(member);
    });

    it.each(['folder creation', 'archive move'] as const)('keeps plugin cancellation and confirmed notifications per owner: %s', async veto => {
      const before = vi.fn(({ emailIds }: { emailIds: string[] }) => !emailIds.includes('shared-email'));
      const after = vi.fn();
      emailHooks.onEmailArchive.register('test', after);
      if (veto === 'folder creation') {
        folders.shared = [mailbox('shared', 'inbox', true)];
        emailHooks.onBeforeMailboxCreate.register('test', () => false);
      } else emailHooks.onBeforeEmailArchive.register('test', before);

      expect(await useEmailStore.getState().batchArchive(client)).toBe(false);

      expect(client.batchArchiveEmails).toHaveBeenCalledTimes(1);
      expect(client.createMailbox).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['shared-email']);
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual([emailKeyFor(email('shared-email', 'shared'))]);
      expect(after).toHaveBeenCalledExactlyOnceWith({ emailIds: ['primary-email'] });
      expect(useEmailStore.getState().error).toBeNull();
      expect(refresh).toHaveBeenCalledOnce();
    });

    it('notifies plugins only of confirmed messages after a partial Email/set failure', async () => {
      const accepted = email('accepted', 'primary');
      const refused = email('refused', 'primary');
      useEmailStore.setState({ emails: [accepted, refused], selectedEmailKeys: new Set([emailKeyFor(accepted), emailKeyFor(refused)]) });
      const after = vi.fn();
      emailHooks.onEmailArchive.register('test', after);
      vi.mocked(client.batchArchiveEmails).mockRejectedValue(new ArchiveEmailsError('forbidden', [accepted.id, 'unrequested-id']));

      await archivedPartly(client, 'forbidden');

      expect(after).toHaveBeenCalledExactlyOnceWith({ emailIds: [accepted.id] });
      expect(useEmailStore.getState().emails).toEqual([refused]);
    });
  });
});

describe('fetch unified', () => {
  beforeAll(freshStores);

  /**
   * #791: fetchEmails is also called with a unified/cross view's VIRTUAL mailbox
   * id (e.g. __cross_all__) - notably after actions in the aggregated views. The
   * single-mailbox path sent that virtual id to getEmails as `inMailbox`; the
   * server rejects it and the (foreground) catch wipes the list to "no messages".
   * These tests pin that fetchEmails fans out via the unified loaders and never
   * sends the virtual id, so the list stays intact.
   */

  const { build: buildMock, cross: fetchCrossViewMock, unified: fetchUnifiedMock } = unifiedMailbox;
  beforeAll(() => standIn(['build', 'cross', 'unified']));

  const makeEmail = (id: string, keywords: Record<string, boolean> = {}): Email =>
    ({
      id,
      threadId: `t-${id}`,
      mailboxIds: { inbox: true },
      keywords,
      from: [{ email: 'a@example.com' }],
      to: [{ email: 'b@example.com' }],
      subject: `mail ${id}`,
      receivedAt: '2026-08-13T10:00:00Z',
      preview: '',
      hasAttachment: false,
      size: 1,
    }) as unknown as Email;

  // A client whose getEmails returns an empty page for the virtual id - the
  // pre-fix bug. If fetchEmails ever calls it in a unified view, the list wipes.
  const makeVirtualIdClient = () =>
    ({
      getEmails: vi.fn(async () => ({ emails: [], hasMore: false, total: 0 })),
    }) as unknown as IJMAPClient & { getEmails: ReturnType<typeof vi.fn> };

  describe('fetchEmails in unified / cross-account views (#791)', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      buildMock.mockResolvedValue([]);
      useSettingsStore.setState({ emailsPerPage: 25 });
      useEmailStore.setState({
        emails: [],
        totalEmails: 0,
        searchQuery: '',
        isUnifiedView: false,
        unifiedRole: null,
        crossView: null,
      });
    });

    it('cross-account "All Mail" fans out and keeps the list instead of emptying it', async () => {
      fetchCrossViewMock.mockResolvedValue({
        emails: [makeEmail('a'), makeEmail('b', { $seen: true })],
        hasMore: false,
        total: 2,
        errors: new Map(),
      });
      useEmailStore.setState({
        selectedMailbox: CROSS_ALL,
        isUnifiedView: true,
        crossView: 'all',
        emails: [makeEmail('a'), makeEmail('b')],
        totalEmails: 2,
      });

      const client = makeVirtualIdClient();
      await useEmailStore.getState().fetchEmails(client);

      const emails = useEmailStore.getState().emails;
      expect(emails.map((e) => e.id)).toEqual(['a', 'b']); // not emptied
      expect(emails.find((e) => e.id === 'b')?.keywords?.$seen).toBe(true);
      expect(fetchCrossViewMock).toHaveBeenCalledTimes(1);
      expect(buildMock).toHaveBeenCalledTimes(1);
      expect(client.getEmails).not.toHaveBeenCalled(); // never sent __cross_all__
    });

    it('unified-role view fans out via the unified loader, not the virtual id', async () => {
      fetchUnifiedMock.mockResolvedValue({
        emails: [makeEmail('a'), makeEmail('b')],
        hasMore: false,
        total: 2,
        errors: new Map(),
      });
      useEmailStore.setState({
        selectedMailbox: UNIFIED_INBOX,
        isUnifiedView: true,
        unifiedRole: 'inbox',
        crossView: null,
        emails: [makeEmail('a')],
        totalEmails: 1,
      });

      const client = makeVirtualIdClient();
      await useEmailStore.getState().fetchEmails(client);

      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['a', 'b']);
      expect(fetchUnifiedMock).toHaveBeenCalledTimes(1);
      expect(client.getEmails).not.toHaveBeenCalled();
    });

    it('an explicit virtual mailboxId argument is also routed (not sent to getEmails)', async () => {
      fetchCrossViewMock.mockResolvedValue({ emails: [makeEmail('a')], hasMore: false, total: 1, errors: new Map() });
      useEmailStore.setState({ isUnifiedView: true, crossView: 'all', selectedMailbox: 'inbox' });

      const client = makeVirtualIdClient();
      await useEmailStore.getState().fetchEmails(client, CROSS_ALL);

      expect(fetchCrossViewMock).toHaveBeenCalledTimes(1);
      expect(client.getEmails).not.toHaveBeenCalled();
    });

    it('a virtual id with no resolved view leaves the list untouched (no query, no wipe)', async () => {
      useEmailStore.setState({
        selectedMailbox: CROSS_ALL,
        isUnifiedView: true,
        crossView: null,
        unifiedRole: null,
        emails: [makeEmail('a'), makeEmail('b')],
        totalEmails: 2,
      });

      const client = makeVirtualIdClient();
      await useEmailStore.getState().fetchEmails(client);

      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['a', 'b']); // not wiped
      expect(fetchCrossViewMock).not.toHaveBeenCalled();
      expect(fetchUnifiedMock).not.toHaveBeenCalled();
      expect(client.getEmails).not.toHaveBeenCalled();
    });
  });
});

describe('refresh removed meanwhile', () => {
  beforeAll(freshStores);

  /**
   * A push refresh re-queries the list and merges the page in. Deleting mails in
   * quick succession overlaps those refreshes: the query for the previous
   * delete's push can reach the server before the next delete does, and its
   * page still carries that mail. The delete had already dropped the row, so
   * merging the page put it back until the next push (#966). Rows that left the
   * list while the query was out must stay gone.
   */

  const { build: buildMock, cross: fetchCrossViewMock } = unifiedMailbox;
  beforeAll(() => standIn(['build', 'cross']));

  const makeEmail = (id: string, receivedAt = '2026-09-01T10:00:00Z'): Email =>
    ({
      id,
      threadId: `t-${id}`,
      mailboxIds: { inbox: true },
      keywords: { $seen: true },
      from: [{ email: 'a@example.com' }],
      to: [{ email: 'b@example.com' }],
      subject: `mail ${id}`,
      receivedAt,
      preview: '',
      hasAttachment: false,
      size: 1,
    }) as unknown as Email;

  const inbox = {
    id: 'inbox',
    name: 'Inbox',
    role: 'inbox',
    totalEmails: 3,
    unreadEmails: 0,
    totalThreads: 3,
    unreadThreads: 0,
  } as unknown as Mailbox;

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  }

  /** What deleteEmail / moveToMailbox do once the server confirmed the move. */
  function dropRow(id: string) {
    useEmailStore.setState((s) => ({ emails: s.emails.filter((e) => e.id !== id) }));
  }

  const ids = () => useEmailStore.getState().emails.map((e) => e.id);

  describe('refreshCurrentMailbox with rows removed while the query was out (#966)', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      buildMock.mockResolvedValue([]);
      useSettingsStore.setState({ emailsPerPage: 25 });
      useEmailStore.setState({
        emails: [],
        totalEmails: 0,
        searchQuery: '',
        selectedKeyword: null,
        isUnifiedView: false,
        unifiedRole: null,
        crossView: null,
        mailboxes: [inbox],
        accountMailboxes: {},
        viewingAccountId: null,
        emailListSync: null,
        newEmailNotification: null,
      });
    });

    it('All mail: a mail deleted during the refresh does not come back from its stale page', async () => {
      useEmailStore.setState({
        selectedMailbox: CROSS_ALL,
        isUnifiedView: true,
        crossView: 'all',
        emails: [makeEmail('a'), makeEmail('b'), makeEmail('c')],
        totalEmails: 3,
      });
      const page = deferred<unknown>();
      fetchCrossViewMock.mockReturnValue(page.promise);

      const refresh = useEmailStore.getState().refreshCurrentMailbox({} as IJMAPClient);
      await vi.waitFor(() => expect(fetchCrossViewMock).toHaveBeenCalled());
      // The server answered before b's move landed (d had just arrived); the
      // move then completes.
      dropRow('b');
      page.resolve({
        emails: [makeEmail('d'), makeEmail('a'), makeEmail('b'), makeEmail('c')],
        total: 4,
        hasMore: false,
        errors: new Map(),
      });
      await refresh;

      expect(ids()).toEqual(['d', 'a', 'c']);
      expect(useEmailStore.getState().totalEmails).toBe(3);
      expect(useEmailStore.getState().hasMoreEmails).toBe(false);
    });

    it('All mail: a refresh started after the removal shows the row if the server lists it', async () => {
      // E.g. the mail was moved back: only rows that left during THIS query are held back.
      useEmailStore.setState({
        selectedMailbox: CROSS_ALL,
        isUnifiedView: true,
        crossView: 'all',
        emails: [makeEmail('a'), makeEmail('c')],
        totalEmails: 2,
      });
      fetchCrossViewMock.mockResolvedValue({
        emails: [makeEmail('a'), makeEmail('b'), makeEmail('c')],
        total: 3,
        hasMore: false,
        errors: new Map(),
      });

      await useEmailStore.getState().refreshCurrentMailbox({} as IJMAPClient);

      expect(ids()).toEqual(['a', 'b', 'c']);
    });

    it('folder: the stale row neither returns nor raises a new-mail notification', async () => {
      useEmailStore.setState({
        selectedMailbox: 'inbox',
        emails: [makeEmail('b', '2026-09-02T10:00:00Z'), makeEmail('a'), makeEmail('c')],
        totalEmails: 3,
      });
      const page = deferred<unknown>();
      const client = {
        getAccountId: () => 'acct',
        getEmails: vi.fn(() => page.promise),
      } as unknown as IJMAPClient;

      const refresh = useEmailStore.getState().refreshCurrentMailbox(client);
      await vi.waitFor(() => expect(client.getEmails).toHaveBeenCalled());
      dropRow('b');
      page.resolve({
        emails: [makeEmail('b', '2026-09-02T10:00:00Z'), makeEmail('a'), makeEmail('c')],
        total: 3,
        hasMore: false,
      });
      await refresh;

      expect(ids()).toEqual(['a', 'c']);
      expect(useEmailStore.getState().newEmailNotification).toBeNull();
    });
  });
});

describe('refresh unified', () => {
  beforeAll(freshStores);

  /**
   * refreshCurrentMailbox runs on every Email state push - which a delete, star,
   * or mark-read action all raise. In a unified ("All Mail") or cross-account
   * view, selectedMailbox is a VIRTUAL id (e.g. __cross_all__) that no real
   * folder matches. The single-mailbox path would send it to getEmails as an
   * inMailbox filter, get an empty page back, and the merge would wipe the whole
   * aggregated list. This test pins that a refresh in those views fans out via
   * the unified loaders and keeps the list intact.
   */

  const { build: buildMock, cross: fetchCrossViewMock, unified: fetchUnifiedMock } = unifiedMailbox;
  beforeAll(() => standIn(['build', 'cross', 'unified']));

  const makeEmail = (id: string, keywords: Record<string, boolean> = {}): Email =>
    ({
      id,
      threadId: `t-${id}`,
      mailboxIds: { inbox: true },
      keywords,
      from: [{ email: 'a@example.com' }],
      to: [{ email: 'b@example.com' }],
      subject: `mail ${id}`,
      receivedAt: '2026-08-03T10:00:00Z',
      preview: '',
      hasAttachment: false,
      size: 1,
    }) as unknown as Email;

  // A single-account client whose getEmails would return an empty page for the
  // virtual id - the pre-fix bug. If refreshCurrentMailbox ever calls it in a
  // unified view, the list wipes and the assertions below fail.
  const makeVirtualIdClient = () =>
    ({
      getEmails: vi.fn(async () => ({ emails: [], hasMore: false, total: 0 })),
    }) as unknown as IJMAPClient & { getEmails: ReturnType<typeof vi.fn> };

  describe('refreshCurrentMailbox in unified / cross-account views', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      buildMock.mockResolvedValue([]);
      useSettingsStore.setState({ emailsPerPage: 25 });
      useEmailStore.setState({
        emails: [],
        totalEmails: 0,
        searchQuery: '',
        isUnifiedView: false,
        unifiedRole: null,
        crossView: null,
      });
    });

    it('cross-account "All Mail" refresh keeps the list instead of wiping it after an action', async () => {
      const a = makeEmail('a');
      const b = makeEmail('b', { $seen: true }); // e.g. just marked read
      // The aggregated fan-out still returns both messages (only b's keywords changed).
      fetchCrossViewMock.mockResolvedValue({
        emails: [a, b],
        hasMore: false,
        total: 2,
        errors: new Map(),
      });

      useEmailStore.setState({
        selectedMailbox: CROSS_ALL,
        isUnifiedView: true,
        crossView: 'all',
        emails: [makeEmail('a'), makeEmail('b')],
        totalEmails: 2,
      });

      const client = makeVirtualIdClient();
      await useEmailStore.getState().refreshCurrentMailbox(client);

      // List survived and reflects the fanned-out page (b now read).
      const emails = useEmailStore.getState().emails;
      expect(emails.map((e) => e.id)).toEqual(['a', 'b']);
      expect(emails.find((e) => e.id === 'b')?.keywords?.$seen).toBe(true);
      // Fanned out via the cross-view loader; never queried the virtual id directly.
      expect(fetchCrossViewMock).toHaveBeenCalledTimes(1);
      expect(client.getEmails).not.toHaveBeenCalled();
    });

    it("keeps a loaded row beyond the refreshed page beside another account's message with its id", async () => {
      const of = (account: string, id: string) => ({ ...makeEmail(id), sourceClientAccountId: account, sourceAccountId: account });
      useSettingsStore.setState({ emailsPerPage: 1 });
      fetchUnifiedMock.mockResolvedValue({ emails: [of('b', 'same')], hasMore: true, total: 2, errors: new Map() });
      useEmailStore.setState({
        selectedMailbox: UNIFIED_INBOX, isUnifiedView: true, unifiedRole: 'inbox',
        emails: [of('b', 'same'), of('a', 'same')], totalEmails: 2,
      });
      await useEmailStore.getState().refreshCurrentMailbox(makeVirtualIdClient());
      expect(useEmailStore.getState().emails.map((e) => e.sourceAccountId)).toEqual(['b', 'a']);
    });

    it('unified-role view refresh fans out via the unified loader, not the virtual id', async () => {
      const a = makeEmail('a');
      const b = makeEmail('b');
      fetchUnifiedMock.mockResolvedValue({
        emails: [a, b],
        hasMore: false,
        total: 2,
        errors: new Map(),
      });

      useEmailStore.setState({
        selectedMailbox: UNIFIED_INBOX,
        isUnifiedView: true,
        unifiedRole: 'inbox',
        crossView: null,
        emails: [makeEmail('a'), makeEmail('b')],
        totalEmails: 2,
      });

      const client = makeVirtualIdClient();
      await useEmailStore.getState().refreshCurrentMailbox(client);

      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['a', 'b']);
      expect(fetchUnifiedMock).toHaveBeenCalledTimes(1);
      expect(client.getEmails).not.toHaveBeenCalled();
    });
  });
});

describe('retained in view', () => {
  beforeAll(freshStores);

  /**
   * When an unread or starred cross view is open, reading a mail (unread view) or
   * removing its star (starred view) must NOT drop it out of the list on the next
   * push refresh - the row stays put with its status + counters updated, until the
   * view is re-opened. The row only drops if it genuinely left (deleted/moved) or
   * left the filter due to a change the user did NOT make in this view (e.g. read
   * on another device).
   */

  const { build: buildMock, cross: fetchCrossViewMock } = unifiedMailbox;
  beforeAll(() => standIn(['build', 'cross']));

  function makeMailbox(): Mailbox {
    return {
      id: 'inbox', name: 'Inbox', sortOrder: 0, role: 'inbox',
      totalEmails: 0, unreadEmails: 5, totalThreads: 0, unreadThreads: 5,
      isSubscribed: true, isShared: false,
    } as unknown as Mailbox;
  }

  const makeEmail = (id: string, keywords: Record<string, boolean>): Email =>
    ({
      id,
      threadId: `t-${id}`,
      subject: `mail ${id}`,
      receivedAt: '2026-08-07T10:00:00Z',
      keywords,
      mailboxIds: { inbox: true },
      accountId: 'account-a',
      sourceClientAccountId: 'account-a',
      sourceAccountId: 'account-a',
    }) as unknown as Email;

  function makeClient() {
    return makeClientDouble({
      markAsRead: vi.fn().mockResolvedValue(undefined),
      toggleStar: vi.fn().mockResolvedValue(undefined),
    }) as unknown as IJMAPClient;
  }

  // A single-account client whose getEmails would return an empty page for the
  // virtual cross id - it must never be consulted for a cross view.
  const client = makeClient();

  function seedView(id: typeof CROSS_UNREAD | typeof CROSS_STARRED, view: 'unread' | 'starred', emails: Email[]) {
    useSettingsStore.setState({ emailsPerPage: 25 });
    useAuthStore.setState({
      activeAccountId: 'account-a',
      getClientForAccount: (a: string) => (a === 'account-a' ? client : undefined) as never,
    } as never);
    useEmailStore.setState({
      isUnifiedView: true,
      unifiedRole: null,
      crossView: view,
      selectedMailbox: id,
      selectedKeyword: null,
      searchQuery: '',
      mailboxes: [makeMailbox()],
      accountMailboxes: { 'account-a': [makeMailbox()] },
      processingReadStatus: new Set(),
      selectedEmailKeys: new Set(),
      retainedInViewIds: new Set(),
      emails,
      totalEmails: emails.length,
    });
  }

  describe('retained-in-view: unread cross view', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      buildMock.mockResolvedValue([]);
    });

    it('keeps a mail the user just read; the fresh unread page no longer lists it', async () => {
      const a = makeEmail('a', {});
      const b = makeEmail('b', {});
      seedView(CROSS_UNREAD, 'unread', [a, b]);

      await useEmailStore.getState().markAsRead(client, 'a', true);
      expect(useEmailStore.getState().retainedInViewIds.has(emailKeyFor(a))).toBe(true);

      // Push refresh: the unread filter drops 'a' (now $seen); only 'b' comes back.
      fetchCrossViewMock.mockResolvedValue({ emails: [makeEmail('b', {})], hasMore: false, total: 1, errors: new Map() });
      await useEmailStore.getState().refreshCurrentMailbox(client);

      const emails = useEmailStore.getState().emails;
      expect(emails.map(e => e.id)).toEqual(['a', 'b']); // 'a' retained in place
      expect(emails.find(e => e.id === 'a')?.keywords?.$seen).toBe(true);
      // Counter reflects the two visible rows, not just the server's unread total.
      expect(useEmailStore.getState().totalEmails).toBe(2);
    });

    it('does NOT retain a mail read elsewhere (retain set empty): it drops on refresh', async () => {
      const a = makeEmail('a', {});
      const b = makeEmail('b', {});
      seedView(CROSS_UNREAD, 'unread', [a, b]);

      // No local action -> retain set stays empty. 'a' left the unread filter
      // (e.g. read on another device); the refresh should drop it.
      fetchCrossViewMock.mockResolvedValue({ emails: [makeEmail('b', {})], hasMore: false, total: 1, errors: new Map() });
      await useEmailStore.getState().refreshCurrentMailbox(client);

      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['b']);
    });

    it('marking the mail unread again drops the retention', async () => {
      const a = makeEmail('a', { $seen: true });
      seedView(CROSS_UNREAD, 'unread', [a]);
      useEmailStore.setState({ retainedInViewIds: new Set([emailKeyFor(a)]) });

      await useEmailStore.getState().markAsRead(client, 'a', false);
      expect(useEmailStore.getState().retainedInViewIds.has(emailKeyFor(a))).toBe(false);
    });

    it('clears retention when navigating away to a real mailbox', async () => {
      const a = makeEmail('a', {});
      seedView(CROSS_UNREAD, 'unread', [a]);
      await useEmailStore.getState().markAsRead(client, 'a', true);
      expect(useEmailStore.getState().retainedInViewIds.size).toBe(1);

      // Navigating to a real folder is a fresh load; retention must reset.
      await useEmailStore.getState().fetchEmails(client, 'inbox').catch(() => {});
      expect(useEmailStore.getState().retainedInViewIds.size).toBe(0);
    });
  });

  describe('retained-in-view: starred cross view', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      buildMock.mockResolvedValue([]);
    });

    it('keeps a mail the user just un-starred; the fresh starred page omits it', async () => {
      const a = makeEmail('a', { $flagged: true });
      const b = makeEmail('b', { $flagged: true });
      seedView(CROSS_STARRED, 'starred', [a, b]);

      await useEmailStore.getState().toggleStar(client, 'a'); // removes the star
      expect(useEmailStore.getState().retainedInViewIds.has(emailKeyFor(a))).toBe(true);

      fetchCrossViewMock.mockResolvedValue({ emails: [makeEmail('b', { $flagged: true })], hasMore: false, total: 1, errors: new Map() });
      await useEmailStore.getState().refreshCurrentMailbox(client);

      const emails = useEmailStore.getState().emails;
      expect(emails.map(e => e.id)).toEqual(['a', 'b']);
      expect(emails.find(e => e.id === 'a')?.keywords?.$flagged).toBeFalsy();
    });

    it('re-starring drops the retention', async () => {
      const a = makeEmail('a', {}); // currently unflagged
      seedView(CROSS_STARRED, 'starred', [a]);
      useEmailStore.setState({ retainedInViewIds: new Set([emailKeyFor(a)]) });

      await useEmailStore.getState().toggleStar(client, 'a'); // adds the star back
      expect(useEmailStore.getState().retainedInViewIds.has(emailKeyFor(a))).toBe(false);
    });
  });

  describe('retained-in-view: scope', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      buildMock.mockResolvedValue([]);
    });

    it('does not retain on read in the "all" cross view (no keyword filter to fall out of)', async () => {
      const a = makeEmail('a', {});
      // 'all' view: reading never removes the row, so nothing to retain.
      useSettingsStore.setState({ emailsPerPage: 25 });
      useAuthStore.setState({
        activeAccountId: 'account-a',
        getClientForAccount: (acc: string) => (acc === 'account-a' ? client : undefined) as never,
      } as never);
      useEmailStore.setState({
        isUnifiedView: true, unifiedRole: null, crossView: 'all', selectedMailbox: '__cross_all__',
        selectedKeyword: null, searchQuery: '', mailboxes: [makeMailbox()],
        accountMailboxes: { 'account-a': [makeMailbox()] },
        processingReadStatus: new Set(), selectedEmailKeys: new Set(), retainedInViewIds: new Set(),
        emails: [a], totalEmails: 1,
      });

      await useEmailStore.getState().markAsRead(client, 'a', true);
      expect(useEmailStore.getState().retainedInViewIds.size).toBe(0);
    });
  });
});

describe('slow fetched hook', () => {
  beforeAll(freshStores);

  // A slow plugin's onEmailsFetched doesn't hold a list: the rows show after
  // LIST_HOOK_BUDGET_MS at most, and the plugins' rows replace them when the
  // chain is done. The chain keeps its order: each handler works on what the
  // one before made.

  const { unified: fetchUnifiedMock } = unifiedMailbox;
  beforeAll(() => standIn(['unified']));

  const makeEmail = (id: string): Email => ({
    id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: {}, subject: id,
    receivedAt: '2026-08-13T10:00:00Z', from: [], to: [], preview: '', hasAttachment: false, size: 1,
    sourceClientAccountId: 'login-a', sourceAccountId: 'a',
  }) as unknown as Email;
  const page = (...ids: string[]) => ({ emails: ids.map(makeEmail), hasMore: false, total: ids.length, errors: new Map() });
  const subjects = () => useEmailStore.getState().emails.map((e) => e.subject);

  /** Starts a list load and lets the plugins' budget pass: the rows must be up by then. */
  async function loadWithinBudget(load: () => Promise<unknown>) {
    let shown = false;
    const done = load().then(() => { shown = true; });
    await vi.advanceTimersByTimeAsync(LIST_HOOK_BUDGET_MS);
    expect(shown).toBe(true);
    await done;
  }

  let release!: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    useSettingsStore.setState({ emailsPerPage: 25 });
    useEmailStore.setState({ emails: [], isUnifiedView: false, unifiedRole: null, crossView: null, isLoadingMore: false });
    // A fast plugin first, then one that takes as long as the test says.
    emailHooks.onEmailsFetched.register('fast', ((emails: Email[]) => emails.map((e) => ({ ...e, subject: `${e.subject} +fast` }))) as never);
    emailHooks.onEmailsFetched.register('slow', ((emails: Email[]) => new Promise((resolve) => {
      release = () => resolve(emails.filter((e) => e.id !== 'hidden').map((e) => ({ ...e, subject: `${e.subject} +slow` })));
    })) as never);
  });
  afterEach(() => {
    clearAllHooks();
    vi.useRealTimers();
  });

  describe('a slow onEmailsFetched', () => {
    it('shows the rows within the budget, as the plugins done by then made them', async () => {
      fetchUnifiedMock.mockResolvedValue(page('a', 'hidden'));
      await loadWithinBudget(() => useEmailStore.getState().fetchUnifiedEmails([], 'inbox'));
      expect(subjects()).toEqual(['a +fast', 'hidden +fast']);
    });

    it("puts the chain's rows in place when it is done, the slow plugin working on the fast one's", async () => {
      fetchUnifiedMock.mockResolvedValue(page('a', 'hidden'));
      await loadWithinBudget(() => useEmailStore.getState().fetchUnifiedEmails([], 'inbox'));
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
      await loadWithinBudget(() => useEmailStore.getState().fetchScheduledEmails(client as never));
      expect(scheduledSubjects()).toEqual(['a +fast', 'hidden +fast']);
      release();
      await vi.waitFor(() => expect(scheduledSubjects()).toEqual(['a +fast +slow']));
    });

    // The answer is for the list it was asked about: one the user left (and
    // perhaps came back to) gets its rows from the next fetch.
    it('drops the late rows once the user went to another list', async () => {
      fetchUnifiedMock.mockResolvedValue(page('a', 'hidden'));
      await loadWithinBudget(() => useEmailStore.getState().fetchUnifiedEmails([], 'inbox'));
      beginEmailListRequest(useEmailStore.getState);
      vi.useRealTimers();
      release();
      await new Promise((r) => setTimeout(r, 20));
      expect(subjects()).toEqual(['a +fast', 'hidden +fast']);
    });

    it('leaves a row alone that changed since it was shown', async () => {
      fetchUnifiedMock.mockResolvedValue(page('a', 'b'));
      await loadWithinBudget(() => useEmailStore.getState().fetchUnifiedEmails([], 'inbox'));
      // The server says something new about b before the plugin is done.
      useEmailStore.setState((s) => ({ emails: s.emails.map((e) => (e.id === 'b' ? { ...e, subject: 'b (newer)' } : e)) }));
      release();
      await vi.waitFor(() => expect(subjects()).toContain('a +fast +slow'));
      expect(subjects()).toEqual(['a +fast +slow', 'b (newer)']);
    });
  });
});

describe('cross-login unified views by default (#2179)', () => {
  beforeAll(freshStores);
  beforeAll(() => standIn([]));

  const box = (id: string, role: Mailbox['role'], owner: string, unread: number, total: number, shared = false): Mailbox => ({
    id: shared ? `${owner}:${id}` : id,
    originalId: shared ? id : undefined,
    name: role ?? id,
    role,
    parentId: null,
    sortOrder: 0,
    totalEmails: total,
    unreadEmails: unread,
    totalThreads: total,
    unreadThreads: unread,
    isSubscribed: true,
    isShared: shared,
    accountId: owner,
    accountName: shared ? `${owner}@example.org` : undefined,
    myRights: {
      mayReadItems: true, mayAddItems: true, mayRemoveItems: true,
      maySetSeen: true, maySetKeywords: true, mayCreateChild: true,
      mayRename: true, mayDelete: true, maySubmit: true,
    },
  }) as unknown as Mailbox;

  const msg = (id: string, mailboxId: string, receivedAt: string): Email => ({
    id,
    threadId: `t-${id}`,
    mailboxIds: { [mailboxId]: true },
    keywords: {},
    from: [{ email: 'sender@example.org' }],
    to: [{ email: 'me@example.org' }],
    subject: `subject ${id}`,
    receivedAt,
    preview: '',
    hasAttachment: false,
    size: 100,
  }) as unknown as Email;

  let clientA: IJMAPClient;
  let clientB: IJMAPClient;

  beforeEach(() => {
    freshStores();
    useAccountStore.setState(useAccountStore.getInitialState(), true);
    usePolicyStore.setState(usePolicyStore.getInitialState(), true);

    const aFolders = [
      box('a-inbox', 'inbox', 'jmap-a', 2, 5),
      box('a-trash', 'trash', 'jmap-a', 1, 3),
      box('a-archive', 'archive', 'jmap-a', 0, 1),
      box('a-custom', undefined, 'jmap-a', 0, 1),
    ];
    const bFolders = [
      box('b-inbox', 'inbox', 'jmap-b', 4, 7),
      box('b-trash', 'trash', 'jmap-b', 2, 6),
      box('b-archive', 'archive', 'jmap-b', 0, 2),
      box('b-custom', undefined, 'jmap-b', 0, 1),
    ];

    clientA = makeClientDouble({
      getAccountId: () => 'jmap-a',
      getServerUrl: () => 'https://a.example.org',
      getMailboxes: vi.fn(async () => aFolders),
      getAllMailboxes: vi.fn(async () => aFolders),
      getEmails: vi.fn(async (mailboxId: string) => ({
        emails: mailboxId === 'a-inbox'
          ? [msg('a-m1', 'a-inbox', '2026-12-01T10:00:00Z')]
          : mailboxId === 'a-trash'
            ? [msg('a-t1', 'a-trash', '2026-12-01T09:00:00Z')]
            : [],
        total: 1,
        hasMore: false,
      })),
      markAsRead: vi.fn().mockResolvedValue(undefined),
      toggleStar: vi.fn().mockResolvedValue(undefined),
      moveToTrash: vi.fn().mockResolvedValue(undefined),
      moveEmail: vi.fn().mockResolvedValue(undefined),
      deleteEmail: vi.fn().mockResolvedValue(undefined),
      batchArchiveEmails: vi.fn().mockResolvedValue(undefined),
      emptyMailbox: vi.fn().mockResolvedValue(undefined),
    });

    clientB = makeClientDouble({
      getAccountId: () => 'jmap-b',
      getServerUrl: () => 'https://b.example.org',
      getMailboxes: vi.fn(async () => bFolders),
      getAllMailboxes: vi.fn(async () => bFolders),
      getEmails: vi.fn(async (mailboxId: string) => ({
        emails: mailboxId === 'b-inbox'
          ? [msg('b-m1', 'b-inbox', '2026-12-01T11:00:00Z')]
          : mailboxId === 'b-trash'
            ? [msg('b-t1', 'b-trash', '2026-12-01T12:00:00Z')]
            : [],
        total: 1,
        hasMore: false,
      })),
      markAsRead: vi.fn().mockResolvedValue(undefined),
      toggleStar: vi.fn().mockResolvedValue(undefined),
      moveToTrash: vi.fn().mockResolvedValue(undefined),
      moveEmail: vi.fn().mockResolvedValue(undefined),
      deleteEmail: vi.fn().mockResolvedValue(undefined),
      batchArchiveEmails: vi.fn().mockResolvedValue(undefined),
      emptyMailbox: vi.fn().mockResolvedValue(undefined),
    });

    useAccountStore.setState({
      activeAccountId: 'login-a',
      accounts: [
        {
          id: 'login-a', label: 'Alice', email: 'alice@example.org', username: 'alice@example.org',
          serverUrl: 'https://a.example.org', displayName: 'Alice', cookieSlot: 0, avatarColor: '#123456',
          rememberMe: true, isConnected: true, hasError: false, isDefault: true, lastLoginAt: 0, authMode: 'basic',
        },
        {
          id: 'login-b', label: 'Bob', email: 'bob@example.org', username: 'bob@example.org',
          serverUrl: 'https://b.example.org', displayName: 'Bob', cookieSlot: 1, avatarColor: '#654321',
          rememberMe: true, isConnected: true, hasError: false, isDefault: false, lastLoginAt: 0, authMode: 'basic',
        },
      ] as never,
    });
    const clients = new Map<string, IJMAPClient>([['login-a', clientA], ['login-b', clientB]]);
    useAuthStore.setState({
      activeAccountId: 'login-a',
      client: clientA,
      getClientForAccount: (id: string) => clients.get(id) as never,
      getAllConnectedClients: () => clients as never,
    } as never);
    // Only turn on the user-facing "Unified mailbox" switch — defaults for
    // unifiedCrossAccount and unifiedCrossAccountEnabled must span every login.
    useSettingsStore.setState({ enableUnifiedMailbox: true });
    useEmailStore.setState({ mailboxes: aFolders });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('fetches Unified Inbox and All Trash across every signed-in login and sums their counts', async () => {
    const scope = await buildUnifiedAccountClients(unifiedScopeOptions());
    expect(scope.map((a) => a.accountId).sort()).toEqual(['login-a', 'login-b']);

    useEmailStore.getState().refreshUnifiedCounts(scope);
    const counts = useEmailStore.getState().unifiedCounts;
    expect(counts.find((c) => c.role === 'inbox')).toEqual({ role: 'inbox', unreadEmails: 6, totalEmails: 12 });
    expect(counts.find((c) => c.role === 'trash')).toEqual({ role: 'trash', unreadEmails: 3, totalEmails: 9 });

    useEmailStore.setState({ selectedMailbox: UNIFIED_INBOX, isUnifiedView: true, unifiedRole: 'inbox', crossView: null });
    await useEmailStore.getState().fetchEmails(clientA, UNIFIED_INBOX);
    expect(useEmailStore.getState().emails.map((e) => [e.id, e.sourceClientAccountId])).toEqual([
      ['b-m1', 'login-b'],
      ['a-m1', 'login-a'],
    ]);

    useEmailStore.setState({ selectedMailbox: UNIFIED_MAILBOX_IDS.trash, isUnifiedView: true, unifiedRole: 'trash', crossView: null });
    await useEmailStore.getState().fetchEmails(clientA, UNIFIED_MAILBOX_IDS.trash);
    expect(useEmailStore.getState().emails.map((e) => [e.id, e.sourceClientAccountId])).toEqual([
      ['b-t1', 'login-b'],
      ['a-t1', 'login-a'],
    ]);
  });

  it('routes mark-read, star, move, archive and delete in Unified Inbox to each message’s owning login client', async () => {
    useEmailStore.setState({ selectedMailbox: UNIFIED_INBOX, isUnifiedView: true, unifiedRole: 'inbox', crossView: null });
    await useEmailStore.getState().fetchEmails(clientA, UNIFIED_INBOX);
    const bobEmail = useEmailStore.getState().emails.find((e) => e.id === 'b-m1')!;
    const bobKey = emailKeyFor(bobEmail);

    await useEmailStore.getState().markAsRead(clientA, bobEmail.id, true, bobKey);
    expect(clientB.markAsRead).toHaveBeenCalledWith('b-m1', true, 'jmap-b');
    expect(clientA.markAsRead).not.toHaveBeenCalled();

    await useEmailStore.getState().toggleStar(clientA, bobEmail.id, bobKey);
    expect(clientB.toggleStar).toHaveBeenCalledWith('b-m1', true, 'jmap-b');
    expect(clientA.toggleStar).not.toHaveBeenCalled();

    await useEmailStore.getState().moveToMailbox(clientA, bobEmail.id, 'b-custom', bobKey);
    expect(clientB.moveEmail).toHaveBeenCalledWith('b-m1', 'b-custom', 'jmap-b');
    expect(clientA.moveEmail).not.toHaveBeenCalled();

    // Reload Unified Inbox so b-m1 is back in the list for archive + delete checks.
    await useEmailStore.getState().fetchEmails(clientA, UNIFIED_INBOX);
    const bobForArchive = useEmailStore.getState().emails.find((e) => e.id === 'b-m1')!;
    useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(bobForArchive)]) });
    await useEmailStore.getState().batchArchive(clientA);
    expect(clientB.batchArchiveEmails).toHaveBeenCalledWith(
      [{ id: 'b-m1', receivedAt: bobForArchive.receivedAt }],
      'b-archive',
      expect.any(String),
      expect.any(Array),
      'jmap-b',
    );
    expect(clientA.batchArchiveEmails).not.toHaveBeenCalled();

    await useEmailStore.getState().fetchEmails(clientA, UNIFIED_INBOX);
    const bobForDelete = useEmailStore.getState().emails.find((e) => e.id === 'b-m1')!;
    await useEmailStore.getState().deleteEmail(clientA, bobForDelete.id, false, emailKeyFor(bobForDelete));
    expect(clientB.moveToTrash).toHaveBeenCalledWith('b-m1', 'b-trash', 'jmap-b', false);
    expect(clientA.moveToTrash).not.toHaveBeenCalled();
  });
});
