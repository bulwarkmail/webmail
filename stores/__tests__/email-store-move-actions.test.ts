import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureArchiveMailbox, ArchiveMailboxNotFoundError } from '@/stores/email/archive';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { emailKeyFor, threadKeyFor } from '@/lib/thread-utils';
import { JMAPClient } from '@/lib/jmap/client';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { RequestSlots } from '@/lib/jmap/core/request-slots';
import { type CrossAccountMoveReceipt, type EmailRestoreBatch } from '@/stores/email/types';
import { moveFoldersFor } from '@/stores/email/routing';
import { useAccountStore } from '@/stores/account-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { useMessageListTabsStore } from '@/stores/message-list-tabs-store';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import { invalidateUnifiedMailboxes } from '@/stores/email/account-clients';
import type { Mailbox, Email } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// Move, copy and archive in the email store: which login, account and folder each message goes to.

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

describe('archive auto create', () => {
  beforeAll(freshStores);

  // A fresh Stalwart account has no archive-role mailbox, so Archive used to
  // stop at the not-found toast. The folder is now created on first use, in the
  // account the action targets. (#578)

  function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
    return {
      id: 'inbox',
      name: 'Inbox',
      sortOrder: 0,
      totalEmails: 0,
      unreadEmails: 0,
      totalThreads: 0,
      unreadThreads: 0,
      isSubscribed: true,
      myRights: {
        mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true,
        maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
      },
      ...overrides,
    };
  }

  const ownInbox = makeMailbox({ id: 'a-inbox', role: 'inbox' });
  const ownArchive = makeMailbox({ id: 'a-archive', name: 'Archive', role: 'archive' });
  const sharedInbox = makeMailbox({
    id: 'owner-x:x-inbox', originalId: 'x-inbox', role: 'inbox', isShared: true, accountId: 'owner-x',
  });
  const sharedArchive = makeMailbox({
    id: 'owner-x:x-archive', originalId: 'x-archive', name: 'Archive', role: 'archive', isShared: true, accountId: 'owner-x',
  });

  function makeClient(): IJMAPClient & { createMailbox: ReturnType<typeof vi.fn> } {
    return makeClientDouble({ createMailbox: vi.fn(async () => ownArchive) }) as unknown as IJMAPClient & { createMailbox: ReturnType<typeof vi.fn> };
  }

  describe('ensureArchiveMailbox', () => {
    it('uses an existing owner Archive when top-level creation is prohibited', async () => {
      const client = { ...makeClient(), getAccountCapability: vi.fn(() => ({ mayCreateTopLevelMailbox: false })) };
      const refresh = vi.fn();

      const archive = await ensureArchiveMailbox({
        client, mailboxes: [ownArchive, sharedInbox, sharedArchive],
        selectedMailboxId: sharedInbox.id, refresh,
      });

      expect(archive).toBe(sharedArchive);
      expect(client.getAccountCapability).not.toHaveBeenCalled();
      expect(client.createMailbox).not.toHaveBeenCalled();
      expect(refresh).not.toHaveBeenCalled();
    });

    it.each(['selected owner', 'explicit owner'] as const)('does not create a missing Archive for a prohibited %s', async scope => {
      const client = {
        ...makeClient(),
        getAccountCapability: vi.fn((_capability: string, owner?: string) => ({
          mayCreateTopLevelMailbox: owner !== 'owner-x',
        })),
      };
      const refresh = vi.fn(async () => [ownArchive, sharedInbox, sharedArchive]);

      await expect(ensureArchiveMailbox({
        client, mailboxes: [ownArchive, sharedInbox],
        selectedMailboxId: scope === 'selected owner' ? sharedInbox.id : ownInbox.id,
        accountId: scope === 'explicit owner' ? 'owner-x' : undefined, refresh,
      })).rejects.toBeInstanceOf(ArchiveMailboxNotFoundError);

      expect(client.getAccountCapability).toHaveBeenCalledWith('urn:ietf:params:jmap:mail', 'owner-x');
      expect(client.createMailbox).not.toHaveBeenCalled();
      expect(refresh).not.toHaveBeenCalled();
    });

    it.each([
      { capability: { mayCreateTopLevelMailbox: true }, label: 'allowed creation' },
      { capability: undefined, label: 'absent mail capability' },
    ])('preserves Archive creation with $label', async ({ capability }) => {
      const client = { ...makeClient(), getAccountCapability: vi.fn(() => capability) };
      const refresh = vi.fn(async () => [ownArchive, sharedInbox, sharedArchive]);

      const archive = await ensureArchiveMailbox({
        client, mailboxes: [ownArchive, sharedInbox], selectedMailboxId: sharedInbox.id, refresh,
      });

      expect(archive).toBe(sharedArchive);
      expect(client.getAccountCapability).toHaveBeenCalledWith('urn:ietf:params:jmap:mail', 'owner-x');
      expect(client.createMailbox).toHaveBeenCalledWith('Archive', undefined, 'owner-x', { role: 'archive' });
      expect(refresh).toHaveBeenCalledOnce();
    });

    it('checks the client’s primary account when the archive owner is implicit', async () => {
      const client = { ...makeClient(), getAccountCapability: vi.fn(() => ({ mayCreateTopLevelMailbox: false })) };
      const refresh = vi.fn(async () => [ownInbox, ownArchive]);

      await expect(ensureArchiveMailbox({
        client, mailboxes: [ownInbox], selectedMailboxId: ownInbox.id, refresh,
      })).rejects.toBeInstanceOf(ArchiveMailboxNotFoundError);

      expect(client.getAccountCapability).toHaveBeenCalledWith('urn:ietf:params:jmap:mail', undefined);
      expect(client.createMailbox).not.toHaveBeenCalled();
      expect(refresh).not.toHaveBeenCalled();
    });

    it('returns the existing archive folder without creating one', async () => {
      const client = makeClient();
      const refresh = vi.fn();
      const result = await ensureArchiveMailbox({
        client, mailboxes: [ownInbox, ownArchive], selectedMailboxId: 'a-inbox', refresh,
      });
      expect(result).toBe(ownArchive);
      expect(client.createMailbox).not.toHaveBeenCalled();
      expect(refresh).not.toHaveBeenCalled();
    });

    it('creates an archive-role folder in the own account and returns it from the refreshed list', async () => {
      const client = makeClient();
      const refresh = vi.fn(async () => [ownInbox, ownArchive]);
      const result = await ensureArchiveMailbox({
        client, mailboxes: [ownInbox], selectedMailboxId: 'a-inbox', refresh,
      });
      expect(client.createMailbox).toHaveBeenCalledWith('Archive', undefined, undefined, { role: 'archive' });
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(result).toBe(ownArchive);
    });

    it('creates the folder in the selected shared folder\'s owner account', async () => {
      const client = makeClient();
      const refresh = vi.fn(async () => [ownInbox, ownArchive, sharedInbox, sharedArchive]);
      const result = await ensureArchiveMailbox({
        client, mailboxes: [ownInbox, ownArchive, sharedInbox], selectedMailboxId: 'owner-x:x-inbox', refresh,
      });
      expect(client.createMailbox).toHaveBeenCalledWith('Archive', undefined, 'owner-x', { role: 'archive' });
      // The store's namespaced object, not the bare one Mailbox/set returned.
      expect(result).toBe(sharedArchive);
    });

    it('pins the account in unified view', async () => {
      const client = makeClient();
      const refresh = vi.fn(async () => [ownInbox, ownArchive, sharedInbox, sharedArchive]);
      await ensureArchiveMailbox({
        client, mailboxes: [ownInbox, ownArchive, sharedInbox], selectedMailboxId: 'unified-inbox', accountId: 'owner-x', refresh,
      });
      expect(client.createMailbox).toHaveBeenCalledWith('Archive', undefined, 'owner-x', { role: 'archive' });
    });

    it('still reports not-found when the created folder does not come back', async () => {
      const client = makeClient();
      const refresh = vi.fn(async () => [ownInbox]);
      await expect(ensureArchiveMailbox({
        client, mailboxes: [ownInbox], selectedMailboxId: 'a-inbox', refresh,
      })).rejects.toBeInstanceOf(ArchiveMailboxNotFoundError);
    });

    it('surfaces a server refusal instead of swallowing it', async () => {
      const client = makeClient();
      client.createMailbox.mockRejectedValueOnce(new Error('Failed to create mailbox: forbidden'));
      await expect(ensureArchiveMailbox({
        client, mailboxes: [ownInbox], selectedMailboxId: 'a-inbox', refresh: vi.fn(),
      })).rejects.toThrow('forbidden');
    });
  });
});

describe('archive missing', () => {
  beforeAll(freshStores);

  // #578: archiving with no archive folder used to return silently, leaving the
  // user with a shortcut/button that did nothing. The store now creates the
  // folder on first use and archives into it; a refused creation is reported.

  function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
    return {
      id: 'inbox',
      name: 'Inbox',
      sortOrder: 0,
      totalEmails: 0,
      unreadEmails: 0,
      totalThreads: 0,
      unreadThreads: 0,
      myRights: {
        mayReadItems: true,
        mayAddItems: true,
        mayRemoveItems: true,
        maySetSeen: true,
        maySetKeywords: true,
        mayCreateChild: true,
        mayRename: true,
        mayDelete: true,
        maySubmit: true,
      },
      isSubscribed: true,
      isShared: false,
      ...overrides,
    } as Mailbox;
  }

  function makeEmail(overrides: Partial<Email> = {}): Email {
    return {
      id: 'email-1',
      threadId: 'thread-1',
      subject: 'Hi',
      receivedAt: new Date().toISOString(),
      keywords: {},
      mailboxIds: {},
      ...overrides,
    } as Email;
  }

  describe('batchArchive without an archive mailbox (#578)', () => {
    let client: IJMAPClient;

    beforeEach(() => {
      const archive = makeMailbox({ id: 'a-archive', name: 'Archive', role: 'archive' });
      client = makeClientDouble({
        batchArchiveEmails: vi.fn().mockResolvedValue(undefined),
        createMailbox: vi.fn().mockResolvedValue(archive),
        getEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
        // The reload after creation is what brings the new folder into the store.
        getMailboxes: vi.fn().mockResolvedValue([
          makeMailbox({ id: 'a-inbox', role: 'inbox' }),
          makeMailbox({ id: 'a-trash', name: 'Trash', role: 'trash' }),
          archive,
        ]),
      }) as unknown as IJMAPClient;

      useAuthStore.setState({
        activeAccountId: 'account-a',
        getClientForAccount: (id: string) => (id === 'account-a' ? client : undefined) as never,
      } as never);
      useSettingsStore.setState({ archiveMode: 'single' } as never);

      useEmailStore.setState({
        isUnifiedView: false,
        unifiedRole: null,
        viewingAccountId: null,
        selectedMailbox: 'a-inbox',
        error: null,
        mailboxes: [
          makeMailbox({ id: 'a-inbox', role: 'inbox' }),
          makeMailbox({ id: 'a-trash', name: 'Trash', role: 'trash' }),
        ],
        accountMailboxes: {},
        emails: [makeEmail({ id: 'e1', mailboxIds: { 'a-inbox': true } })],
        selectedEmailKeys: new Set(['e1']),
      });
    });

    it('creates the archive folder and archives into it', async () => {
      await useEmailStore.getState().batchArchive(client);

      // In the login's own account, which the client names (getAccountId).
      expect(client.createMailbox).toHaveBeenCalledWith('Archive', undefined, 'me', { role: 'archive' });
      expect(client.batchArchiveEmails).toHaveBeenCalledWith(
        [expect.objectContaining({ id: 'e1' })], 'a-archive', 'single', expect.any(Array), 'me',
      );
      expect(useEmailStore.getState().error).toBeNull();
      expect(useEmailStore.getState().selectedEmailKeys.size).toBe(0);
    });

    it('rejects with ArchiveMailboxNotFoundError when the created folder does not come back', async () => {
      (client.getMailboxes as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeMailbox({ id: 'a-inbox', role: 'inbox' }),
      ]);

      await expect(useEmailStore.getState().batchArchive(client)).rejects.toBeInstanceOf(
        ArchiveMailboxNotFoundError,
      );

      expect(useEmailStore.getState().error).toMatch(/archive mailbox not found/i);
      expect(client.batchArchiveEmails).not.toHaveBeenCalled();
      // Nothing was archived, so the selection must survive.
      expect(useEmailStore.getState().selectedEmailKeys.has('e1')).toBe(true);
    });

    it('reports a refused creation and keeps the selection', async () => {
      (client.createMailbox as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Failed to create mailbox: forbidden'));

      await expect(useEmailStore.getState().batchArchive(client)).rejects.toThrow('forbidden');
      expect(useEmailStore.getState().error).toMatch(/forbidden/);
      expect(client.batchArchiveEmails).not.toHaveBeenCalled();
      expect(useEmailStore.getState().selectedEmailKeys.has('e1')).toBe(true);
    });
  });
});

