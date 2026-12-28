import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SearchAccount, SearchProvider } from '@/lib/global-search/types';
import { useGlobalSearch } from '../use-global-search';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('starts a new search at the normal limit after "Load more" in the last one', async () => {
  const limits: Array<[string, number]> = [];
  const providers: SearchProvider[] = [{
    kind: 'mail',
    supports: () => true,
    local: () => [],
    remote: async (parsed, _account, { limit }) => {
      limits.push([parsed.text, limit]);
      return { hits: [], hasMore: true };
    },
  }];
  const account = { localAccountId: 'a', label: 'A', email: 'a@example.org', client: {} } as SearchAccount;
  const accounts = () => [account];
  const { result, rerender } = renderHook(({ query }) => useGlobalSearch({
    query, scope: 'mail', accountId: null, localLimit: 10, remoteLimit: 25, debounceMs: 0, providers, accounts,
  }), { initialProps: { query: 'one' } });
  const settle = () => act(() => vi.advanceTimersByTimeAsync(1));

  await settle();
  act(() => result.current.loadMoreMail());
  await settle();
  rerender({ query: 'two' });
  await settle();
  act(() => result.current.loadMoreMail());
  await settle();
  expect(limits).toEqual([['one', 25], ['one', 50], ['two', 25], ['two', 50]]);
});
