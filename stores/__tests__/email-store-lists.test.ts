import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { useEmailStore } from '../email-store';
import { buildUnifiedAccountClients, invalidateUnifiedMailboxes, loadAccountMailboxes } from '@/stores/email/account-clients';
import { useAccountStore } from '../account-store';
import { useAuthStore } from '../auth-store';
import { useSettingsStore } from '../settings-store';
import { useMessageListTabsStore } from '../message-list-tabs-store';
import { useFilterStore } from '@/stores/filter-store';
import { clearAllStores } from '@/lib/account-state-manager';
import { UNIFIED_MAILBOX_IDS } from '@/lib/jmap/types';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { StateChange } from '@/lib/jmap/core/protocol';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useConfirmedGroups } from '@/lib/plugin-sandbox/account-kind';
import { assignedKeyword } from '@/lib/team-mailboxes/keywords';
import { clearTeamListFilter, useTeamListFilter } from '@/lib/team-mailboxes/list-filter';
import { usePolicyStore } from '@/stores/policy-store';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';

describe('folder lists of the unified scope', () => {
  /**
   * The unified scope is rebuilt on every connection while a browser restores
   * its logins, on every background push and on every unified browse, load-more
   * and search. Each build used to ask every login for its folders again, one
   * login after the other. These tests pin the replacement: one fetch per login,
   * shared and reused until that login reports a change, all logins at once.
   */
  const inbox = (id: string, unread: number): Mailbox =>
    ({ id, name: 'Inbox', role: 'inbox', unreadEmails: unread, totalEmails: unread, parentId: null }) as unknown as Mailbox;

  function fakeClient(name: string, unread = 1) {
    let release: (() => void) | null = null;
    let gate: Promise<void> | null = null;
    return Object.assign(makeClientDouble({
      getMailboxes: vi.fn(async () => {
        if (gate) await gate;
        return [inbox(`${name}-inbox`, unread)];
      }),
      getAllMailboxes: vi.fn(async () => [inbox(`${name}-inbox`, unread)]),
      getAccountId: () => `jmap-${name}`,
    }), {
      name,
      hold() { gate = new Promise<void>((r) => { release = r; }); },
      release() { release?.(); gate = null; },
    });
  }

  function connect(clients: Record<string, ReturnType<typeof fakeClient>>) {
    useAccountStore.setState({
      accounts: Object.keys(clients).map((id) => ({
        id, label: id, email: id, username: id, serverUrl: 'https://mail.example.org', displayName: id,
        cookieSlot: 0, avatarColor: '#123456', rememberMe: true, isConnected: true, hasError: false,
        isDefault: false, lastLoginAt: 0, authMode: 'basic',
      })) as never,
    });
    const map = new Map(Object.entries(clients).map(([id, c]) => [id, c as unknown as IJMAPClient]));
    // As the auth store: both read the same map of connected clients.
    useAuthStore.setState({ getAllConnectedClients: () => map, getClientForAccount: (id: string) => map.get(id) } as never);
  }

  describe('unified scope folder lists', () => {
    beforeEach(() => {
      invalidateUnifiedMailboxes();
      useEmailStore.setState({ accountMailboxes: {} });
    });

    it('fetches each login once across repeated builds', async () => {
      const a = fakeClient('a');
      const b = fakeClient('b');
      connect({ a, b });
      await buildUnifiedAccountClients();
      await buildUnifiedAccountClients();
      await buildUnifiedAccountClients();
      expect(a.getMailboxes).toHaveBeenCalledTimes(1);
      expect(b.getMailboxes).toHaveBeenCalledTimes(1);
    });

    it('shares a fetch in flight between concurrent builds', async () => {
      const a = fakeClient('a');
      a.hold();
      connect({ a });
      const both = Promise.all([buildUnifiedAccountClients(), buildUnifiedAccountClients()]);
      a.release();
      const [first, second] = await both;
      expect(a.getMailboxes).toHaveBeenCalledTimes(1);
      expect(first).toHaveLength(1);
      expect(second).toHaveLength(1);
    });

    it('asks every login at once, not one after the other', async () => {
      const a = fakeClient('a');
      const b = fakeClient('b');
      a.hold();
      connect({ a, b });
      const build = buildUnifiedAccountClients();
      await Promise.resolve();
      await Promise.resolve();
      // b was asked while a is still pending.
      expect(b.getMailboxes).toHaveBeenCalledTimes(1);
      a.release();
      expect((await build).map((x) => x.accountId)).toEqual(['a', 'b']);
    });

    it('fetches again only the login that reported a change', async () => {
      const a = fakeClient('a');
      const b = fakeClient('b');
      connect({ a, b });
      await buildUnifiedAccountClients();
      invalidateUnifiedMailboxes(b);
      await buildUnifiedAccountClients();
      expect(a.getMailboxes).toHaveBeenCalledTimes(1);
      expect(b.getMailboxes).toHaveBeenCalledTimes(2);
    });

    it('does not overwrite a live folder list with a reused one', async () => {
      const a = fakeClient('a', 5);
      connect({ a });
      await buildUnifiedAccountClients();
      // An optimistic mark-as-read lowers the live counter...
      useEmailStore.setState({ accountMailboxes: { a: [inbox('a-inbox', 4)] } });
      // ...and a later build from the cache must not bring the old 5 back.
      await buildUnifiedAccountClients();
      expect(useEmailStore.getState().accountMailboxes.a[0].unreadEmails).toBe(4);
    });

    it('publishes a list the Pro shell loaded under the JMAP id too', async () => {
      const b = fakeClient('b');
      connect({ b });
      await loadAccountMailboxes(b as unknown as IJMAPClient, 'b');
      await buildUnifiedAccountClients();
      expect(b.getMailboxes).toHaveBeenCalledTimes(1);
      // Actions on b's mail resolve its folders by JMAP id.
      expect(useEmailStore.getState().accountMailboxes['jmap-b']?.[0].id).toBe('b-inbox');
    });

    it('keeps a login\'s shared mailboxes apart from its own folders (#1486)', async () => {
      const b = fakeClient('b');
      const shared = { ...inbox('g1-inbox', 2), isShared: true, accountId: 'g1', accountName: 'Support' } as Mailbox;
      b.getAllMailboxes.mockResolvedValue([inbox('b-inbox', 1), shared]);
      connect({ b });
      useEmailStore.setState({ accountSharedMailboxes: {} });

      await loadAccountMailboxes(b as unknown as IJMAPClient, 'b', { withShared: true });

      const state = useEmailStore.getState();
      expect(b.getAllMailboxes).toHaveBeenCalledTimes(1);
      // Role lookups in b's own list must never land on the shared inbox.
      expect(state.accountMailboxes.b.map((m) => m.id)).toEqual(['b-inbox']);
      expect(state.accountSharedMailboxes.b.map((m) => m.id)).toEqual(['g1-inbox']);
    });

    it('keeps the folders of a shared account that could not answer, and asks again next time (#2400)', async () => {
      const b = fakeClient('b');
      const shared = { ...inbox('g1-inbox', 2), isShared: true, accountId: 'g1', accountName: 'Support' } as Mailbox;
      connect({ b });
      useEmailStore.setState({ accountSharedMailboxes: { b: [shared] } });
      (b.getAllMailboxes as Mock).mockImplementationOnce(async (options?: { onFailedAccounts?: (ids: string[]) => void }) => {
        options?.onFailedAccounts?.(['g1']);
        return [inbox('b-inbox', 1)];
      });

      await loadAccountMailboxes(b as unknown as IJMAPClient, 'b', { withShared: true });
      expect(useEmailStore.getState().accountSharedMailboxes.b.map((m) => m.id)).toEqual(['g1-inbox']);

      await loadAccountMailboxes(b as unknown as IJMAPClient, 'b', { withShared: true });
      expect(b.getAllMailboxes).toHaveBeenCalledTimes(2);
    });

    it('retries a login whose fetch failed', async () => {
      const a = fakeClient('a');
      a.getMailboxes.mockRejectedValueOnce(new Error('offline'));
      connect({ a });
      // Kept without folders, so the unified views name the account they lack.
      expect(await buildUnifiedAccountClients()).toMatchObject([{ accountId: 'a', mailboxes: [], loadError: 'offline' }]);
      expect((await buildUnifiedAccountClients())[0].loadError).toBeUndefined();
      expect(a.getMailboxes).toHaveBeenCalledTimes(2);
    });
  });
});

