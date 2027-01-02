import { describe, expect, it, vi } from 'vitest';
import { customViewId } from '@/lib/jmap/types';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { wordStarts } from '@/lib/jmap/word-starts';
import {
  advancedSearchAcrossAccounts,
  advancedSearchCrossViewEmails,
  advancedSearchUnifiedEmails,
  buildCrossFilter,
  connectedAccountsGrew,
  dedupeUnifiedAccounts,
  fetchCrossViewEmails,
  fetchTagEmails,
  fetchUnifiedEmails,
  fetchUnifiedMailboxCounts,
  getCrossIncludedMailboxes,
  getCrossUnreadTotal,
  positionsByAccount,
  resolveSourceFolderName,
  searchAcrossAccounts,
  searchCrossViewEmails,
  searchUnifiedEmails,
  trashAndJunkIds,
  unifiedEmptySummary,
  unifiedLoadProgress,
  type UnifiedAccountClient,
} from '@/lib/unified-mailbox';
import { makeClientDouble, type ClientOverrides } from '@/lib/__tests__/helpers/client-double';

const mb = (id: string, role: string | undefined, unread = 0, originalId?: string): Mailbox =>
  ({ id, name: id, role, unreadEmails: unread, totalEmails: 0, originalId } as unknown as Mailbox);

const makeAccount = (
  over: Partial<UnifiedAccountClient> & { accountId: string },
  clientImpl: Partial<IJMAPClient> = {},
): UnifiedAccountClient => ({
  accountLabel: over.accountId,
  mailboxes: [],
  client: makeClientDouble(clientImpl as ClientOverrides),
  clientAccountId: over.accountId,
  jmapAccountId: over.accountId,
  ...over,
});

describe('one folder role across accounts', () => {
  // ── factories ────────────────────────────────────────────────────────────────
  const makeEmail = (id: string, receivedAt: string): Email =>
    ({ id, receivedAt } as unknown as Email);

  const makeMailbox = (over: Partial<Mailbox> & { role: string }): Mailbox =>
    ({ id: `mb-${over.role}`, unreadEmails: 0, totalEmails: 0, ...over } as unknown as Mailbox);

  type FetchResult = { emails: Email[]; total: number; hasMore: boolean };

  function makeAccount(
    over: Partial<UnifiedAccountClient> & { accountId: string },
    clientImpl: Partial<IJMAPClient> = {},
  ): UnifiedAccountClient {
    return {
      accountLabel: over.accountId,
      mailboxes: [],
      client: clientImpl as unknown as IJMAPClient,
      clientAccountId: over.accountId,
      jmapAccountId: over.accountId,
      ...over,
    };
  }

  describe('fetchUnifiedEmails', () => {
    it('merges across accounts and sorts by receivedAt descending, decorating each email', async () => {
      const acc1 = makeAccount(
        { accountId: 'A', accountLabel: 'Account A', mailboxes: [makeMailbox({ role: 'inbox', id: 'a-in' })] },
        { getEmails: vi.fn(async (): Promise<FetchResult> => ({
          emails: [makeEmail('a1', '2026-01-01T10:00:00Z'), makeEmail('a2', '2026-01-03T10:00:00Z')],
          total: 5, hasMore: false,
        })) },
      );
      const acc2 = makeAccount(
        { accountId: 'B', accountLabel: 'Account B', mailboxes: [makeMailbox({ role: 'inbox', id: 'b-in' })] },
        { getEmails: vi.fn(async (): Promise<FetchResult> => ({
          emails: [makeEmail('b1', '2026-01-02T10:00:00Z')],
          total: 3, hasMore: true,
        })) },
      );

      const result = await fetchUnifiedEmails([acc1, acc2], 'inbox', 20, 0);

      expect(result.emails.map((e) => e.id)).toEqual(['a2', 'b1', 'a1']); // newest first
      expect(result.total).toBe(8); // sum of per-account totals, not merged length
      expect(result.hasMore).toBe(true); // OR across accounts
      expect(result.errors.size).toBe(0);
      // decoration
      const a2 = result.emails.find((e) => e.id === 'a2')!;
      expect(a2.accountId).toBe('A');
      expect(a2.accountLabel).toBe('Account A');
      expect(a2.sourceClientAccountId).toBe('A');
      expect(a2.sourceAccountId).toBe('A');
      // getEmails called with (mailboxId, accountId=undefined for personal, limit, position)
      expect(acc1.client.getEmails).toHaveBeenCalledWith('a-in', undefined, 20, 0);
    });

    it('isolates per-account errors and still returns the rest', async () => {
      const ok = makeAccount(
        { accountId: 'OK', mailboxes: [makeMailbox({ role: 'inbox', id: 'ok-in' })] },
        { getEmails: vi.fn(async (): Promise<FetchResult> => ({ emails: [makeEmail('x', '2026-01-01T00:00:00Z')], total: 1, hasMore: false })) },
      );
      const boom = makeAccount(
        { accountId: 'BOOM', mailboxes: [makeMailbox({ role: 'inbox', id: 'boom-in' })] },
        { getEmails: vi.fn(async (): Promise<FetchResult> => { throw new Error('network down'); }) },
      );

      const result = await fetchUnifiedEmails([ok, boom], 'inbox', 20, 0);
      expect(result.emails.map((e) => e.id)).toEqual(['x']);
      expect(result.total).toBe(1);
      expect(result.errors.get('BOOM')).toBe('network down');
    });

    it('stringifies a non-Error rejection', async () => {
      const acc = makeAccount(
        { accountId: 'S', mailboxes: [makeMailbox({ role: 'inbox' })] },
        { getEmails: vi.fn(async (): Promise<FetchResult> => { throw 'boom-string'; }) },
      );
      const result = await fetchUnifiedEmails([acc], 'inbox', 20, 0);
      expect(result.errors.get('S')).toBe('boom-string');
    });

    it('skips accounts that have no mailbox for the role (no error recorded)', async () => {
      const getEmails = vi.fn(async (): Promise<FetchResult> => ({ emails: [], total: 0, hasMore: false }));
      const acc = makeAccount(
        { accountId: 'NOROLE', mailboxes: [makeMailbox({ role: 'sent' })] },
        { getEmails },
      );
      const result = await fetchUnifiedEmails([acc], 'inbox', 20, 0);
      expect(result).toEqual({ emails: [], total: 0, hasMore: false, errors: new Map() });
      expect(getEmails).not.toHaveBeenCalled();
    });

    it('does NOT mutate the source email objects (decorates copies)', async () => {
      const original = makeEmail('m1', '2026-01-01T00:00:00Z');
      const acc = makeAccount(
        { accountId: 'A', accountLabel: 'Label A', mailboxes: [makeMailbox({ role: 'inbox' })] },
        { getEmails: vi.fn(async (): Promise<FetchResult> => ({ emails: [original], total: 1, hasMore: false })) },
      );
      const res = await fetchUnifiedEmails([acc], 'inbox', 20, 0);
      // The returned email carries the account info, but the client's object is untouched.
      expect(res.emails[0]).toMatchObject({ id: 'm1', accountId: 'A', accountLabel: 'Label A' });
      expect('accountId' in original).toBe(false);
      expect('accountLabel' in original).toBe(false);
    });
  });

  describe('resolveJmapTarget (via searchUnifiedEmails / advancedSearchUnifiedEmails)', () => {
    const empty = async (): Promise<FetchResult> => ({ emails: [], total: 0, hasMore: false });

    it('personal account: uses mailbox.id and undefined accountId', async () => {
      const searchEmails = vi.fn(empty);
      const acc = makeAccount(
        { accountId: 'A', mailboxes: [makeMailbox({ role: 'inbox', id: 'real-id' })] },
        { searchEmails },
      );
      await searchUnifiedEmails([acc], 'inbox', 'hello', 10, 0);
      expect(searchEmails).toHaveBeenCalledWith('hello', 'real-id', undefined, 10, 0);
    });

    it('shared account: uses mailbox.originalId and the owner accountId', async () => {
      const searchEmails = vi.fn(empty);
      const acc = makeAccount(
        { accountId: 'OWNER', isShared: true, mailboxes: [makeMailbox({ role: 'inbox', id: 'OWNER:orig', originalId: 'orig' })] },
        { searchEmails },
      );
      await searchUnifiedEmails([acc], 'inbox', 'q', 10, 5);
      expect(searchEmails).toHaveBeenCalledWith('q', 'orig', 'OWNER', 10, 5);
    });

    it('shared account without originalId: falls back to mailbox.id', async () => {
      const searchEmails = vi.fn(empty);
      const acc = makeAccount(
        { accountId: 'OWNER', isShared: true, mailboxes: [makeMailbox({ role: 'inbox', id: 'just-id' })] },
        { searchEmails },
      );
      await searchUnifiedEmails([acc], 'inbox', 'q', 10, 0);
      expect(searchEmails).toHaveBeenCalledWith('q', 'just-id', 'OWNER', 10, 0);
    });

    it('advancedSearch: builds the filter from the resolved mailbox id and forwards accountId', async () => {
      const advancedSearchEmails = vi.fn(empty);
      const acc = makeAccount(
        { accountId: 'A', mailboxes: [makeMailbox({ role: 'inbox', id: 'mbx' })] },
        { advancedSearchEmails },
      );
      const filterFor = vi.fn((mailboxId: string) => ({ inMailbox: mailboxId, from: 'x' }));
      await advancedSearchUnifiedEmails([acc], 'inbox', filterFor, 10, 0);
      expect(filterFor).toHaveBeenCalledWith('mbx', acc);
      expect(advancedSearchEmails).toHaveBeenCalledWith({ inMailbox: 'mbx', from: 'x' }, undefined, 10, 0);
    });
  });

  describe('fetchUnifiedMailboxCounts', () => {
    it('aggregates counts per role across accounts, in ALL_UNIFIED_ROLES order, omitting absent roles', () => {
      const acc1 = makeAccount({ accountId: 'A', mailboxes: [
        makeMailbox({ role: 'inbox', unreadEmails: 2, totalEmails: 10 }),
        makeMailbox({ role: 'sent', unreadEmails: 0, totalEmails: 4 }),
      ] });
      const acc2 = makeAccount({ accountId: 'B', mailboxes: [
        makeMailbox({ role: 'inbox', unreadEmails: 3, totalEmails: 7 }),
      ] });

      expect(fetchUnifiedMailboxCounts([acc1, acc2])).toEqual([
        { role: 'inbox', unreadEmails: 5, totalEmails: 17 },
        { role: 'sent', unreadEmails: 0, totalEmails: 4 },
      ]);
    });

  });
});