describe('batch target', () => {
  beforeAll(freshStores);

  // batchArchive and batchSetTag act on the list selection; a plugin's batch
  // (email.batch) names its messages instead. With a target they must act on
  // exactly those messages, in the target's account, whatever is selected or
  // open, and archive by the user's archiveMode.

  const box = (id: string, role: string | null, extra: Partial<Mailbox> = {}) => ({ id, name: id, role, isShared: false, ...extra }) as unknown as Mailbox;
  const email = (id: string, keywords: Record<string, boolean> = {}) => ({
    id, threadId: `t-${id}`, receivedAt: '2025-03-04T10:00:00Z', mailboxIds: { inbox: true }, keywords,
  }) as unknown as Email;

  describe('batch functions with an explicit target', () => {
    let client: IJMAPClient;
    let other: IJMAPClient;

    beforeEach(() => {
      client = {
        getMailboxes: vi.fn().mockResolvedValue([box('inbox', 'inbox'), box('arch', 'archive'), box('acc2:x', null, { isShared: true, accountId: 'acc2' } as never)]),
        batchArchiveEmails: vi.fn().mockResolvedValue(undefined),
        batchUpdateKeywords: vi.fn().mockResolvedValue(undefined),
        getAccountId: () => 'acc1',
      } as unknown as IJMAPClient;
      other = { batchUpdateKeywords: vi.fn(), batchArchiveEmails: vi.fn() } as unknown as IJMAPClient;
      useSettingsStore.setState({ archiveMode: 'year' } as never);
      useEmailStore.setState({
        emails: [email('m1'), email('keep')],
        // The selection names another message: a targeted call must leave it alone.
        selectedEmailKeys: new Set(['keep']),
        isUnifiedView: true,
        selectedMailbox: 'inbox',
        searchQuery: '',
        fetchTagCounts: vi.fn(),
        fetchMailboxes: vi.fn(async () => {}),
      } as never);
    });

    it('archives the named messages into the account\'s Archive, by archiveMode', async () => {
      const ok = await useEmailStore.getState().batchArchive(other, { emailIds: ['m1'], client, emails: [email('m1')] });
      expect(ok).toBe(true);
      expect(client.batchArchiveEmails).toHaveBeenCalledWith(
        [{ id: 'm1', receivedAt: '2025-03-04T10:00:00Z' }], 'arch', 'year',
        expect.not.arrayContaining([expect.objectContaining({ isShared: true })]), undefined,
      );
      expect(other.batchArchiveEmails).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['keep']);
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual(['keep']);
    });

    it('keeps the rows where they are still listed, and refreshes the folder counts', async () => {
      const target = { emailIds: ['m1'], client, emails: [email('m1')] };
      // The Archive is the open folder: the archived message belongs there.
      useEmailStore.setState({ selectedMailbox: 'arch' } as never);
      await useEmailStore.getState().batchArchive(other, target);
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['m1', 'keep']);
      // A search still finds it.
      useEmailStore.setState({ selectedMailbox: 'inbox', searchQuery: 'invoice' } as never);
      await useEmailStore.getState().batchArchive(other, target);
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['m1', 'keep']);
      expect(useEmailStore.getState().fetchMailboxes).toHaveBeenCalledTimes(2);
    });

    it('refuses an Archive someone else reads, asking the server for its share map', async () => {
      Object.assign(client, {
        supportsMailboxSharing: () => true,
        getMailboxShareWith: vi.fn(async (id: string) => (id === 'arch' ? { u2: { mayReadItems: true } } : null)),
      });
      await expect(useEmailStore.getState().batchArchive(other, { emailIds: ['m1'], client, emails: [email('m1')] })).rejects.toThrow(/shared/);
      expect(client.batchArchiveEmails).not.toHaveBeenCalled();
    });

    it("files into an Archive someone else reads when the user pressed Archive, as the app's own button does", async () => {
      const getMailboxShareWith = vi.fn(async (id: string) => (id === 'arch' ? { u2: { mayReadItems: true } } : null));
      Object.assign(client, { supportsMailboxSharing: () => true, getMailboxShareWith });
      await useEmailStore.getState().batchArchive(other, { emailIds: ['m1'], client, emails: [email('m1')], userArchive: true });
      expect(client.batchArchiveEmails).toHaveBeenCalled();
      expect(getMailboxShareWith).not.toHaveBeenCalled();
    });

    it('tags the named messages through the target\'s client and skips those already tagged', async () => {
      const ok = await useEmailStore.getState().batchSetTag(other, 'work', true, {
        emailIds: ['m1', 'm2'], client, emails: [email('m1'), email('m2', { '$label:work': true })],
      });
      expect(ok).toBe(true);
      expect(client.batchUpdateKeywords).toHaveBeenCalledWith(['m1'], { 'keywords/$label:work': true }, undefined);
      expect(other.batchUpdateKeywords).not.toHaveBeenCalled();
    });
  });
});

describe('bulk move other account', () => {
  beforeAll(freshStores);

  // "Move to" for a selection in a plain folder view, to a folder of another
  // account of the same login (own Inbox to a team folder, or back). Folder ids
  // repeat across accounts: the team's "Projects" and the own "Archive" are both
  // `f`. The selection must arrive in the folder that was picked, or the move is
  // refused. It must not be filed in the folder of the messages' own account
  // that happens to have the picked folder's id.

  const OWN = 'ee';
  const TEAM = 'ed';

  function folder(id: string, name: string, role: string | null, accountId: string, shared: boolean): Mailbox {
    return {
      id: shared ? `${accountId}:${id}` : id, originalId: shared ? id : undefined, name, role, accountId, isShared: shared,
      sortOrder: 0, totalEmails: 2, unreadEmails: 0, totalThreads: 2, unreadThreads: 0, isSubscribed: true,
      myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true },
    } as unknown as Mailbox;
  }

  const MAILBOXES = [
    folder('a', 'Inbox', 'inbox', OWN, false), folder('f', 'Archive', 'archive', OWN, false),
    folder('a', 'Inbox', 'inbox', TEAM, true), folder('f', 'Projects', null, TEAM, true),
  ];

  const row = (id: string, mailboxId: string) => ({ id, threadId: `t-${id}`, subject: id, receivedAt: '2026-11-11T10:00:00Z', keywords: {}, mailboxIds: { [mailboxId]: true } } as unknown as Email);

  const initial = { auth: useAuthStore.getState(), email: useEmailStore.getState(), settings: useSettingsStore.getState() };

  describe('a bulk move from a plain folder view to a folder of another account', () => {
    let client: Record<string, ReturnType<typeof vi.fn>> & { getAccountId: () => string; getServerUrl: () => string };

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const ok = () => vi.fn().mockResolvedValue(undefined);
      client = {
        getAccountId: () => OWN, getServerUrl: () => 'https://work.example',
        batchMoveEmails: ok(), moveEmail: ok(), copyEmails: vi.fn().mockResolvedValue({}), copyEmailsBetweenAccounts: vi.fn().mockResolvedValue({}),
        getMailboxes: vi.fn().mockResolvedValue(MAILBOXES), getAllMailboxes: vi.fn().mockResolvedValue(MAILBOXES),
        getEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
        getSharedAccounts: vi.fn(() => []),
      } as never;
      useAuthStore.setState({
        isAuthenticated: true, activeAccountId: 'login-a', client: client as never,
        getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
        getAllConnectedClients: () => new Map([['login-a', client]]) as never,
      } as never);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      useAuthStore.setState(initial.auth);
      useEmailStore.setState(initial.email);
      useSettingsStore.setState(initial.settings);
    });

    function open(selectedMailbox: string, rows: Email[]) {
      useEmailStore.setState({
        viewingAccountId: null, selectedMailbox, isUnifiedView: false, selectedKeyword: null, searchQuery: '',
        mailboxes: MAILBOXES, accountMailboxes: {},
        emails: rows, selectedEmail: null, selectedEmailKeys: new Set(rows.map(emailKeyFor)),
        processingReadStatus: new Set(), threadEmailsCache: new Map(), expandedThreadIds: new Set(),
      } as never);
    }

    /** In-place moves the client was asked for: [destination folder id, JMAP account]. */
    const inPlace = () => client.batchMoveEmails.mock.calls.map((call: unknown[]) => [call[1], call[2] ?? OWN]);

    it('team Inbox to the own Archive does not file the selection in the team\'s Projects', async () => {
      open(`${TEAM}:a`, [row('m1', `${TEAM}:a`), row('m2', `${TEAM}:a`)]);
      await useEmailStore.getState().batchMoveToMailbox(client as unknown as IJMAPClient, 'f');
      // `f` in the team account is the team's Projects.
      expect(inPlace()).not.toContainEqual(['f', TEAM]);
    });

    it('own Inbox to the team\'s Projects copies the selection into Projects, across the accounts', async () => {
      client.copyEmailAcrossAccounts = vi.fn(async (id: string) => `copy-${id}`);
      open('a', [row('m1', 'a'), row('m2', 'a')]);
      expect(await useEmailStore.getState().batchMoveToMailbox(client as unknown as IJMAPClient, `${TEAM}:f`)).toBe(true);
      expect(client.copyEmailAcrossAccounts.mock.calls.map((call: unknown[]) => call.slice(0, 4)))
        .toEqual([['m1', OWN, TEAM, 'f'], ['m2', OWN, TEAM, 'f']]);
      // `f` in the own account is the own Archive.
      expect(inPlace()).not.toContainEqual(['f', OWN]);
      expect(useEmailStore.getState().emails).toEqual([]);
    });
  });
});

