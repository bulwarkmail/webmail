// The message list: a plugin's category tabs above it, and the searches
// and lists of found messages it shows in it.

import type { InstalledPlugin, MessageListTabsConfig } from '../plugin-types';
import { WRITE_RATES, type ApiMethods } from './api-method';
import { frontMailView } from '@/stores/email/front-view';
import { tabIdFor, tabIdFrom, useMessageListTabsStore } from '@/stores/message-list-tabs-store';
import { DEFAULT_SEARCH_FILTERS, isFilterEmpty, normalizePluginFilter, type PluginListedEmail } from '../jmap/search-utils';
import { readId, readObject, requireClient } from './host-api-input';
import { assertMayRegisterTabs, tabCountsFor, tabsFor } from './tab-access';
import { displayName } from './plugin-display';

// ─── Message-list category tabs ───────────────────────────────

/**
 * Resolve the currently viewed mailbox to its JMAP id + owning account, the
 * same way email-store's fetchEmails does (shared mailboxes use namespaced
 * store ids).
 */
function resolveSelectedMailboxForQuery(): { jmapMailboxId: string; accountId?: string } | null {
  const { selectedMailbox, mailboxes } = frontMailView().getState();
  if (!selectedMailbox) return null;
  const mailbox = mailboxes.find((mb) => mb.id === selectedMailbox);
  if (!mailbox) return null;
  return {
    jmapMailboxId: mailbox.originalId || mailbox.id,
    accountId: mailbox.isShared ? mailbox.accountId : undefined,
  };
}

async function doTabsRefreshCounts(): Promise<Record<string, number>> {
  const client = requireClient();
  const resolved = resolveSelectedMailboxForQuery();
  if (!resolved) return {};
  await useMessageListTabsStore.getState().refreshCounts(client, resolved.jmapMailboxId, resolved.accountId);
  return useMessageListTabsStore.getState().tabCounts;
}

async function doTabsCategorize(plugin: InstalledPlugin, emailIds: unknown, tabId: unknown): Promise<boolean> {
  if (!Array.isArray(emailIds) || emailIds.some((id) => typeof id !== 'string')) {
    throw new Error('tabs.categorize: emailIds must be a string array');
  }
  if (typeof tabId !== 'string') throw new Error('tabs.categorize: tabId must be a string');
  const client = requireClient();
  const moved = await useMessageListTabsStore.getState().categorizeEmails(client, emailIds as string[], tabIdFrom(plugin.id, tabId));
  if (moved) void doTabsRefreshCounts().catch(() => { /* counts refresh is best-effort */ });
  return moved;
}

// ─── Message-list search ──────────────────────────────────────

const MAX_SEARCH_LABEL_LENGTH = 64;

type PluginFilter = NonNullable<typeof DEFAULT_SEARCH_FILTERS.pluginFilter>;

/** Puts a plugin's search in place of the current one, under its label or the plugin's name. */
async function showSearch(plugin: InstalledPlugin, rawLabel: string | undefined, search: Pick<PluginFilter, 'filter' | 'emails'>): Promise<void> {
  const label = (rawLabel?.trim() || displayName(plugin)).slice(0, MAX_SEARCH_LABEL_LENGTH);

  const client = requireClient();
  const store = frontMailView().getState();
  store.setSearchQuery('');
  store.setSearchFilters({
    ...DEFAULT_SEARCH_FILTERS,
    pluginFilter: { pluginId: plugin.id, label, ...search },
  });
  await store.advancedSearch(client);
}

/**
 * Run a plugin's JMAP Email filter as the message-list search (#1024). It
 * replaces the current search like a user's search does, keeps the scope
 * picked in the search panel, and shows up as a removable chip.
 */
async function doSearchRun(plugin: InstalledPlugin, query: unknown, options: unknown): Promise<void> {
  const filter = normalizePluginFilter('search.run: query', query);
  if (Object.keys(filter).length === 0) throw new Error('search.run: query must not be empty');
  const rawLabel = options && typeof options === 'object' ? (options as { label?: unknown }).label : undefined;
  if (rawLabel !== undefined && typeof rawLabel !== 'string') {
    throw new Error('search.run: label must be a string');
  }
  await showSearch(plugin, rawLabel, { filter });
}

/** Most messages a plugin may put in the list at once (#954): a list a person reads. */
export const MAX_PLUGIN_LISTED_EMAILS = 200;

