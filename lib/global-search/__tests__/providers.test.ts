import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseSearchQuery } from '../query-parser';
import { runGlobalSearch } from '../run-global-search';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import type { SearchAccount } from '../types';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { wordStarts } from '@/lib/jmap/word-starts';
import {
  connectCalendarClient,
  expandingQueryAnswer,
  installStalwartCalendarMock,
  occurrenceObjects,
  stalwartCalendarSession,
} from '../../__tests__/helpers/stalwart-calendar';
import { storeHook } from './helpers/store-hook';

// ---------------------------------------------------------------------------
// Store mocks. Providers read caches via `useXStore.getState()` and resolve
// logins via account/auth stores; all of that is replaced with plain state.
// ---------------------------------------------------------------------------

const emailState = {
  emails: [] as unknown[],
  mailboxes: [] as unknown[],
  accountMailboxes: {} as Record<string, unknown[]>,
  viewingAccountId: null as string | null,
  selectedMailbox: '',
  searchQuery: '',
  searchFilters: DEFAULT_SEARCH_FILTERS,
  searchMailboxId: '',
};
const contactState = { contacts: [] as unknown[], addressBooks: [] as unknown[] };
const calendarState = { events: [] as unknown[], calendars: [] as unknown[] };
const fileState: Record<string, unknown> = { lastAction: null, uploadProgress: null, isLoading: false, currentAccountId: null };
const authState = { activeAccountId: 'login-a', client: null as unknown, getClientForAccount: () => undefined };

const buildUnifiedAccountClients = vi.fn(async (_opts?: unknown) => [] as unknown[]);

vi.mock('@/stores/email-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/email-store')>()),
  useEmailStore: storeHook(emailState),
}));
vi.mock('@/stores/email/account-clients', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/email/account-clients')>()),
  buildUnifiedAccountClients: (opts?: unknown) => buildUnifiedAccountClients(opts),
}));
vi.mock('@/stores/contact-store', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useContactStore: storeHook(contactState),
}));
vi.mock('@/stores/calendar-store', () => ({ useCalendarStore: storeHook(calendarState) }));
vi.mock('@/stores/file-store', () => ({ useFileStore: storeHook(fileState) }));
vi.mock('@/stores/auth-store', () => ({ useAuthStore: storeHook(authState) }));
vi.mock('@/stores/account-store', () => ({ useAccountStore: storeHook({ accounts: [] }) }));
vi.mock('@/stores/settings-store', () => ({ useSettingsStore: storeHook({ includeGroupInUnified: true }) }));

const { mailProvider, emailMatchesFilters, mailFilterFor } = await import('../providers/mail');
const { andFilters } = await import('@/lib/jmap/search-utils');
const { contactsProvider } = await import('../providers/contacts');
const { calendarProvider, calendarFilterFor } = await import('../providers/calendar');
const { filesProvider, invalidateFileSearchCache, nodesById, pathOfNode, rawFileNodeId } = await import('../providers/files');

function fakeClient(overrides: Record<string, unknown> = {}) {
  return makeClientDouble({
    getAccountId: () => 'jmap-a',
    getContactsAccountId: () => 'jmap-a',
    getCalendarsAccountId: () => 'jmap-a',
    getFilesAccountId: () => 'jmap-a',
    supportsContacts: () => true,
    supportsCalendars: () => true,
    supportsFiles: () => true,
    searchFileContents: async () => ({ ids: [], hasMore: false, supported: true, failed: false }),
    ...overrides,
  });
}

function account(id: string, overrides: Record<string, unknown> = {}): SearchAccount {
  return { localAccountId: id, label: id.toUpperCase(), email: `${id}@example.org`, client: fakeClient(overrides) };
}

const signal = new AbortController().signal;

beforeEach(() => {
  emailState.emails = [];
  emailState.mailboxes = [];
  emailState.accountMailboxes = {};
  emailState.viewingAccountId = null;
  emailState.selectedMailbox = '';
  contactState.contacts = [];
  contactState.addressBooks = [];
  calendarState.events = [];
  calendarState.calendars = [];
  authState.activeAccountId = 'login-a';
  buildUnifiedAccountClients.mockReset();
  invalidateFileSearchCache();
});

// ---------------------------------------------------------------------------

