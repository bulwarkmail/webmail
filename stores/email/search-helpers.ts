import type { Email, Mailbox } from "@/lib/jmap/types";
import type { SearchEmailsResult } from "@/lib/jmap/client-interface";
import { DEFAULT_SEARCH_FILTERS, isFilterEmpty, sanitizeOlderThan, type SearchFilters } from "@/lib/jmap/search-utils";
import type { DeferredSnippetBatch } from "@/lib/search-snippet";
import { emailHooks } from "@/lib/plugin-hooks";
import { defaultSearchScopeFor, isAllFoldersSearchScope, SEARCH_SCOPE_ALL_FOLDERS } from "@/lib/search-scope-folders";
import type { AcrossAccountsSearchOptions } from "@/lib/unified-mailbox";
import { getEffectiveTimeZone } from "@/lib/timezone";
import { useSettingsStore } from "@/stores/settings-store";
import type { EmailStore, StoreGet } from "@/stores/email/types";

/** The reference clock and time zone captured when a search's first page ran. */
export interface SearchTime {
  now: Date;
  timeZone: string;
}

interface PinnedSearchTime extends SearchTime {
  filters: SearchFilters;
  query: string;
  mailboxId: string;
  viewToken: number;
}

const pinnedSearchTimes = new WeakMap<StoreGet, PinnedSearchTime>();

/** Captures the current instant and effective time zone for the running search so paging and refreshes use the same cutoff. */
export function pinSearchTime(get: StoreGet): SearchTime {
  const { searchFilters, searchQuery, searchMailboxId, viewToken } = get();
  const time: SearchTime = { now: new Date(), timeZone: getEffectiveTimeZone() };
  pinnedSearchTimes.set(get, {
    ...time,
    filters: searchFilters,
    query: searchQuery,
    mailboxId: searchMailboxId,
    viewToken,
  });
  return time;
}

/** Returns the reference time pinned by the search's first page, or captures a fresh one if the search changed. */
export function searchTimeFor(get: StoreGet): SearchTime {
  const pinned = pinnedSearchTimes.get(get);
  const { searchFilters, searchQuery, searchMailboxId, viewToken } = get();
  if (
    pinned &&
    pinned.filters === searchFilters &&
    pinned.query === searchQuery &&
    pinned.mailboxId === searchMailboxId &&
    pinned.viewToken === viewToken
  ) {
    return { now: pinned.now, timeZone: pinned.timeZone };
  }
  return { now: new Date(), timeZone: getEffectiveTimeZone() };
}

/** Let plugins change a search before it runs (onSearch); keeps what they return only when it is usable. */
export async function transformSearch(query: string, filters: SearchFilters): Promise<{ query: string; filters: SearchFilters }> {
  const out = await emailHooks.onSearch.transform({ query, filters: { ...filters } }) as { query?: unknown; filters?: unknown } | null;
  if (!out?.filters || typeof out.filters !== 'object') {
    return { query: typeof out?.query === 'string' ? out.query : query, filters };
  }
  const merged: SearchFilters = { ...DEFAULT_SEARCH_FILTERS, ...(out.filters as Partial<SearchFilters>) };
  merged.olderThan = sanitizeOlderThan(merged.olderThan);
  const olderChanged = merged.olderThan?.value !== filters.olderThan?.value || merged.olderThan?.unit !== filters.olderThan?.unit;
  if (merged.olderThan && (olderChanged || (!merged.dateAfter && !merged.dateBefore))) {
    merged.dateAfter = "";
    merged.dateBefore = "";
  } else if (merged.dateAfter || merged.dateBefore) {
    merged.olderThan = null;
  }
  return {
    query: typeof out?.query === 'string' ? out.query : query,
    filters: merged,
  };
}

/** The search scope `openMailboxId` starts with under the user's "Search in" setting (#1485). */
export function currentSearchScopeDefault(mailboxes: Mailbox[], openMailboxId: string | null | undefined): string {
  return defaultSearchScopeFor(mailboxes, openMailboxId, useSettingsStore.getState().searchDefaultScope);
}

/**
 * Whether a search is running under a folder-less scope (the default "All
 * folders except Spam and Trash" or "All folders", see
 * isAllFoldersSearchScope) of the standard (non-unified) list. Those scopes
 * span the folders of the own account AND of the group/shared accounts this
 * login reaches, so the search fans out like a tag view and stamps its hits
 * with their source account (#1082). A search scoped to one folder stays
 * single-account.
 */
export function isUnscopedSearchActive(
  s: Pick<EmailStore, 'isUnifiedView' | 'searchMailboxId' | 'searchQuery' | 'searchFilters'>,
): boolean {
  return !s.isUnifiedView && isAllFoldersSearchScope(s.searchMailboxId) && (!!s.searchQuery || !isFilterEmpty(s.searchFilters));
}

/** A single-account search result with its deferred snippets in fan-out shape. */
export function withSnippetBatches(
  result: SearchEmailsResult,
): Omit<SearchEmailsResult, 'snippets'> & { snippets?: Promise<DeferredSnippetBatch[]> } {
  const { snippets, ...rest } = result;
  return snippets ? { ...rest, snippets: snippets.then((list) => (list ? [{ list }] : [])) } : rest;
}

/**
 * The fan-out options of a folder-less search scope: only "All folders"
 * searches Trash and Junk, the default scope ("") leaves them out.
 */
export function acrossAccountsSearchOptions(searchMailboxId: string): AcrossAccountsSearchOptions {
  return { excludeTrashAndJunk: searchMailboxId !== SEARCH_SCOPE_ALL_FOLDERS };
}

/** Most message ids a plugin may add to one search through onSearchResults. */
const MAX_PLUGIN_SEARCH_IDS = 100;

export async function pluginSearchResultIds(query: string, filters: unknown, emails: Email[]): Promise<string[]> {
  if (emailHooks.onSearchResults.size === 0) return [];
  const shown = new Set(emails.map((e) => e.id));
  const ids = await emailHooks.onSearchResults.transform([] as string[], { query, filters, emailIds: [...shown] });
  if (!Array.isArray(ids)) return [];
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length < 256 && !shown.has(id)))]
    .slice(0, MAX_PLUGIN_SEARCH_IDS);
}
