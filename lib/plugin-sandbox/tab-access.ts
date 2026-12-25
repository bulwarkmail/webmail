/**
 * What a plugin gets of the inbox tabs by its permissions.
 * `ui:message-list-tabs` alone means tabs by keyword and folder role, as the
 * consent dialog says. A tab that searches senders, subjects, text or
 * headers, and a count of what such a search finds, says something about the
 * mail itself, so those need `email:read`.
 */
import type { InstalledPlugin, MessageListTab, MessageListTabsConfig } from '../plugin-types';
import { resolveTabFilter, tabIdFor } from '@/stores/message-list-tabs-store';
import { pluginHasPermission } from './permissions';

/** Conditions on a message's marks. Whatever is not named here reads the message. */
const KEYWORD_CONDITIONS: ReadonlySet<string> = new Set([
  'hasKeyword', 'notKeyword', 'allInThreadHaveKeyword', 'someInThreadHaveKeyword', 'noneInThreadHaveKeyword',
]);

/** Whether a JMAP filter looks at keywords and nothing else, at any depth. */
export function filtersByKeywordOnly(filter: unknown): boolean {
  const stack: unknown[] = [filter];
  while (stack.length > 0) {
    const node = stack.pop();
    if (typeof node !== 'object' || node === null || Array.isArray(node)) return false;
    if ('operator' in node) {
      const { operator: _operator, conditions, ...rest } = node as { operator: unknown; conditions?: unknown };
      void _operator;
      if (!Array.isArray(conditions) || Object.keys(rest).length > 0) return false;
      stack.push(...conditions);
    } else if (!Object.keys(node).every((key) => KEYWORD_CONDITIONS.has(key))) {
      return false;
    }
  }
  return true;
}

/** Refuses tabs that search mail for a plugin that may not read it. */
export function assertMayRegisterTabs(plugin: InstalledPlugin, config: MessageListTabsConfig): void {
  if (pluginHasPermission(plugin, 'email:read') || !Array.isArray(config?.tabs)) return;
  const searching = config.tabs.find((tab) => tab?.query !== undefined && !filtersByKeywordOnly(tab.query));
  if (searching) {
    throw new Error(`Plugin "${plugin.id}" lacks permission "email:read": tabs.set: the query of tab "${String(searching.id).slice(0, 32)}" searches the mail itself. Without it a tab may only filter by keyword.`);
  }
}

/** The tabs as `plugin` may see them: another plugin's searches can hold addresses and words. */
export function tabsFor(plugin: InstalledPlugin, tabs: MessageListTab[]): MessageListTab[] {
  const readsMail = pluginHasPermission(plugin, 'email:read');
  return tabs.map((listed) => {
    const id = tabIdFor(plugin.id, listed.id);
    const tab = id === listed.id ? listed : { ...listed, id };
    if (readsMail || !tab.query || filtersByKeywordOnly(tab.query)) return tab;
    const { query: _query, ...rest } = tab;
    void _query;
    return rest;
  });
}

/** The unread counts `plugin` may see: without `email:read`, those of tabs that go by keywords. */
export function tabCountsFor(plugin: InstalledPlugin, counts: Record<string, number>, tabs: MessageListTab[]): Record<string, number> {
  const readsMail = pluginHasPermission(plugin, 'email:read');
  return Object.fromEntries(Object.entries(counts).filter(([id]) => {
    if (readsMail) return true;
    const tab = tabs.find((t) => t.id === id);
    if (!tab) return false;
    // The rest tab counts what no other tab matches, so it says as much as they do.
    const filter = resolveTabFilter(tab, tabs);
    return filter === null || filtersByKeywordOnly(filter);
  }).map(([id, count]) => [tabIdFor(plugin.id, id), count]));
}
