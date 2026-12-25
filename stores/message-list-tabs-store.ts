import { KEYWORD_DRAFT, KEYWORD_FLAGGED, KEYWORD_SEEN } from "@/lib/jmap/patch-pointer";
// Host-side registry for plugin-provided message-list category tabs
// (Gmail-style Primary / Promotions / Social / Updates).
//
// Plugins register tab DEFINITIONS via `api.tabs.set(config)`; this store
// merges them, tracks the active tab, and resolves the JMAP filter fragment
// the email store ANDs into the mailbox Email/query. Tabs are search-first:
// a tab's `query` is evaluated server-side at view time (no mail mutation);
// `keyword` tabs filter via hasKeyword for durable Sieve-assigned categories.
// The tab strip itself renders natively (components/email/message-list-tabs.tsx)
// — no plugin iframe involved, per the core contract in lib/plugin-types.ts.

import { create } from 'zustand';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { MessageListTab, MessageListTabsConfig } from '@/lib/plugin-types';
import { MAX_MESSAGE_LIST_TABS } from '@/lib/plugin-types';
import { messageListTabHooks } from '@/lib/plugin-hooks';
import { keywordPointer } from '@/lib/jmap/patch-pointer';
import { jmapErrorFailedIds } from '@/lib/jmap/core/errors';
import { SERVER_SET_KEYWORDS } from '@/lib/jmap/server-keywords';
import { normalizePluginFilter } from '@/lib/jmap/search-utils';
import { emailKeyFor } from '@/lib/thread-utils';
import { resolveKeywordActionContext } from '@/stores/email/routing';
import { emailState, setEmailState } from '@/stores/email/store-handle';

// ─── Validation ──────────────────────────────────────────────

// System keywords a tab may never claim: filtering the inbox by these would
// hijack read/star/pin semantics, moving mail between tabs would add and
// remove the server's own attachment keywords (flipping `hasAttachment`), and
// `$label:` keywords belong to user tags.
const RESERVED_KEYWORDS = new Set([
  KEYWORD_SEEN, KEYWORD_FLAGGED, KEYWORD_DRAFT, '$answered', '$forwarded',
  '$recent', '$junk', '$notjunk', '$phishing', '$pinned',
  ...SERVER_SET_KEYWORDS,
]);

const TAB_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/i;
// RFC 5788 keyword syntax, conservatively narrowed. Keywords are matched
// case-insensitively by IMAP servers, so we lowercase on normalization.
const KEYWORD_RE = /^\$[a-z0-9][a-z0-9_.-]{0,63}$/;

function validateTabQuery(tabId: string, query: unknown): Record<string, unknown> {
  return normalizePluginFilter(`tabs.set: tab "${tabId}" query`, query);
}

/**
 * Validate and normalize a plugin-supplied tabs config. Throws with a
 * developer-readable message on any violation (surfaces as the api.tabs.set
 * promise rejection inside the plugin sandbox).
 */
export function validateTabsConfig(config: MessageListTabsConfig): MessageListTabsConfig {
  if (!config || !Array.isArray(config.tabs)) throw new Error('tabs.set: config.tabs must be an array');
  if (config.tabs.length < 2) throw new Error('tabs.set: at least 2 tabs required');
  if (config.tabs.length > MAX_MESSAGE_LIST_TABS) throw new Error(`tabs.set: at most ${MAX_MESSAGE_LIST_TABS} tabs allowed`);

  const ids = new Set<string>();
  let defaults = 0;
  const tabs: MessageListTab[] = config.tabs.map((t) => {
    if (!t || typeof t.id !== 'string' || !TAB_ID_RE.test(t.id)) {
      throw new Error(`tabs.set: invalid tab id "${String(t?.id)}"`);
    }
    if (ids.has(t.id)) throw new Error(`tabs.set: duplicate tab id "${t.id}"`);
    ids.add(t.id);
    if (typeof t.label !== 'string' || !t.label.trim() || t.label.length > 40) {
      throw new Error(`tabs.set: tab "${t.id}" needs a label (max 40 chars)`);
    }

    const query = t.query !== undefined ? validateTabQuery(t.id, t.query) : undefined;

    let keyword: string | null | undefined = undefined;
    if (t.keyword !== null && t.keyword !== undefined) {
      keyword = String(t.keyword).toLowerCase();
      if (!KEYWORD_RE.test(keyword)) {
        throw new Error(`tabs.set: tab "${t.id}" keyword "${t.keyword}" is not a valid JMAP keyword (must match ${KEYWORD_RE})`);
      }
      if (RESERVED_KEYWORDS.has(keyword) || keyword.startsWith('$label')) {
        throw new Error(`tabs.set: tab "${t.id}" may not use reserved keyword "${keyword}"`);
      }
    }
    if (!query && !keyword) defaults++;

    return {
      id: t.id,
      label: t.label.trim(),
      query,
      keyword: keyword ?? null,
      icon: typeof t.icon === 'string' ? t.icon.slice(0, 40) : undefined,
      color: typeof t.color === 'string' ? t.color.slice(0, 40) : undefined,
      order: typeof t.order === 'number' && Number.isFinite(t.order) ? t.order : 100,
      showUnreadBadge: t.showUnreadBadge !== false,
    };
  });
  if (defaults > 1) throw new Error('tabs.set: at most one default tab (no query, no keyword) allowed');

  const mailboxRoles = Array.isArray(config.mailboxRoles) && config.mailboxRoles.length > 0
    ? config.mailboxRoles.filter((r): r is string => typeof r === 'string').map((r) => r.toLowerCase())
    : ['inbox'];

  return { tabs, mailboxRoles };
}

