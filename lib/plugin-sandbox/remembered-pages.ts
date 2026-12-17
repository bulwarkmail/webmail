// The pages a plugin declared (api.ui.setPages), kept for the next page load.
//
// A plugin's pages are known only once its frame has booted and run
// activate(): after the plugin list is synced, the runtime is loaded, the
// bundle is read and the frame has started, a second or more after the rail
// is drawn. So on every page load the rail's plugin entries popped in after
// the built-in apps, one plugin at a time, and moved what came after them.
//
// What a plugin declared is kept per bundle, as its slot offers are
// (loader.ts), and drawn from the first render. The record only says what to
// list: a title, an icon name and the page's id, checked again on the way in.
// The plugin's own `ui.setPages`, when its start gets there, replaces it in
// the same place. A plugin that is turned off, fails, does not start, or does
// not declare its pages soon after it starts has its remembered entries taken
// down (settleRememberedPages). A count is not kept: it would be an old one.

import { preloadIcons } from '@/components/icons/named';
import type { InstalledPlugin } from '../plugin-types';
import { allPages, checkPages, dropRememberedPages, isRememberedOnly, showRememberedPages, type PluginPage } from './pages';
import { displayName } from './plugin-display';

const PAGES_KEY_PREFIX = 'plugin-pages:';
/** The plugins in the order the rail listed them last (they come in as they start). */
const ORDER_KEY = 'plugin-pages-order';

/**
 * How long a running plugin has, after the plugins have started, to declare
 * its pages before the remembered ones are taken down. Most declare them in
 * activate(); some first ask their own service.
 */
export const REMEMBERED_PAGES_GRACE_MS = 15_000;

type PluginKey = Pick<InstalledPlugin, 'id' | 'version' | 'bundleHash'>;

const normalHash = (hash: string | null | undefined) => (hash ?? '').replace(/^"|"$/g, '').trim().toLowerCase();

/** Which bundle a record is for: its hash, or its version for an older record without one. */
function bundleOf(plugin: PluginKey): { hash: string } | { version: string } {
  const hash = normalHash(plugin.bundleHash);
  return hash ? { hash } : { version: plugin.version };
}

/** Called for every `ui.setPages` the host accepted. */
export function rememberPages(plugin: PluginKey, pages: readonly PluginPage[]): void {
  try {
    if (pages.length === 0) {
      localStorage.removeItem(PAGES_KEY_PREFIX + plugin.id);
      return;
    }
    const kept = pages.map(({ id, title, icon }) => (icon ? { id, title, icon } : { id, title }));
    localStorage.setItem(PAGES_KEY_PREFIX + plugin.id, JSON.stringify({ ...bundleOf(plugin), pages: kept }));
    const order = [...new Set(allPages().map((p) => p.pluginId))];
    if (order.length > 0) localStorage.setItem(ORDER_KEY, JSON.stringify(order));
  } catch {
    // Storage blocked or full: the next page load waits for the plugin.
  }
}

/** The pages this bundle of the plugin declared last time, or null. */
export function rememberedPagesOf(plugin: PluginKey): PluginPage[] | null {
  try {
    const raw = localStorage.getItem(PAGES_KEY_PREFIX + plugin.id);
    if (!raw) return null;
    const rec = JSON.parse(raw) as { hash?: unknown; version?: unknown; pages?: unknown };
    const want = bundleOf(plugin);
    const same = 'hash' in want ? rec.hash === want.hash : rec.version === want.version;
    if (!same) return null;
    const pages = checkPages(rec.pages);
    return pages.length > 0 ? pages : null;
  } catch {
    return null;
  }
}

export function forgetRememberedPages(pluginId: string): void {
  try {
    localStorage.removeItem(PAGES_KEY_PREFIX + pluginId);
    // Its place in the rail's order goes too.
    const order = rememberedOrder();
    if (order.includes(pluginId)) {
      const rest = order.filter((id) => id !== pluginId);
      if (rest.length > 0) localStorage.setItem(ORDER_KEY, JSON.stringify(rest));
      else localStorage.removeItem(ORDER_KEY);
    }
  } catch { /* ignore */ }
}

function rememberedOrder(): string[] {
  try {
    const order: unknown = JSON.parse(localStorage.getItem(ORDER_KEY) ?? '[]');
    return Array.isArray(order) ? order.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Draws the remembered pages of the plugins that are on, before any of them
 * starts, in the order the rail had them last (then the plugins' order).
 * Called when the plugin list is read from storage, so the rail has them on
 * its first render.
 */
export function showRememberedPagesOf(plugins: readonly InstalledPlugin[]): void {
  const order = rememberedOrder();
  const rank = (id: string) => { const i = order.indexOf(id); return i < 0 ? order.length : i; };
  const ordered = plugins.map((plugin, i) => ({ plugin, i })).sort((x, y) => rank(x.plugin.id) - rank(y.plugin.id) || x.i - y.i);
  const icons: string[] = [];
  for (const { plugin } of ordered) {
    if (!plugin.enabled || plugin.status === 'error') continue;
    const pages = rememberedPagesOf(plugin);
    if (!pages) continue;
    showRememberedPages(plugin.id, displayName(plugin), pages);
    for (const page of pages) if (page.icon) icons.push(page.icon);
  }
  // An icon outside the curated set waits for the whole set: start it now, so
  // the entries are not drawn blank when the rail renders.
  if (icons.length > 0) preloadIcons(icons);
}

const graceTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Once the plugins have started: a plugin that is not running takes its
 * remembered pages down now; a running one that has not declared its pages
 * yet has REMEMBERED_PAGES_GRACE_MS to do so.
 */
export function settleRememberedPages(plugins: readonly Pick<InstalledPlugin, 'id' | 'status'>[]): void {
  for (const plugin of plugins) {
    if (!isRememberedOnly(plugin.id)) continue;
    if (plugin.status !== 'running') {
      dropRememberedPages(plugin.id);
      continue;
    }
    clearTimeout(graceTimers.get(plugin.id));
    graceTimers.set(plugin.id, setTimeout(() => {
      graceTimers.delete(plugin.id);
      dropRememberedPages(plugin.id);
    }, REMEMBERED_PAGES_GRACE_MS));
  }
}