describe('shared mailboxes in the unified scope', () => {
  // #962: a shared mailbox read now and then (info@) can stay out of the
  // unified mailbox while the others are merged in.

  const mailbox = (id: string, extra: Partial<Mailbox> = {}): Mailbox =>
    ({ id, name: 'Inbox', role: 'inbox', unreadEmails: 0, totalEmails: 0, parentId: null, ...extra }) as unknown as Mailbox;

  function connect() {
    const client = {
      getMailboxes: vi.fn(async () => [mailbox('own-inbox')]),
      getAllMailboxes: vi.fn(async () => [
        mailbox('own-inbox'),
        mailbox('info-inbox', { isShared: true, accountId: 'jmap-info', accountName: 'info@' }),
        mailbox('team-inbox', { isShared: true, accountId: 'jmap-team', accountName: 'team@' }),
      ]),
      getAccountId: () => 'jmap-me',
      getServerUrl: () => 'https://mail.example.org',
    };
    useAccountStore.setState({
      accounts: [{
        id: 'me', label: 'me', email: 'me@example.org', username: 'me', serverUrl: 'https://mail.example.org', displayName: 'me',
        cookieSlot: 0, avatarColor: '#123456', rememberMe: true, isConnected: true, hasError: false,
        isDefault: false, lastLoginAt: 0, authMode: 'basic',
      }] as never,
    });
    useAuthStore.setState({ getAllConnectedClients: () => new Map([['me', client as unknown as IJMAPClient]]) } as never);
  }

  describe('shared mailboxes left out of the unified mailbox', () => {
    beforeEach(() => {
      invalidateUnifiedMailboxes();
      useEmailStore.setState({ accountMailboxes: {} });
      useSettingsStore.setState({ unifiedExcludedSharedAccounts: {} });
      connect();
    });

    it('merges every shared mailbox by default', async () => {
      const built = await buildUnifiedAccountClients({ includeGroup: true });
      expect(built.map((b) => b.accountId)).toEqual(['me', 'jmap-info', 'jmap-team']);
    });

    it('leaves out the ones the login unticked', async () => {
      useSettingsStore.setState({ unifiedExcludedSharedAccounts: { me: ['jmap-info'] } });
      const built = await buildUnifiedAccountClients({ includeGroup: true });
      expect(built.map((b) => b.accountId)).toEqual(['me', 'jmap-team']);
    });

    it('keeps a choice of another login to that login', async () => {
      useSettingsStore.setState({ unifiedExcludedSharedAccounts: { other: ['jmap-info'] } });
      const built = await buildUnifiedAccountClients({ includeGroup: true });
      expect(built.map((b) => b.accountId)).toEqual(['me', 'jmap-info', 'jmap-team']);
    });
  });
});

