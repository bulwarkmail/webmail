import { expect, it, vi } from 'vitest';
import { crossViewForId, customViewId, isCrossViewId } from '../jmap/types';
import { sanitizeCustomFolders } from '../custom-unified';
import { fetchCrossViewEmails, searchCrossViewEmails, advancedSearchCrossViewEmails, type UnifiedAccountClient } from '../unified-mailbox';

it('restricts browse, pagination and both searches to the named selection of each login', async () => {
  const view = customViewId('Fatture');
  expect(isCrossViewId(view)).toBe(true);
  expect(crossViewForId(view)).toBe(view);
  const clients = ['a', 'b', 'missing', 'deleted', 'shared'].map(accountId => ({
    accountId, clientAccountId: accountId, jmapAccountId: accountId, accountLabel: accountId,
    isShared: accountId === 'shared',
    client: { advancedSearchEmails: vi.fn().mockResolvedValue({ emails: [], total: 0, hasMore: false }) },
    mailboxes: [{ id: 'a' }, { id: 'b' }],
    customFolders: accountId === 'missing' ? [] : [{ name: 'Fatture', mailboxIds: [accountId, 'gone', ...(accountId === 'shared' ? ['a'] : [])] }],
  }));
  const accounts = clients as unknown as UnifiedAccountClient[];
  await fetchCrossViewEmails(accounts, view, 20, 10);
  await searchCrossViewEmails(accounts, view, 'invoice', 20, 0);
  await advancedSearchCrossViewEmails(accounts, view, { hasAttachment: true }, 20, 0);
  for (const { accountId, client } of clients) {
    if (!['a', 'b'].includes(accountId)) {
      expect(client.advancedSearchEmails).not.toHaveBeenCalled();
      continue;
    }
    const membership = { inMailbox: accountId };
    expect(client.advancedSearchEmails).toHaveBeenNthCalledWith(1, membership, undefined, 20, 10);
    for (const [filter] of client.advancedSearchEmails.mock.calls.slice(1)) {
      expect(filter.operator).toBe('AND');
      expect(filter.conditions).toContainEqual(membership);
    }
    expect(client.advancedSearchEmails).toHaveBeenCalledTimes(3);
  }
});

it('rejects malformed entries and deduplicates selected ids', () => {
  expect(sanitizeCustomFolders({ a: [null, {}, { name: ' A ', mailboxIds: ['1', '1', 42] }] }))
    .toEqual({ a: [{ name: 'A', mailboxIds: ['1'] }] });
});
