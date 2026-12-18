import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useMessageListTabsStore } from '@/stores/message-list-tabs-store';
import { compareEmails, type SortLevel } from '@/lib/message-list-order';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { withCountsGiven } from '@/lib/jmap/tag-counts';
import { useCalendarStore } from '@/stores/calendar-store';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import { invalidateUnifiedMailboxes } from '@/stores/email/account-clients';
import type { Mailbox, Email } from '@/lib/jmap/types';
import type { StateChange } from '@/lib/jmap/core/protocol';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// What the message list shows: sort orders, tags and labels, category tabs, refresh merges and the new-mail notice.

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

describe('hidden tag counts', () => {
  beforeAll(freshStores);

  // Every open tab gets every push. A hidden tab used to recount every tag on
  // each one - two queries per tag - for badges nobody was looking at.

  const inbox = { id: 'inbox', role: 'inbox', isShared: false } as Mailbox;

  function makeClient() {
    return {
      getEmails: vi.fn(async () => ({ emails: [], total: 0, hasMore: false, state: 'email-state' })),
      getThreads: vi.fn(async () => []),
      getTagCounts: vi.fn(async () => ({ work: { total: 1, unread: 1 } })),
      getAccountId: () => 'account-a',
    } as unknown as IJMAPClient & { getTagCounts: ReturnType<typeof vi.fn> };
  }

  const push = (state: string): StateChange => ({ '@type': 'StateChange', changed: { 'account-a': { Email: state } } });

  let hidden = false;
  function setHidden(value: boolean) {
    hidden = value;
    document.dispatchEvent(new Event('visibilitychange'));
  }

  describe('tag counts on pushes in a hidden tab', () => {
    let client: ReturnType<typeof makeClient>;

    beforeEach(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      hidden = false;
      client = makeClient();
      useAuthStore.setState(useAuthStore.getInitialState());
      useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] } as never);
      useEmailStore.setState({ ...useEmailStore.getInitialState(), selectedMailbox: 'inbox', mailboxes: [inbox] });
    });

    afterEach(() => {
      hidden = false;
    });

    it('recounts on every push in a visible tab', async () => {
      await useEmailStore.getState().handleStateChange(push('1'), client);
      await useEmailStore.getState().handleStateChange(push('2'), client);

      await vi.waitFor(() => expect(client.getTagCounts).toHaveBeenCalledTimes(2));
    });

    it('waits until the tab is shown, then recounts once', async () => {
      setHidden(true);
      await useEmailStore.getState().handleStateChange(push('1'), client);
      await useEmailStore.getState().handleStateChange(push('2'), client);
      expect(client.getTagCounts).not.toHaveBeenCalled();

      setHidden(false);
      await vi.waitFor(() => expect(client.getTagCounts).toHaveBeenCalledTimes(1));

      setHidden(true);
      setHidden(false);
      await Promise.resolve();
      expect(client.getTagCounts).toHaveBeenCalledTimes(1);
    });

    it("does not recount again for the client's replay of the same states on return", async () => {
      setHidden(true);
      await useEmailStore.getState().handleStateChange(push('2'), client);
      setHidden(false);
      await vi.waitFor(() => expect(client.getTagCounts).toHaveBeenCalledTimes(1));

      await useEmailStore.getState().handleStateChange(push('2'), client);
      expect(client.getTagCounts).toHaveBeenCalledTimes(1);

      await useEmailStore.getState().handleStateChange(push('3'), client);
      await vi.waitFor(() => expect(client.getTagCounts).toHaveBeenCalledTimes(2));
    });
  });
});