describe('bulk move routing', () => {
  beforeAll(freshStores);

  const initialStore = useEmailStore.getState();
  const initialAuth = useAuthStore.getState();
  const mailbox = (id: string, owner = 'owner', shared = false): Mailbox => ({
    id: shared ? `${owner}:${id}` : id, originalId: id, accountId: owner,
    name: id, isShared: shared, myRights: { mayAddItems: true },
  } as Mailbox);
  const email = (login: string, id: string, owner = 'owner'): Email => ({
    id, threadId: `thread-${id}`, sourceClientAccountId: login, sourceAccountId: owner,
    mailboxIds: { inbox: true }, keywords: {}, receivedAt: '2026-10-01T12:00:00Z',
    size: 100, hasAttachment: false,
  } as Email);
  const unstamped = (id: string): Email => ({
    ...email('a', id), sourceClientAccountId: undefined, sourceAccountId: undefined,
  });

  // Keep the real request serializer, authenticatedFetch and Email/set handling.
  // A synthetic connected session avoids discovery and keepalive traffic.
  function client(login: string, owner = 'owner'): JMAPClient {
    const server = `https://${login}.example.invalid`;
    const result = JMAPClient.withBearer(server, `token-${login}`, `${login}@example.invalid`);
    Object.assign(result, { accountId: owner, apiUrl: `${server}/jmap/api` });
    return result;
  }

  type SetArgs = { accountId: string; update: Record<string, { mailboxIds: Record<string, boolean> }> };
  type Wire = { url: string; auth: string | null; args: SetArgs };
  let a: JMAPClient;
  let b: JMAPClient;
  let clients: Map<string, JMAPClient>;
  let requests: Wire[];
  let serverMailboxes: Map<string, Record<string, boolean>>;
  let refresh: ReturnType<typeof vi.fn<typeof initialStore.refreshCurrentMailbox>>;
  let cross: ReturnType<typeof vi.fn<typeof initialStore.crossAccountMoveEmails>>;
  const serverKey = (login: string, owner: string, id: string) => JSON.stringify([login, owner, id]);

  function select(rows: Email[], selected = rows): void {
    useEmailStore.setState({
      emails: rows, selectedEmail: selected[0] ?? null,
      selectedEmailKeys: new Set(selected.map(emailKeyFor)),
    });
  }

  function expectRequests(expected: Array<[string, string, string[], string?]>): void {
    expect(requests).toEqual(expected.map(([login, owner, ids, dest = 'dest']) => ({
      url: `https://${login}.example.invalid/jmap/api`, auth: `Bearer token-${login}`,
      args: { accountId: owner, update: Object.fromEntries(ids.map(id => [id, { mailboxIds: { [dest]: true } }])) },
    })));
  }

  /**
   * The rows of a login that is gone stay where they are, listed and selected,
   * and nothing is written for them through another login; the rest move.
   */
  async function expectNotConnected(stranded: Email, moved: Email): Promise<void> {
    await useEmailStore.getState().batchMoveToMailbox(a, 'dest');
    expectRequests([['a', 'owner', [moved.id]]]);
    expect(cross).not.toHaveBeenCalled();
    const after = useEmailStore.getState();
    expect(after.error).toMatch(/not connected/i);
    expect(after.isLoading).toBe(false);
    expect(after.emails).toEqual([stranded]);
    expect([...after.selectedEmailKeys]).toEqual([emailKeyFor(stranded)]);
  }

  /** The cross-account moves asked for: [from login, ids, owner]. */
  function crossMoves(): Array<[string, string[], string | undefined]> {
    return cross.mock.calls.map(([sources, toLogin, mailboxId, toAccount, fromAccount]) => {
      expect([toLogin, mailboxId, toAccount]).toEqual(['a', 'dest', undefined]);
      const [[login, ids]] = [...sources];
      return [login, ids, fromAccount];
    });
  }

  beforeEach(() => {
    clearAllHooks();
    a = client('a'); b = client('b'); clients = new Map([['a', a], ['b', b]]);
    requests = []; serverMailboxes = new Map();
    refresh = vi.fn<typeof initialStore.refreshCurrentMailbox>().mockResolvedValue(undefined);
    // "Move to" offers the folders of the login the selection is in, and only
    // for a selection of one login. A message of another account of that login
    // goes there across accounts (crossAccountMoveEmails has tests of its own),
    // since `dest` names another folder, or none, in its account.
    cross = vi.fn<typeof initialStore.crossAccountMoveEmails>().mockResolvedValue(true);
    vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { methodCalls: Array<[string, SetArgs, string]> };
      const responses = body.methodCalls.map(([method, args, tag]) => {
        expect(method).toBe('Email/set');
        const auth = new Headers(init?.headers).get('Authorization');
        const login = new URL(String(url)).hostname.split('.')[0];
        expect(auth).toBe(`Bearer token-${login}`);
        requests.push({ url: String(url), auth, args });
        // These responses explicitly confirm every requested ID. Partial-result
        // accounting is intentionally outside this routing regression suite.
        for (const [id, patch] of Object.entries(args.update)) {
          serverMailboxes.set(serverKey(login, args.accountId, id), patch.mailboxIds);
        }
        return [method, { accountId: args.accountId, updated: Object.fromEntries(Object.keys(args.update).map(id => [id, null])) }, tag];
      });
      return new Response(JSON.stringify({ methodResponses: responses }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    }));
    useAuthStore.setState({
      activeAccountId: 'a', client: a,
      getClientForAccount: (id: string) => clients.get(id),
    });
    useEmailStore.setState({
      ...initialStore, isUnifiedView: true, unifiedRole: 'inbox', crossView: null,
      selectedMailbox: '__unified_inbox__', selectedKeyword: null, viewingAccountId: null,
      searchQuery: '', emails: [], selectedEmail: null, selectedEmailKeys: new Set(),
      mailboxes: [mailbox('inbox'), mailbox('dest')], accountMailboxes: {},
      threadEmailsCache: new Map(), expandedThreadIds: new Set(),
      error: null, isLoading: false, refreshCurrentMailbox: refresh, crossAccountMoveEmails: cross,
    });
  });

  afterEach(() => {
    clearAllHooks();
    vi.unstubAllGlobals();
    useEmailStore.setState(initialStore);
    useAuthStore.setState(initialAuth);
  });

  describe('bulk Move authenticated-client routing', () => {
    it('moves nothing for a selection of two logins, and leaves an unselected namesake alone', async () => {
      const selectedA = email('a', 'p'), namesakeA = email('a', 'q'), selectedB = email('b', 'q');
      select([selectedA, namesakeA, selectedB], [selectedA, selectedB]);
      serverMailboxes.set(serverKey('a', 'owner', 'q'), { inbox: true });

      expect(await useEmailStore.getState().batchMoveToMailbox(a, 'dest')).toBe(false);

      expectRequests([]);
      expect(cross).not.toHaveBeenCalled();
      expect(serverMailboxes.get(serverKey('a', 'owner', 'q'))).toEqual({ inbox: true });
      expect(useEmailStore.getState().emails).toEqual([selectedA, namesakeA, selectedB]);
      expect(useEmailStore.getState().error).toMatch(/several accounts/);
    });

    it('moves only the selected login\'s copy, in that login\'s folder, when another login has the same ID', async () => {
      useEmailStore.setState({ accountMailboxes: { b: [mailbox('inbox'), mailbox('dest')] } });
      const other = email('a', 'same'), selected = email('b', 'same');
      select([other, selected], [selected]);
      await useEmailStore.getState().batchMoveToMailbox(a, 'dest');
      expectRequests([['b', 'owner', ['same']]]);
      expect(cross).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails).toContain(other);
    });

    it('keeps delegated owners separate when they share a reaching login', async () => {
      select([email('a', 'p'), email('a', 'q', 'shared')]);
      await useEmailStore.getState().batchMoveToMailbox(a, 'dest');
      expectRequests([['a', 'owner', ['p']]]);
      expect(crossMoves()).toEqual([['a', ['q'], 'shared']]);
    });

    it('preserves personal-folder routing for unstamped messages', async () => {
      useEmailStore.setState({ isUnifiedView: false, selectedMailbox: 'inbox' });
      select([unstamped('p'), unstamped('q')]);
      await useEmailStore.getState().batchMoveToMailbox(a, 'dest');
      expectRequests([['a', 'owner', ['p', 'q']]]);
      expect(refresh).toHaveBeenCalledWith(a);
    });

    it.each([false, true])('preserves direct shared-folder routing (viewing account=%s)', async viewing => {
      const login = viewing ? 'b' : 'a';
      const folders = [mailbox('inbox', 'shared', true), mailbox('dest', 'shared', true)];
      useEmailStore.setState({
        isUnifiedView: false, selectedMailbox: 'shared:inbox', viewingAccountId: viewing ? 'b' : null,
        mailboxes: viewing ? [] : folders, accountMailboxes: viewing ? { b: folders } : {},
      });
      select([unstamped('p'), unstamped('q')]);
      await useEmailStore.getState().batchMoveToMailbox(a, 'shared:dest');
      expectRequests([[login, 'shared', ['p', 'q']]]);
    });

    it('uses the viewing client for an unstamped personal folder', async () => {
      b = client('b', 'owner-b'); clients.set('b', b);
      useEmailStore.setState({
        isUnifiedView: false, selectedMailbox: 'inbox', viewingAccountId: 'b',
        accountMailboxes: { b: [mailbox('inbox', 'owner-b'), mailbox('dest', 'owner-b')] },
      });
      select([unstamped('p'), unstamped('q')]);
      await useEmailStore.getState().batchMoveToMailbox(a, 'dest');
      expectRequests([['b', 'owner-b', ['p', 'q']]]);
    });

    it('routes selected expanded-thread members without moving an unselected list namesake', async () => {
      useEmailStore.setState({ accountMailboxes: { b: [mailbox('inbox'), mailbox('dest')] } });
      const other = email('a', 'same'), member = email('b', 'same');
      select([other], [member]);
      useEmailStore.setState({ threadEmailsCache: new Map([[threadKeyFor(member), [member]]]) });
      await useEmailStore.getState().batchMoveToMailbox(a, 'dest');
      expectRequests([['b', 'owner', ['same']]]);
      expect(cross).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails).toEqual([other]);
    });

    it('leaves a disconnected login\'s rows alone instead of using another login', async () => {
      clients.delete('b');
      useEmailStore.setState({ accountMailboxes: { b: [mailbox('inbox'), mailbox('dest')] } });
      const listedA = email('a', 'p'), stranded = email('b', 'q');
      select([listedA, stranded], [stranded]);
      expect(await useEmailStore.getState().batchMoveToMailbox(a, 'dest')).toBe(false);
      expectRequests([]);
      expect(cross).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails).toEqual([listedA, stranded]);
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual([emailKeyFor(stranded)]);
    });

    it('rejects an owner stamp without a reaching login instead of using the active client', async () => {
      const moved = email('a', 'p'), stranded = { ...email('b', 'q'), sourceClientAccountId: undefined };
      select([moved, stranded]);
      await expectNotConnected(stranded, moved);
    });

    it('preserves explicit-target routing without using the unrelated selection', async () => {
      const selected = email('a', 'selected');
      select([selected]);
      await useEmailStore.getState().batchMoveToMailbox(a, 'dest', { client: b, accountId: 'shared', emailIds: ['unloaded'] });
      expectRequests([['b', 'shared', ['unloaded']]]);
      expect(useEmailStore.getState().emails).toEqual([selected]);
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual([emailKeyFor(selected)]);
    });
  });
});