describe('push in the unified scope', () => {
  // The unified inbox fans out over the own account and the group and shared
  // accounts included in it (#328). New mail in a group account only refreshed
  // the counters; the list waited for the next click (#1350).

  const client = {
    getAccountId: () => 'own',
    getTagCounts: vi.fn(async () => ({})),
  } as unknown as IJMAPClient;

  const push = (changed: StateChange['changed']): StateChange => ({ '@type': 'StateChange', changed });

  describe('push in the unified view', () => {
    const original = useEmailStore.getState().refreshCurrentMailbox;
    const refresh = vi.fn(async () => {});

    beforeEach(() => {
      refresh.mockClear();
      useEmailStore.setState({
        refreshCurrentMailbox: refresh,
        isUnifiedView: true,
        unifiedRole: 'inbox',
        selectedMailbox: UNIFIED_MAILBOX_IDS.inbox,
        selectedKeyword: null,
        searchQuery: '',
        emailListSync: null,
      });
    });
    afterEach(() => useEmailStore.setState({ refreshCurrentMailbox: original, isUnifiedView: false, unifiedRole: null }));

    it('refreshes the list for an Email change in a group account', async () => {
      await useEmailStore.getState().handleStateChange(push({ grp: { Email: 'g2' } }), client);
      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('leaves the list alone when only folder counters changed', async () => {
      useEmailStore.setState({ applyMailboxDelta: vi.fn(async () => true) } as never);
      await useEmailStore.getState().handleStateChange(push({ grp: { Mailbox: 'm2' } }), client);
      expect(refresh).not.toHaveBeenCalled();
    });
  });
});

describe('the "Unread first" inbox list', () => {
  // Mountain View's "Unread first" inbox: the newest unread mail in a section
  // of its own above "Everything else", which is the inbox's read mail.

  const inbox = { id: 'inbox', role: 'inbox', isShared: false } as Mailbox;

  function email(id: string, minute: number, read: boolean): Email {
    return {
      id, threadId: `thread-${id}`, mailboxIds: { inbox: true }, keywords: read ? { $seen: true } : {},
      subject: id, receivedAt: new Date(Date.UTC(2026, 9, 1, 0, minute)).toISOString(),
      from: [{ email: 'sender@example.com' }], to: [], preview: '', size: 1, hasAttachment: false,
    } as Email;
  }

  /** A server holding `rows` (newest first) that honours the $seen filters, limits and positions. */
  function server(rows: Email[]) {
    const getEmails = vi.fn(async (...args: unknown[]) => {
      const [, , limit, position, , , filter] = args as [string, string, number, number, unknown, unknown, Record<string, unknown> | undefined];
      const matching = rows.filter((e) => {
        if (filter?.hasKeyword === '$seen') return !!e.keywords.$seen;
        if (filter?.notKeyword === '$seen') return !e.keywords.$seen;
        return true;
      });
      const page = matching.slice(position, position + limit).map((e) => ({ ...e, keywords: { ...e.keywords } }));
      return { emails: page, total: matching.length, hasMore: position + limit < matching.length, state: 's' };
    });
    return makeClientDouble({
      getEmails,
      getThreads: vi.fn(async () => []),
      getThread: vi.fn(async (threadId: string) => ({ id: threadId, emailIds: [threadId.replace('thread-', '')] })),
      markAsRead: vi.fn(async (id: string, read: boolean) => {
        const row = rows.find((e) => e.id === id)!;
        row.keywords = read ? { $seen: true } : {};
      }),
      moveEmail: vi.fn(async (id: string) => {
        rows.splice(rows.findIndex((e) => e.id === id), 1);
      }),
      getAccountId: () => 'me',
    }) as unknown as IJMAPClient & { getEmails: typeof getEmails };
  }

  // 3 unread and 30 read messages, newest first, the unread ones in between.
  function inboxRows(): Email[] {
    const rows: Email[] = [];
    for (let i = 0; i < 33; i++) rows.push(email(`m${i}`, 100 - i, ![1, 5, 9].includes(i)));
    return rows;
  }

  const ids = () => useEmailStore.getState().emails.map((e) => e.id);

  describe('the "Unread first" inbox', () => {
    beforeEach(() => {
      useAuthStore.setState(useAuthStore.getInitialState());
      useMessageListTabsStore.setState(useMessageListTabsStore.getInitialState());
      useSettingsStore.setState({
        emailsPerPage: 25, messageListOrder: [], messageListOrderScope: 'inbox',
        notificationMutes: { accounts: [], mailboxes: {} },
        interfaceLayout: 'mountain-view', mvInboxType: 'unread-first', mvUnreadSectionSize: 25,
      });
      useEmailStore.setState({
        ...useEmailStore.getInitialState(),
        selectedMailbox: 'inbox', mailboxes: [inbox],
      });
    });

    it('loads the unread mail into its section ahead of the read mail', async () => {
      const c = server(inboxRows());
      await useEmailStore.getState().fetchEmails(c, 'inbox');

      const state = useEmailStore.getState();
      expect(ids().slice(0, 3)).toEqual(['m1', 'm5', 'm9']);
      expect([...state.unreadSection!.ids]).toEqual(['m1', 'm5', 'm9']);
      expect(state.unreadSection!.total).toBe(3);
      // Everything else is the read mail, a page of it.
      expect(ids().slice(3)).toHaveLength(25);
      expect(state.emails.slice(3).every((e) => e.keywords.$seen)).toBe(true);
      expect(state.totalEmails).toBe(30);
      expect(state.hasMoreEmails).toBe(true);
    });

    it('shows as many unread messages as set in Settings (#1705)', async () => {
      const rows: Email[] = [];
      for (let i = 0; i < 40; i++) rows.push(email(`m${i}`, 100 - i, i >= 12));
      const c = server(rows);
      useSettingsStore.setState({ mvUnreadSectionSize: 10 });

      await useEmailStore.getState().fetchEmails(c, 'inbox');

      const state = useEmailStore.getState();
      expect([...state.unreadSection!.ids]).toEqual(Array.from({ length: 10 }, (_, i) => `m${i}`));
      expect(state.unreadSection!.total).toBe(12);
      expect(state.emails.slice(10).every((e) => e.keywords.$seen)).toBe(true);
    });

    it('keeps the size Settings offers when an import brings another one', () => {
      useSettingsStore.getState().importSettings(JSON.stringify({ mvUnreadSectionSize: 15 }));
      expect(useSettingsStore.getState().mvUnreadSectionSize).toBe(15);
      useSettingsStore.getState().importSettings(JSON.stringify({ mvUnreadSectionSize: 1000 }));
      expect(useSettingsStore.getState().mvUnreadSectionSize).toBe(15);
    });

    it('pages the read mail from where it got to, not counting the section', async () => {
      const c = server(inboxRows());
      await useEmailStore.getState().fetchEmails(c, 'inbox');
      c.getEmails.mockClear();

      await useEmailStore.getState().loadMoreEmails(c);

      expect(c.getEmails.mock.calls[0][3]).toBe(25);
      expect(ids()).toHaveLength(33);
      expect(new Set(ids()).size).toBe(33);
      expect(useEmailStore.getState().hasMoreEmails).toBe(false);
    });

    it('keeps the section through a refresh, and still has more to load', async () => {
      const c = server(inboxRows());
      await useEmailStore.getState().fetchEmails(c, 'inbox');

      await useEmailStore.getState().refreshCurrentMailbox(c);

      expect(ids().slice(0, 3)).toEqual(['m1', 'm5', 'm9']);
      expect(ids()).toHaveLength(28);
      expect(useEmailStore.getState().hasMoreEmails).toBe(true);
    });

    it('keeps the section rows while the section cannot be loaded again', async () => {
      const c = server(inboxRows());
      await useEmailStore.getState().fetchEmails(c, 'inbox');

      const plain = c.getEmails.getMockImplementation()!;
      c.getEmails.mockImplementation(async (...args: unknown[]) => {
        if ((args[6] as Record<string, unknown> | undefined)?.notKeyword) throw new Error('offline');
        return plain(...args);
      });
      await useEmailStore.getState().refreshCurrentMailbox(c);

      expect(ids().slice(0, 3)).toEqual(['m1', 'm5', 'm9']);
      expect(ids()).toHaveLength(28);
    });

    it('moves a message read meanwhile from the section to everything else', async () => {
      const rows = inboxRows();
      const c = server(rows);
      await useEmailStore.getState().fetchEmails(c, 'inbox');

      rows[5].keywords = { $seen: true };
      await useEmailStore.getState().refreshCurrentMailbox(c);

      const state = useEmailStore.getState();
      expect([...state.unreadSection!.ids]).toEqual(['m1', 'm9']);
      expect(ids().slice(0, 2)).toEqual(['m1', 'm9']);
      expect(ids().slice(2)).toContain('m5');
      expect(ids().filter((id) => id === 'm5')).toHaveLength(1);
    });

    // Opening a message from the section, as a click does, and the push refresh
    // its read state raises on the server.
    async function openAndRead(c: ReturnType<typeof server>, id: string) {
      const row = useEmailStore.getState().emails.find((e) => e.id === id)!;
      useEmailStore.getState().selectEmail(row);
      await useEmailStore.getState().markAsRead(c, id, true);
      await useEmailStore.getState().refreshCurrentMailbox(c);
    }

    it('keeps the message opened in the section where it was, so archiving it opens the next unread one (#1453)', async () => {
      const c = server(inboxRows());
      await useEmailStore.getState().fetchEmails(c, 'inbox');

      await openAndRead(c, 'm5');

      expect(ids().slice(0, 3)).toEqual(['m1', 'm5', 'm9']);
      expect(ids().filter((id) => id === 'm5')).toHaveLength(1);
      expect(useEmailStore.getState().unreadSection!.ids.has('m5')).toBe(true);

      await useEmailStore.getState().moveThreadToMailbox(c, 'm5', 'archive');

      expect(useEmailStore.getState().selectedEmail?.id).toBe('m9');
    });

    it('opens the newest read message after archiving the last unread one', async () => {
      const c = server(inboxRows());
      await useEmailStore.getState().fetchEmails(c, 'inbox');

      await openAndRead(c, 'm9');
      await useEmailStore.getState().moveThreadToMailbox(c, 'm9', 'archive');

      expect(useEmailStore.getState().selectedEmail?.id).toBe('m0');
    });

    it('counts the open message the read page has as loaded', async () => {
      const rows = inboxRows();
      const c = server(rows);
      await useEmailStore.getState().fetchEmails(c, 'inbox');
      await useEmailStore.getState().loadMoreEmails(c);
      expect(useEmailStore.getState().hasMoreEmails).toBe(false);

      // Read elsewhere meanwhile, so the refresh changes the list.
      rows[9].keywords = { $seen: true };
      await openAndRead(c, 'm5');

      expect(useEmailStore.getState().hasMoreEmails).toBe(false);
      expect(new Set(ids()).size).toBe(33);
    });

    it('lets the message read go to everything else once another one is opened', async () => {
      const c = server(inboxRows());
      await useEmailStore.getState().fetchEmails(c, 'inbox');
      await openAndRead(c, 'm5');

      await openAndRead(c, 'm1');

      const state = useEmailStore.getState();
      expect(state.unreadSection!.ids.has('m5')).toBe(false);
      expect(ids().slice(0, 2)).toEqual(['m1', 'm9']);
      expect(ids().slice(2)).toContain('m5');
    });

    it('announces new mail, which only the section has', async () => {
      const rows = inboxRows();
      const c = server(rows);
      await useEmailStore.getState().fetchEmails(c, 'inbox');

      rows.unshift(email('new', 200, false));
      await useEmailStore.getState().refreshCurrentMailbox(c);

      expect(ids()[0]).toBe('new');
      expect(useEmailStore.getState().newEmailNotification?.id).toBe('new');
    });

    it("asks for unread mail under the team inbox's filter too", async () => {
      const c = Object.assign(server(inboxRows()), {
        getAccountInfo: () => ({ name: 'team@example.org', isPersonal: false }), getUsername: () => 'me@example.org',
      });
      const teamInbox = { id: 'team:inbox', originalId: 'inbox', accountId: 'team', role: 'inbox', isShared: true } as Mailbox;
      useConfirmedGroups.setState({ groups: new Map([[c, new Set(['team'])]]) as never });
      usePolicyStore.setState({ rawPolicy: { organisation: { teamMailboxes: { enabled: true } } } as never });
      useAuthStore.setState({ activeAccountId: 'login', client: c as never, getClientForAccount: () => c as never });
      useEmailStore.setState({ mailboxes: [teamInbox], selectedMailbox: teamInbox.id });
      useTeamListFilter.setState({ active: { teamKey: 'login|team', key: 'mine' } });
      try {
        await useEmailStore.getState().fetchEmails(c, teamInbox.id);
        const filters = c.getEmails.mock.calls.map((call) => JSON.stringify(call[6]));
        expect(filters.some((f) => f.includes('"notKeyword":"$seen"'))).toBe(true);
        expect(filters.every((f) => f.includes(assignedKeyword('me')))).toBe(true);
      } finally {
        clearTeamListFilter();
        usePolicyStore.setState(usePolicyStore.getInitialState());
      }
    });

    describe('paging the Unread section (#1791)', () => {
      // 12 unread (m0-m11) above 28 read, 5 to a page.
      function manyUnread(): Email[] {
        const rows: Email[] = [];
        for (let i = 0; i < 40; i++) rows.push(email(`m${i}`, 100 - i, i >= 12));
        return rows;
      }
      const sectionIds = () => {
        const { emails, unreadSection } = useEmailStore.getState();
        return emails.filter((e) => unreadSection!.ids.has(e.id)).map((e) => e.id);
      };

      beforeEach(() => useSettingsStore.setState({ mvUnreadSectionSize: 5 }));

      it('goes to older unread mail and back', async () => {
        const c = server(manyUnread());
        await useEmailStore.getState().fetchEmails(c, 'inbox');
        expect(sectionIds()).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);

        await useEmailStore.getState().pageUnreadSection(c, 'older');
        expect(sectionIds()).toEqual(['m5', 'm6', 'm7', 'm8', 'm9']);
        expect(useEmailStore.getState().unreadSection!.position).toBe(5);
        // The read mail below stays as it was.
        expect(useEmailStore.getState().emails.slice(5).every((e) => e.keywords.$seen)).toBe(true);

        await useEmailStore.getState().pageUnreadSection(c, 'older');
        expect(sectionIds()).toEqual(['m10', 'm11']);

        const calls = c.getEmails.mock.calls.length;
        await useEmailStore.getState().pageUnreadSection(c, 'older');
        expect(c.getEmails.mock.calls.length).toBe(calls);

        await useEmailStore.getState().pageUnreadSection(c, 'newer');
        expect(sectionIds()).toEqual(['m5', 'm6', 'm7', 'm8', 'm9']);
      });

      it('keeps the page through a refresh, and falls back when it runs out', async () => {
        const rows = manyUnread();
        const c = server(rows);
        await useEmailStore.getState().fetchEmails(c, 'inbox');
        await useEmailStore.getState().pageUnreadSection(c, 'older');
        await useEmailStore.getState().pageUnreadSection(c, 'older');

        await useEmailStore.getState().refreshCurrentMailbox(c);
        expect(sectionIds()).toEqual(['m10', 'm11']);

        // Read elsewhere: the last page left is the one from 5 on.
        for (const id of ['m10', 'm11']) rows.find((e) => e.id === id)!.keywords = { $seen: true };
        await useEmailStore.getState().refreshCurrentMailbox(c);
        expect(sectionIds()).toEqual(['m5', 'm6', 'm7', 'm8', 'm9']);
        expect(useEmailStore.getState().unreadSection!.position).toBe(5);
      });

      it('starts at the newest unread mail when the inbox opens again', async () => {
        const c = server(manyUnread());
        await useEmailStore.getState().fetchEmails(c, 'inbox');
        await useEmailStore.getState().pageUnreadSection(c, 'older');

        await useEmailStore.getState().fetchEmails(c, 'inbox');
        expect(sectionIds()).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);
        expect(useEmailStore.getState().unreadSection!.position ?? 0).toBe(0);
      });
    });

    it('is the plain inbox with the default inbox type', async () => {
      useSettingsStore.setState({ mvInboxType: 'default' });
      const c = server(inboxRows());
      await useEmailStore.getState().fetchEmails(c, 'inbox');

      expect(c.getEmails).toHaveBeenCalledTimes(1);
      expect(c.getEmails.mock.calls[0][6]).toBeUndefined();
      expect(useEmailStore.getState().unreadSection).toBeNull();
      expect(ids().slice(0, 3)).toEqual(['m0', 'm1', 'm2']);
    });

    it('only applies to the inbox', async () => {
      const archive = { id: 'archive', role: 'archive', isShared: false } as Mailbox;
      useEmailStore.setState({ mailboxes: [inbox, archive], selectedMailbox: 'archive' });
      const c = server(inboxRows());
      await useEmailStore.getState().fetchEmails(c, 'archive');

      expect(c.getEmails).toHaveBeenCalledTimes(1);
      expect(c.getEmails.mock.calls[0][6]).toBeUndefined();
      expect(useEmailStore.getState().unreadSection).toBeNull();
    });
  });
});