describe('the cross-account views', () => {
  describe('getCrossIncludedMailboxes', () => {
    it('excludes junk/sent/archive/trash/drafts, keeps inbox + custom folders', () => {
      const account = makeAccount({
        accountId: 'a',
        mailboxes: [
          mb('inbox', 'inbox'),
          mb('projects', undefined),
          mb('junk', 'junk'),
          mb('sent', 'sent'),
          mb('archive', 'archive'),
          mb('trash', 'trash'),
          mb('drafts', 'drafts'),
        ],
      });
      const ids = getCrossIncludedMailboxes(account).map((m) => m.id);
      expect(ids).toEqual(['inbox', 'projects']);
    });

    it('excludes an RFC 6154 All mailbox, which would pull in sent/archive mail (#1241)', () => {
      const account = makeAccount({
        accountId: 'a',
        mailboxes: [mb('inbox', 'inbox'), mb('all', 'all'), mb('sent', 'sent')],
      });
      expect(getCrossIncludedMailboxes(account).map((m) => m.id)).toEqual(['inbox']);
    });

    it('honors an explicit crossIncludedMailboxIds selection (folder picker)', () => {
      const account = makeAccount({
        accountId: 'a',
        mailboxes: [mb('inbox', 'inbox'), mb('projects', undefined), mb('archive', 'archive')],
        // user picked inbox + archive, excluded projects - overrides role exclusion
        crossIncludedMailboxIds: ['inbox', 'archive'],
      });
      const ids = getCrossIncludedMailboxes(account).map((m) => m.id);
      expect(ids).toEqual(['inbox', 'archive']);
    });

    it('an empty selection yields no folders', () => {
      const account = makeAccount({
        accountId: 'a',
        mailboxes: [mb('inbox', 'inbox'), mb('projects', undefined)],
        crossIncludedMailboxIds: [],
      });
      expect(getCrossIncludedMailboxes(account)).toEqual([]);
    });
  });

  describe('buildCrossFilter', () => {
    it('all → single inMailbox for one folder', () => {
      expect(buildCrossFilter('all', ['m1'])).toEqual({ inMailbox: 'm1' });
    });

    it('all → OR of inMailbox for multiple folders', () => {
      expect(buildCrossFilter('all', ['m1', 'm2'])).toEqual({
        operator: 'OR',
        conditions: [{ inMailbox: 'm1' }, { inMailbox: 'm2' }],
      });
    });

    it('unread → AND(membership, notKeyword $seen)', () => {
      expect(buildCrossFilter('unread', ['m1', 'm2'])).toEqual({
        operator: 'AND',
        conditions: [
          { operator: 'OR', conditions: [{ inMailbox: 'm1' }, { inMailbox: 'm2' }] },
          { notKeyword: '$seen' },
        ],
      });
    });

    it('starred → AND(membership, hasKeyword $flagged)', () => {
      expect(buildCrossFilter('starred', ['m1'])).toEqual({
        operator: 'AND',
        conditions: [{ inMailbox: 'm1' }, { hasKeyword: '$flagged' }],
      });
    });
  });

  describe('getCrossUnreadTotal', () => {
    it('sums unread across included folders of every account, ignoring excluded roles', () => {
      const a = makeAccount({
        accountId: 'a',
        mailboxes: [mb('inbox', 'inbox', 3), mb('proj', undefined, 2), mb('junk', 'junk', 50)],
      });
      const b = makeAccount({
        accountId: 'b',
        mailboxes: [mb('inbox', 'inbox', 5), mb('sent', 'sent', 99)],
      });
      expect(getCrossUnreadTotal([a, b])).toBe(10);
    });

    it('does not count inbox unread twice through an all mailbox (#1241)', () => {
      const a = makeAccount({
        accountId: 'a',
        mailboxes: [mb('inbox', 'inbox', 1), mb('all', 'all', 1), mb('sent', 'sent', 0)],
      });
      expect(getCrossUnreadTotal([a])).toBe(1);
    });

    it('counts only the selected folders when crossIncludedMailboxIds is set; shared accounts stay unrestricted', () => {
      // personal account narrowed to inbox only (projects excluded by the picker)
      const personal = makeAccount({
        accountId: 'a',
        mailboxes: [mb('inbox', 'inbox', 3), mb('projects', undefined, 4)],
        crossIncludedMailboxIds: ['inbox'],
      });
      // shared account unrestricted -> role-exclusion default (inbox + custom)
      const shared = makeAccount({
        accountId: 'owner',
        isShared: true,
        mailboxes: [mb('ns:inbox', 'inbox', 5, 'orig-inbox'), mb('ns:team', undefined, 2, 'orig-team'), mb('ns:junk', 'junk', 9, 'orig-junk')],
      });
      expect(getCrossUnreadTotal([personal, shared])).toBe(3 + 5 + 2);
    });
  });

  describe('resolveSourceFolderName', () => {
    const emailIn = (ids: string[]): Email =>
      ({ mailboxIds: Object.fromEntries(ids.map((id) => [id, true])) } as unknown as Email);

    it('returns the name of the folder the email is in (personal account)', () => {
      const boxes = [mb('inbox', 'inbox'), mb('proj', undefined)];
      expect(resolveSourceFolderName(emailIn(['proj']), boxes)).toBe('proj');
    });

    it('matches shared mailboxes by originalId (email keyed by owner-side id)', () => {
      // shared mailbox: namespaced store id, but email.mailboxIds uses originalId
      const shared = { id: 'owner:inbox', role: 'inbox', unreadEmails: 0, totalEmails: 0, originalId: 'orig-inbox', name: 'Team Inbox' } as unknown as Mailbox;
      expect(resolveSourceFolderName(emailIn(['orig-inbox']), [shared])).toBe('Team Inbox');
    });

    it('returns undefined when no known folder contains the email', () => {
      expect(resolveSourceFolderName(emailIn(['unknown']), [mb('inbox', 'inbox')])).toBeUndefined();
    });
  });

  describe('fetchCrossViewEmails', () => {
    it('suspends a custom folder membership only while its parent is in Trash', async () => {
      const advancedSearchEmails = vi.fn().mockResolvedValue({ emails: [], total: 0, hasMore: false });
      const parent = { ...mb('work', undefined), parentId: 'bin' };
      const account = makeAccount({
        accountId: 'a', accountLabel: 'A', customFolders: [{ name: 'Trips', mailboxIds: ['travel'] }],
        mailboxes: [mb('bin', 'trash'), parent, { ...mb('travel', undefined), parentId: 'work' }],
      }, { advancedSearchEmails });
      await fetchCrossViewEmails([account], customViewId('Trips'), 50, 0);
      expect(advancedSearchEmails).not.toHaveBeenCalled();
      parent.parentId = 'inbox';
      await fetchCrossViewEmails([account], customViewId('Trips'), 50, 0);
      expect(advancedSearchEmails).toHaveBeenCalledOnce();
    });


    it('merges + date-sorts across accounts and stamps account info', async () => {
      const clientA = {
        advancedSearchEmails: vi.fn().mockResolvedValue({
          emails: [{ id: 'a1', receivedAt: '2026-01-01T10:00:00Z' } as Email],
          total: 1,
          hasMore: false,
        }),
      };
      const clientB = {
        advancedSearchEmails: vi.fn().mockResolvedValue({
          emails: [{ id: 'b1', receivedAt: '2026-01-02T10:00:00Z' } as Email],
          total: 1,
          hasMore: true,
        }),
      };
      const a = makeAccount({ accountId: 'a', accountLabel: 'A', mailboxes: [mb('inbox', 'inbox')] }, clientA);
      const b = makeAccount({ accountId: 'b', accountLabel: 'B', mailboxes: [mb('inbox', 'inbox')] }, clientB);

      const result = await fetchCrossViewEmails([a, b], 'all', 50, 0);

      expect(result.emails.map((e) => e.id)).toEqual(['b1', 'a1']); // newest first
      expect(result.emails[0].accountId).toBe('b');
      expect(result.emails[1].accountLabel).toBe('A');
      expect(result.total).toBe(2);
      expect(result.hasMore).toBe(true);
    });

    it('resolves shared folders via originalId + owner accountId', async () => {
      const advancedSearchEmails = vi.fn().mockResolvedValue({ emails: [], total: 0, hasMore: false });
      const shared = makeAccount(
        { accountId: 'owner-1', accountLabel: 'Shared', isShared: true, mailboxes: [mb('ns:inbox', 'inbox', 0, 'orig-inbox')] },
        { advancedSearchEmails },
      );

      await fetchCrossViewEmails([shared], 'unread', 50, 0);

      const [filter, accountId] = advancedSearchEmails.mock.calls[0];
      expect(accountId).toBe('owner-1');
      // filter membership uses the originalId, not the namespaced id
      expect(JSON.stringify(filter)).toContain('orig-inbox');
      expect(JSON.stringify(filter)).not.toContain('ns:inbox');
    });

    it('collects per-account errors without failing the whole fan-out', async () => {
      const ok = makeAccount(
        { accountId: 'ok', mailboxes: [mb('inbox', 'inbox')] },
        { advancedSearchEmails: vi.fn().mockResolvedValue({ emails: [{ id: 'x', receivedAt: '2026-01-01T00:00:00Z' } as Email], total: 1, hasMore: false }) },
      );
      const bad = makeAccount(
        { accountId: 'bad', mailboxes: [mb('inbox', 'inbox')] },
        { advancedSearchEmails: vi.fn().mockRejectedValue(new Error('boom')) },
      );

      const result = await fetchCrossViewEmails([ok, bad], 'all', 50, 0);
      expect(result.emails.map((e) => e.id)).toEqual(['x']);
      expect(result.errors.get('bad')).toBe('boom');
    });

    it('applies per-account extra filters and skips excluded accounts', async () => {
      const personalSearch = vi.fn().mockResolvedValue({ emails: [], total: 0, hasMore: false });
      const teamSearch = vi.fn().mockResolvedValue({
        emails: [{ id: 't1', receivedAt: '2026-01-02T00:00:00Z' } as Email],
        total: 1,
        hasMore: false,
      });
      const personal = makeAccount({ accountId: 'p', isShared: false, mailboxes: [mb('inbox', 'inbox')] }, { advancedSearchEmails: personalSearch });
      const team = makeAccount({ accountId: 'g', isShared: true, mailboxes: [mb('g:inbox', 'inbox', 0, 'inbox')] }, { advancedSearchEmails: teamSearch });

      const result = await fetchCrossViewEmails(
        [personal, team],
        'all',
        50,
        0,
        (acc) => (acc.isShared ? { hasKeyword: '$assigned:me' } : false),
      );

      expect(personalSearch).not.toHaveBeenCalled();
      expect(teamSearch).toHaveBeenCalledTimes(1);
      expect(teamSearch.mock.calls[0][0]).toEqual({
        operator: 'AND',
        conditions: [{ inMailbox: 'inbox' }, { hasKeyword: '$assigned:me' }],
      });
      expect(result.emails.map((e) => e.id)).toEqual(['t1']);
    });
  });

  describe('fetchUnifiedEmails extraFilterFor', () => {
    it('passes the extra filter to matching accounts and skips accounts returning false', async () => {
      const personalGet = vi.fn().mockResolvedValue({ emails: [], total: 0, hasMore: false });
      const teamGet = vi.fn().mockResolvedValue({
        emails: [{ id: 't2', receivedAt: '2026-01-03T00:00:00Z' } as Email],
        total: 1,
        hasMore: false,
      });
      const personal = makeAccount({ accountId: 'p', isShared: false, mailboxes: [mb('inbox', 'inbox')] }, { getEmails: personalGet });
      const team = makeAccount({ accountId: 'g', isShared: true, mailboxes: [mb('g:inbox', 'inbox', 0, 'orig-inbox')] }, { getEmails: teamGet });

      const result = await fetchUnifiedEmails(
        [personal, team],
        'inbox',
        50,
        0,
        [],
        (acc) => (acc.isShared ? { notKeyword: '$done' } : false),
      );

      expect(personalGet).not.toHaveBeenCalled();
      expect(teamGet).toHaveBeenCalledWith('orig-inbox', 'g', 50, 0, undefined, true, { notKeyword: '$done' }, []);
      expect(result.emails.map((e) => e.id)).toEqual(['t2']);
    });
  });

  describe('searchCrossViewEmails', () => {
    const folders = [mb('inbox', 'inbox'), mb('sent', 'sent'), mb('archive', 'archive'), mb('trash', 'trash'), mb('junk', 'junk')];

    it('searches every folder but Trash and Junk from All mail, Sent included', async () => {
      const advancedSearchEmails = vi.fn().mockResolvedValue({
        emails: [{ id: 's1', receivedAt: '2026-01-01T10:00:00Z', mailboxIds: { sent: true } } as unknown as Email],
        total: 1,
        hasMore: false,
      });
      const a = makeAccount({ accountId: 'a', mailboxes: folders }, { advancedSearchEmails });

      const result = await searchCrossViewEmails([a], 'all', 'invoice', 50, 0);

      const [filter] = advancedSearchEmails.mock.calls[0];
      expect(filter).toEqual({
        operator: 'AND',
        conditions: [wordStarts('invoice', 'text'), { notKeyword: '$bulwark-note' }, { inMailboxOtherThan: ['trash', 'junk'] }],
      });
      expect(result.emails.map((e) => e.sourceFolder)).toEqual(['sent']);
    });

    it('still narrows Starred to its own list', async () => {
      const advancedSearchEmails = vi.fn().mockResolvedValue({ emails: [], total: 0, hasMore: false });
      const a = makeAccount({ accountId: 'a', mailboxes: folders }, { advancedSearchEmails });

      await searchCrossViewEmails([a], 'starred', 'invoice', 50, 0);

      const [filter] = advancedSearchEmails.mock.calls[0];
      expect(filter).toEqual({
        operator: 'AND',
        conditions: [
          { operator: 'AND', conditions: [{ inMailbox: 'inbox' }, { hasKeyword: '$flagged' }] },
          wordStarts('invoice', 'text'),
        ],
      });
    });
  });

  describe('advancedSearchCrossViewEmails', () => {
    it('ANDs the advanced filter onto the Unread membership', async () => {
      const advancedSearchEmails = vi.fn().mockResolvedValue({ emails: [], total: 0, hasMore: false });
      const a = makeAccount({ accountId: 'a', mailboxes: [mb('inbox', 'inbox')] }, { advancedSearchEmails });

      await advancedSearchCrossViewEmails([a], 'unread', { from: 'bob' }, 50, 0);

      const [filter] = advancedSearchEmails.mock.calls[0];
      expect(filter).toEqual({
        operator: 'AND',
        conditions: [
          { operator: 'AND', conditions: [{ inMailbox: 'inbox' }, { notKeyword: '$seen' }] },
          { from: 'bob' },
        ],
      });
    });

    it('searches every folder but Trash and Junk from All mail', async () => {
      const advancedSearchEmails = vi.fn().mockResolvedValue({ emails: [], total: 0, hasMore: false });
      const shared = makeAccount(
        {
          accountId: 'owner-1',
          isShared: true,
          mailboxes: [mb('ns:inbox', 'inbox', 0, 'orig-inbox'), mb('ns:sent', 'sent', 0, 'orig-sent'), mb('ns:trash', 'trash', 0, 'orig-trash')],
        },
        { advancedSearchEmails },
      );

      await advancedSearchCrossViewEmails([shared], 'all', { from: 'bob' }, 50, 0);

      const [filter, accountId] = advancedSearchEmails.mock.calls[0];
      expect(accountId).toBe('owner-1');
      expect(filter).toEqual({
        operator: 'AND',
        conditions: [{ from: 'bob' }, { notKeyword: '$bulwark-note' }, { inMailboxOtherThan: ['orig-trash'] }],
      });
    });

    it('uses only the membership filter when the extra filter is empty', async () => {
      const advancedSearchEmails = vi.fn().mockResolvedValue({ emails: [], total: 0, hasMore: false });
      const a = makeAccount({ accountId: 'a', mailboxes: [mb('inbox', 'inbox')] }, { advancedSearchEmails });

      await advancedSearchCrossViewEmails([a], 'all', {}, 50, 0);

      const [filter] = advancedSearchEmails.mock.calls[0];
      expect(filter).toEqual({ inMailbox: 'inbox' });
    });
  });

  describe('searchCrossViewEmails', () => {
    it('gives every quoted phrase and prefix a condition of its own', async () => {
      const advancedSearchEmails = vi.fn().mockResolvedValue({ emails: [], total: 0, hasMore: false });
      const a = makeAccount({ accountId: 'a', mailboxes: [mb('inbox', 'inbox'), mb('projects', undefined)] }, { advancedSearchEmails });

      await searchCrossViewEmails([a], 'unread', '"annual report" budg*', 50, 0);

      const [filter] = advancedSearchEmails.mock.calls[0];
      expect(filter).toEqual({
        operator: 'AND',
        conditions: [buildCrossFilter('unread', ['inbox', 'projects']), { text: '"annual report"' }, { text: 'budg*' }],
      });
    });
  });
});