describe('keyword order refill', () => {
  beforeAll(freshStores);

  /**
   * A folder sorted "unread first" (#718) holds the head of the server order.
   * Reading a loaded mail moves it down at once, so the unread mails from beyond
   * the loaded page must move up: reading the top mail over and over used to run
   * out of unread mail after the first page while more waited on the server.
   */

  const UNREAD_FIRST: SortLevel[] = [{ criterion: 'unread', direction: 'desc' }];
  const inbox = { id: 'inbox', name: 'Inbox', role: 'inbox', isShared: false, unreadEmails: 5, unreadThreads: 5 } as unknown as Mailbox;

  function mail(id: string, hour: number, read: boolean): Email {
    return {
      id, threadId: `t-${id}`, mailboxIds: { inbox: true },
      keywords: read ? { $seen: true } : {},
      subject: id, receivedAt: new Date(Date.UTC(2026, 8, 1, hour)).toISOString(),
      from: [{ email: 'sender@example.com' }], to: [],
      preview: '', size: 1, hasAttachment: false,
    } as Email;
  }

  /** A server that sorts and pages like Email/query and applies read changes. */
  function fakeServer(rows: Email[]) {
    const copy = (e: Email) => ({ ...e, keywords: { ...e.keywords } });
    const getEmails = vi.fn<IJMAPClient['getEmails']>(async (
      _mailboxId, _accountId, limit = 50, position = 0, _hasKeyword, _pinnedFirst, _extraFilter, order = [],
    ) => {
      const sorted = [...rows].sort(compareEmails(order));
      return {
        emails: sorted.slice(position, position + limit).map(copy),
        total: sorted.length,
        hasMore: position + limit < sorted.length,
        state: 'email-state',
      };
    });
    const setSeen = (id: string, read: boolean) => {
      const row = rows.find(r => r.id === id)!;
      row.keywords = { ...row.keywords, $seen: read };
    };
    const client = makeClientDouble({
      getEmails,
      markAsRead: vi.fn(async (id: string, read = true) => setSeen(id, read)),
      getMaxObjectsInGet: () => 500,
      getAccountId: () => 'acct',
      getThreads: vi.fn(async () => []),
    }) as unknown as IJMAPClient & { getEmails: typeof getEmails };
    return { client, setSeen };
  }

  /** The first unread mail in the list as the user sees it. */
  function topMail(): Email {
    const { emails, listOrder, listHold } = useEmailStore.getState();
    const shown = [...emails].sort(compareEmails(listOrder, { held: listHold?.keywords }));
    return shown.find(e => !e.keywords.$seen) ?? shown[0];
  }

  async function readTopMail(client: IJMAPClient): Promise<Email> {
    const top = topMail();
    useEmailStore.getState().selectEmail(top);
    await useEmailStore.getState().markAsRead(client, top.id, true);
    // The refill runs in the background.
    await vi.waitFor(() => expect(useEmailStore.getState().emails.some(e => e.id === top.id && e.keywords.$seen)).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 0));
    return top;
  }

  const ids = () => useEmailStore.getState().emails.map(e => e.id);

  describe('keyword-ordered folder list refill (#718)', () => {
    beforeEach(() => {
      useAuthStore.setState(useAuthStore.getInitialState());
      useMessageListTabsStore.setState(useMessageListTabsStore.getInitialState());
      useSettingsStore.setState({ emailsPerPage: 3, emailKeywords: [], messageListOrder: UNREAD_FIRST, messageListOrderScope: 'inbox' });
      useEmailStore.setState({
        ...useEmailStore.getInitialState(),
        selectedMailbox: 'inbox', mailboxes: [inbox],
      });
    });

    it('keeps unread mail on top past the first page when reading the top mail over and over', async () => {
      const { client } = fakeServer([
        mail('u1', 20, false), mail('r1', 19, true), mail('u2', 18, false), mail('u3', 17, false),
        mail('r2', 16, true), mail('u4', 15, false), mail('u5', 14, false), mail('r3', 13, true),
      ]);
      await useEmailStore.getState().fetchEmails(client);
      expect(ids()).toEqual(['u1', 'u2', 'u3']);

      const opened: string[] = [];
      for (let i = 0; i < 5; i++) opened.push((await readTopMail(client)).id);

      expect(opened).toEqual(['u1', 'u2', 'u3', 'u4', 'u5']);
      // All read now: the head of the server order is newest first, below the
      // open mail, which stays where it was clicked.
      expect(ids()).toEqual(['u5', 'u1', 'r1', 'u2']);
      expect(useEmailStore.getState().retainedInViewIds).toEqual(new Set(['u5']));
    });

    it('keeps the open mail where it was clicked, and drops it once another is opened', async () => {
      const { client } = fakeServer([
        mail('r1', 22, true), mail('r2', 21, true),
        mail('u1', 20, false), mail('u2', 18, false), mail('u3', 17, false), mail('u4', 15, false),
      ]);
      await useEmailStore.getState().fetchEmails(client);

      await readTopMail(client);
      expect(ids()).toEqual(['u1', 'u2', 'u3', 'u4']);

      await readTopMail(client);
      expect(ids()).toEqual(['u2', 'u3', 'u4', 'r1']);
    });

    it('keeps the read mail in place after it is closed, until another is opened', async () => {
      const { client } = fakeServer([
        mail('u1', 20, false), mail('u2', 18, false), mail('u3', 17, false), mail('u4', 15, false), mail('r1', 22, true),
      ]);
      await useEmailStore.getState().fetchEmails(client);
      await readTopMail(client);
      useEmailStore.getState().selectEmail(null);

      await useEmailStore.getState().refreshCurrentMailbox(client);
      expect(ids()).toEqual(['u1', 'u2', 'u3', 'u4']);

      useEmailStore.getState().selectEmail(useEmailStore.getState().emails.find(e => e.id === 'u3')!);
      await useEmailStore.getState().refreshCurrentMailbox(client);
      expect(ids()).toEqual(['u2', 'u3', 'u4']);
    });

    it('holds a thread when it is expanded, before it is marked read', async () => {
      const { client } = fakeServer([mail('u1', 20, false), mail('u2', 18, false), mail('u3', 17, false), mail('u4', 15, false)]);
      await useEmailStore.getState().fetchEmails(client);

      useEmailStore.getState().toggleThreadExpansion('t-u1');

      expect(useEmailStore.getState().listHold?.keywords).toEqual(new Map([['u1', {}]]));
    });

    it('forgets the held mail when the folder is loaded again', async () => {
      const { client } = fakeServer([mail('u1', 20, false), mail('u2', 18, false), mail('u3', 17, false), mail('u4', 15, false)]);
      await useEmailStore.getState().fetchEmails(client);
      await readTopMail(client);
      expect(useEmailStore.getState().listHold?.rowKey).toBe('t-u1');

      await useEmailStore.getState().fetchEmails(client);

      expect(useEmailStore.getState().listHold).toBeNull();
      expect(ids()).toEqual(['u2', 'u3', 'u4']);
    });

    it('does not skip a mail when loading more after the open mail moved', async () => {
      const { client } = fakeServer([
        mail('u1', 20, false), mail('u2', 18, false), mail('u3', 17, false), mail('u4', 15, false),
        mail('u5', 14, false), mail('r1', 13, true), mail('r2', 12, true),
      ]);
      await useEmailStore.getState().fetchEmails(client);
      await readTopMail(client);
      expect(ids()).toEqual(['u1', 'u2', 'u3', 'u4']);

      await useEmailStore.getState().loadMoreEmails(client);

      // Server order is now u2 u3 u4 u5 u1 r1 r2: the page starts at u5.
      expect(client.getEmails.mock.lastCall?.[3]).toBe(3);
      expect(ids()).toEqual(['u1', 'u2', 'u3', 'u4', 'u5', 'r1']);
      // u1 came back in order with that page.
      expect(useEmailStore.getState().retainedInViewIds.size).toBe(0);
    });

    it('does not announce a newer read mail the refill moved up as new mail', async () => {
      const { client } = fakeServer([
        mail('r-newest', 23, true), mail('u1', 20, false), mail('u2', 18, false), mail('u3', 17, false),
      ]);
      await useEmailStore.getState().fetchEmails(client);
      expect(ids()).toEqual(['u1', 'u2', 'u3']);

      await readTopMail(client);

      expect(ids()).toContain('r-newest');
      expect(useEmailStore.getState().newEmailNotification).toBeNull();
    });

    it('re-queries the loaded rows when another client reads a listed mail', async () => {
      const { client, setSeen } = fakeServer([
        mail('u1', 20, false), mail('u2', 18, false), mail('u3', 17, false), mail('u4', 15, false),
      ]);
      Object.assign(client, {
        getEmailChanges: vi.fn(async () => ({ oldState: 'email-state', newState: 's2', hasMoreChanges: false, created: [], updated: ['u1'], destroyed: [] })),
        getSomeEmails: vi.fn(async () => [{ ...mail('u1', 20, true) }]),
      });
      await useEmailStore.getState().fetchEmails(client);
      setSeen('u1', true);

      await useEmailStore.getState().handleStateChange({ '@type': 'StateChange', changed: { acct: { Email: 's2' } } }, client);

      expect(ids()).toEqual(['u2', 'u3', 'u4']);
    });

    it('does not re-query a chronological list after a read', async () => {
      useSettingsStore.setState({ messageListOrder: [] });
      const { client } = fakeServer([mail('u1', 20, false), mail('u2', 18, false), mail('u3', 17, false), mail('u4', 15, false)]);
      await useEmailStore.getState().fetchEmails(client);

      await readTopMail(client);

      expect(client.getEmails).toHaveBeenCalledTimes(1);
      expect(ids()).toEqual(['u1', 'u2', 'u3']);
    });
  });
});

