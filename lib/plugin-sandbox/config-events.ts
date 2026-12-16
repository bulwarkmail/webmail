// api.config.onChange (also api.admin.onConfigChange): a plugin's frames
// and background hear when the administrator changes the plugin's settings,
// without polling.
//
// No connection of its own: the app already fetches the organisation policy
// again when the tab comes back into view (at most once a minute) and every
// 15 minutes (hooks/use-policy-refresh.ts; the desktop app also while
// hidden). Each time that fetch lands, and only while some plugin listens,
// the host asks GET /api/plugins/revisions once for all plugins and compares
// each plugin's config revision. For a plugin whose revision changed it reads
// the plugin's settings (what plugin.getConfig returns, never secrets) and
// hands them to every frame of the plugin. Every server instance reads the
// same store, so it doesn't matter which one answers. A change a plugin makes
// itself (admin.setConfig in this tab) goes out at once.

import { usePolicyStore } from '@/stores/policy-store';
import { apiFetch } from '../browser-navigation';
import { forEachInstance } from './host-bridge';

/** The plugins with a listener, and the config revision last seen for each. */
const watched = new Map<string, string | null>();
/** Told the ids the server lists, after each check (plugin-store.ts: an admin's removal while open). */
const listListeners = new Set<(ids: ReadonlySet<string>) => void>();

let subscribed = false;
let checking: Promise<void> | null = null;

/** The plugin's settings any user may read (as plugin.getConfig). */
export async function readPublicConfig(pluginId: string): Promise<Record<string, unknown>> {
  const res = await apiFetch(`/api/admin/plugins/${encodeURIComponent(pluginId)}/config?public=1`);
  if (!res.ok) return {};
  return res.json();
}

/** Push the plugin's current settings to every frame of it, when one listens. */
export async function pushConfig(pluginId: string): Promise<void> {
  if (!watched.has(pluginId)) return;
  const config = await readPublicConfig(pluginId).catch(() => null);
  if (!config) return;
  forEachInstance(pluginId, (instance) => instance.sendConfigChange(config));
}

async function fetchRevisions(): Promise<Record<string, { config?: string }> | null> {
  try {
    const res = await apiFetch('/api/plugins/revisions');
    if (!res.ok) return null;
    const data = (await res.json()) as { plugins?: unknown };
    return data.plugins && typeof data.plugins === 'object' ? data.plugins as Record<string, { config?: string }> : null;
  } catch {
    return null;
  }
}

/** Compare the server's revisions with the last ones seen; push what changed. */
export function checkConfigRevisions(): Promise<void> {
  if (watched.size === 0 && listListeners.size === 0) return Promise.resolve();
  checking ??= (async () => {
    const plugins = await fetchRevisions();
    if (!plugins) return;
    const pushes: Promise<void>[] = [];
    for (const [pluginId, seen] of watched) {
      const revision = typeof plugins[pluginId]?.config === 'string' ? plugins[pluginId].config as string : null;
      if (revision === seen) continue;
      watched.set(pluginId, revision);
      // The first answer only sets the baseline: the plugin read its
      // settings when it started.
      if (seen !== null && revision !== null) pushes.push(pushConfig(pluginId));
    }
    const ids = new Set(Object.keys(plugins));
    for (const listener of listListeners) {
      try { listener(ids); } catch { /* one listener must not stop the rest */ }
    }
    await Promise.all(pushes);
  })().finally(() => { checking = null; });
  return checking;
}

function subscribeToPolicyRefresh(): void {
  if (subscribed) return;
  subscribed = true;
  usePolicyStore.subscribe((state, previous) => {
    // A policy fetch has landed: the moment to look, as often as the policy is looked at.
    if (previous.fetching && !state.fetching) void checkConfigRevisions();
  });
}

/** A frame of the plugin registered api.config.onChange. */
export function watchPluginConfig(pluginId: string): void {
  if (!watched.has(pluginId)) {
    watched.set(pluginId, null);
    // The baseline, so the next policy refresh can tell a change.
    void checkConfigRevisions();
  }
  subscribeToPolicyRefresh();
}

/** Called with the ids the server lists after each check. Returns an unsubscribe function. */
export function onServerPluginIds(listener: (ids: ReadonlySet<string>) => void): () => void {
  listListeners.add(listener);
  subscribeToPolicyRefresh();
  return () => { listListeners.delete(listener); };
}

/** The plugin is gone from this browser. */
export function unwatchPluginConfig(pluginId: string): void {
  watched.delete(pluginId);
}

/** For tests. */
export function resetConfigWatch(): void {
  watched.clear();
  listListeners.clear();
  checking = null;
}