describe('searching across accounts', () => {
  // The "All folders" search scope spans the login's own account and every
  // group/shared account it reaches: one folder-less query per account, the
  // pages merged newest first and every hit stamped with its source (#1082).
  // Every scope leaves the team notes out (lib/team-mailboxes/hidden-folders.ts).

  const mb = (id: string, name: string, originalId?: string): Mailbox =>
    ({ id, name, role: 'inbox', unreadEmails: 0, totalEmails: 0, originalId } as unknown as Mailbox);
  const roleMb = (id: string, role: string, originalId?: string): Mailbox =>
    ({ id, name: role, role, unreadEmails: 0, totalEmails: 0, originalId } as unknown as Mailbox);

  function email(id: string, receivedAt: string, mailbox: string): Email {
    return {
      id, threadId: `t-${id}`, mailboxIds: { [mailbox]: true }, keywords: {},
      subject: id, receivedAt, from: [], to: [], preview: '', size: 1, hasAttachment: false,
    } as Email;
  }

  type Page = { emails: Email[]; total: number; hasMore: boolean };
  const page = (emails: Email[], total = emails.length, hasMore = false): Page => ({ emails, total, hasMore });

  const makeAccount = (
    over: Partial<UnifiedAccountClient> & { accountId: string },
    client: Partial<IJMAPClient>,
  ): UnifiedAccountClient => ({
    accountLabel: over.accountId,
    mailboxes: [],
    client: makeClientDouble(client as ClientOverrides),
    clientAccountId: 'login',
    jmapAccountId: over.accountId,
    ...over,
  });

  const NOT_A_NOTE = { notKeyword: '$bulwark-note' };
  const ownMailboxes = [mb('inbox', 'Inbox')];
  const groupMailboxes = [mb('group:g-inbox', 'Abrir Chamados', 'g-inbox')];

  describe('searchAcrossAccounts', () => {
    it('asks every account without a folder constraint and merges newest first', async () => {
      const ownSearch = vi.fn(async () => page([email('own-1', '2026-09-10T00:00:00Z', 'inbox')]));
      const groupSearch = vi.fn(async () => page([email('grp-1', '2026-09-12T00:00:00Z', 'group:g-inbox')], 7, true));
      const own = makeAccount({ accountId: 'login', jmapAccountId: 'me', mailboxes: ownMailboxes }, { advancedSearchEmails: ownSearch });
      const group = makeAccount(
        { accountId: 'group', isShared: true, accountLabel: 'Team', mailboxes: groupMailboxes },
        { advancedSearchEmails: groupSearch },
      );

      const result = await searchAcrossAccounts([own, group], 'acesso', 50, 0);

      // Team notes are never searched, not even in "All folders".
      expect(ownSearch).toHaveBeenCalledWith({ operator: 'AND', conditions: [wordStarts('acesso', 'text'), NOT_A_NOTE] }, undefined, 50, 0);
      expect(groupSearch).toHaveBeenCalledWith({ operator: 'AND', conditions: [wordStarts('acesso', 'text'), NOT_A_NOTE] }, 'group', 50, 0);
      expect(result.emails.map((e) => e.id)).toEqual(['grp-1', 'own-1']);
      expect(result.total).toBe(8);
      expect(result.hasMore).toBe(true);
      expect(result.errors.size).toBe(0);
    });

    it('stamps each hit with its source account and folder so opening it routes to the owner', async () => {
      const own = makeAccount({ accountId: 'login', jmapAccountId: 'me', mailboxes: ownMailboxes },
        { advancedSearchEmails: vi.fn(async () => page([email('own-1', '2026-09-10T00:00:00Z', 'inbox')])) });
      const group = makeAccount(
        { accountId: 'group', isShared: true, accountLabel: 'Team', mailboxes: groupMailboxes },
        { advancedSearchEmails: vi.fn(async () => page([email('grp-1', '2026-09-12T00:00:00Z', 'group:g-inbox')])) },
      );

      const { emails } = await searchAcrossAccounts([own, group], 'x', 50, 0);
      const byId = Object.fromEntries(emails.map((e) => [e.id, e]));

      expect(byId['own-1']).toMatchObject({
        accountId: 'login', sourceClientAccountId: 'login', sourceAccountId: 'me', sourceFolder: 'Inbox',
        // The role lets the chip say the sidebar's name (usability test 2026-11-04, mail-14).
        sourceFolderRole: 'inbox',
      });
      expect(byId['grp-1']).toMatchObject({
        accountId: 'group', accountLabel: 'Team', sourceClientAccountId: 'login', sourceAccountId: 'group',
        sourceFolder: 'Abrir Chamados',
      });
    });

    it('keeps the other accounts\' hits and records the failure when one account fails', async () => {
      const own = makeAccount({ accountId: 'login', jmapAccountId: 'me' },
        { advancedSearchEmails: vi.fn(async () => { throw new Error('boom'); }) });
      const group = makeAccount({ accountId: 'group', isShared: true },
        { advancedSearchEmails: vi.fn(async () => page([email('grp-1', '2026-09-12T00:00:00Z', 'group:g-inbox')])) });

      const result = await searchAcrossAccounts([own, group], 'x', 50, 0);

      expect(result.emails.map((e) => e.id)).toEqual(['grp-1']);
      expect(result.errors.get('login')).toBe('boom');
    });

    it('leaves each account\'s Trash and Junk out when asked, by the owner\'s raw ids', async () => {
      const ownAdvanced = vi.fn(async () => page([]));
      const groupAdvanced = vi.fn(async () => page([]));
      const bareAdvanced = vi.fn(async () => page([]));
      const own = makeAccount(
        { accountId: 'login', jmapAccountId: 'me', mailboxes: [...ownMailboxes, roleMb('trash', 'trash'), roleMb('junk', 'junk')] },
        { advancedSearchEmails: ownAdvanced },
      );
      const group = makeAccount(
        { accountId: 'group', isShared: true, mailboxes: [...groupMailboxes, roleMb('group:g-trash', 'trash', 'g-trash')] },
        { advancedSearchEmails: groupAdvanced },
      );
      // No Trash or Junk to leave out: only the team notes.
      const bare = makeAccount({ accountId: 'bare', isShared: true, mailboxes: [] }, { advancedSearchEmails: bareAdvanced });

      await searchAcrossAccounts([own, group, bare], ' acesso ', 50, 0, { excludeTrashAndJunk: true });

      expect(ownAdvanced).toHaveBeenCalledWith(
        { operator: 'AND', conditions: [wordStarts('acesso', 'text'), NOT_A_NOTE, { inMailboxOtherThan: ['trash', 'junk'] }] }, undefined, 50, 0,
      );
      expect(groupAdvanced).toHaveBeenCalledWith(
        { operator: 'AND', conditions: [wordStarts('acesso', 'text'), NOT_A_NOTE, { inMailboxOtherThan: ['g-trash'] }] }, 'group', 50, 0,
      );
      expect(bareAdvanced).toHaveBeenCalledWith({ operator: 'AND', conditions: [wordStarts('acesso', 'text'), NOT_A_NOTE] }, 'bare', 50, 0);
    });

    it('leaves the team notes folder out by its raw id in every scope', async () => {
      const search = vi.fn(async () => page([]));
      const hiddenMailboxIds = vi.fn((accountId?: string) => (accountId === 'group' ? ['g-notes'] : []));
      const group = makeAccount(
        { accountId: 'group', isShared: true, mailboxes: [...groupMailboxes, roleMb('group:g-trash', 'trash', 'g-trash')] },
        { advancedSearchEmails: search, hiddenMailboxIds },
      );

      await searchAcrossAccounts([group], 'x', 50, 0);
      await searchAcrossAccounts([group], 'x', 50, 0, { excludeTrashAndJunk: true });

      expect(search).toHaveBeenNthCalledWith(1,
        { operator: 'AND', conditions: [{ text: 'x' }, NOT_A_NOTE, { inMailboxOtherThan: ['g-notes'] }] }, 'group', 50, 0);
      expect(search).toHaveBeenNthCalledWith(2,
        { operator: 'AND', conditions: [{ text: 'x' }, NOT_A_NOTE, { inMailboxOtherThan: ['g-notes', 'g-trash'] }] }, 'group', 50, 0);
      expect(hiddenMailboxIds).toHaveBeenCalledWith('group');
    });
  });

  describe('deferred snippets across accounts', () => {
    it("asks every account to defer and hands back each account's snippets under its id", async () => {
      const ownSearch = vi.fn(async () => ({ ...page([email('a', '2026-09-10T00:00:00Z', 'inbox')]), snippets: Promise.resolve([{ emailId: 'a', subject: '<mark>own</mark>' }]) }));
      const groupSearch = vi.fn(async () => ({ ...page([email('a', '2026-09-12T00:00:00Z', 'group:g-inbox')]), snippets: Promise.resolve(undefined) }));
      const own = makeAccount({ accountId: 'login', jmapAccountId: 'me', mailboxes: ownMailboxes }, { advancedSearchEmails: ownSearch });
      const group = makeAccount({ accountId: 'group', isShared: true, mailboxes: groupMailboxes }, { advancedSearchEmails: groupSearch });

      const result = await searchAcrossAccounts([own, group], 'x', 50, 0, { deferSnippets: true });

      const notNotes = { operator: 'AND', conditions: [{ text: 'x' }, NOT_A_NOTE] };
      expect(ownSearch).toHaveBeenCalledWith(notNotes, undefined, 50, 0, { deferSnippets: true });
      expect(groupSearch).toHaveBeenCalledWith(notNotes, 'group', 50, 0, { deferSnippets: true });
      // A failed or empty snippet request of one account drops out.
      expect(await result.snippets).toEqual([{ accountId: 'login', clientAccountId: 'login', list: [{ emailId: 'a', subject: '<mark>own</mark>' }] }]);
    });

    it('carries no snippets when no account deferred any', async () => {
      const own = makeAccount({ accountId: 'login' }, { advancedSearchEmails: vi.fn(async () => page([])) });
      const result = await searchAcrossAccounts([own], 'x', 50, 0);
      expect(result.snippets).toBeUndefined();
    });
  });

  describe('advancedSearchAcrossAccounts', () => {
    it('sends the same folder-less filter to every account at the requested page', async () => {
      const filter = { operator: 'AND', conditions: [{ text: 'acesso*' }, { from: 'bob@example.com' }] };
      const ownSearch = vi.fn(async () => page([email('own-1', '2026-09-10T00:00:00Z', 'inbox')]));
      const groupSearch = vi.fn(async () => page([email('grp-1', '2026-09-12T00:00:00Z', 'group:g-inbox')]));
      const own = makeAccount({ accountId: 'login', jmapAccountId: 'me', mailboxes: ownMailboxes }, { advancedSearchEmails: ownSearch });
      const group = makeAccount({ accountId: 'group', isShared: true, mailboxes: groupMailboxes }, { advancedSearchEmails: groupSearch });

      const result = await advancedSearchAcrossAccounts([own, group], filter, 25, 50);

      const withoutNotes = { operator: 'AND', conditions: [...filter.conditions, NOT_A_NOTE] };
      expect(ownSearch).toHaveBeenCalledWith(withoutNotes, undefined, 25, 50);
      expect(groupSearch).toHaveBeenCalledWith(withoutNotes, 'group', 25, 50);
      expect(result.emails.map((e) => e.id)).toEqual(['grp-1', 'own-1']);
      expect(result.emails[0]).toMatchObject({ sourceAccountId: 'group', sourceFolder: 'Abrir Chamados' });
    });

    it('adds the Trash/Junk exclusion to the filter when asked', async () => {
      const filter = { operator: 'AND', conditions: [{ text: 'acesso' }, { from: 'bob@example.com' }] };
      const search = vi.fn(async () => page([]));
      const own = makeAccount(
        { accountId: 'login', jmapAccountId: 'me', mailboxes: [...ownMailboxes, roleMb('junk', 'junk')] },
        { advancedSearchEmails: search },
      );

      await advancedSearchAcrossAccounts([own], filter, 25, 0, { excludeTrashAndJunk: true });
      await advancedSearchAcrossAccounts([own], filter, 25, 0);

      expect(search).toHaveBeenNthCalledWith(1, {
        operator: 'AND',
        conditions: [{ text: 'acesso' }, { from: 'bob@example.com' }, NOT_A_NOTE, { inMailboxOtherThan: ['junk'] }],
      }, undefined, 25, 0);
      expect(search).toHaveBeenNthCalledWith(2, { operator: 'AND', conditions: [...filter.conditions, NOT_A_NOTE] }, undefined, 25, 0);
    });
  });
});

