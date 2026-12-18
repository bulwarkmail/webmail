import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import { buildUnifiedAccountClients, invalidateUnifiedMailboxes, loadAccountMailboxes } from '@/stores/email/account-clients';
import { useAccountStore } from '../account-store';
import { useAuthStore } from '../auth-store';
import { useSettingsStore } from '../settings-store';
import { UNIFIED_MAILBOX_IDS } from '@/lib/jmap/types';
import type { Mailbox } from '@/lib/jmap/types';
import type { StateChange } from '@/lib/jmap/core/protocol';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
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

    it('retries a login whose fetch failed', async () => {
      const a = fakeClient('a');
      a.getMailboxes.mockRejectedValueOnce(new Error('offline'));
      connect({ a });
      expect(await buildUnifiedAccountClients()).toHaveLength(0);
      expect(await buildUnifiedAccountClients()).toHaveLength(1);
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