/**
 * Show the messages a plugin found itself as the message list (#954), under
 * a chip with its label, in place of any search. Each entry is an id, or
 * `{ id, accountId }` for a message of a shared or team account. The list
 * reads them with the user's own login, so a plugin can't show a message the
 * user couldn't open; ones the server doesn't have are left out. The user's
 * own search, a filter or another folder replaces it.
 */
async function doSearchShowMessages(plugin: InstalledPlugin, emails: unknown, options: unknown): Promise<void> {
  const method = 'search.showMessages';
  if (!Array.isArray(emails)) throw new Error(`${method}: emails must be an array`);
  if (emails.length > MAX_PLUGIN_LISTED_EMAILS) throw new Error(`${method}: at most ${MAX_PLUGIN_LISTED_EMAILS} messages`);
  const seen = new Set<string>();
  const listed: PluginListedEmail[] = [];
  for (const entry of emails) {
    const data = typeof entry === 'string' ? { id: entry } : readObject(entry, method, 'email', ['id', 'accountId']);
    const id = readId(data.id, method);
    const accountId = data.accountId === undefined ? undefined : readId(data.accountId, method, 'accountId');
    const key = `${accountId ?? ''}/${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    listed.push(accountId ? { id, accountId } : { id });
  }
  const rawLabel = readObject(options, method, 'options', ['label'], true).label;
  if (rawLabel !== undefined && typeof rawLabel !== 'string') throw new Error(`${method}: label must be a string`);
  await showSearch(plugin, rawLabel, { filter: {}, emails: listed });
}

/**
 * End the plugin's own search: its chip goes, as with the chip's ✕. Filters
 * the user added on top stay and the search runs again with them; with
 * nothing left it clears as "clear all" does, so the folder's list shows
 * again. A search the user typed or another plugin ran stays. Resolves
 * whether it ended one.
 */
async function doSearchClear(plugin: InstalledPlugin): Promise<boolean> {
  const store = frontMailView().getState();
  if (store.searchFilters.pluginFilter?.pluginId !== plugin.id) return false;
  const client = requireClient();
  store.setSearchFilters({ pluginFilter: null });
  const rest = frontMailView().getState();
  if (!rest.searchQuery.trim() && isFilterEmpty(rest.searchFilters)) rest.clearSearchFilters();
  await frontMailView().getState().advancedSearch(client);
  return true;
}

/** Each asks the server for one count per tab. */
export const TAB_COUNT_REFRESHES_PER_MINUTE = 30;

export const MESSAGE_LIST_METHODS: ApiMethods = {
  'tabs.set': {
    permission: 'ui:message-list-tabs',
    rate: { kind: 'tabs-set', max: 120 },
    run: (plugin, args) => {
      assertMayRegisterTabs(plugin, args[0] as MessageListTabsConfig);
      // validateTabsConfig (inside registerTabs) throws a developer-readable
      // error that surfaces as the api.tabs.set rejection in the sandbox.
      useMessageListTabsStore.getState().registerTabs(plugin.id, args[0] as MessageListTabsConfig);
    },
  },
  'tabs.clear': { permission: 'ui:message-list-tabs', run: (plugin) => { useMessageListTabsStore.getState().clearTabs(plugin.id); } },
  'tabs.getState': {
    permission: 'ui:message-list-tabs',
    run: (plugin) => {
      const { tabs, activeTabId, tabCounts } = useMessageListTabsStore.getState();
      return { tabs: tabsFor(plugin, tabs), activeTabId: activeTabId && tabIdFor(plugin.id, activeTabId), tabCounts: tabCountsFor(plugin, tabCounts, tabs) };
    },
  },
  'tabs.refreshCounts': {
    permission: 'ui:message-list-tabs',
    rate: { kind: 'tabs-counts', max: TAB_COUNT_REFRESHES_PER_MINUTE },
    run: async (plugin) => {
      const counts = await doTabsRefreshCounts();
      return tabCountsFor(plugin, counts, useMessageListTabsStore.getState().tabs);
    },
  },
  // categorize rewrites message keywords, so it needs the write permission
  // (a tabs-only plugin can still render tabs without it).
  'tabs.categorize': { permission: 'email:write', rate: WRITE_RATES.keywords, run: (plugin, args) => doTabsCategorize(plugin, args[0], args[1]) },
  // The plugin never sees the results, but it decides which messages the
  // list shows.
  'search.run': { permission: 'email:read', run: (plugin, args) => doSearchRun(plugin, args[0], args[1]) },
  'search.clear': { permission: 'email:read', run: (plugin) => doSearchClear(plugin) },
  'search.showMessages': { permission: 'email:read', run: (plugin, args) => doSearchShowMessages(plugin, args[0], args[1]) },
};