describe('tags across accounts', () => {
  // A tag keyword sits on messages in the user's own account and in the
  // group/shared accounts they can reach. The tag view fans out over all of
  // them (#1038).

  const keyword = '$label:work';

  const mb = (id: string, originalId?: string): Mailbox =>
    ({ id, name: id, role: 'inbox', unreadEmails: 0, totalEmails: 0, originalId } as unknown as Mailbox);

  function email(id: string, receivedAt: string, mailbox: string, pinned = false): Email {
    return {
      id, threadId: `t-${id}`, mailboxIds: { [mailbox]: true },
      keywords: pinned ? { [keyword]: true, $pinned: true } : { [keyword]: true },
      subject: id, receivedAt, from: [], to: [], preview: '', size: 1, hasAttachment: false,
    } as Email;
  }

  const makeAccount = (
    over: Partial<UnifiedAccountClient> & { accountId: string },
    getEmails: IJMAPClient['getEmails'],
  ): UnifiedAccountClient => ({
    accountLabel: over.accountId,
    mailboxes: [],
    client: makeClientDouble({ getEmails }) as unknown as IJMAPClient,
    clientAccountId: 'login',
    jmapAccountId: over.accountId,
    ...over,
  });

  describe('fetchTagEmails', () => {
    it('asks every account for the keyword without a folder constraint and merges the pages', async () => {
      const ownGet = vi.fn(async () => ({
        emails: [email('own-1', '2026-09-10T00:00:00Z', 'inbox')], total: 1, hasMore: false,
      }));
      const groupGet = vi.fn(async () => ({
        emails: [email('grp-1', '2026-09-12T00:00:00Z', 'g-inbox')], total: 4, hasMore: true,
      }));
      const own = makeAccount({ accountId: 'login', jmapAccountId: 'me', mailboxes: [mb('inbox')] }, ownGet);
      const group = makeAccount({
        accountId: 'group', isShared: true, accountLabel: 'Team', mailboxes: [mb('group:g-inbox', 'g-inbox')],
      }, groupGet);

      const result = await fetchTagEmails([own, group], keyword, 50, 0);

      // The team notes never show under a tag either.
      expect(ownGet).toHaveBeenCalledWith(undefined, undefined, 50, 0, keyword, true, { notKeyword: '$bulwark-note' }, []);
      expect(groupGet).toHaveBeenCalledWith(undefined, 'group', 50, 0, keyword, true, { notKeyword: '$bulwark-note' }, []);
      expect(result.emails.map((e) => e.id)).toEqual(['grp-1', 'own-1']);
      expect(result.total).toBe(5);
      expect(result.hasMore).toBe(true);
      expect(result.errors.size).toBe(0);
    });

    it('stamps each email with its source account so actions route back to the owner', async () => {
      const own = makeAccount({ accountId: 'login', jmapAccountId: 'me', mailboxes: [mb('inbox')] },
        vi.fn(async () => ({ emails: [email('own-1', '2026-09-10T00:00:00Z', 'inbox')], total: 1, hasMore: false })));
      const group = makeAccount({
        accountId: 'group', isShared: true, accountLabel: 'Team', mailboxes: [mb('group:g-inbox', 'g-inbox')],
      }, vi.fn(async () => ({ emails: [email('grp-1', '2026-09-12T00:00:00Z', 'group:g-inbox')], total: 1, hasMore: false })));

      const { emails } = await fetchTagEmails([own, group], keyword, 50, 0);
      const byId = Object.fromEntries(emails.map((e) => [e.id, e]));

      expect(byId['own-1']).toMatchObject({
        accountId: 'login', sourceClientAccountId: 'login', sourceAccountId: 'me', sourceFolder: 'inbox',
      });
      expect(byId['grp-1']).toMatchObject({
        accountId: 'group', accountLabel: 'Team', sourceClientAccountId: 'login', sourceAccountId: 'group',
        sourceFolder: 'group:g-inbox',
      });
    });

    it('keeps pinned messages first across accounts, then newest first', async () => {
      const own = makeAccount({ accountId: 'login' },
        vi.fn(async () => ({ emails: [email('own-new', '2026-09-15T00:00:00Z', 'inbox')], total: 1, hasMore: false })));
      const group = makeAccount({ accountId: 'group', isShared: true },
        vi.fn(async () => ({ emails: [email('grp-pinned', '2026-09-01T00:00:00Z', 'g', true)], total: 1, hasMore: false })));

      const { emails } = await fetchTagEmails([own, group], keyword, 50, 0);
      expect(emails.map((e) => e.id)).toEqual(['grp-pinned', 'own-new']);
    });

    it('passes the requested page and list order through to every account', async () => {
      const order = [{ criterion: 'from', direction: 'asc' } as const];
      const get = vi.fn(async () => ({ emails: [], total: 0, hasMore: false }));
      await fetchTagEmails([makeAccount({ accountId: 'login' }, get), makeAccount({ accountId: 'g', isShared: true }, get)],
        keyword, 25, 50, order);
      expect(get).toHaveBeenNthCalledWith(1, undefined, undefined, 25, 50, keyword, true, { notKeyword: '$bulwark-note' }, order);
      expect(get).toHaveBeenNthCalledWith(2, undefined, 'g', 25, 50, keyword, true, { notKeyword: '$bulwark-note' }, order);
    });

    it("leaves each account's Trash and Junk out, ANDed with a search filter (#1156)", async () => {
      const role = (id: string, r: string, originalId?: string) => ({ ...mb(id, originalId), role: r } as Mailbox);
      const ownGet = vi.fn(async () => ({ emails: [], total: 0, hasMore: false }));
      const groupGet = vi.fn(async () => ({ emails: [], total: 0, hasMore: false }));
      const own = makeAccount({
        accountId: 'login', mailboxes: [mb('inbox'), role('trash', 'trash'), role('junk', 'junk')],
      }, ownGet);
      const group = makeAccount({
        accountId: 'group', isShared: true, mailboxes: [mb('group:g-inbox', 'g-inbox'), role('group:g-trash', 'trash', 'g-trash')],
      }, groupGet);

      await fetchTagEmails([own, group], keyword, 50, 0, [], { text: 'invoice' });

      expect(ownGet).toHaveBeenCalledWith(undefined, undefined, 50, 0, keyword, true,
        { operator: 'AND', conditions: [{ text: 'invoice' }, { notKeyword: '$bulwark-note' }, { inMailboxOtherThan: ['trash', 'junk'] }] }, []);
      expect(groupGet).toHaveBeenCalledWith(undefined, 'group', 50, 0, keyword, true,
        { operator: 'AND', conditions: [{ text: 'invoice' }, { notKeyword: '$bulwark-note' }, { inMailboxOtherThan: ['g-trash'] }] }, []);

      await fetchTagEmails([own], keyword, 50, 0);
      expect(ownGet).toHaveBeenLastCalledWith(undefined, undefined, 50, 0, keyword, true,
        { operator: 'AND', conditions: [{ notKeyword: '$bulwark-note' }, { inMailboxOtherThan: ['trash', 'junk'] }] }, []);
    });

    it('keeps the other accounts when one fails and reports the failure', async () => {
      const own = makeAccount({ accountId: 'login' },
        vi.fn(async () => ({ emails: [email('own-1', '2026-09-10T00:00:00Z', 'inbox')], total: 1, hasMore: false })));
      const group = makeAccount({ accountId: 'group', isShared: true },
        vi.fn(async () => { throw new Error('forbidden'); }));

      const result = await fetchTagEmails([own, group], keyword, 50, 0);
      expect(result.emails.map((e) => e.id)).toEqual(['own-1']);
      expect(result.errors.get('login/group')).toBe('forbidden');
    });
  });
});