describe('mail provider', () => {
  const mailbox = (id: string, role?: string, extra: Record<string, unknown> = {}) => ({ id, name: id, role, ...extra });
  const entry = (mailboxes: unknown[], overrides: Record<string, unknown> = {}) => ({
    accountId: 'login-a', accountLabel: 'A', clientAccountId: 'login-a', jmapAccountId: 'jmap-a',
    mailboxes, isShared: false,
    client: fakeClient(overrides),
    ...overrides,
  });

  it('excludes Trash and Junk by default and lifts the exclusion for is:anything', () => {
    const boxes = [mailbox('in', 'inbox'), mailbox('tr', 'trash'), mailbox('ju', 'junk')];
    const filter = mailFilterFor(parseSearchQuery('report'), entry(boxes) as never);
    expect(filter).toEqual({ operator: 'AND', conditions: [wordStarts('report', 'text'), { notKeyword: '$bulwark-note' }, { inMailboxOtherThan: ['tr', 'ju'] }] });
    // is:anything lifts Trash and Junk, never the team notes.
    const anything = mailFilterFor(parseSearchQuery('report is:anything'), entry(boxes) as never);
    expect(anything).toEqual({ operator: 'AND', conditions: [wordStarts('report', 'text'), { notKeyword: '$bulwark-note' }] });
  });

  it('searches only the role folder for in:trash, using originalId on shared entries', () => {
    const boxes = [mailbox('ns:tr', 'trash', { originalId: 'tr' })];
    const shared = entry(boxes, { isShared: true });
    const filter = mailFilterFor(parseSearchQuery('in:trash x'), shared as never);
    expect(filter).toEqual({ operator: 'AND', conditions: [{ text: 'x' }, { inMailbox: 'tr' }] });
  });

  it('evaluates older_than: locally and remotely using the start of the cutoff day', () => {
    const now = new Date('2026-12-28T12:00:00Z');
    const parsed = parseSearchQuery('older_than:3m');
    const boxes = [mailbox('in', 'inbox')];
    const filter = mailFilterFor(parsed, entry(boxes) as never, now);
    // Cutoff in UTC/local zone: verify local filter matches strictly before cutoff and rejects at cutoff.
    const before = (filter as { conditions: Array<{ before?: string }> }).conditions.find((c) => 'before' in c)!.before!;
    const cutoffMs = new Date(before).getTime();
    const justBefore = { id: 'old', receivedAt: new Date(cutoffMs - 1000).toISOString(), keywords: {} } as never;
    const atBoundary = { id: 'edge', receivedAt: new Date(cutoffMs).toISOString(), keywords: {} } as never;
    expect(emailMatchesFilters(justBefore, parsed, now)).toBe(true);
    expect(emailMatchesFilters(atBoundary, parsed, now)).toBe(false);
  });

  it.each(['trash', 'junk'])('does not merge cached Inbox mail into in:%s results', async (role) => {
    const boxes = [mailbox('in', 'inbox'), mailbox('special', role)];
    const inbox = { id: 'cached-inbox', subject: 'Budget', keywords: {}, mailboxIds: { in: true } };
    const scoped = { ...inbox, id: 'role-mail', mailboxIds: { special: true } };
    emailState.mailboxes = boxes;
    emailState.emails = [inbox];
    const advancedSearchEmails = vi.fn(async () => ({ emails: [scoped], hasMore: false, total: 1 }));
    buildUnifiedAccountClients.mockResolvedValue([entry(boxes, { advancedSearchEmails })]);

    const onUpdate = vi.fn();
    const result = await runGlobalSearch({
      parsed: parseSearchQuery(`in:${role} budget`), providers: [mailProvider],
      accounts: [account('login-a')], signal, localLimit: 10, remoteLimit: 10, onUpdate,
    });

    expect(advancedSearchEmails).toHaveBeenCalledTimes(1);
    expect.soft(onUpdate.mock.calls[0][0].hits.mail.map((hit: { id: string }) => hit.id)).toEqual([]);
    expect(result.hits.mail.map((hit) => hit.id)).toEqual(['role-mail']);
  });

  it('checks the mailbox role in each cached message’s own login and JMAP account', () => {
    emailState.mailboxes = [mailbox('box', 'trash')];
    emailState.accountMailboxes = {
      'login-b|jmap-a': [mailbox('box', 'inbox')],
      'login-a|team': [mailbox('team:tr', 'trash', { originalId: 'tr', isShared: true, accountId: 'team' })],
    };
    const row = { subject: 'Budget', keywords: {}, mailboxIds: { box: true }, sourceAccountId: 'jmap-a' };
    emailState.emails = [
      { ...row, id: 'own-trash', sourceClientAccountId: 'login-a' },
      { ...row, id: 'other-inbox', sourceClientAccountId: 'login-b' },
      { ...row, id: 'shared-trash', sourceClientAccountId: 'login-a', sourceAccountId: 'team', mailboxIds: { 'team:tr': true } },
      { ...row, id: 'shared-inbox', sourceClientAccountId: 'login-a', sourceAccountId: 'team' },
    ];

    expect(mailProvider.local(parseSearchQuery('in:trash budget'), [account('login-a'), account('login-b')], 10))
      .toMatchObject([
        { id: 'own-trash', localAccountId: 'login-a', jmapAccountId: 'jmap-a' },
        { id: 'shared-trash', localAccountId: 'login-a', jmapAccountId: 'team' },
      ]);
  });

  it('uses the browsed login for cached mail without source stamps', () => {
    emailState.viewingAccountId = 'login-b';
    emailState.mailboxes = [mailbox('box', 'inbox')];
    emailState.accountMailboxes = { 'login-b': [mailbox('box', 'junk')] };
    emailState.emails = [{ id: 'junk-mail', subject: 'Budget', keywords: {}, mailboxIds: { box: true } }];

    expect(mailProvider.local(parseSearchQuery('in:junk budget'), [account('login-a'), account('login-b')], 10))
      .toMatchObject([{ id: 'junk-mail', localAccountId: 'login-b' }]);
  });

  it.each(['trash', 'junk'])('skips a shared account with no matching folder for in:%s', async (role) => {
    const matchingSearch = vi.fn(async () => ({ emails: [{ id: 'matching', mailboxIds: { special: true } }], hasMore: false, total: 1 }));
    const sharedSearch = vi.fn(async () => ({ emails: [{ id: 'shared-inbox', mailboxIds: { in: true } }], hasMore: false, total: 1 }));
    buildUnifiedAccountClients.mockResolvedValue([
      entry([mailbox('special', role)], { advancedSearchEmails: matchingSearch }),
      entry([mailbox('in', 'inbox')], { isShared: true, jmapAccountId: 'shared', advancedSearchEmails: sharedSearch }),
    ]);

    const result = await mailProvider.remote(parseSearchQuery(`in:${role} budget`), account('login-a'), { limit: 10, signal });

    expect(matchingSearch).toHaveBeenCalledTimes(1);
    expect.soft(sharedSearch).not.toHaveBeenCalled();
    expect(result.hits.map((hit) => hit.id)).toEqual(['matching']);
  });

  it('sends every quoted phrase as its own condition beside the folder conditions', () => {
    const boxes = [mailbox('in', 'inbox'), mailbox('tr', 'trash'), mailbox('ju', 'junk')];
    const filter = mailFilterFor(parseSearchQuery('"annual report" 2024 "draft"'), entry(boxes) as never);
    expect(filter).toEqual({
      operator: 'AND',
      conditions: [
        { text: '"annual report"' }, wordStarts('2024', 'text'), { text: '"draft"' },
        { notKeyword: '$bulwark-note' }, { inMailboxOtherThan: ['tr', 'ju'] },
      ],
    });
    const trash = mailFilterFor(parseSearchQuery('in:trash "annual report" budg*'), entry(boxes) as never);
    expect(trash).toEqual({
      operator: 'AND',
      conditions: [{ text: '"annual report"' }, { text: 'budg*' }, { inMailbox: 'tr' }],
    });
  });

  it('flattens extra conditions into an existing AND', () => {
    expect(andFilters({ operator: 'AND', conditions: [{ a: 1 }] }, { b: 2 }))
      .toEqual({ operator: 'AND', conditions: [{ a: 1 }, { b: 2 }] });
    expect(andFilters({}, { b: 2 })).toEqual({ b: 2 });
    expect(andFilters({ a: 1 }, null)).toEqual({ a: 1 });
  });

  it('applies structured operators to cached emails', () => {
    const email = {
      id: 'm1', subject: 'Invoice', preview: '', receivedAt: '2026-05-05T10:00:00Z',
      from: [{ name: 'Alice', email: 'alice@x' }], to: [], keywords: { $seen: true }, hasAttachment: true, mailboxIds: {},
    };
    expect(emailMatchesFilters(email as never, parseSearchQuery('from:alice has:attachment is:read'))).toBe(true);
    expect(emailMatchesFilters(email as never, parseSearchQuery('is:unread'))).toBe(false);
    expect(emailMatchesFilters(email as never, parseSearchQuery('after:2026-06-01'))).toBe(false);
    expect(emailMatchesFilters(email as never, parseSearchQuery('after:2026-05-05 before:2026-05-05'))).toBe(true);
  });

  it('is:untagged leaves out every defined tag, on the server and in the cache', async () => {
    const { useSettingsStore } = await import('@/stores/settings-store');
    useSettingsStore.setState({ emailKeywords: [{ id: 'work' }] } as never);
    try {
      const boxes = [mailbox('in', 'inbox')];
      expect(mailFilterFor(parseSearchQuery('report is:untagged'), entry(boxes) as never)).toEqual({
        operator: 'AND',
        conditions: [wordStarts('report', 'text'), { notKeyword: '$label:work' }, { notKeyword: '$color:work' }, { notKeyword: '$bulwark-note' }],
      });
      const email = (keywords: Record<string, boolean>) => ({ id: 'm1', subject: 'x', keywords, mailboxIds: {} }) as never;
      const untagged = parseSearchQuery('is:untagged');
      expect(emailMatchesFilters(email({ $seen: true }), untagged)).toBe(true);
      expect(emailMatchesFilters(email({ '$label:Work': true }), untagged)).toBe(false);
      expect(emailMatchesFilters(email({ '$color:work': true }), untagged)).toBe(false);
    } finally {
      useSettingsStore.setState({ emailKeywords: undefined } as never);
    }
  });

  it('stamps local hits with login + owner and never returns another login’s cache rows', () => {
    emailState.emails = [
      { id: 'm1', subject: 'Report A', receivedAt: '2026-01-01T05:00:00Z', keywords: {}, mailboxIds: {}, sourceClientAccountId: 'login-a', sourceAccountId: 'jmap-a', sourceFolder: 'Inbox' },
      { id: 'm2', subject: 'Report B', receivedAt: '2026-01-02T00:00:00Z', keywords: {}, mailboxIds: {}, sourceClientAccountId: 'login-b', sourceAccountId: 'jmap-b' },
    ];
    const hits = mailProvider.local(parseSearchQuery('report'), [account('login-a')], 10);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ kind: 'mail', id: 'm1', localAccountId: 'login-a', jmapAccountId: 'jmap-a', subtitle: 'Inbox' });
  });

  it('remote fans out over the login’s JMAP accounts and stamps source fields', async () => {
    const advancedSearchEmails = vi.fn(async () => ({
      emails: [{ id: 'm9', subject: 'Zebra', receivedAt: '2026-01-01T05:00:00Z', mailboxIds: { in: true }, keywords: {} }],
      hasMore: true,
      total: 51,
    }));
    buildUnifiedAccountClients.mockResolvedValue([
      entry([{ id: 'in', name: 'Inbox', role: 'inbox' }], { advancedSearchEmails }),
    ]);
    const result = await mailProvider.remote(parseSearchQuery('zebra'), account('login-a'), { limit: 25, signal });
    expect(buildUnifiedAccountClients).toHaveBeenCalledWith({ includeGroup: true, scopeToClientAccountId: 'login-a' });
    // The stub login has no trash/junk role folders: only the team notes are left out.
    expect(advancedSearchEmails).toHaveBeenCalledWith({ operator: 'AND', conditions: [wordStarts('zebra', 'text'), { notKeyword: '$bulwark-note' }] }, undefined, 25, 0, { palette: true });
    expect(result.hasMore).toBe(true);
    expect(result.hits[0]).toMatchObject({
      id: 'm9', localAccountId: 'login-a', jmapAccountId: 'jmap-a', source: 'remote', subtitle: 'Inbox',
    });
    expect((result.hits[0] as { email: { sourceClientAccountId: string } }).email.sourceClientAccountId).toBe('login-a');
  });
});