// Store fetches had no account guard: a request started for account A that
// resolved after the switch to B wrote A's folders into B's sidebar, and A's
// filter rules and script id into B's filter store - so B's next save
// uploaded A's rules (a redirect to A's bookkeeper included) to B's server.
describe('a fetch for another account landing after a switch', () => {
  function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  }

  it('fetchMailboxes for A landing after the switch leaves B folder tree alone', async () => {
    const gate = deferred<void>();
    const aMailboxes = [
      { id: 'a', name: 'Inbox', role: 'inbox', accountId: 'A', totalEmails: 1, unreadEmails: 0, sortOrder: 0 },
      { id: 'g', name: 'A-Invoices', role: null, accountId: 'A', totalEmails: 1, unreadEmails: 0, sortOrder: 1 },
    ];
    const clientA = {
      getAllMailboxesWithState: async () => { await gate.promise; return { mailboxes: aMailboxes, states: { A: 's1' } }; },
    };
    useAuthStore.setState({ activeAccountId: 'acct-A' });
    useEmailStore.setState({ mailboxes: [{ id: 'a', name: 'Inbox', role: 'inbox', accountId: 'A' }] as never, selectedMailbox: 'a' });
    const p = useEmailStore.getState().fetchMailboxes(clientA as never); // e.g. push-driven refresh for A

    // User switches to B: stores reset and B's folders restored.
    clearAllStores();
    useAuthStore.setState({ activeAccountId: 'acct-B' });
    const bMailboxes = [
      { id: 'a', name: 'Inbox', role: 'inbox', accountId: 'B' },
      { id: 'g', name: 'B-Family', role: null, accountId: 'B' },
    ];
    useEmailStore.setState({ mailboxes: bMailboxes as never, selectedMailbox: 'a' });

    gate.resolve();
    await p;
    const names = useEmailStore.getState().mailboxes.map((m) => `${m.id}:${m.name}`);
    expect(names).toEqual(['a:Inbox', 'g:B-Family']);
  });

  it('filter fetch for A landing after B loaded is dropped', async () => {
    const gateA = deferred<void>();
    const scriptA = 'require ["fileinto"];\r\nif header :contains "subject" "invoice" { redirect "bookkeeper@a.example"; }\r\n';
    const scriptB = 'require ["fileinto"];\r\nif header :contains "from" "mom@b.example" { fileinto "Family"; }\r\n';
    const mk = (sieveAcct: string, script: string, gate?: Promise<void>) => {
      const uploads: Array<{ id: string; content: string; account: string | undefined }> = [];
      return {
        uploads,
        client: {
          getSieveAccounts: () => [{ id: sieveAcct, name: sieveAcct, isPrimary: true }],
          getSieveAccountId: () => sieveAcct,
          getSieveCapabilities: () => ({ sieveExtensions: ['fileinto', 'include'] }),
          getSieveScripts: async () => { if (gate) await gate; return [{ id: sieveAcct === 'sA' ? 'a' : 'c', name: 'filters', blobId: 'blob-' + sieveAcct, isActive: true }]; },
          getSieveScriptContent: async () => script,
          updateSieveScript: async (id: string, content: string, _act: boolean, account?: string) => { uploads.push({ id, content, account }); },
          createSieveScript: async () => ({ id: 'new' }),
        },
      };
    };
    const A = mk('sA', scriptA, gateA.promise);
    const B = mk('sB', scriptB);

    const fA = useFilterStore.getState().fetchFilters(A.client as never); // in flight for A
    useFilterStore.getState().clearState();                               // switch → clearAllStores
    await useFilterStore.getState().selectAccount(B.client as never, 'sB'); // B's filters page loads
    gateA.resolve();
    await fA;
    const s = useFilterStore.getState();
    expect(s.selectedAccountId).toBe('sB');
    expect(s.activeScriptId).toBe('c');
    expect(s.rawScript).not.toContain('bookkeeper@a.example');
    await useFilterStore.getState().saveFilters(B.client as never);      // user toggles a rule in B
    expect(B.uploads[0].account).toBe('sB');
    expect(B.uploads[0].content).not.toContain('bookkeeper@a.example');
  });
});