// ─── Filter resolution ───────────────────────────────────────

function isDefaultTab(tab: MessageListTab): boolean {
  return !tab.query && !tab.keyword;
}

/** The JMAP filter fragment that positively selects a (non-default) tab. */
function positiveFragment(tab: MessageListTab): Record<string, unknown> | null {
  if (tab.query) return tab.query;
  if (tab.keyword) return { hasKeyword: tab.keyword };
  return null;
}

/**
 * Resolve the filter fragment for one tab in the context of all tabs.
 * Default tab = NOT(every other tab's positive fragment) — RFC 8620 §5.5:
 * a NOT FilterOperator is true iff none of its conditions match.
 */
export function resolveTabFilter(tab: MessageListTab, allTabs: MessageListTab[]): Record<string, unknown> | null {
  const positive = positiveFragment(tab);
  if (positive) return positive;
  const others = allTabs
    .filter((t) => t.id !== tab.id)
    .map(positiveFragment)
    .filter((f): f is Record<string, unknown> => !!f);
  return others.length > 0 ? { operator: 'NOT', conditions: others } : null;
}

// ─── Tab ids ─────────────────────────────────────────────────

// A tab is listed under the id its plugin gave it, unless a plugin that
// registered earlier has one of that id: then as "<plugin>/<id>". A tab id
// holds no slash itself (TAB_ID_RE).

type Registrations = Record<string, MessageListTabsConfig>;

const hasTab = (config: MessageListTabsConfig | undefined, id: string) => !!config?.tabs.some((t) => t.id === id);

/** The plugin that has the plain id. */
function plainOwner(registrations: Registrations, id: string): string | undefined {
  return Object.keys(registrations).find((pluginId) => hasTab(registrations[pluginId], id));
}

function listedId(registrations: Registrations, pluginId: string, id: string): string {
  return plainOwner(registrations, id) === pluginId ? id : `${pluginId}/${id}`;
}

/** The plugin and its own id behind a listed id. */
function tabOf(registrations: Registrations, listed: string): { pluginId: string; id: string } | null {
  const slash = listed.lastIndexOf('/');
  if (slash >= 0) return { pluginId: listed.slice(0, slash), id: listed.slice(slash + 1) };
  const pluginId = plainOwner(registrations, listed);
  return pluginId === undefined ? null : { pluginId, id: listed };
}

/** A listed id as `pluginId` knows it: its own tabs by the ids it gave them, another's of the same id by its plugin. */
export function tabIdFor(pluginId: string, listed: string): string {
  const { registrations } = useMessageListTabsStore.getState();
  const tab = tabOf(registrations, listed);
  if (!tab) return listed;
  if (tab.pluginId === pluginId) return tab.id;
  return hasTab(registrations[pluginId], tab.id) ? `${tab.pluginId}/${tab.id}` : listed;
}

/** The listed id `pluginId` means by `id` (see tabIdFor). */
export function tabIdFrom(pluginId: string, id: string): string {
  const { registrations } = useMessageListTabsStore.getState();
  if (hasTab(registrations[pluginId], id)) return listedId(registrations, pluginId, id);
  const tab = tabOf(registrations, id);
  return tab && hasTab(registrations[tab.pluginId], tab.id) ? listedId(registrations, tab.pluginId, tab.id) : id;
}

// ─── Store ───────────────────────────────────────────────────

interface MessageListTabsStore {
  /** pluginId → validated config. */
  registrations: Record<string, MessageListTabsConfig>;
  /** Merged, order-sorted tabs across all registrations. */
  tabs: MessageListTab[];
  /** Union of mailbox roles the strip is enabled for (lowercase). */
  mailboxRoles: string[];
  activeTabId: string | null;
  /** tabId → unread count for the current mailbox. */
  tabCounts: Record<string, number>;
  isCountsLoading: boolean;