describe('copy to folder', () => {
  beforeAll(freshStores);

  // #1888: Copy to a folder of the message's own login, the login's own
  // folders and the shared accounts' (a team mailbox), keeping the original.

  type Store = ReturnType<typeof useEmailStore.getState>;

  function makeEmail(id: string, extra: Partial<Email> = {}): Email {
    return {
      id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true },
      size: 100, receivedAt: '2026-11-20T10:00:00Z', blobId: `blob-${id}`,
      from: [{ name: 'X', email: 'x@example.com' }], to: [{ name: 'Y', email: 'y@example.com' }],
      subject: id, preview: '', hasAttachment: false, textBody: [], htmlBody: [], bodyValues: {},
      ...extra,
    };
  }

  const folder = (id: string, accountId: string, extra: Partial<Mailbox> = {}) => ({
    id, name: id, role: undefined, sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
    isSubscribed: true, accountId, ...extra,
  }) as unknown as Mailbox;

  const own = [folder('inbox', 'jmap-A', { role: 'inbox' }), folder('projects', 'jmap-A')];
  // The team's folders, reached through the same login: namespaced ids.
  const team = [
    folder('jmap-team:t-inbox', 'jmap-team', { isShared: true, originalId: 't-inbox', role: 'inbox' }),
    folder('jmap-team:t-sub', 'jmap-team', { isShared: true, originalId: 't-sub' }),
  ];

  let client: {
    getAccountId: () => string;
    getServerUrl: () => string;
    addEmailToMailbox: ReturnType<typeof vi.fn>;
    copyEmailAcrossAccounts: ReturnType<typeof vi.fn>;
    moveEmail: ReturnType<typeof vi.fn>;
    deleteEmail: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    client = {
      getAccountId: () => 'jmap-A',
      getServerUrl: () => 'https://mail.example.com',
      addEmailToMailbox: vi.fn(async () => {}),
      copyEmailAcrossAccounts: vi.fn(async () => 'copied'),
      moveEmail: vi.fn(async () => {}),
      deleteEmail: vi.fn(async () => {}),
    };
    useAuthStore.setState({
      activeAccountId: 'local-A',
      client: client as never,
      getClientForAccount: (id: string) => (id === 'local-A' ? client : undefined) as never,
      getAllConnectedClients: () => new Map([['local-A', client]]) as never,
    } as never);
    const e1 = makeEmail('e1');
    useEmailStore.setState({
      emails: [e1, makeEmail('e2')],
      selectedEmail: e1,
      selectedEmailKeys: new Set(),
      selectedMailbox: 'inbox',
      viewingAccountId: null,
      mailboxes: [...own, ...team],
      accountMailboxes: {},
      error: null,
      fetchMailboxes: vi.fn(async () => {}) as unknown as Store['fetchMailboxes'],
      fetchAccountMailboxes: vi.fn(async () => {}) as unknown as Store['fetchAccountMailboxes'],
    });
  });

  describe('copyToFolder (#1888)', () => {
    it("copies into a team mailbox's folder with Email/copy, keeping the original", async () => {
      const e1 = useEmailStore.getState().emails[0];
      await useEmailStore.getState().copyToFolder([e1], 'jmap-team:t-sub');
      expect(client.copyEmailAcrossAccounts).toHaveBeenCalledWith('e1', 'jmap-A', 'jmap-team', 't-sub', { keepOriginal: true });
      expect(client.deleteEmail).not.toHaveBeenCalled();
      expect(client.moveEmail).not.toHaveBeenCalled();
      const state = useEmailStore.getState();
      expect(state.emails.map((e) => e.id)).toEqual(['e1', 'e2']);
      expect(state.selectedEmail?.id).toBe('e1');
    });

    it('puts it in another folder of the same account too, and the row says so', async () => {
      const e1 = useEmailStore.getState().emails[0];
      await useEmailStore.getState().copyToFolder([e1], 'projects');
      expect(client.addEmailToMailbox).toHaveBeenCalledWith('e1', 'projects', undefined);
      expect(client.copyEmailAcrossAccounts).not.toHaveBeenCalled();
      expect(client.moveEmail).not.toHaveBeenCalled();
      const state = useEmailStore.getState();
      expect(state.emails[0].mailboxIds).toEqual({ inbox: true, projects: true });
      expect(state.selectedEmail?.mailboxIds).toEqual({ inbox: true, projects: true });
      expect(state.emails[1].mailboxIds).toEqual({ inbox: true });
      expect(state.fetchMailboxes).toHaveBeenCalledWith(client);
    });

    it("copies from a team mailbox into the user's own folder", async () => {
      const shared = makeEmail('s1', { mailboxIds: { 't-inbox': true } });
      useEmailStore.setState({ emails: [shared], selectedEmail: shared, selectedMailbox: 'jmap-team:t-inbox' });
      await useEmailStore.getState().copyToFolder([shared], 'projects');
      expect(client.copyEmailAcrossAccounts).toHaveBeenCalledWith('s1', 'jmap-team', 'jmap-A', 'projects', { keepOriginal: true });
      expect(client.addEmailToMailbox).not.toHaveBeenCalled();
    });

    it("adds a team folder within the team's own account", async () => {
      const shared = makeEmail('s1', { mailboxIds: { 't-inbox': true } });
      useEmailStore.setState({ emails: [shared], selectedEmail: shared, selectedMailbox: 'jmap-team:t-inbox' });
      await useEmailStore.getState().copyToFolder([shared], 'jmap-team:t-sub');
      expect(client.addEmailToMailbox).toHaveBeenCalledWith('s1', 't-sub', 'jmap-team');
      expect(client.copyEmailAcrossAccounts).not.toHaveBeenCalled();
    });

    it("refuses a folder that isn't among the login's folders", async () => {
      const e1 = useEmailStore.getState().emails[0];
      await expect(useEmailStore.getState().copyToFolder([e1], 'nowhere')).rejects.toThrow();
      expect(client.addEmailToMailbox).not.toHaveBeenCalled();
      expect(client.copyEmailAcrossAccounts).not.toHaveBeenCalled();
    });
  });
});

describe('cross account copy', () => {
  beforeAll(freshStores);

  type Store = ReturnType<typeof useEmailStore.getState>;

  function makeEmail(id: string, extra: Partial<Email> = {}): Email {
    return {
      id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true },
      size: 100, receivedAt: new Date().toISOString(), blobId: `blob-${id}`,
      from: [{ name: 'X', email: 'x@example.com' }], to: [{ name: 'Y', email: 'y@example.com' }],
      subject: id, preview: '', hasAttachment: false, textBody: [], htmlBody: [], bodyValues: {},
      ...extra,
    };
  }

  function makeClient(jmapAccountId: string) {
    return {
      getAccountId: () => jmapAccountId,
      getEmail: vi.fn(async (id: string) => makeEmail(id)),
      fetchBlob: vi.fn(async () => new Blob(['raw'])),
      importRawEmail: vi.fn(async () => 'imported'),
      deleteEmail: vi.fn(async () => {}),
      copyEmailAcrossAccounts: vi.fn(async () => 'copied'),
    };
  }

  describe('email-store crossAccountMoveEmails keepOriginal', () => {
    let source: ReturnType<typeof makeClient>;
    let dest: ReturnType<typeof makeClient>;

    beforeEach(() => {
      source = makeClient('jmap-A');
      dest = makeClient('jmap-B');
      const clients: Record<string, unknown> = { 'local-A': source, 'local-B': dest };
      useAuthStore.setState({
        activeAccountId: 'local-A',
        getClientForAccount: (id: string) => clients[id] as never,
      } as never);
      const e1 = makeEmail('e1');
      useEmailStore.setState({
        emails: [e1, makeEmail('e2')],
        selectedEmail: e1,
        selectedEmailKeys: new Set(['e1', 'e2']),
        selectedMailbox: 'inbox',
        viewingAccountId: null,
        mailboxes: [],
        accountMailboxes: {},
        error: null,
        fetchMailboxes: vi.fn(async () => {}) as unknown as Store['fetchMailboxes'],
        fetchAccountMailboxes: vi.fn(async () => {}) as unknown as Store['fetchAccountMailboxes'],
      });
    });

    it('a move imports, deletes the source and drops it from the view', async () => {
      await useEmailStore.getState().crossAccountMoveEmails(new Map([['local-A', ['e1']]]), 'local-B', 'dest-inbox');

      expect(dest.importRawEmail).toHaveBeenCalledWith(expect.any(Blob), { 'dest-inbox': true }, { $seen: true }, undefined, expect.any(String));
      expect(source.deleteEmail).toHaveBeenCalledWith('e1', undefined);
      const state = useEmailStore.getState();
      expect(state.emails.map((e) => e.id)).toEqual(['e2']);
      expect(state.selectedEmail).toBeNull();
      expect(state.selectedEmailKeys.has('e1')).toBe(false);
    });

    it('a copy imports but keeps the source, the view and the selection', async () => {
      await useEmailStore.getState().crossAccountMoveEmails(
        new Map([['local-A', ['e1', 'e2']]]), 'local-B', 'dest-inbox', undefined, undefined, { keepOriginal: true },
      );

      expect(dest.importRawEmail).toHaveBeenCalledTimes(2);
      // Each copy keeps its original date instead of arriving as today's mail.
      const e1 = await source.getEmail.mock.results[0].value;
      expect((dest.importRawEmail.mock.calls[0] as unknown[])[4]).toBe(e1.receivedAt);
      expect(source.deleteEmail).not.toHaveBeenCalled();
      const state = useEmailStore.getState();
      expect(state.emails.map((e) => e.id)).toEqual(['e1', 'e2']);
      expect(state.selectedEmail?.id).toBe('e1');
      expect([...state.selectedEmailKeys]).toEqual(['e1', 'e2']);
      expect(state.isLoading).toBe(false);
      // Only the destination's folders changed.
      expect(useEmailStore.getState().fetchAccountMailboxes).toHaveBeenCalledWith(dest, 'local-B');
      expect(useEmailStore.getState().fetchMailboxes).not.toHaveBeenCalled();
    });

    it('a copy through one client asks Email/copy to keep the original', async () => {
      await useEmailStore.getState().crossAccountMoveEmails(
        new Map([['local-A', ['e1']]]), 'local-A', 'team-inbox', 'jmap-team', undefined, { keepOriginal: true },
      );
      expect(source.copyEmailAcrossAccounts).toHaveBeenCalledWith('e1', 'jmap-A', 'jmap-team', 'team-inbox', { keepOriginal: true });
    });

    it('a move through one client keeps calling Email/copy without options', async () => {
      await useEmailStore.getState().crossAccountMoveEmails(
        new Map([['local-A', ['e1']]]), 'local-A', 'team-inbox', 'jmap-team',
      );
      expect(source.copyEmailAcrossAccounts).toHaveBeenCalledWith('e1', 'jmap-A', 'jmap-team', 'team-inbox', undefined);
    });

    it('reports a failed copy as a copy', async () => {
      dest.importRawEmail.mockRejectedValueOnce(new Error('overQuota'));
      await expect(useEmailStore.getState().crossAccountMoveEmails(
        new Map([['local-A', ['e1']]]), 'local-B', 'dest-inbox', undefined, undefined, { keepOriginal: true },
      )).rejects.toThrow('Failed to copy email: overQuota');
      expect(useEmailStore.getState().emails).toHaveLength(2);
    });
  });

  describe('email-store copyEmailsToAccount', () => {
    let crossSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      const clients: Record<string, unknown> = { 'local-A': makeClient('jmap-A'), 'local-B': makeClient('jmap-B') };
      useAuthStore.setState({
        activeAccountId: 'local-A',
        getClientForAccount: (id: string) => clients[id] as never,
      } as never);
      crossSpy = vi.fn().mockResolvedValue(undefined);
      useEmailStore.setState({
        emails: [
          makeEmail('e1'),
          makeEmail('e2', { sourceClientAccountId: 'local-B', sourceAccountId: 'jmap-B' }),
        ],
        selectedEmail: null,
        selectedMailbox: 'inbox',
        viewingAccountId: null,
        mailboxes: [],
        accountMailboxes: {},
        error: null,
        crossAccountMoveEmails: crossSpy as unknown as Store['crossAccountMoveEmails'],
      });
    });

    it('copies through crossAccountMoveEmails with keepOriginal', async () => {
      await useEmailStore.getState().copyEmailsToAccount(['e1'], 'local-B', 'dest-inbox');
      expect(crossSpy).toHaveBeenCalledWith(
        new Map([['local-A', ['e1']]]), 'local-B', 'dest-inbox', undefined, undefined, { keepOriginal: true },
      );
    });

    it('refuses to copy messages into the account they are in', async () => {
      await expect(useEmailStore.getState().copyEmailsToAccount(['e1', 'e2'], 'local-B', 'dest-inbox'))
        .rejects.toThrow('already in that account');
      expect(crossSpy).not.toHaveBeenCalled();
    });
  });
});