describe('shared folders reached twice', () => {
  // A folder of JMAP account `owner`, as seen through the login `via`.
  const sharedEntry = (owner: string, via: string, mailboxes: Mailbox[]) =>
    makeAccount({ accountId: owner, jmapAccountId: owner, clientAccountId: via, isShared: true, mailboxes });

  describe('dedupeUnifiedAccounts', () => {
    it('drops a shared entry whose folders the owner login already covers', () => {
      const alice = makeAccount({ accountId: 'login-a', jmapAccountId: 'A', mailboxes: [mb('inbox', 'inbox'), mb('f1', undefined, 1)] });
      const carolSeesAlice = sharedEntry('A', 'login-c', [mb('A:f1', undefined, 1, 'f1')]);
      const carol = makeAccount({ accountId: 'login-c', jmapAccountId: 'C', mailboxes: [mb('inbox', 'inbox')] });

      // The grantee's login may come first - the owner's own entry still wins.
      const out = dedupeUnifiedAccounts([carol, carolSeesAlice, alice]);
      expect(out).toEqual([carol, alice]);
      expect(getCrossUnreadTotal(out)).toBe(1);
    });

    it('keeps one copy when two grantee logins reach the same shared folder', () => {
      const viaBob = sharedEntry('A', 'login-b', [mb('A:f1', undefined, 1, 'f1')]);
      const viaCarol = sharedEntry('A', 'login-c', [mb('A:f1', undefined, 1, 'f1')]);
      const out = dedupeUnifiedAccounts([viaBob, viaCarol]);
      expect(out).toEqual([viaBob]);
      expect(getCrossUnreadTotal(out)).toBe(1);
    });

    it('keeps folders only one of the grantees can reach', () => {
      const viaBob = sharedEntry('A', 'login-b', [mb('A:f1', undefined, 1, 'f1')]);
      const viaCarol = sharedEntry('A', 'login-c', [mb('A:f1', undefined, 1, 'f1'), mb('A:f2', undefined, 2, 'f2')]);
      const out = dedupeUnifiedAccounts([viaBob, viaCarol]);
      expect(out.map((a) => a.mailboxes.map((m) => m.id))).toEqual([['A:f1'], ['A:f2']]);
      expect(out[1].clientAccountId).toBe('login-c');
      expect(getCrossUnreadTotal(out)).toBe(3);
    });

    it('does not merge distinct owners or personal accounts with equal mailbox ids', () => {
      const a = makeAccount({ accountId: 'login-a', jmapAccountId: 'A', mailboxes: [mb('inbox', 'inbox', 1)] });
      const b = makeAccount({ accountId: 'login-b', jmapAccountId: 'B', mailboxes: [mb('inbox', 'inbox', 1)] });
      const group = sharedEntry('G', 'login-a', [mb('G:inbox', 'inbox', 1, 'inbox')]);
      expect(dedupeUnifiedAccounts([a, b, group])).toEqual([a, b, group]);
    });
    it('does not merge equal JMAP ids that live on different servers', () => {
      // Stalwart hands out the same short account and mailbox ids on every
      // server, so login A's own folder and a folder shared to login B on
      // another server can both be account "c", mailbox "f1".
      const server = (url: string) => (makeClientDouble({ getServerUrl: () => url }) as unknown as IJMAPClient);
      const own = makeAccount({ accountId: 'login-a', jmapAccountId: 'c', client: server('https://one.example'), mailboxes: [mb('f1', undefined, 1)] });
      const sharedElsewhere = sharedEntry('c', 'login-b', [mb('c:f1', undefined, 2, 'f1')]);
      sharedElsewhere.client = server('https://two.example');
      const out = dedupeUnifiedAccounts([own, sharedElsewhere]);
      expect(out).toEqual([own, sharedElsewhere]);
      expect(getCrossUnreadTotal(out)).toBe(3);
    });

    it('still merges the same folder reached through two logins of one server', () => {
      const server = (url: string) => (makeClientDouble({ getServerUrl: () => url }) as unknown as IJMAPClient);
      const own = makeAccount({ accountId: 'login-a', jmapAccountId: 'c', client: server('https://one.example'), mailboxes: [mb('f1', undefined, 1)] });
      const viaGrantee = sharedEntry('c', 'login-b', [mb('c:f1', undefined, 1, 'f1')]);
      viaGrantee.client = server('https://ONE.example/');
      expect(dedupeUnifiedAccounts([viaGrantee, own])).toEqual([own]);
    });
  });
});