describe('label refresh', () => {
  beforeAll(freshStores);

  const label = 'GoogleVoice';
  const keyword = `$label:${label}`;
  const inbox = { id: 'inbox', role: 'inbox', isShared: false } as Mailbox;

  function email(id: string, tagged = true, mailbox = 'inbox'): Email {
    return {
      id, threadId: `thread-${id}`, mailboxIds: { [mailbox]: true },
      keywords: tagged ? { [keyword]: true } : {},
      subject: id, receivedAt: '2026-09-12T00:00:00Z',
      from: [{ email: 'sender@example.com' }], to: [],
      preview: '', size: 1, hasAttachment: false,
    } as Email;
  }

  function clientFor(rows: Email[]) {
    const getEmails = vi.fn<IJMAPClient['getEmails']>(async (
      mailboxId?: string, _accountId?: string, limit = 2, position = 0, hasKeyword?: string,
    ) => {
      const matches = rows.filter(row =>
        (!mailboxId || row.mailboxIds[mailboxId]) && (!hasKeyword || row.keywords[hasKeyword]),
      );
      return {
        emails: matches.slice(position, position + limit),
        total: matches.length,
        hasMore: position + limit < matches.length,
        state: 'email-state',
      };
    });
    return makeClientDouble({
      getEmails,
      getThreads: vi.fn(async () => []),
      getAccountId: () => 'gmail-account',
    }) as unknown as IJMAPClient & { getEmails: typeof getEmails };
  }

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(r => { resolve = r; });
    return { promise, resolve };
  }

  describe('label views during refresh and navigation', () => {
    beforeEach(() => {
      useAuthStore.setState(useAuthStore.getInitialState());
      useMessageListTabsStore.setState(useMessageListTabsStore.getInitialState());
      useSettingsStore.setState({ emailsPerPage: 2, emailKeywords: [], messageListOrder: [], messageListOrderScope: 'inbox' });
      useEmailStore.setState({
        ...useEmailStore.getInitialState(),
        selectedMailbox: 'inbox', selectedKeyword: label, mailboxes: [inbox],
      });
    });

    it('keeps only the selected label across folders after an Email state push', async () => {
      const voice = email('voice');
      const archived = email('archived-voice', true, 'archive');
      const client = clientFor([email('aws', false), voice, archived, email('apple', false)]);

      await useEmailStore.getState().fetchEmails(client);
      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual([voice.id, archived.id]);

      await useEmailStore.getState().handleStateChange({
        '@type': 'StateChange', changed: { 'gmail-account': { Email: '2' } },
      }, client);

      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual([voice.id, archived.id]);
      expect(useEmailStore.getState().totalEmails).toBe(2);
      expect(useEmailStore.getState().hasMoreEmails).toBe(false);
      expect(useEmailStore.getState().newEmailNotification).toBeNull();
      // Label results cannot be used as a plain-folder Email/changes baseline.
      expect(useEmailStore.getState().emailListSync).toBeNull();
    });

    it('preserves loaded label pages when refreshing the first page', async () => {
      const rows = [email('voice-1'), email('voice-2'), email('voice-3', true, 'archive')];
      const client = clientFor([email('aws', false), ...rows]);
      await useEmailStore.getState().fetchEmails(client);
      await useEmailStore.getState().loadMoreEmails(client);
      await useEmailStore.getState().refreshCurrentMailbox(client);

      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(rows.map(r => r.id));
      expect(useEmailStore.getState().totalEmails).toBe(3);
      expect(useEmailStore.getState().hasMoreEmails).toBe(false);
    });

    it('keeps an empty label empty when unrelated inbox messages arrive', async () => {
      useEmailStore.getState().selectKeyword('empty-label');
      await useEmailStore.getState().refreshCurrentMailbox(clientFor([email('aws', false)]));

      expect(useEmailStore.getState().emails).toEqual([]);
      expect(useEmailStore.getState().totalEmails).toBe(0);
    });

    it('can refresh a selected label without a selected mailbox', async () => {
      const voice = email('voice', true, 'archive');
      useEmailStore.setState({ selectedMailbox: '' });
      await useEmailStore.getState().refreshCurrentMailbox(clientFor([voice]));
      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual([voice.id]);
    });

    it('returns to normal folder filtering when the label is cleared', async () => {
      const aws = email('aws', false);
      useEmailStore.getState().selectMailbox('inbox');
      await useEmailStore.getState().refreshCurrentMailbox(clientFor([aws, email('archived', true, 'archive')]));
      expect(useEmailStore.getState().emails).toEqual([aws]);
      expect(useEmailStore.getState().emailListSync?.mailboxId).toBe('inbox');
    });

    it('queries the label in the own AND the shared account, whichever folder is selected (#1038)', async () => {
      const sharedInbox = { ...inbox, id: 'owner:inbox', originalId: 'inbox', isShared: true, accountId: 'owner' };
      useEmailStore.setState({ selectedMailbox: sharedInbox.id, mailboxes: [inbox, sharedInbox] });
      const client = clientFor([email('voice')]);
      await useEmailStore.getState().refreshCurrentMailbox(client);
      // Without the team notes, which never show under a tag.
      const notANote = { notKeyword: '$bulwark-note' };
      expect(client.getEmails).toHaveBeenCalledWith(undefined, undefined, 2, 0, keyword, true, notANote, []);
      expect(client.getEmails).toHaveBeenCalledWith(undefined, 'owner', 2, 0, keyword, true, notANote, []);
    });

    it('uses the tag list order instead of the previous inbox order', async () => {
      useSettingsStore.setState({ messageListOrder: [{ criterion: 'from', direction: 'asc' }], messageListOrderScope: 'inbox' });
      const client = clientFor([email('voice')]);
      await useEmailStore.getState().fetchEmails(client);
      await useEmailStore.getState().refreshCurrentMailbox(client);
      expect(client.getEmails.mock.calls[1]).toEqual(client.getEmails.mock.calls[0]);
    });

    it.each(['refresh', 'fetch', 'pagination'] as const)(
      'ignores an old %s response after switching labels', async (operation) => {
        const voice = email('voice');
        const notes = { ...email('notes'), keywords: { '$label:Notes': true } };
        useEmailStore.setState({ emails: [voice], totalEmails: 3, hasMoreEmails: true });
        const client = clientFor([]);
        const pending = deferred<Awaited<ReturnType<IJMAPClient['getEmails']>>>();
        client.getEmails.mockImplementationOnce(() => pending.promise);

        const state = useEmailStore.getState();
        const request = operation === 'refresh' ? state.refreshCurrentMailbox(client)
          : operation === 'fetch' ? state.fetchEmails(client) : state.loadMoreEmails(client);
        useEmailStore.getState().selectKeyword('Notes');
        useEmailStore.setState({ emails: [notes], totalEmails: 1, hasMoreEmails: false, isLoading: false });
        pending.resolve({ emails: [voice], total: 3, hasMore: true });
        await request;

        expect(useEmailStore.getState().emails).toEqual([notes]);
        expect(useEmailStore.getState().totalEmails).toBe(1);
        expect(useEmailStore.getState().hasMoreEmails).toBe(false);
        expect(useEmailStore.getState().isLoadingMore).toBe(false);
      },
    );

    it('ignores a folder refresh that finishes after selecting a label', async () => {
      useEmailStore.getState().selectMailbox('inbox');
      const client = clientFor([]);
      const pending = deferred<Awaited<ReturnType<IJMAPClient['getEmails']>>>();
      client.getEmails.mockImplementationOnce(() => pending.promise);
      const request = useEmailStore.getState().refreshCurrentMailbox(client);
      const voice = email('voice');
      useEmailStore.getState().selectKeyword(label);
      useEmailStore.setState({ emails: [voice], totalEmails: 1 });
      pending.resolve({ emails: [email('aws', false)], total: 1, hasMore: false });
      await request;
      expect(useEmailStore.getState().emails).toEqual([voice]);
    });
  });
});