describe('cross account move', () => {
  beforeAll(freshStores);

  type Store = ReturnType<typeof useEmailStore.getState>;

  // The routing tests replace it with a spy; the carry-over test needs the real one.
  const realCrossAccountMoveEmails = useEmailStore.getState().crossAccountMoveEmails;

  function makeMailbox(overrides: Partial<Mailbox>): Mailbox {
    return {
      id: 'inbox',
      name: 'Inbox',
      sortOrder: 0,
      totalEmails: 0,
      unreadEmails: 0,
      totalThreads: 0,
      unreadThreads: 0,
      myRights: {
        mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true,
        maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
      },
      isSubscribed: true,
      isShared: false,
      ...overrides,
    };
  }

  function makeEmail(id: string, mailboxServerId: string): Email {
    return {
      id, threadId: `t-${id}`, mailboxIds: { [mailboxServerId]: true }, keywords: {},
      size: 100, receivedAt: new Date().toISOString(),
      from: [{ name: 'X', email: 'x@example.com' }], to: [{ name: 'Y', email: 'y@example.com' }],
      subject: id, preview: '', hasAttachment: false, textBody: [], htmlBody: [], bodyValues: {},
    };
  }

  // Own account (JMAP acct "jmap-A", reached via local account "local-A") and a
  // delegated/shared folder owned by another JMAP account ("jmap-B").
  const ownInbox = makeMailbox({ id: 'inbox-A', role: 'inbox', accountId: 'jmap-A', originalId: 'srv-inbox-A' });
  const ownArchive = makeMailbox({ id: 'archive-A', role: 'archive', accountId: 'jmap-A', originalId: 'srv-archive-A' });
  const sharedTeamA = makeMailbox({ id: 'jmap-B:srv-teamA', name: 'TeamA', accountId: 'jmap-B', originalId: 'srv-teamA', isShared: true });

  describe('email-store moveToMailboxCrossAware', () => {
    let crossSpy: ReturnType<typeof vi.fn>;
    let moveSpy: ReturnType<typeof vi.fn>;
    const client = {} as IJMAPClient;

    beforeEach(() => {
      const email = makeEmail('e1', 'srv-inbox-A');
      email.accountId = 'local-A';
      crossSpy = vi.fn().mockResolvedValue(undefined);
      moveSpy = vi.fn().mockResolvedValue(undefined);
      // The login browsed is the active one: its folders are `mailboxes`.
      const loginA = { getAccountId: () => 'jmap-A', getServerUrl: () => 'https://a.example' };
      useAuthStore.setState({
        activeAccountId: 'local-A', client: loginA as never,
        getClientForAccount: ((id: string) => (id === 'local-A' ? loginA : undefined)) as never,
        getAllConnectedClients: (() => new Map([['local-A', loginA]])) as never,
      } as never);
      useEmailStore.setState({
        emails: [email],
        mailboxes: [ownInbox, ownArchive, sharedTeamA],
        selectedMailbox: 'inbox-A',
        viewingAccountId: 'local-A',
        isUnifiedView: false,
        accountMailboxes: {},
        crossAccountMoveEmails: crossSpy as unknown as Store['crossAccountMoveEmails'],
        moveToMailbox: moveSpy as unknown as Store['moveToMailbox'],
      });
    });

    it('routes an own → shared (cross-account) move through crossAccountMoveEmails', async () => {
      await useEmailStore.getState().moveToMailboxCrossAware(client, 'e1', 'jmap-B:srv-teamA');

      expect(moveSpy).not.toHaveBeenCalled();
      // copy into the owner's (jmap-B) TeamA via the viewer's client, using the
      // destination's raw server id; source is own, so no source override.
      expect(crossSpy).toHaveBeenCalledWith(
        new Map([['local-A', ['e1']]]),
        'local-A',
        'srv-teamA',
        'jmap-B',
        undefined,
      );
    });

    it('routes a same-account move through the single-account moveToMailbox', async () => {
      await useEmailStore.getState().moveToMailboxCrossAware(client, 'e1', 'archive-A');

      expect(crossSpy).not.toHaveBeenCalled();
      expect(moveSpy).toHaveBeenCalledWith(client, 'e1', 'archive-A', undefined);
    });

    it('reverse: shared → own also routes cross-account (source override set)', async () => {
      const email = makeEmail('e2', 'srv-teamA');
      email.accountId = 'local-A';
      useEmailStore.setState({ emails: [email], selectedMailbox: 'jmap-B:srv-teamA' });

      await useEmailStore.getState().moveToMailboxCrossAware(client, 'e2', 'inbox-A');

      expect(moveSpy).not.toHaveBeenCalled();
      expect(crossSpy).toHaveBeenCalledWith(
        new Map([['local-A', ['e2']]]),
        'local-A',
        'srv-inbox-A',
        undefined,      // dest (own) not shared
        'jmap-B',       // source shared → override to owner account
      );
    });
  });

  describe('email-store crossAccountMoveEmails between two servers', () => {
    it('imports the message with every keyword, the Stalwart 1.0 attachment keyword included', async () => {
      const blob = new Blob(['From: x@example.com\r\n\r\nhi']);
      const keywords = { $seen: true, '$label:work': true, $hasattachment: true };
      const source = makeClientDouble({
        getEmail: vi.fn().mockResolvedValue({ id: 'e1', blobId: 'blob-1', keywords }),
        fetchBlob: vi.fn().mockResolvedValue(blob),
        deleteEmail: vi.fn().mockResolvedValue(undefined),
      });
      const dest = makeClientDouble({ importRawEmail: vi.fn().mockResolvedValue('imported-1') });
      useAuthStore.setState({
        activeAccountId: 'login-A',
        getClientForAccount: ((id: string) => (id === 'login-A' ? source : id === 'login-B' ? dest : undefined)) as never,
      } as never);
      useEmailStore.setState({
        emails: [makeEmail('e1', 'srv-inbox-A')],
        crossAccountMoveEmails: realCrossAccountMoveEmails,
        // The background folder refresh after the move is not under test.
        fetchMailboxes: vi.fn().mockResolvedValue(undefined) as unknown as Store['fetchMailboxes'],
        fetchAccountMailboxes: vi.fn().mockResolvedValue(undefined) as unknown as Store['fetchAccountMailboxes'],
      });

      await useEmailStore.getState().crossAccountMoveEmails(new Map([['login-A', ['e1']]]), 'login-B', 'inbox-B');

      expect(dest.importRawEmail).toHaveBeenCalledWith(blob, { 'inbox-B': true }, keywords, undefined, undefined);
      expect(source.deleteEmail).toHaveBeenCalledWith('e1', undefined);
    });
  });
});

