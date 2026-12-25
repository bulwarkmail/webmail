/**
 * Inbox tabs of a plugin with `ui:message-list-tabs` alone go by keyword.
 * Searching the mail, or being told how much a search finds, takes email:read.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useMessageListTabsStore } from '@/stores/message-list-tabs-store';
import { dispatchApiCall } from '../plugin-sandbox/host-api';
import { TAB_COUNT_REFRESHES_PER_MINUTE } from '../plugin-sandbox/host-api-message-list';
import { hookArgsFor } from '../plugin-sandbox/hook-payload';
import { resetPluginRateLimits } from '../plugin-sandbox/host-api-input';
import { filtersByKeywordOnly } from '../plugin-sandbox/tab-access';

const plugin = (id: string, ...permissions: string[]) => ({
  id, name: id, version: '1.0.0', author: '', description: '', type: 'ui-extension', permissions, grantedPermissions: permissions,
  entrypoint: 'index.js', enabled: true, status: 'running', settings: {},
}) as unknown as InstalledPlugin;
const tabsOnly = plugin('tabs-only', 'ui:message-list-tabs');
const reader = plugin('category-tabs', 'ui:message-list-tabs', 'email:read');
const call = (method: string, p: InstalledPlugin, ...args: unknown[]) => dispatchApiCall(p, method, args);

const KEYWORD_TABS = { tabs: [
  { id: 'rest', label: 'Rest' },
  { id: 'promos', label: 'Promotions', keyword: '$category-promotions' },
  { id: 'todo', label: 'To do', query: { operator: 'AND', conditions: [{ hasKeyword: '$todo' }, { operator: 'NOT', conditions: [{ hasKeyword: '$done' }] }] } },
] };
const SEARCH_TABS = { tabs: [{ id: 'primary', label: 'Primary' }, { id: 'social', label: 'Social', query: { from: 'reddit.com' } }] };

const getCategoryUnreadCounts = vi.fn(async (_mailbox: string, tabs: Array<{ id: string }>) => Object.fromEntries(tabs.map((t, i) => [t.id, i + 1])));

beforeEach(() => {
  resetPluginRateLimits();
  getCategoryUnreadCounts.mockClear();
  useMessageListTabsStore.setState({ registrations: {}, tabs: [], mailboxRoles: [], activeTabId: null, tabCounts: {}, isCountsLoading: false });
  useAuthStore.setState({ client: { getCategoryUnreadCounts } as unknown as IJMAPClient });
  useEmailStore.setState({ selectedMailbox: 'inbox', mailboxes: [{ id: 'inbox', name: 'Inbox', role: 'inbox' }] as never });
});

describe('inbox tabs without the permission to read mail', () => {
  it('may filter by keyword, and get their counts', async () => {
    await call('tabs.set', tabsOnly, KEYWORD_TABS);

    expect(await call('tabs.refreshCounts', tabsOnly)).toEqual({ rest: 1, promos: 2, todo: 3 });
    expect(await call('tabs.getState', tabsOnly)).toMatchObject({ tabCounts: { rest: 1, promos: 2, todo: 3 } });
  });

  it.each([
    [{ from: 'bank.example' }], [{ subject: '48*' }], [{ body: 'code' }], [{ text: 'x' }], [{ header: ['List-Id'] }], [{ hasAttachment: true }], [{ minSize: 1 }],
    [{ operator: 'OR', conditions: [{ hasKeyword: '$a' }, { operator: 'NOT', conditions: [{ body: 'x' }] }] }],
    [{ operator: 'AND', conditions: [{ hasKeyword: '$a' }], subject: 'x' }], [{ hasKeyword: '$a', from: 'x' }], [{ somethingNew: 1 }],
  ])('may not search the mail (%j)', async (query) => {
    const config = { tabs: [{ id: 'rest', label: 'Rest' }, { id: 'find', label: 'Find', query }] };

    await expect(call('tabs.set', tabsOnly, config)).rejects.toThrow(/lacks permission "email:read".*"find"/);
    expect(useMessageListTabsStore.getState().tabs).toEqual([]);
    // With it, any filter goes.
    await call('tabs.set', reader, config);
    expect(useMessageListTabsStore.getState().tabs).toHaveLength(2);
  });

  it("don't learn another plugin's searches or what they find", async () => {
    await call('tabs.set', reader, SEARCH_TABS);
    await call('tabs.set', tabsOnly, { tabs: [{ id: 'a', label: 'A', keyword: '$a' }, { id: 'b', label: 'B', keyword: '$b' }] });

    const counts = await call('tabs.refreshCounts', tabsOnly) as Record<string, number>;
    expect(Object.keys(counts).sort()).toEqual(['a', 'b']);
    const state = await call('tabs.getState', tabsOnly) as { tabs: Array<{ id: string; query?: unknown }> };
    expect(state.tabs.map((t) => t.id).sort()).toEqual(['a', 'b', 'primary', 'social']);
    expect(JSON.stringify(state)).not.toContain('reddit.com');
    // The same through the hooks.
    const { tabs, tabCounts } = useMessageListTabsStore.getState();
    expect(Object.keys(hookArgsFor(tabsOnly, 'onTabCountsRefresh', [tabCounts])[0] as object).sort()).toEqual(['a', 'b']);
    expect(JSON.stringify(hookArgsFor(tabsOnly, 'onTabsChange', [tabs]))).not.toContain('reddit.com');
    // A plugin that may read mail sees all of it, as before.
    expect(hookArgsFor(reader, 'onTabCountsRefresh', [tabCounts])[0]).toEqual(tabCounts);
    expect(JSON.stringify(await call('tabs.getState', reader))).toContain('reddit.com');
  });
});

describe('two plugins with a tab of the same id', () => {
  it('filter and count their own, and each knows its tab by the id it gave', async () => {
    const tabs = (keyword: string) => ({ tabs: [{ id: 'social', label: 'Social', keyword }, { id: `more-${keyword.slice(1)}`, label: 'More', keyword: `${keyword}-more` }] });
    await call('tabs.set', tabsOnly, tabs('$one'));
    await call('tabs.set', reader, tabs('$two'));
    const store = () => useMessageListTabsStore.getState();
    const second = store().tabs.find((t) => t.keyword === '$two')!;
    store().setActiveTab(second.id, 'inbox');
    expect(store().getCategoryFilter('inbox')).toEqual({ hasKeyword: '$two' });

    expect(await call('tabs.refreshCounts', reader)).toEqual({ 'tabs-only/social': 1, 'more-one': 2, social: 3, 'more-two': 4 });
    expect(await call('tabs.getState', reader)).toMatchObject({ activeTabId: 'social' });
    expect(await call('tabs.getState', tabsOnly)).toMatchObject({ activeTabId: 'category-tabs/social', tabCounts: { social: 1, 'category-tabs/social': 3 } });
    const activated = { tabId: second.id, previousTabId: 'social', mailboxId: 'inbox' };
    expect(hookArgsFor(reader, 'onTabActivate', [activated])[0]).toEqual({ tabId: 'social', previousTabId: 'tabs-only/social', mailboxId: 'inbox' });

    // The first plugin goes: the chosen tab stays chosen.
    await call('tabs.clear', tabsOnly);
    expect(store().getCategoryFilter('inbox')).toEqual({ hasKeyword: '$two' });
  });
});

describe('asking for counts', () => {
  it('is limited per plugin and minute', async () => {
    await call('tabs.set', reader, SEARCH_TABS);
    for (let i = 0; i < TAB_COUNT_REFRESHES_PER_MINUTE; i++) await call('tabs.refreshCounts', reader);

    await expect(call('tabs.refreshCounts', reader)).rejects.toThrow(/try again in a minute/);
    expect(getCategoryUnreadCounts).toHaveBeenCalledTimes(TAB_COUNT_REFRESHES_PER_MINUTE);
    await call('tabs.refreshCounts', tabsOnly);
  });
});

it('takes a malformed filter for one that reads mail', () => {
  for (const filter of [null, 'x', [], { operator: 'AND' }, { operator: 'AND', conditions: 'x' }, { operator: 'AND', conditions: [null] }]) {
    expect(filtersByKeywordOnly(filter)).toBe(false);
  }
});