describe('paging a merged list', () => {
  // The unified inbox (and the tag and all-folders search views) paged every
  // account with the merged list's length as its own position, so each
  // account skipped the rows between its own count and the merged length:
  // with two accounts of 120 mails, 100 never showed up.

  function fakeAccount(name: string, count: number): UnifiedAccountClient {
    // Newest first; receivedAt interleaves the two accounts.
    const all = Array.from({ length: count }, (_, i) => ({
      id: `${name}-${i}`, threadId: `${name}-t${i}`, mailboxIds: { inbox: true }, keywords: {},
      receivedAt: new Date(Date.UTC(2026, 8, 1) - (i * 2 + (name === 'B' ? 1 : 0)) * 60000).toISOString(),
    })) as unknown as Email[];
    const page = (limit: number, position: number) => {
      const emails = all.slice(position, position + limit);
      return { emails, total: count, hasMore: position + emails.length < count };
    };
    return {
      accountId: name, accountLabel: name, clientAccountId: name, isShared: false,
      mailboxes: [{ id: 'inbox', role: 'inbox', name: 'Inbox' }],
      client: makeClientDouble({
        getEmails: async (_mb: unknown, _acct: unknown, limit: number, position: number) => page(limit, position),
      }),
    } as unknown as UnifiedAccountClient;
  }

  async function scrollToEnd(fetchPage: (position: Record<string, number> | number) => Promise<{ emails: Email[]; hasMore: boolean }>) {
    let list: Email[] = [];
    let result = await fetchPage(0);
    list = result.emails;
    while (result.hasMore) {
      result = await fetchPage(positionsByAccount(list));
      const seen = new Set(list.map((e) => e.id));
      list = [...list, ...result.emails.filter((e) => !seen.has(e.id))];
    }
    return list;
  }

  describe('paging a merged list of several accounts', () => {
    const accounts = [fakeAccount('A', 120), fakeAccount('B', 120)];

    it('shows every message of every account in the unified inbox', async () => {
      const list = await scrollToEnd((position) => fetchUnifiedEmails(accounts, 'inbox', 50, position));
      expect(list).toHaveLength(240);
    });

    it('shows every message of two shared accounts with the same id on two servers', async () => {
      const shared = [['A', 'login-a'], ['B', 'login-b']].map(([name, login]) => ({
        ...fakeAccount(name, 120), accountId: 'c', clientAccountId: login, jmapAccountId: 'c', isShared: true,
      }));
      const list = await scrollToEnd((position) => fetchUnifiedEmails(shared, 'inbox', 50, position));
      expect(list).toHaveLength(240);
    });

    it('shows every message in a tag view', async () => {
      const list = await scrollToEnd((position) => fetchTagEmails(accounts, '$label:x', 50, position));
      expect(list).toHaveLength(240);
    });

    it('counts each account on its own', () => {
      expect(positionsByAccount([{ accountId: 'A' }, { accountId: 'B' }, { accountId: 'A' }] as Email[]))
        .toEqual({ A: 2, B: 1 });
    });
  });
});