describe('cross account move pool', () => {
  beforeAll(freshStores);

  type Store = ReturnType<typeof useEmailStore.getState>;

  // A move to a shared account is one Email/get, Email/copy and Email/set per
  // message, each a request someone waits for (30 s, its wait included). Sent
  // for every message at once, a selection of 1,000 at a limit of 4 left the
  // tail waiting past its deadline: not sent, reported as not moved.

  describe('moving 1,000 messages to another account', () => {
    const initial = { auth: useAuthStore.getState(), email: useEmailStore.getState() };
    let waiting = 0;
    let mostWaiting = 0;

    beforeEach(() => {
      vi.useFakeTimers();
      waiting = 0;
      mostWaiting = 0;
      const slots = new RequestSlots(() => 4);
      // One request on the server's side: 200 ms once it has its slot.
      const request = () => {
        waiting++;
        mostWaiting = Math.max(mostWaiting, waiting);
        return slots.run(() => {
          waiting--;
          return new Promise<void>((resolve) => setTimeout(resolve, 200));
        }, { timeoutMs: 30_000 }).catch((error: Error) => {
          waiting--;
          throw error;
        });
      };
      const client = {
        getAccountId: () => 'own',
        copyEmailAcrossAccounts: vi.fn(async (id: string) => {
          await request(); // Email/get of its keywords
          await request(); // Email/copy
          await request(); // Email/set destroying the original
          return `copy-${id}`;
        }),
      };
      useAuthStore.setState({ activeAccountId: 'login', getClientForAccount: () => client as never } as never);
      useEmailStore.setState({
        emails: [], selectedEmail: null, selectedEmailKeys: new Set(), selectedMailbox: 'inbox', viewingAccountId: null,
        mailboxes: [], accountMailboxes: {}, error: null,
        fetchMailboxes: vi.fn(async () => {}) as unknown as Store['fetchMailboxes'],
        fetchAccountMailboxes: vi.fn(async () => {}) as unknown as Store['fetchAccountMailboxes'],
      });
    });

    afterEach(() => {
      vi.useRealTimers();
      useAuthStore.setState(initial.auth);
      useEmailStore.setState(initial.email);
    });

    it('moves them all, a few at a time', async () => {
      const ids = Array.from({ length: 1000 }, (_, i) => `m${i}`);
      const receipts: unknown[] = [];
      const move = useEmailStore.getState().crossAccountMoveEmails(new Map([['login', ids]]), 'login', 'team-inbox', 'team', 'own', { receipts: receipts as never });
      const outcome = move.then(() => 'moved', (error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(400_000);
      expect(await outcome).toBe('moved');
      expect(receipts).toHaveLength(1000);
      // Never more requests waiting for a slot than transfers at a time.
      expect(mostWaiting).toBeLessThanOrEqual(4);
    });
  });
});

describe('cross account undo', () => {
  beforeAll(freshStores);

  type Store = ReturnType<typeof useEmailStore.getState>;

  // Undo after a move to another account: the message moves back the way it
  // went (copy back, delete the copy) and gets its folders and read state back.

  function makeEmail(id: string, mailboxServerId: string): Email {
    return {
      id, threadId: `t-${id}`, mailboxIds: { [mailboxServerId]: true }, keywords: {},
      size: 100, receivedAt: '2026-10-01T08:00:00Z',
      from: [{ name: 'X', email: 'x@example.com' }], to: [{ name: 'Y', email: 'y@example.com' }],
      subject: id, preview: '', hasAttachment: false, textBody: [], htmlBody: [], bodyValues: {},
    };
  }

  describe('Undo of a move to another account (two servers)', () => {
    const blob = new Blob(['From: x@example.com\r\n\r\nhi']);
    let source: Record<string, ReturnType<typeof vi.fn>>;
    let dest: Record<string, ReturnType<typeof vi.fn>>;

    beforeEach(() => {
      source = {
        getAccountId: vi.fn(() => 'acct-A'),
        getEmail: vi.fn().mockResolvedValue({ id: 'e1', blobId: 'blob-1', keywords: { $seen: true }, receivedAt: '2026-10-01T08:00:00Z' }),
        fetchBlob: vi.fn().mockResolvedValue(blob),
        deleteEmail: vi.fn().mockResolvedValue(undefined),
        importRawEmail: vi.fn().mockResolvedValue('back-1'),
        restoreEmails: vi.fn().mockResolvedValue(undefined),
      };
      dest = {
        getAccountId: vi.fn(() => 'acct-B'),
        importRawEmail: vi.fn().mockResolvedValue('copy-1'),
        getEmail: vi.fn().mockResolvedValue({ id: 'copy-1', blobId: 'blob-2', keywords: { $seen: true }, receivedAt: '2026-10-01T08:00:00Z' }),
        fetchBlob: vi.fn().mockResolvedValue(blob),
        deleteEmail: vi.fn().mockResolvedValue(undefined),
      };
      useAuthStore.setState({
        activeAccountId: 'login-A',
        getClientForAccount: ((id: string) => (id === 'login-A' ? source : id === 'login-B' ? dest : undefined)) as never,
      } as never);
      useEmailStore.setState({
        emails: [makeEmail('e1', 'srv-inbox-A')],
        fetchMailboxes: vi.fn().mockResolvedValue(undefined) as unknown as Store['fetchMailboxes'],
        fetchAccountMailboxes: vi.fn().mockResolvedValue(undefined) as unknown as Store['fetchAccountMailboxes'],
        refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined) as unknown as Store['refreshCurrentMailbox'],
      });
    });

    it('notes where each moved message went', async () => {
      const receipts: CrossAccountMoveReceipt[] = [];
      await useEmailStore.getState().crossAccountMoveEmails(new Map([['login-A', ['e1']]]), 'login-B', 'inbox-B', undefined, undefined, { receipts });
      expect(receipts).toEqual([{
        sourceLogin: 'login-A', sourceJmapAccountId: 'acct-A', sourceEmailId: 'e1',
        destLogin: 'login-B', destJmapAccountId: 'acct-B', destEmailId: 'copy-1',
      }]);
    });

    it('notes nothing for a copy, which keeps the original', async () => {
      const receipts: CrossAccountMoveReceipt[] = [];
      await useEmailStore.getState().crossAccountMoveEmails(new Map([['login-A', ['e1']]]), 'login-B', 'inbox-B', undefined, undefined, { keepOriginal: true, receipts });
      expect(receipts).toEqual([]);
    });

    it('moves the message back into its folders, read state included, and deletes the copy', async () => {
      const receipts: CrossAccountMoveReceipt[] = [{
        sourceLogin: 'login-A', sourceJmapAccountId: 'acct-A', sourceEmailId: 'e1',
        destLogin: 'login-B', destJmapAccountId: 'acct-B', destEmailId: 'copy-1',
      }];
      // Taken before the move: in two folders, unread. Plus a message that
      // stayed in its account.
      const batches: EmailRestoreBatch[] = [{
        client: source as unknown as IJMAPClient,
        points: [
          { id: 'e1', mailboxIds: { 'srv-inbox-A': true, 'srv-work-A': true }, seen: false },
          { id: 'e2', mailboxIds: { 'srv-inbox-A': true }, seen: true },
        ],
      }];

      await useEmailStore.getState().undoMove({} as IJMAPClient, batches, receipts);

      // Back the way it came: out of B, into A's first folder, the copy gone.
      expect(dest.fetchBlob).toHaveBeenCalledWith('blob-2', undefined, undefined, undefined);
      expect(source.importRawEmail).toHaveBeenCalledWith(blob, { 'srv-inbox-A': true }, { $seen: true }, undefined, '2026-10-01T08:00:00Z');
      expect(dest.deleteEmail).toHaveBeenCalledWith('copy-1', undefined);
      // Its folders and read state as they were, under its new id; the other
      // message is restored in place, under its own.
      expect(source.restoreEmails).toHaveBeenCalledWith([{ id: 'e2', mailboxIds: { 'srv-inbox-A': true }, seen: true }], undefined);
      expect(source.restoreEmails).toHaveBeenCalledWith([{ id: 'back-1', mailboxIds: { 'srv-inbox-A': true, 'srv-work-A': true }, seen: false }], undefined);
      expect(source.restoreEmails).not.toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ id: 'e1' })]), undefined);
    });

    it('puts back all others when one message fails to move back, then reports it', async () => {
      const receipt = (id: string, copy: string): CrossAccountMoveReceipt => ({
        sourceLogin: 'login-A', sourceJmapAccountId: 'acct-A', sourceEmailId: id,
        destLogin: 'login-B', destJmapAccountId: 'acct-B', destEmailId: copy,
      });
      const point = (id: string, folder: string) => ({ id, mailboxIds: { [folder]: true, 'srv-work-A': true }, seen: false });
      dest.getEmail.mockImplementation(async (id: string) => {
        if (id === 'copy-1') throw new Error('gone');
        return { id, blobId: `blob-${id}`, keywords: {}, receivedAt: '2026-10-01T08:00:00Z' };
      });
      source.importRawEmail.mockResolvedValueOnce('back-2').mockResolvedValueOnce('back-3');
      const refresh = useEmailStore.getState().refreshCurrentMailbox;

      await expect(useEmailStore.getState().undoMove(
        {} as IJMAPClient,
        [{ client: source as unknown as IJMAPClient, points: [point('e1', 'srv-inbox-A'), point('e2', 'srv-inbox-A'), point('e3', 'srv-other-A')] }],
        [receipt('e1', 'copy-1'), receipt('e2', 'copy-2'), receipt('e3', 'copy-3')],
      )).rejects.toThrow('gone');

      expect(source.restoreEmails.mock.calls.map(([points]) => points)).toEqual([
        [{ ...point('e2', 'srv-inbox-A'), id: 'back-2' }],
        [{ ...point('e3', 'srv-other-A'), id: 'back-3' }],
      ]);
      expect(refresh).toHaveBeenCalled();
    });

    it('does not take an id of another account for the moved message', async () => {
      // Account B's own `e1` stayed put; only account A's `e1` moved.
      const receipts: CrossAccountMoveReceipt[] = [{
        sourceLogin: 'login-A', sourceJmapAccountId: 'acct-A', sourceEmailId: 'e1',
        destLogin: 'login-B', destJmapAccountId: 'acct-B', destEmailId: 'copy-1',
      }];
      const batches: EmailRestoreBatch[] = [
        { client: source as unknown as IJMAPClient, points: [{ id: 'e1', mailboxIds: { 'srv-inbox-A': true }, seen: true }] },
        { client: dest as unknown as IJMAPClient, points: [{ id: 'e1', mailboxIds: { 'srv-inbox-B': true }, seen: true }] },
      ];
      (dest as Record<string, unknown>).restoreEmails = vi.fn().mockResolvedValue(undefined);

      await useEmailStore.getState().undoMove({} as IJMAPClient, batches, receipts);

      expect((dest as Record<string, ReturnType<typeof vi.fn>>).restoreEmails).toHaveBeenCalledWith([{ id: 'e1', mailboxIds: { 'srv-inbox-B': true }, seen: true }], undefined);
      expect(source.importRawEmail).toHaveBeenCalledWith(blob, { 'srv-inbox-A': true }, { $seen: true }, undefined, '2026-10-01T08:00:00Z');
    });
  });
});

describe('move mailboxes', () => {
  beforeAll(freshStores);

  // #1173: moving many folders under one parent is a single batched update,
  // not one request per folder, and refused folders are reported back.

  function makeMailbox(overrides: Partial<Mailbox> = {}): Mailbox {
    return {
      id: 'mb',
      name: 'Folder',
      sortOrder: 0,
      totalEmails: 0,
      unreadEmails: 0,
      totalThreads: 0,
      unreadThreads: 0,
      myRights: {
        mayReadItems: true,
        mayAddItems: true,
        mayRemoveItems: true,
        maySetSeen: true,
        maySetKeywords: true,
        mayCreateChild: true,
        mayRename: true,
        mayDelete: true,
        maySubmit: true,
      },
      isSubscribed: true,
      isShared: false,
      ...overrides,
    };
  }

  describe('moveMailboxes', () => {
    let client: IJMAPClient;
    let updateMailboxes: ReturnType<typeof vi.fn>;
    let fetchMailboxes: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      updateMailboxes = vi.fn().mockResolvedValue({});
      fetchMailboxes = vi.fn().mockResolvedValue(undefined);
      client = { updateMailboxes, updateMailbox: vi.fn() } as unknown as IJMAPClient;
      useEmailStore.setState({
        isUnifiedView: false,
        unifiedRole: null,
        viewingAccountId: null,
        fetchMailboxes,
        mailboxes: [
          makeMailbox({ id: 'inbox', name: 'Inbox', role: 'inbox' }),
          makeMailbox({ id: 'old', name: 'Old mailbox' }),
          makeMailbox({ id: 'a', name: 'A' }),
          makeMailbox({ id: 'b', name: 'B' }),
          makeMailbox({ id: 'c', name: 'C', parentId: 'inbox' }),
        ],
      } as never);
    });

    it('reparents every folder in one call and re-syncs', async () => {
      const failed = await useEmailStore.getState().moveMailboxes(client, ['a', 'b', 'c'], 'old');

      expect(failed).toEqual([]);
      expect(updateMailboxes).toHaveBeenCalledTimes(1);
      expect(updateMailboxes).toHaveBeenCalledWith(
        { a: { parentId: 'old' }, b: { parentId: 'old' }, c: { parentId: 'old' } },
        undefined,
      );
      expect(client.updateMailbox).not.toHaveBeenCalled();
      expect(fetchMailboxes).toHaveBeenCalledWith(client);
    });

    it('moves folders to the top level with a null parent', async () => {
      await useEmailStore.getState().moveMailboxes(client, ['c'], null);

      expect(updateMailboxes).toHaveBeenCalledWith({ c: { parentId: null } }, undefined);
    });

    it('applies the new parent before the server answers', async () => {
      let resolve!: (v: Record<string, string>) => void;
      updateMailboxes.mockReturnValue(new Promise(r => { resolve = r; }));

      const pending = useEmailStore.getState().moveMailboxes(client, ['a', 'b'], 'old');
      const parents = () => useEmailStore.getState().mailboxes
        .filter(mb => ['a', 'b'].includes(mb.id))
        .map(mb => mb.parentId);
      expect(parents()).toEqual(['old', 'old']);

      resolve({});
      await pending;
    });

    it('returns the folders the server refused', async () => {
      updateMailboxes.mockResolvedValue({ b: 'invalidProperties' });

      const failed = await useEmailStore.getState().moveMailboxes(client, ['a', 'b'], 'old');

      expect(failed).toEqual(['b']);
      expect(fetchMailboxes).toHaveBeenCalled();
    });

    it('re-syncs and rethrows when the request fails', async () => {
      updateMailboxes.mockRejectedValue(new Error('network down'));

      await expect(useEmailStore.getState().moveMailboxes(client, ['a'], 'old')).rejects.toThrow('network down');
      expect(fetchMailboxes).toHaveBeenCalled();
    });
  });
});