  registerTabs: (pluginId: string, config: MessageListTabsConfig) => void;
  clearTabs: (pluginId: string) => void;
  setActiveTab: (tabId: string, mailboxId: string | null) => void;
  /**
   * JMAP filter fragment for the active tab (to AND into the mailbox query),
   * or null when tabs don't apply to this mailbox role.
   */
  getCategoryFilter: (mailboxRole: string | null | undefined) => Record<string, unknown> | null;
  /** True when the strip should render for this mailbox role. */
  isEnabledForRole: (mailboxRole: string | null | undefined) => boolean;
  refreshCounts: (client: IJMAPClient, jmapMailboxId: string, accountId?: string) => Promise<void>;
  /**
   * Move messages to a keyword-based (or default) tab: patches category
   * keywords via Email/set, updates the visible list optimistically, and
   * fires the categorize hooks. Returns false when a plugin intercept
   * cancelled the move or the target tab is search-based.
   */
  categorizeEmails: (client: IJMAPClient, emailIds: string[], toTabId: string) => Promise<boolean>;
}

function mergeRegistrations(registrations: Record<string, MessageListTabsConfig>): {
  tabs: MessageListTab[];
  mailboxRoles: string[];
} {
  const tabs: MessageListTab[] = [];
  const roles = new Set<string>();
  let haveDefault = false;
  const sorted = Object.entries(registrations)
    .flatMap(([pluginId, cfg]) => {
      for (const r of cfg.mailboxRoles ?? ['inbox']) roles.add(r);
      return cfg.tabs.map((tab) => ({ ...tab, id: listedId(registrations, pluginId, tab.id) }));
    })
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  for (const tab of sorted) {
    // Across plugins, only the first default tab (by order) survives — two
    // "everything else" buckets can't both be right.
    if (isDefaultTab(tab)) {
      if (haveDefault) continue;
      haveDefault = true;
    }
    tabs.push(tab);
  }
  return { tabs, mailboxRoles: [...roles] };
}

/** The chosen tab after the registrations changed from `before`, also when it is listed under another id now. */
function pickActiveTab(tabs: MessageListTab[], chosen: string | null, before: Registrations, now: Registrations): string | null {
  const tab = chosen === null ? null : tabOf(before, chosen);
  const prevActive = tab ? listedId(now, tab.pluginId, tab.id) : chosen;
  if (tabs.some((t) => t.id === prevActive)) return prevActive;
  return (tabs.find(isDefaultTab) ?? tabs[0])?.id ?? null;
}