describe('muted inbox', () => {
  beforeAll(freshStores);

  // #1169: new mail in a muted Inbox, or an Inbox of a muted account, does not
  // raise the in-app new-mail notification (its sound).

  const inbox = { id: 'inbox', role: 'inbox', isShared: false } as Mailbox;

  function email(id: string, receivedAt: string): Email {
    return {
      id, threadId: `thread-${id}`, mailboxIds: { inbox: true }, keywords: {},
      subject: id, receivedAt, from: [{ email: 'sender@example.com' }], to: [],
      preview: '', size: 1, hasAttachment: false,
    } as Email;
  }

  function client(rows: Email[]) {
    return {
      getEmails: vi.fn(async () => ({ emails: rows, total: rows.length, hasMore: false, state: 's' })),
      getThreads: vi.fn(async () => []),
      getAccountId: () => 'me',
    } as unknown as IJMAPClient;
  }

  async function arrive() {
    const old = email('old', '2026-10-01T00:00:00Z');
    useEmailStore.setState({ emails: [old], totalEmails: 1 });
    await useEmailStore.getState().refreshCurrentMailbox(client([email('new', '2026-10-15T00:00:00Z'), old]));
    return useEmailStore.getState().newEmailNotification?.id ?? null;
  }

  describe('new-mail notification in a muted Inbox (#1169)', () => {
    beforeEach(() => {
      useAuthStore.setState(useAuthStore.getInitialState());
      useSettingsStore.setState({
        emailsPerPage: 25, messageListOrder: [], messageListOrderScope: 'inbox',
        notificationMutes: { accounts: [], mailboxes: {} },
      });
      useEmailStore.setState({
        ...useEmailStore.getInitialState(),
        selectedMailbox: 'inbox', mailboxes: [inbox],
      });
    });

    it('notifies for new Inbox mail by default', async () => {
      expect(await arrive()).toBe('new');
    });

    it('stays quiet when the Inbox is muted', async () => {
      useSettingsStore.setState({ notificationMutes: { accounts: [], mailboxes: { 'me/inbox': true } } });
      expect(await arrive()).toBeNull();
    });

    it('stays quiet when the account is muted, unless the Inbox is unmuted again', async () => {
      useSettingsStore.setState({ notificationMutes: { accounts: ['me'], mailboxes: {} } });
      expect(await arrive()).toBeNull();

      useEmailStore.setState({ newEmailNotification: null });
      useSettingsStore.setState({ notificationMutes: { accounts: ['me'], mailboxes: { 'me/inbox': false } } });
      expect(await arrive()).toBe('new');
    });
  });
});