describe('emptying Trash across accounts', () => {
  // "Empty trash (all accounts)" also empties the Trash of group and shared
  // accounts the user may delete from. Its question counts their messages and
  // names them, and names the ones it leaves alone (#1738).

  const trash = (id: string, totalEmails: number, extra: Partial<Mailbox> = {}): Mailbox => ({
    id, name: 'Trash', role: 'trash', totalEmails, unreadEmails: 0, totalThreads: totalEmails, unreadThreads: 0,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true },
    ...extra,
  } as Mailbox);

  const entry = (accountId: string, accountLabel: string, mailboxes: Mailbox[], isShared = false): UnifiedAccountClient => ({
    accountId, accountLabel, client: {} as IJMAPClient, mailboxes,
    clientAccountId: 'login-a', jmapAccountId: accountId, isShared,
  });

  describe('unifiedEmptySummary', () => {
    it('counts nested Trash mail and excludes the same tree from tags, searches and All mail', () => {
      const account = entry('a', 'Me', [
        trash('bin', 0), trash('parent', 2, { parentId: 'bin', role: undefined }),
        trash('child', 3, { parentId: 'parent', role: undefined }),
      ]);
      expect(unifiedEmptySummary([account], 'trash')).toMatchObject({ folders: 2, count: 5 });
      expect(trashAndJunkIds(account)).toEqual(['bin', 'parent', 'child']);
      expect(getCrossIncludedMailboxes(account)).toEqual([]);
    });

    it('counts the shared accounts it empties and names them and the ones it keeps', () => {
      const accounts = [
        // The shared Trash in the login's own list belongs to the owner's entry: counted once.
        entry('login-a', 'Me', [trash('a-trash', 3), trash('team:trash', 4, { isShared: true, accountId: 'team' })]),
        entry('team', 'Team', [trash('team:trash', 4, { isShared: true, accountId: 'team' })], true),
        entry('boss', 'Boss', [trash('boss:trash', 9, { isShared: true, accountId: 'boss',
          myRights: { mayReadItems: true, mayAddItems: false, mayRemoveItems: false } as Mailbox['myRights'] })], true),
      ];
      expect(unifiedEmptySummary(accounts, 'trash')).toEqual({ count: 7, shared: ['Team'], kept: ['Boss'] });
    });

    it('keeps a shared Trash whose rights it does not know', () => {
      const accounts = [entry('team', 'Team', [trash('team:trash', 4, { isShared: true, myRights: undefined })], true)];
      expect(unifiedEmptySummary(accounts, 'trash')).toEqual({ count: 0, shared: [], kept: ['Team'] });
    });

    it('names no account when only the user’s own logins have a Trash', () => {
      expect(unifiedEmptySummary([entry('login-a', 'Me', [trash('a-trash', 2)])], 'trash'))
        .toEqual({ count: 2, shared: [], kept: [] });
    });
  });
});