describe('contacts provider', () => {
  it('matches cached contacts by name/email substring and keeps store + raw ids apart', () => {
    contactState.contacts = [
      { id: 'login-a::c1', originalId: 'c1', localAccountId: 'login-a', name: { full: 'Bob Miller' }, emails: { e: { address: 'bob@x' } }, addressBookIds: { 'login-a::b1': true } },
      { id: 'login-a::c2', originalId: 'c2', localAccountId: 'login-a', name: { full: 'Alice' }, emails: {}, addressBookIds: {} },
      { id: 'login-b::c1', originalId: 'c1', localAccountId: 'login-b', name: { full: 'Bobby' }, emails: {}, addressBookIds: {} },
    ];
    contactState.addressBooks = [{ id: 'login-a::b1', originalId: 'b1', name: 'Personal' }];
    const hits = contactsProvider.local(parseSearchQuery('bob'), [account('login-a')], 10);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ id: 'c1', storeId: 'login-a::c1', localAccountId: 'login-a', title: 'Bob Miller', subtitle: 'Personal · bob@x' });
  });

  it('remote namespaces the store id under the login and keeps the raw id', async () => {
    const searchContacts = vi.fn(async () => [
      { id: 'c7', originalId: 'c7', accountId: 'jmap-a', name: { full: 'Bob' }, emails: {}, addressBookIds: {} },
      { id: 'owner:c8', originalId: 'c8', accountId: 'owner', isShared: true, name: { full: 'Bob Shared' }, emails: {}, addressBookIds: {} },
    ]);
    const result = await contactsProvider.remote(parseSearchQuery('bob'), account('login-a', { searchContacts }), { limit: 10, signal });
    expect(searchContacts).toHaveBeenCalledWith('bob');
    expect(result.hits[0]).toMatchObject({ id: 'c7', storeId: 'login-a::c7', jmapAccountId: 'jmap-a' });
    expect(result.hits[1]).toMatchObject({ id: 'c8', storeId: 'login-a::owner:c8', jmapAccountId: 'owner' });
  });

  it('remote hands the client the quoted phrases, which it splits into conditions', async () => {
    const searchContacts = vi.fn(async () => []);
    await contactsProvider.remote(parseSearchQuery('"bob miller" in:contacts firma'), account('login-a', { searchContacts }), { limit: 10, signal });
    expect(searchContacts).toHaveBeenCalledWith('"bob miller" firma');
  });
});