describe('refresh category tab', () => {
  beforeAll(freshStores);

  // #1264: refreshing the open folder re-queries it with the active category
  // tab's filter, as the first load and pagination do. Without it the refresh
  // merged other tabs' mail into the list and took it for new mail.

  const inbox = { id: 'inbox', role: 'inbox', isShared: false } as Mailbox;
  const RECEIPTS = { subject: 'receipt' };

  function email(id: string, receivedAt: string): Email {
    return {
      id, threadId: `thread-${id}`, mailboxIds: { inbox: true }, keywords: {},
      subject: id, receivedAt, from: [{ email: 'sender@example.com' }], to: [],
      preview: '', size: 1, hasAttachment: false,
    } as Email;
  }

  function client(rows: Email[]) {
    return makeClientDouble({
      getEmails: vi.fn(async () => ({ emails: rows, total: rows.length, hasMore: false, state: 's' })),
      getThreads: vi.fn(async () => []),
      getAccountId: () => 'me',
    }) as unknown as IJMAPClient;
  }

  describe('refreshing a folder with a category tab open (#1264)', () => {
    beforeEach(() => {
      useAuthStore.setState(useAuthStore.getInitialState());
      useMessageListTabsStore.setState(useMessageListTabsStore.getInitialState());
      useSettingsStore.setState({
        emailsPerPage: 25, messageListOrder: [], messageListOrderScope: 'inbox',
        notificationMutes: { accounts: [], mailboxes: {} },
      });
      useEmailStore.setState({
        ...useEmailStore.getInitialState(),
        selectedMailbox: 'inbox', mailboxes: [inbox],
      });
      useMessageListTabsStore.getState().registerTabs('receipts-plugin', {
        tabs: [
          { id: 'other', label: 'Inbox', order: 1 },
          { id: 'receipts', label: 'Receipts', order: 2, query: RECEIPTS },
        ],
      });
    });

    it('queries the folder with the active tab filter', async () => {
      useMessageListTabsStore.getState().setActiveTab('receipts', 'inbox');
      const c = client([]);
      await useEmailStore.getState().refreshCurrentMailbox(c);
      expect(vi.mocked(c.getEmails).mock.calls[0][6]).toEqual(RECEIPTS);
    });

    it('queries the default tab as everything the other tabs leave out', async () => {
      const c = client([]);
      await useEmailStore.getState().refreshCurrentMailbox(c);
      expect(vi.mocked(c.getEmails).mock.calls[0][6]).toEqual({ operator: 'NOT', conditions: [RECEIPTS] });
    });

    it('does not take mail from another tab for new mail', async () => {
      useMessageListTabsStore.getState().setActiveTab('receipts', 'inbox');
      const receipt = email('receipt', '2026-10-01T00:00:00Z');
      useEmailStore.setState({ emails: [receipt], totalEmails: 1 });
      // A server that honours the filter answers with the tab's own mail only.
      const c = makeClientDouble({
        ...client([]),
        getEmails: vi.fn(async (...args: unknown[]) => {
          const rows = args[6] ? [receipt] : [email('newsletter', '2026-10-15T00:00:00Z'), receipt];
          return { emails: rows, total: rows.length, hasMore: false, state: 's' };
        }),
      }) as unknown as IJMAPClient;
      await useEmailStore.getState().refreshCurrentMailbox(c);
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['receipt']);
      expect(useEmailStore.getState().newEmailNotification).toBeNull();
    });

    it('leaves no delta baseline for the tab page, as the first load does', async () => {
      useMessageListTabsStore.getState().setActiveTab('receipts', 'inbox');
      const receipt = email('receipt', '2026-10-01T00:00:00Z');
      const newsletter = email('newsletter', '2026-10-15T00:00:00Z');
      const c = makeClientDouble({
        ...client([]),
        getEmails: vi.fn(async (...args: unknown[]) => {
          const rows = args[6] ? [receipt] : [newsletter, receipt];
          return { emails: rows, total: rows.length, hasMore: false, state: 's' };
        }),
        getEmailChanges: vi.fn(async () => ({ created: [], updated: [], destroyed: [], newState: 's', hasMoreChanges: false })),
      }) as unknown as IJMAPClient;
      await useEmailStore.getState().refreshCurrentMailbox(c);
      expect(useEmailStore.getState().emailListSync).toBeNull();

      // The baseline would be saved with the rows (boot snapshot). On the next
      // boot, before the plugin has registered its tabs again, the folder loads
      // behind those rows and must not take the tab's page for the whole folder.
      useMessageListTabsStore.getState().clearTabs('receipts-plugin');
      await useEmailStore.getState().fetchEmails(c, 'inbox', { background: true });
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['newsletter', 'receipt']);
    });
  });
});

describe('refresh merge', () => {
  beforeAll(freshStores);

  /**
   * refreshCurrentMailbox merges the refreshed first page with the already
   * loaded list. The append cutoff must derive from the page size, not from
   * the refreshed list's length: when the folder shrank (a deletion - e.g.
   * the draft of a just-sent mail), a length-based cutoff re-appends the
   * deleted rows from stale local state. That ghost row is how "sent mail
   * still shows as draft" reports happen (#592) - and re-sending the ghost
   * delivers the mail again.
   */

  const makeEmail = (id: string): Email =>
    ({
      id,
      threadId: `t-${id}`,
      mailboxIds: { d: true },
      keywords: {},
      from: [{ email: 'a@example.com' }],
      to: [{ email: 'b@example.com' }],
      subject: `mail ${id}`,
      receivedAt: '2026-07-23T10:00:00Z',
      preview: '',
      hasAttachment: false,
      size: 1,
    }) as unknown as Email;

  const draftsMailbox = {
    id: 'd',
    name: 'Drafts',
    role: 'drafts',
    totalEmails: 1,
    unreadEmails: 0,
    totalThreads: 1,
    unreadThreads: 0,
  } as unknown as Mailbox;

  function makeClient(page: Email[], total: number): IJMAPClient {
    return {
      getEmails: vi.fn(async () => ({ emails: page, hasMore: false, total })),
    } as unknown as IJMAPClient;
  }

  describe('refreshCurrentMailbox merge', () => {
    beforeEach(() => {
      useSettingsStore.setState({ emailsPerPage: 3 });
      // Only override what the tests need - the store's initial state already
      // carries the correct empty search filters, view flags and caches.
      useEmailStore.setState({
        selectedMailbox: 'd',
        mailboxes: [draftsMailbox],
        accountMailboxes: {},
        emails: [],
        totalEmails: 0,
      });
    });

    it('drops a deleted row when the folder shrank below a full page (#592 ghost draft)', async () => {
      // Client state still lists the old draft; the server already deleted it.
      useEmailStore.setState({ emails: [makeEmail('ghost')], totalEmails: 1 });
      const client = makeClient([], 0);

      await useEmailStore.getState().refreshCurrentMailbox(client);

      expect(useEmailStore.getState().emails).toEqual([]);
      expect(useEmailStore.getState().totalEmails).toBe(0);
    });

    it('still preserves the item a new arrival pushes off the first page', async () => {
      const a = makeEmail('a');
      const b = makeEmail('b');
      const c = makeEmail('c');
      const fresh = makeEmail('new');
      useEmailStore.setState({ emails: [a, b, c], totalEmails: 3 });
      // New mail arrived: first page (size 3) now starts with it, c fell off.
      const client = makeClient([fresh, a, b], 4);

      await useEmailStore.getState().refreshCurrentMailbox(client);

      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['new', 'a', 'b', 'c']);
    });

    it('keeps loaded deeper pages while dropping a first-page deletion', async () => {
      const a = makeEmail('a');
      const b = makeEmail('b');
      const c = makeEmail('c');
      const d2 = makeEmail('d2');
      // Two loaded pages (page size 3); server deleted b from page one.
      useEmailStore.setState({ emails: [a, b, c, d2], totalEmails: 4 });
      const client = makeClient([a, c, d2], 3);

      await useEmailStore.getState().refreshCurrentMailbox(client);

      const ids = useEmailStore.getState().emails.map((e) => e.id);
      expect(ids).toContain('d2');
      expect(ids).not.toContain('b');
    });

    // Regression #780: a sidebar drop awaits refreshCurrentMailbox while the
    // move's push echo fires another one. Both must share a single in-flight
    // query (plus one follow-up) instead of racing the server's concurrency cap.
    it('coalesces concurrent refreshes into one in-flight query and one follow-up', async () => {
      const a = makeEmail('a');
      let resolveFirst!: (value: { emails: Email[]; hasMore: boolean; total: number }) => void;
      const getEmails = vi.fn()
        .mockImplementationOnce(() => new Promise<{ emails: Email[]; hasMore: boolean; total: number }>((resolve) => { resolveFirst = resolve; }))
        .mockResolvedValue({ emails: [a], hasMore: false, total: 1 });
      const client = { getEmails } as unknown as IJMAPClient;

      const store = useEmailStore.getState();
      const runs = [store.refreshCurrentMailbox(client), store.refreshCurrentMailbox(client)];
      expect(getEmails).toHaveBeenCalledTimes(1);

      resolveFirst({ emails: [], hasMore: false, total: 0 });
      await Promise.all(runs);

      expect(getEmails).toHaveBeenCalledTimes(2);
      expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['a']);
    });
  });

  describe('refreshCurrentMailbox when the server fails', () => {
    it('keeps the list on screen instead of emptying it', async () => {
      useSettingsStore.setState({ emailsPerPage: 3 });
      const a = makeEmail('a');
      useEmailStore.setState({
        selectedMailbox: 'd', mailboxes: [draftsMailbox], accountMailboxes: {}, emails: [a], totalEmails: 1,
      });
      const client = { getEmails: vi.fn(async () => { throw new Error('backend down'); }) } as unknown as IJMAPClient;
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await useEmailStore.getState().refreshCurrentMailbox(client);

      expect(useEmailStore.getState().emails).toEqual([a]);
      expect(useEmailStore.getState().totalEmails).toBe(1);
    });
  });
});

