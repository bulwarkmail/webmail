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
/**
 * The administrator's plugins running here, and what to do with those the
 * server no longer has at all (removed, not merely turned off): plugin-store.ts.
 */
let goneWatch: { known: () => string[]; onGone: (ids: string[]) => void; onStopped?: (ids: string[]) => void } | null = null;

let subscribed = false;
let checking: Promise<void> | null = null;

/** The server's answer to a plugin's settings, or null when it gave none. */
async function askPublicConfig(pluginId: string): Promise<Record<string, unknown> | null> {
  const res = await apiFetch(`/api/admin/plugins/${encodeURIComponent(pluginId)}/config?public=1`);
  return res.ok ? res.json() : null;
}

/**
 * The plugin's admin settings without its secrets (any user may read them),
 * also when this browser holds an admin session: the route hands an admin
 * every field, and a plugin read the Safe Browsing key that way. Secrets go only to the server
 * proxy (api.proxy), never into a plugin frame.
 */
export async function readPublicConfig(pluginId: string): Promise<Record<string, unknown>> {
  return await askPublicConfig(pluginId) ?? {};
}

/**
 * Push the plugin's current settings to every frame of it, when one listens.
 * False when the server didn't give them: the frames keep what they have.
 */
export async function pushConfig(pluginId: string): Promise<boolean> {
  if (!watched.has(pluginId)) return true;
  const config = await askPublicConfig(pluginId).catch(() => null);
  if (!config) return false;
  forEachInstance(pluginId, (instance) => instance.sendConfigChange(config));
  return true;
}

async function fetchRevisions(known: string[]): Promise<{ plugins: Record<string, { config?: string }>; gone: string[]; stopped: string[] } | null> {
  try {
    const query = known.length ? `?known=${encodeURIComponent(known.join(','))}` : '';
    const res = await apiFetch(`/api/plugins/revisions${query}`);
    if (!res.ok) return null;
    const data = (await res.json()) as { plugins?: unknown; gone?: unknown; stopped?: unknown };
    if (!data.plugins || typeof data.plugins !== 'object') return null;
    const named = (list: unknown) => (Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string' && known.includes(id)) : []);
    return { plugins: data.plugins as Record<string, { config?: string }>, gone: named(data.gone), stopped: named(data.stopped) };
  } catch {
    return null;
  }
}

/** Compare the server's revisions with the last ones seen; push what changed. */
export function checkConfigRevisions(): Promise<void> {
  const known = goneWatch?.known() ?? [];
  if (watched.size === 0 && known.length === 0) return Promise.resolve();
  checking ??= (async () => {
    const answer = await fetchRevisions(known);
    if (!answer) return;
    const { plugins } = answer;
    const pushes: Promise<void>[] = [];
    for (const [pluginId, seen] of watched) {
      const revision = typeof plugins[pluginId]?.config === 'string' ? plugins[pluginId].config as string : null;
      if (revision === seen) continue;
      // The first answer only sets the baseline: the plugin read its
      // settings when it started.
      if (seen === null || revision === null) {
        watched.set(pluginId, revision);
        continue;
      }
      // Seen once the settings arrived, so a failed read is tried again at the next check.
      pushes.push(pushConfig(pluginId).then((delivered) => {
        if (delivered && watched.has(pluginId)) watched.set(pluginId, revision);
      }));
    }
    await Promise.all(pushes);
    if (answer.gone.length) goneWatch?.onGone(answer.gone);
    if (answer.stopped.length) goneWatch?.onStopped?.(answer.stopped);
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

/**
 * On each policy refresh, also ask whether the administrator removed one of
 * `known()` (the admin's plugins running here); `onGone` gets those the
 * server has no more at all. A plugin merely turned off is not gone:
 * `onStopped` gets those, to stop them and keep their data.
 */
export function watchServerRemovals(known: () => string[], onGone: (ids: string[]) => void, onStopped?: (ids: string[]) => void): void {
  goneWatch = { known, onGone, ...(onStopped ? { onStopped } : {}) };
  subscribeToPolicyRefresh();
}

/** The plugin is gone from this browser. */
export function unwatchPluginConfig(pluginId: string): void {
  watched.delete(pluginId);
}

/** For tests. */
export function resetConfigWatch(): void {
  watched.clear();
  goneWatch = null;
  checking = null;
}