export const useMessageListTabsStore = create<MessageListTabsStore>()((set, get) => ({
  registrations: {},
  tabs: [],
  mailboxRoles: [],
  activeTabId: null,
  tabCounts: {},
  isCountsLoading: false,

  registerTabs: (pluginId, config) => {
    const validated = validateTabsConfig(config);
    const registrations = { ...get().registrations, [pluginId]: validated };
    const merged = mergeRegistrations(registrations);
    set({ registrations, ...merged, activeTabId: pickActiveTab(merged.tabs, get().activeTabId, get().registrations, registrations) });
    void messageListTabHooks.onTabsChange.emit(merged.tabs);
  },

  clearTabs: (pluginId) => {
    if (!(pluginId in get().registrations)) return;
    const registrations = { ...get().registrations };
    delete registrations[pluginId];
    const merged = mergeRegistrations(registrations);
    set({
      registrations,
      ...merged,
      activeTabId: pickActiveTab(merged.tabs, get().activeTabId, get().registrations, registrations),
      ...(merged.tabs.length === 0 ? { tabCounts: {} } : {}),
    });
    void messageListTabHooks.onTabsChange.emit(merged.tabs);
  },

  setActiveTab: (tabId, mailboxId) => {
    const { tabs, activeTabId } = get();
    if (!tabs.some((t) => t.id === tabId) || tabId === activeTabId) return;
    set({ activeTabId: tabId });
    void messageListTabHooks.onTabActivate.emit({ tabId, previousTabId: activeTabId, mailboxId });
  },

  isEnabledForRole: (mailboxRole) => {
    const { tabs, mailboxRoles } = get();
    return tabs.length > 0 && !!mailboxRole && mailboxRoles.includes(mailboxRole.toLowerCase());
  },

  getCategoryFilter: (mailboxRole) => {
    const { tabs, activeTabId } = get();
    if (!get().isEnabledForRole(mailboxRole)) return null;
    const active = tabs.find((t) => t.id === activeTabId) ?? tabs.find(isDefaultTab) ?? tabs[0];
    if (!active) return null;
    return resolveTabFilter(active, tabs);
  },

  refreshCounts: async (client, jmapMailboxId, accountId) => {
    const { tabs } = get();
    if (tabs.length === 0) return;
    set({ isCountsLoading: true });
    try {
      const counts = await client.getCategoryUnreadCounts(
        jmapMailboxId,
        tabs.map((t) => ({ id: t.id, filter: resolveTabFilter(t, tabs) })),
        accountId,
      );
      set({ tabCounts: counts, isCountsLoading: false });
      void messageListTabHooks.onTabCountsRefresh.emit(counts);
    } catch (err) {
      console.error('Failed to refresh category tab counts:', err);
      set({ isCountsLoading: false });
    }
  },

  categorizeEmails: async (client, emailIds, toTabId) => {
    const { tabs } = get();
    const target = tabs.find((t) => t.id === toTabId);
    if (!target || emailIds.length === 0) return false;
    // Search-based tabs derive membership from their query — there is no
    // keyword to write. The owning plugin implements moves there by updating
    // its query (per-sender override) and re-registering.
    if (target.query) return false;

    const allKeywords = tabs.map((t) => t.keyword).filter((k): k is string => !!k);
    const keywordAdded = target.keyword ?? null;
    const keywordsRemoved = allKeywords.filter((k) => k !== keywordAdded);
    if (!keywordAdded && keywordsRemoved.length === 0) return false;

    const mail = emailState();
    // A list over several accounts can hold two messages with one id, and an
    // id is all a caller names here: never guess whose is meant.
    for (const id of emailIds) {
      const rows = new Set(mail.emails.filter((e) => e.id === id).map(emailKeyFor));
      if (rows.size > 1) throw new Error(`tabs.categorize: "${id}" names messages of several accounts in the open list; open one of their folders first`);
    }
    const affected = mail.emails.filter((e) => emailIds.includes(e.id));
    const senders = [...new Set(
      affected.flatMap((e) => (e.from ?? []).map((f) => f.email?.toLowerCase()).filter((x): x is string => !!x)),
    )];

    const ctx = { emailIds, toTabId, keywordAdded, keywordsRemoved, senders };
    const proceed = await messageListTabHooks.onBeforeEmailCategorize.intercept(ctx);
    if (!proceed) return false;

    // One PatchObject per message: drop every other category keyword, add the
    // target's (removals of absent keywords are no-ops per RFC 8620 §5.3).
    const patch: Record<string, boolean | null> = {};
    for (const k of keywordsRemoved) patch[keywordPointer(k)] = null;
    if (keywordAdded) patch[keywordPointer(keywordAdded)] = true;

    // Group by the client and JMAP account that own each message, the way the
    // email store routes its keyword writes: a listed message's `accountId`
    // is only a display reference, and a write without the owner's account id
    // lands in the login's own account (a group inbox with tabs, the unified
    // views).
    const groups = new Map<IJMAPClient, Map<string | undefined, string[]>>();
    for (const id of emailIds) {
      const { client: writeClient, accountId } = resolveKeywordActionContext(emailState, id, client);
      const byAccount = groups.get(writeClient) ?? new Map<string | undefined, string[]>();
      byAccount.set(accountId, [...(byAccount.get(accountId) ?? []), id]);
      groups.set(writeClient, byAccount);
    }
    // A refused write (a read-only shared folder; Stalwart 1.0 also refuses a
    // 101st keyword on a message) fails the move: the plugin's promise rejects
    // with the server's reason and the categorize hooks stay quiet. What the
    // server did accept still moves locally: the other accounts, and the rest
    // of a batch it refused only some messages of.
    const written: string[] = [];
    let failure: unknown = null;
    for (const [writeClient, byAccount] of groups) {
      for (const [accountId, ids] of byAccount) {
        try {
          await writeClient.batchUpdateKeywords(ids, patch, accountId);
          written.push(...ids);
        } catch (err) {
          failure ??= err;
          const refused = jmapErrorFailedIds(err);
          if (refused) written.push(...ids.filter((id) => !refused.includes(id)));
        }
      }
    }

    // Optimistic local update: fix keywords in place, and drop moved messages
    // from a keyword-filtered view they no longer belong to. (Query-based
    // active tabs are left as-is — membership there is server-derived.)
    const idSet = new Set(written);
    const activeTab = tabs.find((t) => t.id === get().activeTabId);
    const shouldDrop = !!activeTab && !activeTab.query && activeTab.id !== toTabId
      && get().isEnabledForRole(
        mail.mailboxes.find((mb) => mb.id === mail.selectedMailbox)?.role ?? null,
      );
    if (idSet.size > 0) {
      setEmailState((state) => ({
        emails: state.emails
          .map((e) => {
            if (!idSet.has(e.id)) return e;
            const keywords = { ...e.keywords };
            for (const k of keywordsRemoved) delete keywords[k];
            if (keywordAdded) keywords[keywordAdded] = true;
            return { ...e, keywords };
          })
          .filter((e) => !shouldDrop || !idSet.has(e.id)),
      }));
    }

    if (failure) throw failure;
    void messageListTabHooks.onEmailCategorize.emit(ctx);
    return true;
  },
}));