describe('server text order', () => {
  beforeAll(freshStores);

  /**
   * A sender or subject order is collated by the server, and the versions
   * differ: Stalwart 1.0 lowercases, 0.16 compares raw bytes (capitals first).
   * Thread grouping keeps the order of a 1.0 folder as fetched and re-sorts
   * anything else (JMAPClient.keepsServerTextOrder), so the store records which
   * one the list is.
   */

  const FROM_ASC: SortLevel[] = [{ criterion: 'from', direction: 'asc' }];

  const mailbox = (overrides: Partial<Mailbox>): Mailbox => ({
    id: 'inbox', name: 'Inbox', role: 'inbox', sortOrder: 0,
    totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
    isSubscribed: true, isShared: false,
    ...overrides,
  }) as Mailbox;

  const inbox = mailbox({});
  // A group's Inbox, shown in the sidebar's shared section.
  const groupInbox = mailbox({ id: 'team:inbox', originalId: 'inbox', accountId: 'team', isShared: true });

  /** A client whose accounts collate text the way `stalwart10Accounts` says. */
  function makeClient(stalwart10Accounts: string[]) {
    return {
      getAccountId: () => 'acct',
      getEmails: vi.fn(async () => ({ emails: [], total: 0, hasMore: false, state: 'email-state' })),
      getThreads: vi.fn(async () => []),
      keepsServerTextOrder: vi.fn((accountId?: string) => stalwart10Accounts.includes(accountId ?? 'acct')),
    } as unknown as IJMAPClient & { keepsServerTextOrder: ReturnType<typeof vi.fn> };
  }

  describe('server text order of the message list', () => {
    beforeEach(() => {
      useAuthStore.setState(useAuthStore.getInitialState());
      useMessageListTabsStore.setState(useMessageListTabsStore.getInitialState());
      useSettingsStore.setState({ emailsPerPage: 50, emailKeywords: [], messageListOrder: FROM_ASC, messageListOrderScope: 'all' });
      useEmailStore.setState({
        ...useEmailStore.getInitialState(),
        selectedMailbox: 'inbox',
        mailboxes: [inbox, groupInbox],
      });
    });

    it('keeps the fetched sender order of a folder on Stalwart 1.0', async () => {
      const client = makeClient(['acct']);

      await useEmailStore.getState().fetchEmails(client, 'inbox');

      expect(useEmailStore.getState().listOrder).toEqual(FROM_ASC);
      expect(useEmailStore.getState().listKeepsServerTextOrder).toBe(true);
    });

    it('re-sorts the sender order of a folder on Stalwart 0.16', async () => {
      const client = makeClient([]);

      await useEmailStore.getState().fetchEmails(client, 'inbox');

      expect(useEmailStore.getState().listOrder).toEqual(FROM_ASC);
      expect(useEmailStore.getState().listKeepsServerTextOrder).toBe(false);
    });

    it('asks about the account of the shared folder that is open', async () => {
      const client = makeClient(['team']);
      useEmailStore.setState({ selectedMailbox: groupInbox.id });

      await useEmailStore.getState().fetchEmails(client, groupInbox.id);

      expect(client.keepsServerTextOrder).toHaveBeenCalledWith('team');
      expect(useEmailStore.getState().listKeepsServerTextOrder).toBe(true);
    });

    it('re-sorts a tag view, which merges its accounts on the client, even on Stalwart 1.0', async () => {
      const client = makeClient(['acct', 'team']);
      await useEmailStore.getState().fetchEmails(client, 'inbox');
      expect(useEmailStore.getState().listKeepsServerTextOrder).toBe(true);

      useEmailStore.setState({ selectedKeyword: 'red' });
      await useEmailStore.getState().fetchEmails(client);

      expect(useEmailStore.getState().listOrder).toEqual(FROM_ASC);
      expect(useEmailStore.getState().listKeepsServerTextOrder).toBe(false);
    });
  });
});

