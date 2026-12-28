// Results plugins add to an app's own search box (Files' search bar, ...)
// through that app's hook, such as onProvideFileSearchResults. This is the
// part every such hook shares: each plugin is asked on its own, its answer is
// checked and cut as the mail search's (lib/plugin-search-results.ts), and
// the entries are drawn by components/plugins/plugin-app-search-results.tsx,
// where a click opens what the entry names when the app can, and otherwise
// goes back to the plugin that gave the entry as onAction. Each app keeps its
// own hook, permission, surface and the field naming what it opens (Files:
// `file`); only this core is shared.

import { checkSearchResults, MAX_RESULTS_PER_PLUGIN, text } from './plugin-search-results';

/** ms a plugin may take before a results block holds its place for the entries to come (mail's and the apps'). */
export const PENDING_GRACE_MS = 300;

/** An entry as the host keeps it: checked, with the plugin that gave it. */
export interface ProvidedAppSearchResult {
  pluginId: string;
  /** Unique among the plugin's entries for this search; comes back as actionId. */
  key: string;
  title: string;
  /** `<mark>` around what matched, everything else escaped, as a mail result's. */
  snippet: string;
  /** Group heading; the plugin's name when missing. */
  source?: string;
  /** Where the entry is, e.g. a file's folder; plain text, one line. */
  location?: string;
}

interface ResultGroup<R> {
  id: string;
  heading: string;
  results: R[];
}

/** One group per plugin and source, in the order the entries came. */
export function groupPluginResults<R extends ProvidedAppSearchResult>(results: R[], pluginName: (id: string) => string): ResultGroup<R>[] {
  const groups = new Map<string, ResultGroup<R>>();
  for (const r of results) {
    const id = `${r.pluginId}\u0000${r.source ?? ""}`;
    let group = groups.get(id);
    if (!group) {
      group = { id, heading: r.source ?? pluginName(r.pluginId), results: [] };
      groups.set(id, group);
    }
    group.results.push(r);
  }
  return [...groups.values()];
}

/**
 * An app's search hook as the core asks it: how many plugins answer, asking
 * each of them on its own with `[]` and a context (the app's bus's
 * HookBus.collect), and checking one plugin's answer into the app's entries
 * (checkAppSearchResults with what the app's entries carry beside).
 */
export interface AppSearchHook<R extends ProvidedAppSearchResult = ProvidedAppSearchResult> {
  readonly size: number;
  ask(context: object): { pluginId: string; answer: Promise<{ value: unknown } | null> }[];
  check(pluginId: string, value: unknown): R[];
}

const MAX_LOCATION = 200;

/**
 * One plugin's answer, checked as a mail search's (key, title, snippet with
 * its marks, source, keys unique, at most MAX_RESULTS_PER_PLUGIN), plus a
 * one-line location and what `extra` reads from the entry: the field naming
 * what the app opens, checked by the app, which drops the field, not the
 * entry, when it is bad. What only a mail result carries (a message, a
 * sender, a date, a score) is dropped.
 */
export function checkAppSearchResults<E extends object = object>(
  pluginId: string,
  value: unknown,
  extra: (entry: Record<string, unknown>) => E = () => ({}) as E,
): (ProvidedAppSearchResult & E)[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: (ProvidedAppSearchResult & E)[] = [];
  for (const raw of value) {
    if (out.length >= MAX_RESULTS_PER_PLUGIN) break;
    const [checked] = checkSearchResults(pluginId, [raw]);
    if (!checked || seen.has(checked.key)) continue;
    seen.add(checked.key);
    const entry = raw as Record<string, unknown>;
    const { key, title, snippet, source } = checked;
    const location = text(entry.location, MAX_LOCATION);
    out.push({
      pluginId, key, title, snippet,
      ...(source ? { source } : {}),
      ...(location ? { location } : {}),
      ...extra(entry),
    });
  }
  return out;
}

/**
 * Ask every plugin on an app's search hook, each with `[]` and `context`.
 * Returns the plugins asked, in their order; each answer goes to `onAnswer`
 * as it comes, checked by the hook (empty for a plugin that throws or runs
 * out of time), so a slow plugin keeps no other waiting.
 */
export function provideAppSearchResults<R extends ProvidedAppSearchResult>(
  hook: AppSearchHook<R>,
  context: object,
  onAnswer: (pluginId: string, results: R[]) => void,
): string[] {
  if (hook.size === 0) return [];
  const asked = hook.ask(context);
  for (const { pluginId, answer } of asked) {
    void answer.then((given) => onAnswer(pluginId, given ? hook.check(pluginId, given.value) : []));
  }
  return asked.map(({ pluginId }) => pluginId);
}