describe('calendar provider', () => {
  // The days are the user's own: New York is five hours behind in winter.
  beforeEach(() => { vi.stubEnv('TZ', 'America/New_York'); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('translates day bounds into instants for the server filter', () => {
    expect(calendarFilterFor(parseSearchQuery('sync after:2026-01-01 before:2026-02-01')))
      .toEqual({ text: 'sync', after: '2026-01-01T05:00:00Z', before: '2026-02-02T04:59:59Z' });
  });

  it('ANDs several text parts with the bounds, one key per condition', () => {
    const filter = calendarFilterFor(parseSearchQuery('"team sync" budget after:2026-01-01 before:2026-02-01'));
    expect(filter).toEqual({
      operator: 'AND',
      conditions: [
        { after: '2026-01-01T05:00:00Z' },
        { before: '2026-02-02T04:59:59Z' },
        { text: '"team sync"' },
        { text: 'budget' },
      ],
    });
    // With expandRecurrences, Stalwart 1.0 accepts only one AND group, and a
    // condition with two keys would open a second one.
    for (const condition of filter.conditions ?? []) expect(Object.keys(condition)).toHaveLength(1);
    expect(calendarFilterFor(parseSearchQuery('"team sync" budget'))).toEqual({
      operator: 'AND',
      conditions: [{ text: '"team sync"' }, wordStarts('budget', 'text')],
    });
  });

  it('matches cached events on title/location and applies day bounds locally', () => {
    calendarState.events = [
      { id: 'login-a::e1', originalId: 'e1', localAccountId: 'login-a', accountId: 'jmap-a', title: 'Team sync', start: '2026-03-01T10:00:00', calendarIds: { k: true }, recurrenceRules: null, recurrenceId: null },
      { id: 'login-a::e2', originalId: 'e2', localAccountId: 'login-a', accountId: 'jmap-a', title: 'Sync later', start: '2026-06-01T10:00:00', calendarIds: {}, recurrenceRules: null, recurrenceId: null },
    ];
    const hits = calendarProvider.local(parseSearchQuery('sync before:2026-04-01'), [account('login-a')], 10);
    expect(hits.map((h) => h.id)).toEqual(['e1']);
  });

  it('lists a recurring series once even when several occurrences match', () => {
    calendarState.events = [
      { id: 'e1-o1', originalId: 'e1-o1', uid: 'series-1', localAccountId: 'login-a', accountId: 'jmap-a', title: 'Weekly sync', start: '2026-03-01T10:00:00', calendarIds: {}, recurrenceRules: null, recurrenceId: '2026-03-01T10:00:00' },
      { id: 'e1-o2', originalId: 'e1-o2', uid: 'series-1', localAccountId: 'login-a', accountId: 'jmap-a', title: 'Weekly sync', start: '2026-03-08T10:00:00', calendarIds: {}, recurrenceRules: null, recurrenceId: '2026-03-08T10:00:00' },
    ];
    const hits = calendarProvider.local(parseSearchQuery('sync'), [account('login-a')], 10);
    expect(hits).toHaveLength(1);
  });

  it('searches more than a year between after: and before: in chunks on Stalwart 1.0', async () => {
    // Stalwart 1.0 refuses an expanded query over more than
    // maxExpandedQueryDuration (365 days); the client splits the range.
    const occurrences = [
      { id: 'o-2024', start: '2024-03-05T09:00:00', seconds: 3600 },
      { id: 'o-2025', start: '2025-06-10T09:00:00', seconds: 3600 },
      { id: 'o-2026', start: '2026-08-20T09:00:00', seconds: 3600 },
    ];
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const client = await connectCalendarClient(fetchSpy, stalwartCalendarSession('1.0'));
    const server = installStalwartCalendarMock(fetchSpy, {
      version: '1.0',
      objects: { series: { id: 'series', recurrenceRule: { frequency: 'yearly' }, showWithoutTime: false, duration: 'PT1H' } },
      occurrences: occurrenceObjects('series', occurrences),
      answer: expandingQueryAnswer('1.0', { seriesId: 'series', occurrences }),
    });
    try {
      const result = await calendarProvider.remote(
        parseSearchQuery('standup after:2024-01-01 before:2026-12-31'),
        { ...account('login-a'), client },
        { limit: 10, signal },
      );

      expect(result.hits.map((h) => h.id).sort()).toEqual(['o-2024', 'o-2025', 'o-2026']);
      // Three years in chunks of 364 days, the latest first, sent together,
      // each still filtered by the search text.
      const expanded = server.queries().filter((q) => q.args.expandRecurrences);
      expect(expanded).toHaveLength(4);
      expect(new Set(expanded.map((q) => q.request)).size).toBe(1);
      const bounds = expanded.map((q) => q.args.filter as { after: string; before: string; text: string });
      expect(bounds.every((filter) => filter.text === 'standup')).toBe(true);
      expect(bounds[0].before > bounds[1].before && bounds[1].before > bounds[2].before).toBe(true);
    } finally {
      client.disconnect();
      fetchSpy.mockRestore();
    }
  });

  it('searches several words over more than a year in chunks on Stalwart 1.0', async () => {
    // The words go out as an AND of one-key conditions with the bounds among
    // them. Each chunk keeps that one flat AND with its own bounds: 1.0
    // expands recurrences for a single AND of single conditions only.
    const occurrences = [
      { id: 'o-2024', start: '2024-03-05T09:00:00', seconds: 3600 },
      { id: 'o-2026', start: '2026-08-20T09:00:00', seconds: 3600 },
    ];
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const client = await connectCalendarClient(fetchSpy, stalwartCalendarSession('1.0'));
    const server = installStalwartCalendarMock(fetchSpy, {
      version: '1.0',
      objects: { series: { id: 'series', recurrenceRule: { frequency: 'yearly' }, showWithoutTime: false, duration: 'PT1H' } },
      occurrences: occurrenceObjects('series', occurrences),
      answer: expandingQueryAnswer('1.0', { seriesId: 'series', occurrences }),
    });
    try {
      const result = await calendarProvider.remote(
        parseSearchQuery('"team sync" budget after:2024-01-01 before:2026-12-31'),
        { ...account('login-a'), client },
        { limit: 10, signal },
      );

      expect(result.hits.map((h) => h.id).sort()).toEqual(['o-2024', 'o-2026']);
      const expanded = server.queries().filter((q) => q.args.expandRecurrences);
      expect(expanded).toHaveLength(4);
      for (const query of expanded) {
        const filter = query.args.filter as { operator: string; conditions: Array<Record<string, string>> };
        expect(filter.operator).toBe('AND');
        expect(filter.conditions.map((condition) => Object.keys(condition))).toEqual([['after'], ['before'], ['text'], ['text']]);
        expect(filter.conditions.slice(2)).toEqual([{ text: '"team sync"' }, { text: 'budget' }]);
        // Wall clock of the request's time zone, as for a filter of bounds.
        expect(filter.conditions[0].after.endsWith('Z')).toBe(false);
      }
      expect(server.queries().filter((q) => !q.args.expandRecurrences)).toHaveLength(0);
    } finally {
      client.disconnect();
      fetchSpy.mockRestore();
    }
  });

  it('stops a search the user replaced before its next request on Stalwart 1.0', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const client = await connectCalendarClient(fetchSpy, stalwartCalendarSession('1.0'));
    const occurrences = [{ id: 'o-2025', start: '2025-06-10T09:00:00', seconds: 3600 }];
    const server = installStalwartCalendarMock(fetchSpy, {
      version: '1.0',
      objects: { series: { id: 'series', recurrenceRule: { frequency: 'yearly' }, showWithoutTime: false, duration: 'PT1H' } },
      occurrences: occurrenceObjects('series', occurrences),
      answer: expandingQueryAnswer('1.0', { seriesId: 'series', occurrences }),
    });
    const controller = new AbortController();
    const answering = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
      const response = await answering(url, init);
      if (String(init?.body).includes('"expandRecurrences":true')) controller.abort();
      return response;
    });
    try {
      const error = await calendarProvider.remote(
        parseSearchQuery('standup after:2024-01-01 before:2026-12-31'),
        { ...account('login-a'), client },
        { limit: 10, signal: controller.signal },
      ).then(() => null, (e: unknown) => e);

      expect((error as Error).name).toBe('AbortError');
      // The chunk queries went out; the occurrences were not fetched.
      expect(server.gets().filter((g) => (g.args.ids as string[]).includes('o-2025'))).toHaveLength(0);
    } finally {
      client.disconnect();
      fetchSpy.mockRestore();
    }
  });

  it('remote queries every JMAP account of the login and flags recurring masters', async () => {
    const queryAllCalendarEvents = vi.fn(async () => [
      { id: 'e9', title: 'Weekly sync', start: '2026-04-01T09:00:00', calendarIds: {}, accountId: 'jmap-a', recurrenceRules: [{}], recurrenceId: null },
    ]);
    const result = await calendarProvider.remote(parseSearchQuery('sync'), account('login-a', { queryAllCalendarEvents }), { limit: 10, signal });
    expect(queryAllCalendarEvents).toHaveBeenCalledWith(wordStarts('sync', 'text'), [{ property: 'start', isAscending: false }], 10, { signal });
    expect(result.hits[0]).toMatchObject({ id: 'e9', isRecurring: true, localAccountId: 'login-a' });

    await calendarProvider.remote(parseSearchQuery('"weekly sync" plan*'), account('login-a', { queryAllCalendarEvents }), { limit: 10, signal });
    expect(queryAllCalendarEvents).toHaveBeenLastCalledWith(
      { operator: 'AND', conditions: [{ text: '"weekly sync"' }, { text: 'plan*' }] },
      [{ property: 'start', isAscending: false }],
      10,
      { signal },
    );
  });
});

