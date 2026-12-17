"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons";
import { SearchSnippetText } from "@/components/email/search-snippet-text";
import { runPluginAction } from "@/lib/plugin-sandbox/actions";
import {
  PENDING_GRACE_MS,
  provideAppSearchResults,
  type AppSearchHook,
  type ProvidedAppSearchResult,
} from "@/lib/plugin-app-search-results";
import { usePluginStore } from "@/stores/plugin-store";
import { displayName } from '@/lib/plugin-sandbox/plugin-display';

/**
 * ms an app's search box must rest before plugins are asked. The app filters
 * what it has at every key; a plugin's search goes to a server, so it waits
 * for the word.
 */
export const APP_SEARCH_PAUSE_MS = 300;

interface AppSearchState<R> {
  /** The scope the entries are for (Files: the open folder). */
  scope: string;
  /** The text the state is for: what was last asked, or is being waited for. */
  text: string;
  results: R[];
  pending: boolean;
}

const CLEARED: AppSearchState<never> = { scope: "", text: "", results: [], pending: false };

/**
 * Plugins' results on an app's search hook for what is typed in its search
 * box, asked once the box rests for APP_SEARCH_PAUSE_MS with `[]` and
 * `{ query, ...context }`. Each plugin's entries arrive as it answers;
 * `pending` from the first key until every plugin asked has answered, so the
 * app does not say "nothing matches" before they have. While the text
 * changes, the entries already shown stay until the first answer to the new
 * text: no flicker at every key. A new `scope` (Files: another folder) clears
 * them at once, as they name what is no longer on screen. An answer to a text
 * or scope since left is dropped. Nothing is asked while `enabled` is false or
 * the box is empty.
 */
export function usePluginAppSearchResults<R extends ProvidedAppSearchResult>(
  hook: AppSearchHook<R>,
  query: string,
  scope: string,
  context: object,
  enabled: boolean,
): { results: R[]; pending: boolean } {
  const [state, setState] = useState<AppSearchState<R>>(CLEARED);
  const text = enabled ? query.trim() : "";
  // The context the scope stands for, as it is when the box has rested.
  const contextRef = useRef(context);
  contextRef.current = context;
  useEffect(() => {
    if (!text || hook.size === 0) {
      // Nothing asked for this text, and recorded so: a plugin that starts
      // answering later does not leave the render below pending on it.
      setState((s) =>
        s.results.length === 0 && !s.pending && s.text === text && s.scope === scope
          ? s
          : { scope, text, results: [], pending: false },
      );
      return;
    }
    // Held while the box rests: the entries stay for the same scope, never for another.
    setState((s) => ({ scope, text, results: s.scope === scope ? s.results : [], pending: true }));
    let live = true;
    const timer = setTimeout(() => {
      const answers = new Map<string, R[]>();
      let asked: string[] = [];
      asked = provideAppSearchResults(hook, { query: text, ...contextRef.current }, (pluginId, results) => {
        if (!live) return;
        answers.set(pluginId, results);
        setState({
          scope,
          text,
          results: asked.flatMap((p) => answers.get(p) ?? []),
          pending: asked.some((p) => !answers.has(p)),
        });
      });
      if (asked.length === 0) setState({ scope, text, results: [], pending: false });
    }, APP_SEARCH_PAUSE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [hook, text, scope]);
  // The render in which the text or scope changes comes before the effect
  // above: it is already pending (the app must not say "nothing matches" for
  // that one frame), with the old entries only for the same scope. No text:
  // nothing, at once.
  if (!text || hook.size === 0) return state.results.length === 0 && !state.pending ? state : CLEARED;
  if (state.text !== text || state.scope !== scope) {
    return { results: state.scope === scope ? state.results : [], pending: true };
  }
  return state;
}

interface Group<R> {
  id: string;
  heading: string;
  results: R[];
}

/** One group per plugin and source, in the order the entries came. */
function groupResults<R extends ProvidedAppSearchResult>(results: R[], pluginName: (id: string) => string): Group<R>[] {
  const groups = new Map<string, Group<R>>();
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

/** Whether a plugin asked has taken longer than PENDING_GRACE_MS. */
function useSlow(pending: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!pending) return;
    const timer = setTimeout(() => setSlow(true), PENDING_GRACE_MS);
    return () => clearTimeout(timer);
  }, [pending]);
  return slow;
}

interface PluginAppSearchResultsProps<R> {
  /** The data surface a click reaches the plugin on, as onAction (Files: "file-search-results"). */
  surface: string;
  results: R[];
  pending: boolean;
  /** onAction's context beside the entry's key: the query and the app's scope. */
  context: Record<string, unknown>;
  /**
   * Opens what the entry names (Files: its `file`) as the app opens its own,
   * and says so; false when the entry names nothing the app opens for the
   * user. Without it, or when it gives false, a click is onAction.
   */
  onOpen?: (result: R) => boolean;
}

/**
 * The entries plugins returned for an app's search box, above the app's own
 * list: one section per plugin and source, each entry its title, location and
 * snippet. A click opens what the entry names when the app can (`onOpen`);
 * any other goes back to the plugin that gave the entry as onAction on
 * `surface`. Reads no app's store: the app hands it the entries. Renders
 * nothing without entries, except a line while a plugin takes longer than
 * PENDING_GRACE_MS.
 */
export function PluginAppSearchResults<R extends ProvidedAppSearchResult>({
  surface, results, pending, context, onOpen,
}: PluginAppSearchResultsProps<R>) {
  const t = useTranslations("email_list");
  const plugins = usePluginStore((s) => s.plugins);
  const slow = useSlow(pending);
  const groups = useMemo(
    () => groupResults(results, (id) => { const p = plugins.find((x) => x.id === id); return p ? displayName(p) : id; }),
    [results, plugins],
  );
  if (groups.length === 0 && !slow) return null;

  const click = (r: R) => {
    if (onOpen?.(r)) return;
    void runPluginAction(r.pluginId, surface, r.key, context);
  };

  return (
    <div
      className="max-h-[40vh] overflow-y-auto border-b border-border"
      data-plugin-surface={surface}
      // Its own entries, not the app's empty space.
      onContextMenu={(e) => e.stopPropagation()}
    >
      {groups.map((group) => (
        <section key={group.id} aria-label={group.heading} className="py-1">
          <h2 className="px-4 pt-1 pb-0.5 text-xs font-semibold text-muted-foreground">{group.heading}</h2>
          <ul>
            {group.results.map((r) => (
              <li key={r.key}>
                <button
                  type="button"
                  onClick={() => click(r)}
                  className="flex w-full flex-col items-start gap-0.5 px-4 py-1.5 text-start hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                >
                  <span className="flex w-full min-w-0 items-baseline gap-2">
                    <span className="min-w-0 truncate text-sm font-medium text-foreground">{r.title}</span>
                    {r.location && <span className="min-w-0 shrink truncate text-xs text-muted-foreground">{r.location}</span>}
                  </span>
                  {r.snippet && (
                    <span className="line-clamp-2 text-xs text-muted-foreground">
                      <SearchSnippetText snippet={r.snippet} />
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {pending && slow && (
        <div className="flex items-center gap-1.5 px-4 py-1.5 text-xs text-muted-foreground" aria-busy="true">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span className="truncate">{t("more_results_searching")}</span>
        </div>
      )}
    </div>
  );
}