describe('tag view accounts', () => {
  beforeAll(freshStores);

  // Issue #1038: the user's login also reaches group accounts (each with its own
  // address and folders). Tagging is one user-level concept across all of them,
  // so the sidebar tag entry must list the tagged mail of the own account AND of
  // every group account - not only the account of the folder that happened to be
  // selected when the tag was clicked.

  const label = 'work';
  const keyword = `$label:${label}`;
  // Every folder-less query leaves the team notes out.
  const NOT_A_NOTE = { notKeyword: '$bulwark-note' };

  const ownInbox = { id: 'inbox', name: 'Inbox', role: 'inbox', isShared: false } as Mailbox;
  const ownArchive = { id: 'archive', name: 'Archive', role: 'archive', isShared: false } as Mailbox;
  const groupInbox = {
    id: 'group:inbox', originalId: 'inbox', name: 'Inbox', role: 'inbox',
    isShared: true, accountId: 'group', accountName: 'group@server.tld',
  } as Mailbox;

  function email(id: string, mailbox: string, receivedAt: string, tagged = true, seen = true): Email {
    return {
      id, threadId: `thread-${id}`, mailboxIds: { [mailbox]: true },
      keywords: { ...(tagged ? { [keyword]: true } : {}), ...(seen ? { $seen: true } : {}) },
      subject: id, receivedAt,
      from: [{ email: 'sender@example.com' }], to: [],
      preview: '', size: 1, hasAttachment: false,
    } as Email;
  }

  // Three tagged messages in the own account, one in the group account.
  const own = [
    email('own-1', 'inbox', '2026-09-14T00:00:00Z'),
    email('own-2', 'archive', '2026-09-12T00:00:00Z'),
    email('own-3', 'inbox', '2026-09-10T00:00:00Z'),
  ];
  const untagged = email('own-plain', 'inbox', '2026-09-15T00:00:00Z', false);
  const group = [email('grp-1', 'inbox', '2026-09-13T00:00:00Z', true, false)];

  function makeClient() {
    const rowsFor = (accountId?: string) => (accountId === 'group' ? group : [...own, untagged]);
    const getEmails = vi.fn<IJMAPClient['getEmails']>(async (
      mailboxId?: string, accountId?: string, limit = 50, position = 0, hasKeyword?: string,
    ) => {
      const matches = rowsFor(accountId).filter(row =>
        (!mailboxId || row.mailboxIds[mailboxId]) && (!hasKeyword || row.keywords[hasKeyword]),
      );
      return {
        emails: matches.slice(position, position + limit),
        total: matches.length,
        hasMore: position + limit < matches.length,
        state: `state-${accountId ?? 'me'}`,
      };
    });
    const getTagCounts = vi.fn<IJMAPClient['getTagCounts']>(async (_ids, accountId?: string) =>
      accountId === 'group'
        ? { [label]: { total: 1, unread: 1 } }
        : { [label]: { total: 3, unread: 0 } });
    const client = makeClientDouble({
      getEmails,
      getTagCounts,
      getThreads: vi.fn(async () => []),
      batchMarkAsRead: vi.fn(async () => undefined),
      getAccountId: () => 'me',
    }) as unknown as IJMAPClient & {
      getEmails: typeof getEmails;
      getTagCounts: typeof getTagCounts;
      batchMarkAsRead: ReturnType<typeof vi.fn>;
    };
    return client;
  }

  describe('tag view across the own and group accounts (#1038)', () => {
    let client: ReturnType<typeof makeClient>;

    beforeEach(() => {
      client = makeClient();
      useAuthStore.setState({
        activeAccountId: 'login',
        getClientForAccount: ((id: string) => (id === 'login' ? client : undefined)) as never,
        getAllConnectedClients: (() => new Map([['login', client]])) as never,
      } as never);
      useMessageListTabsStore.setState(useMessageListTabsStore.getInitialState());
      useSettingsStore.setState({
        emailsPerPage: 50, messageListOrder: [], messageListOrderScope: 'inbox',
        emailKeywords: [{ id: label, label: 'Work', color: 'blue' }],
      } as never);
      useEmailStore.setState({
        ...useEmailStore.getInitialState(),
        mailboxes: [ownInbox, ownArchive, groupInbox],
      });
    });

    it('lists the tagged mail of every account while a group folder is selected', async () => {
      useEmailStore.setState({ selectedMailbox: groupInbox.id });
      useEmailStore.getState().selectKeyword(label);

      await useEmailStore.getState().fetchEmails(client);

      const state = useEmailStore.getState();
      expect(state.emails.map(e => e.id)).toEqual(['own-1', 'grp-1', 'own-2', 'own-3']);
      expect(state.totalEmails).toBe(4);
      expect(state.hasMoreEmails).toBe(false);
      expect(state.emailListSync).toBeNull();
      // One keyword query per account, none constrained to a folder.
      expect(client.getEmails).toHaveBeenCalledWith(undefined, undefined, 50, 0, keyword, true, NOT_A_NOTE, []);
      expect(client.getEmails).toHaveBeenCalledWith(undefined, 'group', 50, 0, keyword, true, NOT_A_NOTE, []);
    });

    it('lists the group account only for a tag picked from its shared tags', async () => {
      useEmailStore.setState({ selectedMailbox: ownInbox.id });
      useEmailStore.getState().selectKeyword(label, 'group');

      await useEmailStore.getState().fetchEmails(client);

      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['grp-1']);
      expect(client.getEmails).toHaveBeenCalledTimes(1);
      expect(client.getEmails).toHaveBeenCalledWith(undefined, 'group', 50, 0, keyword, true, NOT_A_NOTE, []);

      // A tag from the own list spans every account again.
      useEmailStore.getState().selectKeyword(label);
      expect(useEmailStore.getState().selectedKeywordAccountId).toBeNull();
    });

    it('stamps every row with its owning account so actions route back to it', async () => {
      useEmailStore.setState({ selectedMailbox: groupInbox.id });
      useEmailStore.getState().selectKeyword(label);
      await useEmailStore.getState().fetchEmails(client);

      const byId = Object.fromEntries(useEmailStore.getState().emails.map(e => [e.id, e]));
      expect(byId['own-1']).toMatchObject({ sourceClientAccountId: 'login', sourceAccountId: 'me', sourceFolder: 'Inbox' });
      expect(byId['own-2']).toMatchObject({ sourceAccountId: 'me', sourceFolder: 'Archive' });
      expect(byId['grp-1']).toMatchObject({
        sourceClientAccountId: 'login', sourceAccountId: 'group', accountLabel: 'group@server.tld',
      });
    });

    it('paginates the fan-out from the loaded position in every account', async () => {
      useSettingsStore.setState({ emailsPerPage: 2 } as never);
      useEmailStore.setState({ selectedMailbox: groupInbox.id });
      useEmailStore.getState().selectKeyword(label);
      await useEmailStore.getState().fetchEmails(client);
      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['own-1', 'grp-1', 'own-2']);
      expect(useEmailStore.getState().hasMoreEmails).toBe(true);

      await useEmailStore.getState().loadMoreEmails(client);

      // Each account continues after its own rows, not at the merged length.
      expect(client.getEmails).toHaveBeenCalledWith(undefined, undefined, 2, 2, keyword, true, NOT_A_NOTE, []);
      expect(client.getEmails).toHaveBeenCalledWith(undefined, 'group', 2, 1, keyword, true, NOT_A_NOTE, []);
      expect(useEmailStore.getState().hasMoreEmails).toBe(false);
    });

    it('refreshes the fan-out when a push reports a change in the group account only', async () => {
      useEmailStore.setState({ selectedMailbox: ownInbox.id });
      useEmailStore.getState().selectKeyword(label);
      await useEmailStore.getState().fetchEmails(client);
      client.getEmails.mockClear();

      await useEmailStore.getState().handleStateChange({
        '@type': 'StateChange', changed: { group: { Email: '2' } },
      }, client);

      expect(client.getEmails).toHaveBeenCalledWith(undefined, undefined, 50, 0, keyword, true, NOT_A_NOTE, []);
      expect(client.getEmails).toHaveBeenCalledWith(undefined, 'group', 50, 0, keyword, true, NOT_A_NOTE, []);
      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['own-1', 'grp-1', 'own-2', 'own-3']);
    });

    it('sums the sidebar tag badge over every account', async () => {
      await useEmailStore.getState().fetchTagCounts(client);

      expect(client.getTagCounts).toHaveBeenCalledWith([label], undefined, []);
      expect(client.getTagCounts).toHaveBeenCalledWith([label], 'group', []);
      expect(useEmailStore.getState().tagCounts[label]).toEqual({ total: 4, unread: 1 });
    });

    it('keeps the badge an account had when the server refuses its count', async () => {
      await useEmailStore.getState().fetchTagCounts(client);
      expect(useEmailStore.getState().tagCounts[label]).toEqual({ total: 4, unread: 1 });

      client.getTagCounts.mockRejectedValue(new Error('refused'));
      await useEmailStore.getState().fetchTagCounts(client);
      expect(useEmailStore.getState().tagCounts[label]).toEqual({ total: 4, unread: 1 });
    });

    it('uses the counts the server gave before it refused the rest', async () => {
      await useEmailStore.getState().fetchTagCounts(client);
      client.getTagCounts.mockImplementation(async (_ids, accountId?: string) => {
        if (accountId === 'group') throw new Error('refused');
        throw withCountsGiven(new Error('partly refused'), { [label]: { total: 7, unread: 2 } });
      });
      await useEmailStore.getState().fetchTagCounts(client);
      // The own account's new count, the group's last one.
      expect(useEmailStore.getState().tagCounts[label]).toEqual({ total: 8, unread: 3 });
    });

    it("leaves every account's Trash and Junk out of the badge, as the tag view does (#1156)", async () => {
      const ownTrash = { id: 'trash', name: 'Trash', role: 'trash', isShared: false } as Mailbox;
      const ownJunk = { id: 'junk', name: 'Junk', role: 'junk', isShared: false } as Mailbox;
      const groupTrash = {
        id: 'group:trash', originalId: 'trash', name: 'Trash', role: 'trash',
        isShared: true, accountId: 'group', accountName: 'group@server.tld',
      } as Mailbox;
      useEmailStore.setState({ mailboxes: [ownInbox, ownTrash, ownJunk, groupInbox, groupTrash] });

      await useEmailStore.getState().fetchTagCounts(client);

      expect(client.getTagCounts).toHaveBeenCalledWith([label], undefined, ['trash', 'junk']);
      expect(client.getTagCounts).toHaveBeenCalledWith([label], 'group', ['trash']);
    });

    it('still lists only the selected folder when no tag is selected', async () => {
      useEmailStore.setState({ selectedMailbox: groupInbox.id });
      await useEmailStore.getState().fetchEmails(client);

      expect(client.getEmails).toHaveBeenCalledTimes(1);
      expect(client.getEmails).toHaveBeenCalledWith('inbox', 'group', 50, 0, undefined, true, undefined, []);
      expect(useEmailStore.getState().emails.map(e => e.id)).toEqual(['grp-1']);
    });
  });
});