describe('restore progress', () => {
  // While a browser restores its logins the unified counts cover only the ones
  // already back. The sidebar says how many, so a partial total is not read as
  // the whole - and stops saying it the moment the restore is over.
  const scope = (...ids: string[]) => ids.map((id) => ({ clientAccountId: id, isShared: false }));
  const accounts = (n: number, failed = 0) =>
    Array.from({ length: n }, (_, i) => ({ hasError: i < failed }));

  describe('unifiedLoadProgress', () => {
    it('counts the logins already in the scope against those expected', () => {
      expect(unifiedLoadProgress({ crossAccountActive: true, restoring: true, scope: scope('a', 'b', 'c', 'd'), accounts: accounts(10) }))
        .toEqual({ loaded: 4, total: 10 });
    });

    it('leaves out logins whose restore failed', () => {
      expect(unifiedLoadProgress({ crossAccountActive: true, restoring: true, scope: scope('a', 'b'), accounts: accounts(4, 1) }))
        .toEqual({ loaded: 2, total: 3 });
    });

    it('counts a login once however many shared owners it brings', () => {
      const withShared = [...scope('a'), { clientAccountId: 'a', isShared: true }, { clientAccountId: 'a', isShared: true }];
      expect(unifiedLoadProgress({ crossAccountActive: true, restoring: true, scope: withShared, accounts: accounts(3) }))
        .toEqual({ loaded: 1, total: 3 });
    });

    it('says nothing once the scope is complete, the restore is over, or there is one login', () => {
      expect(unifiedLoadProgress({ crossAccountActive: true, restoring: true, scope: scope('a', 'b'), accounts: accounts(2) })).toBeNull();
      expect(unifiedLoadProgress({ crossAccountActive: true, restoring: false, scope: scope('a'), accounts: accounts(5) })).toBeNull();
      expect(unifiedLoadProgress({ crossAccountActive: true, restoring: true, scope: [], accounts: accounts(1) })).toBeNull();
    });

    it('says nothing when the unified mailbox stays within one login', () => {
      expect(unifiedLoadProgress({ crossAccountActive: false, restoring: true, scope: scope('a'), accounts: accounts(5) })).toBeNull();
    });
  });
});

describe('the refetch when accounts connect', () => {
  /**
   * Guards the trigger for the unified list refetch (#950). The unified view can
   * be fetched while background accounts are still connecting; when one lands we
   * refetch, but only on growth - a shrink is already driven by the flow that
   * caused it, and mount must not count or the initial fetch is duplicated.
   */
  describe('connectedAccountsGrew (#950)', () => {
    it('detects an account joining the set', () => {
      expect(connectedAccountsGrew('alice', 'alice,bob')).toBe(true);
    });

    it('treats the first render as no growth, so the initial fetch is not duplicated', () => {
      expect(connectedAccountsGrew(null, 'alice,bob')).toBe(false);
    });

    it('ignores an unchanged set', () => {
      expect(connectedAccountsGrew('alice,bob', 'alice,bob')).toBe(false);
    });

    it('ignores a shrink (sign-out / disconnect owns that flow)', () => {
      expect(connectedAccountsGrew('alice,bob', 'alice')).toBe(false);
    });

    // The realistic #950 sequence: reload starts with nothing connected (the
    // rehydrate reset), the active account lands, then the background ones.
    it('fires for the first account after an empty start', () => {
      expect(connectedAccountsGrew('', 'alice')).toBe(true);
    });

    // A swap keeps the count identical, so a length comparison would miss it -
    // the check must be membership-based.
    it('detects a replacement even though the size is unchanged', () => {
      expect(connectedAccountsGrew('alice,bob', 'alice,carol')).toBe(true);
    });

    it('does not treat the empty-string baseline as a member', () => {
      // ''.split(',') === [''] - a naive Set would contain '' and mis-compare.
      expect(connectedAccountsGrew('', '')).toBe(false);
    });
  });
});