describe('move own login folders', () => {
  beforeAll(freshStores);

  /**
   * "Move to" files a message in a folder of the login it is in: the Move
   * pickers offer that login's folders (moveFoldersFor), and the move looks the
   * folder up there and nowhere else. Folder ids repeat across logins (on
   * Stalwart `a` is every Inbox and the first custom folders line up too): a
   * folder of the active login's list, picked for a message of another login,
   * names that login's folder with the same id. Such a move is refused.
   */

  function folder(id: string, role: string | null, accountId: string, name?: string): Mailbox {
    return {
      id, originalId: id, name: name ?? role ?? id, role, accountId, isShared: false,
      sortOrder: 0, totalEmails: 1, unreadEmails: 0, totalThreads: 1, unreadThreads: 0,
      isSubscribed: true, myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true },
    } as unknown as Mailbox;
  }

  // The active login a (account `ee`): "Projects" is `c`, "Clients" is `z`.
  const A_FOLDERS = [folder('a', 'inbox', 'ee'), folder('c', null, 'ee', 'Projects'), folder('z', null, 'ee', 'Clients')];
  // Login b (account `ef`): "Payroll" is `c`.
  const B_FOLDERS = [folder('a', 'inbox', 'ef'), folder('c', null, 'ef', 'Payroll')];

  const row = { id: 'eaaaaab', threadId: 't', subject: 'B payroll', receivedAt: '2026-11-11T10:00:00Z', keywords: {}, mailboxIds: { a: true } } as unknown as Email;

  function makeClient(accountId: string) {
    return {
      getAccountId: () => accountId,
      getServerUrl: () => 'https://mail.example',
      moveEmail: vi.fn().mockResolvedValue(undefined),
      batchMoveEmails: vi.fn().mockResolvedValue(undefined),
      getEmail: vi.fn().mockResolvedValue({ ...row }),
      fetchBlob: vi.fn().mockResolvedValue(new Blob(['raw'])),
      importRawEmail: vi.fn().mockResolvedValue('imported1'),
      deleteEmail: vi.fn().mockResolvedValue(undefined),
      copyEmailAcrossAccounts: vi.fn().mockResolvedValue('copied1'),
      getMailboxes: vi.fn().mockResolvedValue([]),
      getAllMailboxes: vi.fn().mockResolvedValue([]),
    };
  }

  const initial = { auth: useAuthStore.getState(), email: useEmailStore.getState() };
  let a: ReturnType<typeof makeClient>;
  let b: ReturnType<typeof makeClient>;

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    a = makeClient('ee');
    b = makeClient('ef');
    const clients = new Map<string, unknown>([['login-a', a], ['login-b', b]]);
    useAuthStore.setState({
      isAuthenticated: true, activeAccountId: 'login-a', client: a as never,
      getClientForAccount: (id: string) => clients.get(id) as never,
      getAllConnectedClients: () => new Map(clients) as never,
    } as never);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState(initial.auth);
    useEmailStore.setState(initial.email);
  });

  describe('a move of a message of another login browsed in the sidebar', () => {
    beforeEach(() => {
      useEmailStore.setState({
        isUnifiedView: false, selectedKeyword: null, searchQuery: '', crossView: null,
        viewingAccountId: 'login-b', selectedMailbox: 'a', mailboxes: A_FOLDERS, accountMailboxes: { 'login-b': B_FOLDERS },
        emails: [row], selectedEmail: row,
      } as never);
    });

    it('is offered that login\'s folders', () => {
      expect(moveFoldersFor(useEmailStore.getState, [row]).mailboxes.map((m) => m.name)).toEqual(['inbox', 'Payroll']);
    });

    it('is offered them named by that login\'s address; the active login\'s own folders by none', () => {
      const original = useAccountStore.getState().accounts;
      useAccountStore.setState({ accounts: [{ id: 'login-a', email: 'a@example.org' }, { id: 'login-b', email: 'b@example.org' }] } as never);
      try {
        expect(moveFoldersFor(useEmailStore.getState, [row]).owner).toBe('b@example.org');
        useEmailStore.setState({ viewingAccountId: null } as never);
        expect(moveFoldersFor(useEmailStore.getState, [row]).owner).toBeUndefined();
      } finally {
        useAccountStore.setState({ accounts: original } as never);
      }
    });

    it('goes into that login\'s folder, through that login', async () => {
      await useEmailStore.getState().moveToMailboxCrossAware(a as unknown as IJMAPClient, row.id, 'c');
      expect(b.moveEmail).toHaveBeenCalledWith(row.id, 'c', undefined);
      expect(a.moveEmail).not.toHaveBeenCalled();
    });

    it('is refused for a folder only the active login lists, and moves nothing', async () => {
      await expect(useEmailStore.getState().moveToMailboxCrossAware(a as unknown as IJMAPClient, row.id, 'z')).rejects.toThrow();
      expect(b.moveEmail).not.toHaveBeenCalled();
      expect(a.moveEmail).not.toHaveBeenCalled();
      expect(b.importRawEmail).not.toHaveBeenCalled();
      expect(a.importRawEmail).not.toHaveBeenCalled();
    });

    it('is refused while that login\'s folder list is not loaded, and moves nothing', async () => {
      useEmailStore.setState({ accountMailboxes: {} } as never);
      expect(moveFoldersFor(useEmailStore.getState, [row]).unavailable).toBe('not_connected');
      await expect(useEmailStore.getState().moveToMailboxCrossAware(a as unknown as IJMAPClient, row.id, 'c')).rejects.toThrow();
      expect(b.moveEmail).not.toHaveBeenCalled();
      expect(a.moveEmail).not.toHaveBeenCalled();
    });
  });

  describe('a move in the unified inbox', () => {
    const ofB = { ...row, sourceClientAccountId: 'login-b', sourceAccountId: 'ef', accountId: 'login-b' } as Email;
    const ofA = { ...row, id: 'iaaaaac', sourceClientAccountId: 'login-a', sourceAccountId: 'ee', accountId: 'login-a' } as Email;
    beforeEach(() => {
      useEmailStore.setState({
        isUnifiedView: true, selectedKeyword: null, searchQuery: '', crossView: null, unifiedRole: 'inbox',
        viewingAccountId: null, selectedMailbox: '__unified_inbox__', mailboxes: A_FOLDERS, accountMailboxes: { 'login-b': B_FOLDERS },
        emails: [ofB, ofA], selectedEmail: ofB, selectedEmailKeys: new Set(),
      } as never);
    });

    it('of another login\'s message goes into that login\'s folder, in place', async () => {
      await useEmailStore.getState().moveToMailboxCrossAware(a as unknown as IJMAPClient, ofB.id, 'c', 'login-b/ef:eaaaaab');
      expect(b.batchMoveEmails).toHaveBeenCalledWith([ofB.id], 'c', 'ef');
      expect(a.batchMoveEmails).not.toHaveBeenCalled();
      expect(a.importRawEmail).not.toHaveBeenCalled();
    });

    it('of the active login\'s own message goes into its own folder, as before', async () => {
      await useEmailStore.getState().moveToMailboxCrossAware(a as unknown as IJMAPClient, ofA.id, 'c', 'login-a/ee:iaaaaac');
      expect(a.batchMoveEmails).toHaveBeenCalledWith([ofA.id], 'c', 'ee');
      expect(b.batchMoveEmails).not.toHaveBeenCalled();
    });

    it('a selection of two logins is offered no folders, and its move is refused', async () => {
      expect(moveFoldersFor(useEmailStore.getState, [ofA, ofB]).unavailable).toBe('several_logins');
      useEmailStore.setState({ selectedEmailKeys: new Set(['login-b/ef:eaaaaab', 'login-a/ee:iaaaaac']) } as never);
      expect(await useEmailStore.getState().batchMoveToMailbox(a as unknown as IJMAPClient, 'c')).toBe(false);
      expect(a.batchMoveEmails).not.toHaveBeenCalled();
      expect(b.batchMoveEmails).not.toHaveBeenCalled();
      expect(a.importRawEmail).not.toHaveBeenCalled();
    });
  });

  describe('a move with one login', () => {
    it('is offered the login\'s folders and goes there, as before', async () => {
      const clients = new Map<string, unknown>([['login-a', a]]);
      useAuthStore.setState({
        getClientForAccount: (id: string) => clients.get(id) as never,
        getAllConnectedClients: () => new Map(clients) as never,
      } as never);
      useEmailStore.setState({
        isUnifiedView: false, selectedKeyword: null, searchQuery: '', crossView: null,
        viewingAccountId: null, selectedMailbox: 'a', mailboxes: A_FOLDERS, accountMailboxes: {},
        emails: [row], selectedEmail: row,
      } as never);
      expect(moveFoldersFor(useEmailStore.getState, [row]).mailboxes).toBe(A_FOLDERS);
      await useEmailStore.getState().moveToMailboxCrossAware(a as unknown as IJMAPClient, row.id, 'z');
      expect(a.moveEmail).toHaveBeenCalledWith(row.id, 'z', undefined);
    });
  });
});

describe('move shared other server', () => {
  beforeAll(freshStores);

  /**
   * "Move to" between an own folder and a team mailbox's folder of the same
   * login is a copy between two JMAP accounts of one server, through the login
   * whose folder list the destination was picked from. Account ids are only
   * unique per server: Stalwart numbers accounts b, c, d, ... on every install,
   * so a second login on another server often has the team mailbox's id, or the
   * own account's, as its own. That login is never the destination.
   *
   * Two fake logins on two servers whose account ids collide. The move must
   * stay on the server of the login it started from.
   */

  const OWN = 'c';
  const TEAM = 'd';

  function folder(id: string, role: string | null, accountId: string, shared: boolean): Mailbox {
    return {
      id: shared ? `${accountId}:${id}` : id, originalId: id, name: role ?? id, role, accountId, isShared: shared,
      accountName: shared ? 'Team' : undefined, sortOrder: 0, totalEmails: 1, unreadEmails: 0, totalThreads: 1, unreadThreads: 0,
      isSubscribed: true, myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true },
    } as unknown as Mailbox;
  }

  const WORK_FOLDERS = [
    folder('a', 'inbox', OWN, false), folder('b', 'trash', OWN, false), folder('f', null, OWN, false),
    folder('a', 'inbox', TEAM, true), folder('b', 'trash', TEAM, true),
  ];

  const row = { id: 'eaaaaab', threadId: 't', subject: 'Contract draft', receivedAt: '2026-11-11T10:00:00Z', keywords: {}, mailboxIds: { a: true }, blobId: 'blob1' } as unknown as Email;

  function makeClient(accountId: string, serverUrl: string) {
    return {
      getAccountId: () => accountId,
      getServerUrl: () => serverUrl,
      getEmail: vi.fn().mockResolvedValue({ ...row }),
      fetchBlob: vi.fn().mockResolvedValue(new Blob(['raw'])),
      importRawEmail: vi.fn().mockResolvedValue('imported1'),
      deleteEmail: vi.fn().mockResolvedValue(undefined),
      copyEmailAcrossAccounts: vi.fn().mockResolvedValue('copied1'),
      moveEmail: vi.fn().mockResolvedValue(undefined),
      batchMoveEmails: vi.fn().mockResolvedValue(undefined),
      getMailboxes: vi.fn().mockResolvedValue([]),
      getAllMailboxes: vi.fn().mockResolvedValue([]),
    };
  }

  const initial = { auth: useAuthStore.getState(), email: useEmailStore.getState() };

  function signIn(work: ReturnType<typeof makeClient>, personal: ReturnType<typeof makeClient>, personalFirst = true) {
    // The personal login was signed in first, so it is listed first.
    const clients = new Map<string, unknown>(personalFirst
      ? [['me@personal.example', personal], ['me@work.example', work]]
      : [['me@work.example', work], ['me@personal.example', personal]]);
    useAuthStore.setState({
      isAuthenticated: true, activeAccountId: 'me@work.example', client: work as never,
      getClientForAccount: (id: string) => clients.get(id) as never,
      getAllConnectedClients: () => new Map(clients) as never,
    } as never);
  }

  describe('moving a message between an own folder and a team mailbox while another server\'s login has the same account id', () => {
    let work: ReturnType<typeof makeClient>;
    const asClient = () => work as unknown as IJMAPClient;

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      work = makeClient(OWN, 'https://mail.work.example');
    });

    afterEach(() => {
      vi.restoreAllMocks();
      useAuthStore.setState(initial.auth);
      useEmailStore.setState(initial.email);
    });

    it('own Inbox to the team\'s Inbox: nothing is imported into the other server\'s login', async () => {
      // The personal server gave this user the id the work server gave the team mailbox.
      const personal = makeClient(TEAM, 'https://mail.personal.example');
      signIn(work, personal);
      useEmailStore.setState({
        viewingAccountId: null, isUnifiedView: false, selectedKeyword: null, searchQuery: '',
        mailboxes: WORK_FOLDERS, accountMailboxes: {}, selectedMailbox: 'a',
        emails: [row], selectedEmail: null, selectedEmailKeys: new Set(),
      } as never);

      try { await useEmailStore.getState().moveToMailboxCrossAware(asClient(), 'eaaaaab', `${TEAM}:a`); } catch { /* refusing is fine */ }

      expect(personal.importRawEmail).not.toHaveBeenCalled();
      expect(work.fetchBlob).not.toHaveBeenCalled();
      expect(work.deleteEmail).not.toHaveBeenCalled();
      // The move the user asked for: within the work server, own account to team account.
      expect(work.copyEmailAcrossAccounts).toHaveBeenCalledWith('eaaaaab', OWN, TEAM, 'a', undefined);
    });

    it('team Inbox to an own folder: nothing is imported into the other server\'s login', async () => {
      // The personal server gave this user the same id as the work server did.
      const personal = makeClient(OWN, 'https://mail.personal.example');
      signIn(work, personal);
      useEmailStore.setState({
        viewingAccountId: null, isUnifiedView: false, selectedKeyword: null, searchQuery: '',
        mailboxes: WORK_FOLDERS, accountMailboxes: {}, selectedMailbox: `${TEAM}:a`,
        emails: [row], selectedEmail: null, selectedEmailKeys: new Set(),
      } as never);

      try { await useEmailStore.getState().moveToMailboxCrossAware(asClient(), 'eaaaaab', 'f'); } catch { /* refusing is fine */ }

      expect(personal.importRawEmail).not.toHaveBeenCalled();
      expect(work.fetchBlob).not.toHaveBeenCalled();
      expect(work.deleteEmail).not.toHaveBeenCalled();
      expect(work.copyEmailAcrossAccounts).toHaveBeenCalledWith('eaaaaab', TEAM, OWN, 'f', undefined);
    });

    it('stays on the work server with the other server\'s login listed second', async () => {
      const personal = makeClient(TEAM, 'https://mail.personal.example');
      signIn(work, personal, false);
      useEmailStore.setState({
        viewingAccountId: null, isUnifiedView: false, selectedKeyword: null, searchQuery: '',
        mailboxes: WORK_FOLDERS, accountMailboxes: {}, selectedMailbox: 'a',
        emails: [row], selectedEmail: null, selectedEmailKeys: new Set(),
      } as never);

      try { await useEmailStore.getState().moveToMailboxCrossAware(asClient(), 'eaaaaab', `${TEAM}:a`); } catch { /* refusing is fine */ }

      expect(personal.importRawEmail).not.toHaveBeenCalled();
      expect(work.copyEmailAcrossAccounts).toHaveBeenCalledWith('eaaaaab', OWN, TEAM, 'a', undefined);
    });

    it('a login of the team account itself on the same server is still taken', async () => {
      const team = makeClient(TEAM, 'https://mail.work.example');
      signIn(work, team);
      useEmailStore.setState({
        viewingAccountId: null, isUnifiedView: false, selectedKeyword: null, searchQuery: '',
        mailboxes: WORK_FOLDERS, accountMailboxes: {}, selectedMailbox: 'a',
        emails: [row], selectedEmail: null, selectedEmailKeys: new Set(),
      } as never);

      await useEmailStore.getState().moveToMailboxCrossAware(asClient(), 'eaaaaab', `${TEAM}:a`);

      expect(team.importRawEmail).toHaveBeenCalledTimes(1);
      expect(work.copyEmailAcrossAccounts).not.toHaveBeenCalled();
    });

    it('only the row that moved leaves the list, not another account\'s row with its id', async () => {
      const personal = makeClient(TEAM, 'https://mail.personal.example');
      signIn(work, personal);
      // An all-folders view of the work login: its own message and the team's, both `eaaaaab`.
      const own = { ...row, subject: 'own', sourceClientAccountId: 'me@work.example', sourceAccountId: OWN } as Email;
      const team = { ...row, subject: 'team', mailboxIds: { a: true }, sourceClientAccountId: 'me@work.example', sourceAccountId: TEAM } as Email;
      useEmailStore.setState({
        viewingAccountId: null, isUnifiedView: false, selectedKeyword: null, searchQuery: '',
        mailboxes: WORK_FOLDERS, accountMailboxes: {}, selectedMailbox: 'a',
        emails: [own, team], selectedEmail: null, selectedEmailKeys: new Set(),
      } as never);

      await useEmailStore.getState().crossAccountMoveEmails(new Map([['me@work.example', ['eaaaaab']]]), 'me@work.example', 'f', undefined, TEAM);

      expect(work.copyEmailAcrossAccounts).toHaveBeenCalledWith('eaaaaab', TEAM, OWN, 'f', undefined);
      expect(useEmailStore.getState().emails.map((e) => e.subject)).toEqual(['own']);
    });
  });
});