describe('calendar push', () => {
  beforeAll(freshStores);

  // A saved event comes back as a CalendarEvent push for the own account. It
  // reloaded the calendar list and the events of every calendar shared with the
  // user, a few seconds and megabytes for each save (#1857).

  const client = { getAccountId: () => 'own' } as unknown as IJMAPClient;
  const push = (changed: StateChange['changed']): StateChange => ({ '@type': 'StateChange', changed });
  const RANGE = { start: '2026-11-30T00:00:00', end: '2026-12-06T23:59:59' };

  describe('calendar changes pushed to the email store', () => {
    const original = useCalendarStore.getState();
    const fetchCalendars = vi.fn(async () => {});
    const fetchEvents = vi.fn(async () => {});

    beforeEach(() => {
      fetchCalendars.mockClear();
      fetchEvents.mockClear();
      useCalendarStore.setState({
        supportsCalendar: true,
        dateRange: RANGE,
        selectedCalendarIds: ['cal'],
        viewMode: 'week',
        fetchCalendars,
        fetchEvents,
      } as never);
    });
    afterEach(() => useCalendarStore.setState({
      fetchCalendars: original.fetchCalendars,
      fetchEvents: original.fetchEvents,
      supportsCalendar: original.supportsCalendar,
      dateRange: original.dateRange,
      selectedCalendarIds: original.selectedCalendarIds,
    }));

    it("reloads only the own account's events after an event change", async () => {
      await useEmailStore.getState().handleStateChange(push({ own: { CalendarEvent: 'e2' } }), client);
      expect(fetchCalendars).not.toHaveBeenCalled();
      expect(fetchEvents).toHaveBeenCalledTimes(1);
      expect(fetchEvents).toHaveBeenCalledWith(client, RANGE.start, RANGE.end, { accountIds: ['own'] });
    });

    it('reloads the calendars and the whole range when a calendar changed', async () => {
      await useEmailStore.getState().handleStateChange(push({ own: { Calendar: 'c2', CalendarEvent: 'e3' } }), client);
      expect(fetchCalendars).toHaveBeenCalledTimes(1);
      expect(fetchEvents).toHaveBeenCalledTimes(1);
      expect(fetchEvents).toHaveBeenCalledWith(client, RANGE.start, RANGE.end);
    });
  });
});
