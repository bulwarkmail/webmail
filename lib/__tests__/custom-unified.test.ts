import { expect, it, vi } from 'vitest';
import { automaticViewId, crossViewForId, customViewId, isCrossViewId } from '../jmap/types';
import { buildMailPath, mailDeepLinkPath } from '../deep-links';
import { automaticFolders, sanitizeCustomFolders, validCustomFolderName } from '../custom-unified';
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

it.each(['', '  ', 'a'.repeat(81), 'a\nb', 'bad\ud800', '\udc00bad'])('rejects invalid names in the editor and imports (%j)', name => {
  expect(validCustomFolderName(name)).toBe(false);
  expect(sanitizeCustomFolders({ a: [{ name, mailboxIds: ['m'] }] })).toEqual({ a: [] });
});

it('keeps Unicode labels intact and out of shared and browser URLs', () => {
  const name = 'Café / riservato ?# 📨';
  const folder = { name, mailboxIds: ['m'] };
  expect(validCustomFolderName(name)).toBe(true);
  expect(sanitizeCustomFolders({ a: [folder] })).toEqual({ a: [folder] });
  const mailboxId = customViewId(name);
  expect(buildMailPath({ mailboxId, emailId: null, threadId: null })).toBe('/mail');
  expect(mailDeepLinkPath({ kind: 'folder', ref: mailboxId })).toBe('/mail');
  expect(buildMailPath({ mailboxId, emailId: 'message', threadId: null })).toBe('/mail/message/message');
});

it('merges automatic names without crossing roles, shared mailboxes or saved views', async () => {
  const view = automaticViewId('Family');
  expect(crossViewForId(view)).toBe(view);
  expect(buildMailPath({ mailboxId: view, emailId: null, threadId: null })).toBe('/mail');
  const clients = ['a', 'b', 'missing', 'shared'].map(id => {
    const mailboxes = [
      { id, name: id === 'missing' ? 'Other' : 'Family' },
      { id: 'hidden', name: 'Family', isSubscribed: false },
      { id: 'role', name: 'Family', role: 'sent' },
      { id: 'team', name: 'Family', isShared: true },
    ] as UnifiedAccountClient['mailboxes'];
    return {
      accountId: id, clientAccountId: id, isShared: id === 'shared', mailboxes,
      automaticFolders: automaticFolders(mailboxes, true),
      customFolders: [{ name: 'Family', mailboxIds: ['role'] }],
      client: { advancedSearchEmails: vi.fn().mockResolvedValue({ emails: [], total: 0, hasMore: false }) },
    };
  });
  const accounts = clients as unknown as UnifiedAccountClient[];
  await fetchCrossViewEmails(accounts, view, 25, 10);
  await searchCrossViewEmails(accounts, view, 'receipt', 25, 0);
  await advancedSearchCrossViewEmails(accounts, view, { hasAttachment: true }, 25, 0);
  for (const { accountId, client } of clients) {
    if (accountId === 'shared' || accountId === 'missing') {
      expect(client.advancedSearchEmails).not.toHaveBeenCalled();
      continue;
    }
    const membership = { inMailbox: accountId };
    expect(client.advancedSearchEmails).toHaveBeenNthCalledWith(1, membership, undefined, 25, 10);
    expect(client.advancedSearchEmails).toHaveBeenCalledTimes(3);
    for (const [filter] of client.advancedSearchEmails.mock.calls.slice(1)) {
      expect(filter.conditions).toContainEqual(membership);
    }
  }
});