describe('remove from folder', () => {
  beforeAll(freshStores);

  // "Remove from this folder" (#615): the message leaves the open folder and
  // stays in its other folders.

  function makeMailbox(id: string, overrides: Partial<Mailbox> = {}): Mailbox {
    return {
      id, name: id, sortOrder: 0, totalEmails: 10, unreadEmails: 3, totalThreads: 10, unreadThreads: 3,
      isSubscribed: true, isShared: false, ...overrides,
    } as Mailbox;
  }

  function makeEmail(id: string, overrides: Partial<Email> = {}): Email {
    return {
      id, threadId: `t-${id}`, subject: id, receivedAt: '2026-01-01T00:00:00Z',
      keywords: {}, mailboxIds: { inbox: true, work: true }, ...overrides,
    } as Email;
  }

  const mailboxes = [makeMailbox('inbox', { role: 'inbox' }), makeMailbox('work')];

  function makeClient(): IJMAPClient {
    return {
      getAccountId: () => 'me',
      removeEmailsFromMailbox: vi.fn().mockResolvedValue(undefined),
      moveEmail: vi.fn().mockResolvedValue(undefined),
    } as unknown as IJMAPClient;
  }

  let client: IJMAPClient;

  function openFolder(folderId: string, emails: Email[], extra: Record<string, unknown> = {}) {
    useEmailStore.setState({
      mailboxes,
      accountMailboxes: {},
      viewingAccountId: null,
      selectedMailbox: folderId,
      selectedKeyword: null,
      isUnifiedView: false,
      crossView: null,
      isScheduledView: false,
      searchQuery: '',
      searchFilters: DEFAULT_SEARCH_FILTERS,
      searchMailboxId: '',
      emails,
      selectedEmail: null,
      selectedEmailKeys: new Set(),
      threadEmailsCache: new Map(),
      error: null,
      ...extra,
    });
  }

  beforeEach(() => {
    clearAllHooks();
    client = makeClient();
    useAuthStore.setState({ activeAccountId: 'acct', client } as never);
  });

  afterEach(() => clearAllHooks());

  describe('removeFromMailbox', () => {
    it('takes the message out of the open folder only and drops its row', async () => {
      const e1 = makeEmail('e1');
      const e2 = makeEmail('e2', { keywords: { $seen: true } });
      openFolder('inbox', [e1, e2], { selectedEmail: e1, selectedEmailKeys: new Set([emailKeyFor(e1)]) });

      expect(await useEmailStore.getState().removeFromMailbox(client, [e1])).toBe(true);

      expect(client.removeEmailsFromMailbox).toHaveBeenCalledWith(['e1'], 'inbox', undefined);
      expect(client.moveEmail).not.toHaveBeenCalled();
      const state = useEmailStore.getState();
      expect(state.emails.map(e => e.id)).toEqual(['e2']);
      expect(state.selectedEmail?.id).toBe('e2');
      expect(state.selectedEmailKeys.size).toBe(0);
      // e1 was unread: the open folder loses one message and one unread; the
      // other folder still has it.
      const inbox = state.mailboxes.find(m => m.id === 'inbox')!;
      const work = state.mailboxes.find(m => m.id === 'work')!;
      expect([inbox.totalEmails, inbox.unreadEmails]).toEqual([9, 2]);
      expect([work.totalEmails, work.unreadEmails]).toEqual([10, 3]);
    });

    it('sends the bare id of a shared folder to its owner account', async () => {
      const shared = [
        makeMailbox('S:inbox', { role: 'inbox', isShared: true, accountId: 'S', originalId: 'inbox' }),
        makeMailbox('S:work', { isShared: true, accountId: 'S', originalId: 'work' }),
      ];
      const e1 = makeEmail('e1', { mailboxIds: { 'S:inbox': true, 'S:work': true } });
      openFolder('S:inbox', [e1], { mailboxes: shared });

      expect(await useEmailStore.getState().removeFromMailbox(client, [e1])).toBe(true);
      expect(client.removeEmailsFromMailbox).toHaveBeenCalledWith(['e1'], 'inbox', 'S');
    });

    it('leaves a message alone that is only in the open folder', async () => {
      const only = makeEmail('e1', { mailboxIds: { inbox: true } });
      openFolder('inbox', [only]);

      expect(await useEmailStore.getState().removeFromMailbox(client, [only])).toBe(false);
      expect(client.removeEmailsFromMailbox).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails).toHaveLength(1);
    });

    it('does nothing in a view without one open folder', async () => {
      const e1 = makeEmail('e1');
      openFolder('inbox', [e1], { selectedKeyword: '$label:red' });

      expect(await useEmailStore.getState().removeFromMailbox(client, [e1])).toBe(false);
      expect(client.removeEmailsFromMailbox).not.toHaveBeenCalled();
    });

    it('matches rows by key, so a namesake from another account stays', async () => {
      const mine = makeEmail('e1');
      const namesake = makeEmail('e1', { sourceAccountId: 'other', sourceClientAccountId: 'other-login' });
      openFolder('inbox', [mine, namesake]);

      await useEmailStore.getState().removeFromMailbox(client, [mine]);
      expect(useEmailStore.getState().emails).toEqual([namesake]);
    });

    it('asks the move hooks first and reports the removal', async () => {
      const e1 = makeEmail('e1');
      openFolder('inbox', [e1]);
      const before = vi.fn(() => true);
      const after = vi.fn();
      emailHooks.onBeforeEmailMove.register('t', before);
      emailHooks.onAfterEmailMove.register('t', after);

      await useEmailStore.getState().removeFromMailbox(client, [e1]);

      const payload = { emailIds: ['e1'], fromMailboxId: 'inbox', toMailboxId: null };
      expect(before).toHaveBeenCalledWith(payload);
      expect(after).toHaveBeenCalledWith(payload);
    });

    it('stops when a plugin refuses', async () => {
      const e1 = makeEmail('e1');
      openFolder('inbox', [e1]);
      emailHooks.onBeforeEmailMove.register('t', () => false);

      expect(await useEmailStore.getState().removeFromMailbox(client, [e1])).toBe(false);
      expect(client.removeEmailsFromMailbox).not.toHaveBeenCalled();
      expect(useEmailStore.getState().emails).toHaveLength(1);
    });

    it('keeps the row when the server refuses', async () => {
      const e1 = makeEmail('e1');
      openFolder('inbox', [e1]);
      vi.mocked(client.removeEmailsFromMailbox).mockRejectedValue(new Error('invalidProperties'));

      await expect(useEmailStore.getState().removeFromMailbox(client, [e1])).rejects.toThrow('invalidProperties');
      expect(useEmailStore.getState().emails).toHaveLength(1);
      expect(useEmailStore.getState().mailboxes.find(m => m.id === 'inbox')!.totalEmails).toBe(10);
    });
  });

  describe('JMAPClient.removeEmailsFromMailbox', () => {
    type Call = [string, Record<string, unknown>, string];

    it('patches only the one mailbox away', async () => {
      const jmap = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
      Object.assign(jmap, { accountId: 'me' });
      const request = vi.spyOn(jmap as unknown as { request: (c: Call[]) => Promise<unknown> }, 'request')
        .mockResolvedValue({ methodResponses: [['Email/set', { updated: { e1: null, e2: null } }, '0']] });

      await jmap.removeEmailsFromMailbox(['e1', 'e2'], 'a/b', 'shared');

      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0][0]).toEqual([
        ['Email/set', {
          accountId: 'shared',
          update: { e1: { 'mailboxIds/a~1b': null }, e2: { 'mailboxIds/a~1b': null } },
        }, '0'],
      ]);
    });

    it('fails when the server refuses a message', async () => {
      const jmap = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
      Object.assign(jmap, { accountId: 'me' });
      vi.spyOn(jmap as unknown as { request: (c: Call[]) => Promise<unknown> }, 'request')
        .mockResolvedValue({ methodResponses: [['Email/set', { notUpdated: { e1: { type: 'invalidProperties' } } }, '0']] });

      await expect(jmap.removeEmailsFromMailbox(['e1'], 'inbox')).rejects.toThrow();
    });
  });
});
