import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useAuthStore } from '@/stores/auth-store';
import { useMessageListTabsStore } from '@/stores/message-list-tabs-store';
import { DEFAULT_SEARCH_FILTERS, sanitizeSavedSearches } from '@/lib/jmap/search-utils';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { freshStores } from './helpers/fresh-stores';

describe('older than search in the email store (#2629)', () => {
  beforeAll(freshStores);

  const inbox = { id: 'inbox', name: 'Inbox', role: 'inbox', isShared: false } as Mailbox;

  function makeEmail(id: string, receivedAt: string): Email {
    return {
      id,
      threadId: `thread-${id}`,
      mailboxIds: { inbox: true },
      keywords: { $seen: true },
      subject: `Mail ${id}`,
      preview: '',
      receivedAt,
      from: [{ email: 'alice@example.org' }],
      to: [],
      size: 100,
      hasAttachment: false,
    } as Email;
  }

  function setup(timeZone: string) {
    const filtersSeen: Record<string, unknown>[] = [];
    const advancedSearchEmails = vi.fn<IJMAPClient['advancedSearchEmails']>(async (filter, _accountId, _limit, position = 0) => {
      filtersSeen.push(filter);
      return {
        emails: [makeEmail(`m-${position}`, '2026-01-01T00:00:00Z')],
        total: 10,
        hasMore: position === 0,
      };
    });
    const getEmails = vi.fn<IJMAPClient['getEmails']>(async (_mailboxId, _accountId, _limit, position = 0, _sort, _counts, filter) => {
      if (filter) filtersSeen.push(filter);
      return {
        emails: [makeEmail(`t-${position}`, '2026-01-01T00:00:00Z')],
        total: 10,
        hasMore: position === 0,
      };
    });
    const client = makeClientDouble({
      advancedSearchEmails,
      getEmails,
      getSomeEmails: vi.fn(async () => []),
      getThreads: vi.fn(async () => []),
      getAccountId: () => 'me',
    }) as unknown as IJMAPClient & {
      advancedSearchEmails: typeof advancedSearchEmails;
      getEmails: typeof getEmails;
    };

    useAuthStore.setState({
      activeAccountId: 'login',
      client,
      getClientForAccount: ((id: string) => (id === 'login' ? client : undefined)) as never,
      getAllConnectedClients: (() => new Map([['login', client]])) as never,
    } as never);
    useMessageListTabsStore.setState(useMessageListTabsStore.getInitialState());
    useSettingsStore.setState({
      emailsPerPage: 1,
      timeZone,
      messageListOrder: [],
      messageListOrderScope: 'inbox',
      emailKeywords: [],
    } as never);
    useEmailStore.setState({
      ...useEmailStore.getInitialState(),
      selectedMailbox: inbox.id,
      searchMailboxId: inbox.id,
      searchFilters: { ...DEFAULT_SEARCH_FILTERS },
      mailboxes: [inbox],
    });
    return { client, filtersSeen };
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps the first page cutoff date when paging and refreshing across midnight', async () => {
    vi.setSystemTime(new Date('2026-12-28T22:59:50Z')); // 23:59:50 in Europe/Berlin
    const { client, filtersSeen } = setup('Europe/Berlin');

    useEmailStore.getState().setSearchFilters({ olderThan: { value: 3, unit: 'months' } });
    await useEmailStore.getState().advancedSearch(client);
    // 2026-12-28 minus 3 months -> 2026-09-28 00:00 CEST (UTC+2) = 2026-09-27T22:00:00.000Z
    expect(filtersSeen[0]).toEqual({
      operator: 'AND',
      conditions: [{ before: '2026-09-27T22:00:00.000Z' }, { inMailbox: 'inbox' }],
    });

    // Cross midnight in Europe/Berlin (now 2026-12-29 00:00:10 CET).
    vi.setSystemTime(new Date('2026-12-28T23:00:10Z'));
    await useEmailStore.getState().loadMoreEmails(client);
    expect(filtersSeen[1]).toEqual(filtersSeen[0]);

    await useEmailStore.getState().refreshCurrentMailbox(client);
    expect(filtersSeen[2]).toEqual(filtersSeen[0]);

    // Running a fresh search after midnight computes the new day's cutoff.
    await useEmailStore.getState().advancedSearch(client);
    expect(filtersSeen[3]).toEqual({
      operator: 'AND',
      conditions: [{ before: '2026-09-28T22:00:00.000Z' }, { inMailbox: 'inbox' }],
    });
  });

  it('recomputes a saved search cutoff relative to the new date a year later', async () => {
    vi.setSystemTime(new Date('2026-06-15T12:00:00Z'));
    const { client, filtersSeen } = setup('UTC');

    const saved = sanitizeSavedSearches({
      login: [{
        id: 'old-3m',
        name: 'Older than 3 months',
        query: '',
        mailboxId: 'inbox',
        filters: { ...DEFAULT_SEARCH_FILTERS, olderThan: { value: 3, unit: 'months' } },
      }],
    }).login[0];

    // Stored representation stays relative, never a date string.
    expect(saved.filters.olderThan).toEqual({ value: 3, unit: 'months' });
    expect(saved.filters.dateBefore).toBe('');

    useEmailStore.getState().setSearchFilters(saved.filters);
    await useEmailStore.getState().advancedSearch(client);
    expect(filtersSeen[0]).toEqual({
      operator: 'AND',
      conditions: [{ before: '2026-03-15T00:00:00.000Z' }, { inMailbox: 'inbox' }],
    });

    // Reopen the exact same saved search one year later.
    vi.setSystemTime(new Date('2027-06-15T12:00:00Z'));
    useEmailStore.getState().setSearchFilters(saved.filters);
    await useEmailStore.getState().advancedSearch(client);
    expect(filtersSeen[1]).toEqual({
      operator: 'AND',
      conditions: [{ before: '2027-03-15T00:00:00.000Z' }, { inMailbox: 'inbox' }],
    });
  });

  it('keeps fixed dates and olderThan mutually exclusive in setSearchFilters', () => {
    setup('UTC');
    useEmailStore.getState().setSearchFilters({ dateAfter: '2026-01-01', dateBefore: '2026-02-01' });
    useEmailStore.getState().setSearchFilters({ olderThan: { value: 1, unit: 'months' } });
    expect(useEmailStore.getState().searchFilters).toMatchObject({
      dateAfter: '',
      dateBefore: '',
      olderThan: { value: 1, unit: 'months' },
    });

    useEmailStore.getState().setSearchFilters({ dateAfter: '2026-03-01' });
    expect(useEmailStore.getState().searchFilters).toMatchObject({
      dateAfter: '2026-03-01',
      olderThan: null,
    });
  });

  it('keeps the pinned cutoff when paging inside a tag view across midnight', async () => {
    vi.setSystemTime(new Date('2026-12-28T23:59:50Z'));
    const { client, filtersSeen } = setup('UTC');
    useEmailStore.setState({ selectedKeyword: 'work', searchMailboxId: '' });
    useEmailStore.getState().setSearchFilters({ olderThan: { value: 1, unit: 'months' } });

    await useEmailStore.getState().advancedSearch(client);
    expect(filtersSeen[0]).toEqual({
      operator: 'AND',
      conditions: [{ before: '2026-11-28T00:00:00.000Z' }, { notKeyword: '$bulwark-note' }],
    });

    vi.setSystemTime(new Date('2026-12-29T00:00:10Z'));
    await useEmailStore.getState().loadMoreEmails(client);
    expect(filtersSeen[1]).toEqual(filtersSeen[0]);
  });
});