describe('files provider', () => {
  const nodes = [
    { id: 'root1', parentId: null, name: 'Documents', type: 'd', blobId: null, size: 0, created: '', modified: '' },
    { id: 'f1', parentId: 'root1', name: 'zebra notes.txt', type: 'text/plain', blobId: 'b1', size: 3, created: '', modified: '2026-01-01T05:00:00Z' },
    { id: 'owner:s1', parentId: null, name: 'zebra shared.txt', type: 'text/plain', blobId: 'b2', size: 3, created: '', modified: '', accountId: 'owner', isShared: true },
  ];

  it('derives the folder path and the raw id', () => {
    expect(pathOfNode(nodesById(nodes as never), nodes[1] as never)).toBe('/Documents');
    expect(pathOfNode(nodesById(nodes as never), nodes[0] as never)).toBe('/');
    expect(rawFileNodeId(nodes[2] as never)).toBe('s1');
    expect(rawFileNodeId(nodes[1] as never)).toBe('f1');
  });

  it('filters the full listing by name substring and caches it per login', async () => {
    const listAllFileNodesAcrossAccounts = vi.fn(async () => nodes);
    const acc = account('login-a', { listAllFileNodesAcrossAccounts });
    const first = await filesProvider.remote(parseSearchQuery('zebra'), acc, { limit: 10, signal });
    expect(first.hits.map((h) => h.id)).toEqual(['f1', 's1']);
    expect(first.hits[0]).toMatchObject({ folderPath: '/Documents', isFolder: false, jmapAccountId: 'jmap-a' });
    expect(first.hits[1]).toMatchObject({ jmapAccountId: 'owner' });

    await filesProvider.remote(parseSearchQuery('zebra'), acc, { limit: 10, signal });
    expect(listAllFileNodesAcrossAccounts).toHaveBeenCalledTimes(1);

    // The synchronous pass serves the same listing without a round-trip.
    const local = filesProvider.local(parseSearchQuery('notes'), [acc], 10);
    expect(local.map((h) => h.id)).toEqual(['f1']);

    invalidateFileSearchCache('login-a');
    await filesProvider.remote(parseSearchQuery('zebra'), acc, { limit: 10, signal });
    expect(listAllFileNodesAcrossAccounts).toHaveBeenCalledTimes(2);
  });

  it('adds what is inside files, marked, and a file found by its name only once', async () => {
    const searchFileContents = vi.fn(async () => ({ ids: ['f1', 'owner:s1', 'owner:f1'], hasMore: false, supported: true, failed: false }));
    const listing = [...nodes, { ...nodes[1], id: 'owner:f1', name: 'other.txt', parentId: null, accountId: 'owner', isShared: true }];
    const acc = account('login-a', { listAllFileNodesAcrossAccounts: vi.fn(async () => listing), searchFileContents });
    const { hits, error } = await filesProvider.remote(parseSearchQuery('notes'), acc, { limit: 10, signal });
    expect(hits.map((h) => [h.jmapAccountId, h.id, 'foundInside' in h])).toEqual([['jmap-a', 'f1', false], ['owner', 'f1', true], ['owner', 's1', true]]);
    expect(error).toBeUndefined();
    expect(searchFileContents).toHaveBeenCalledWith('notes', expect.objectContaining({ limit: 10 }));
  });

  it('keeps the names when the search inside files breaks off, and says so', async () => {
    const acc = account('login-a', {
      listAllFileNodesAcrossAccounts: vi.fn(async () => nodes),
      searchFileContents: vi.fn(async () => { throw new Error('boom'); }),
    });
    const result = await filesProvider.remote(parseSearchQuery('notes'), acc, { limit: 10, signal });
    expect(result.hits.map((h) => h.id)).toEqual(['f1']);
    expect(result.error).toBeInstanceOf(Error);
  });

  it('lists again for a file the server found that the listing does not have yet', async () => {
    const added = { ...nodes[1], id: 'f2', name: 'new.txt' };
    const listAllFileNodesAcrossAccounts = vi.fn().mockResolvedValueOnce(nodes).mockResolvedValue([...nodes, added]);
    const acc = account('login-a', { listAllFileNodesAcrossAccounts, searchFileContents: vi.fn(async () => ({ ids: ['f2'], hasMore: false, supported: true, failed: false })) });
    const { hits } = await filesProvider.remote(parseSearchQuery('harbour'), acc, { limit: 10, signal });
    expect(hits.map((h) => h.id)).toEqual(['f2']);
  });

  it('does not cache a failed listing', async () => {
    const listAllFileNodesAcrossAccounts = vi.fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(nodes);
    const acc = account('login-a', { listAllFileNodesAcrossAccounts });
    await expect(filesProvider.remote(parseSearchQuery('zebra'), acc, { limit: 10, signal })).rejects.toThrow('boom');
    const retry = await filesProvider.remote(parseSearchQuery('zebra'), acc, { limit: 10, signal });
    expect(retry.hits).toHaveLength(2);
  });

  it('leaves the owner\'s folders above a shared node out of the hits but not out of its path on Stalwart 1.0', async () => {
    const shared = [
      // An ancestor listed only as the way down (no dates, no rights).
      { id: 'owner:a', parentId: null, name: 'zebra archive', type: null, blobId: null, size: null, created: null, modified: null, accountId: 'owner', isShared: true, discoverableOnly: true },
      { id: 'owner:x', parentId: 'owner:a', name: 'zebra project', type: null, blobId: null, size: null, created: '2026-01-01T05:00:00Z', modified: '2026-01-01T05:00:00Z', accountId: 'owner', isShared: true },
    ];
    invalidateFileSearchCache();
    const acc = account('login-s', { listAllFileNodesAcrossAccounts: vi.fn(async () => shared) });
    const { hits } = await filesProvider.remote(parseSearchQuery('zebra'), acc, { limit: 10, signal });
    expect(hits.map((h) => h.id)).toEqual(['x']);
    expect(hits[0]).toMatchObject({ folderPath: '/zebra archive', isFolder: true, jmapAccountId: 'owner' });
  });

  it('tells folders by nodeType and leaves Stalwart 1.0 symlinks out of the hits', async () => {
    const listing = [
      { id: 'd', parentId: null, name: 'zebra folder', nodeType: 'directory', type: null, blobId: null, size: null, created: '', modified: '' },
      { id: 'l', parentId: null, name: 'zebra link', nodeType: 'symlink', type: null, blobId: null, size: null, created: '', modified: '' },
    ];
    invalidateFileSearchCache();
    const acc = account('login-l', { listAllFileNodesAcrossAccounts: vi.fn(async () => listing) });
    const { hits } = await filesProvider.remote(parseSearchQuery('zebra'), acc, { limit: 10, signal });
    expect(hits.map((h) => h.id)).toEqual(['d']);
    expect(hits[0]).toMatchObject({ isFolder: true });
  });

  // The Files trash is a folder the app keeps (.Trash, one folder per
  // delete): neither it nor what was deleted is a hit.
  it('leaves the Files trash and everything in it out of the hits', async () => {
    const listing = [
      { id: 'zebra-live', parentId: null, name: 'zebra.txt', type: 'text/plain', blobId: 'b1', size: 1, created: '', modified: '' },
      { id: 'trash', parentId: null, name: '.Trash', type: 'd', blobId: null, size: 0, created: '', modified: '' },
      { id: 'batch', parentId: 'trash', name: '1730112000000~zebra', type: 'd', blobId: null, size: 0, created: '', modified: '' },
      { id: 'zebra-gone', parentId: 'batch', name: 'zebra old.txt', type: 'text/plain', blobId: 'b2', size: 1, created: '', modified: '' },
    ];
    invalidateFileSearchCache();
    const acc = account('login-t', { listAllFileNodesAcrossAccounts: vi.fn(async () => listing) });
    const { hits } = await filesProvider.remote(parseSearchQuery('zebra'), acc, { limit: 10, signal });
    expect(hits.map((h) => h.id)).toEqual(['zebra-live']);
    const trash = await filesProvider.remote(parseSearchQuery('trash'), acc, { limit: 10, signal });
    expect(trash.hits).toEqual([]);
  });
});
