// Full pages plugins add to the app (`api.ui.setPages`): each gets an entry
// in the navigation rail and its own route, /apps/<pluginId>/<pageId>, where
// the plugin's `app-page` slot fills the content area.

export interface PluginPage {
  id: string;
  title: string;
  /** Name of a host icon (see components/icons). */
  icon?: string;
  /**
   * A count on the page's navigation entry, drawn like the mail's unread
   * count and honouring the user's unread-count style. 0 or none: no mark.
   */
  badge?: number;
}

export interface RegisteredPage extends PluginPage {
  pluginId: string;
  pluginName: string;
}

export const MAX_PAGES_PER_PLUGIN = 3;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const ICON_RE = /^[A-Za-z0-9-]{1,40}$/;

export function checkPages(value: unknown): PluginPage[] {
  if (!Array.isArray(value)) throw new Error('pages must be a list');
  if (value.length > MAX_PAGES_PER_PLUGIN) throw new Error(`At most ${MAX_PAGES_PER_PLUGIN} pages`);
  const seen = new Set<string>();
  return value.map((raw, i) => {
    if (!raw || typeof raw !== 'object') throw new Error(`pages[${i}] must be an object`);
    const p = raw as Record<string, unknown>;
    if (typeof p.id !== 'string' || !ID_RE.test(p.id)) throw new Error(`pages[${i}].id must be lowercase letters, digits and hyphens`);
    if (seen.has(p.id)) throw new Error(`pages[${i}].id is used twice`);
    seen.add(p.id);
    if (typeof p.title !== 'string' || !p.title.trim() || p.title.length > 40) throw new Error(`pages[${i}].title is required (max 40 characters)`);
    const out: PluginPage = { id: p.id, title: p.title.trim() };
    if (p.icon !== undefined) {
      if (typeof p.icon !== 'string' || !ICON_RE.test(p.icon)) throw new Error(`pages[${i}].icon is invalid`);
      out.icon = p.icon;
    }
    const badge = checkBadge(p.badge, `pages[${i}].badge`);
    if (badge) out.badge = badge;
    return out;
  });
}

/** A page's count: a whole number from 0, or null / undefined for none. */
export function checkBadge(value: unknown, name = 'badge'): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} must be a whole number from 0, or null`);
  }
  return value || undefined;
}

const byPlugin = new Map<string, RegisteredPage[]>();
// Plugins whose entries are the pages remembered from the last page load
// (remembered-pages.ts), drawn until the plugin itself declares its pages.
const rememberedOnly = new Set<string>();
const listeners = new Set<() => void>();
let snapshot: RegisteredPage[] | null = null;

function changed(): void {
  snapshot = null;
  for (const l of listeners) {
    try { l(); } catch { /* ignore */ }
  }
}

export function subscribePages(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function setPluginPages(pluginId: string, pluginName: string, pages: PluginPage[]): void {
  // A plugin drawn from remembered pages keeps its place in the list: the
  // Map keeps a key's first position when it is set again.
  rememberedOnly.delete(pluginId);
  if (pages.length === 0) byPlugin.delete(pluginId);
  else byPlugin.set(pluginId, pages.map((p) => ({ ...p, pluginId, pluginName })));
  changed();
}

/**
 * Changes the count on one of the plugin's pages (`api.ui.setPageBadge`)
 * without declaring its pages again. null or 0 removes it.
 */
export function setPluginPageBadge(pluginId: string, pageId: unknown, badge: unknown): void {
  const pages = byPlugin.get(pluginId);
  const index = pages?.findIndex((p) => p.id === pageId) ?? -1;
  if (!pages || index < 0) throw new Error(`ui.setPageBadge: "${String(pageId)}" is not a page of this plugin`);
  const next = checkBadge(badge);
  const page = pages[index];
  if (page.badge === next) return;
  const { badge: _old, ...rest } = page;
  const updated: RegisteredPage = next ? { ...rest, badge: next } : rest;
  byPlugin.set(pluginId, pages.map((p, i) => (i === index ? updated : p)));
  changed();
}

export function clearPluginPages(pluginId: string): void {
  rememberedOnly.delete(pluginId);
  if (byPlugin.delete(pluginId)) changed();
}

/**
 * Draws the pages a plugin declared at the last page load, before it has
 * started (remembered-pages.ts). They stand in until the plugin's own
 * `ui.setPages` replaces them, in the same place, or until they are dropped.
 * Never over pages the plugin has already declared.
 */
export function showRememberedPages(pluginId: string, pluginName: string, pages: PluginPage[]): void {
  if (pages.length === 0 || (byPlugin.has(pluginId) && !rememberedOnly.has(pluginId))) return;
  rememberedOnly.add(pluginId);
  byPlugin.set(pluginId, pages.map((p) => ({ ...p, pluginId, pluginName })));
  changed();
}

/** Takes a plugin's remembered pages down; pages it declared itself stay. */
export function dropRememberedPages(pluginId: string): void {
  if (!rememberedOnly.delete(pluginId)) return;
  byPlugin.delete(pluginId);
  changed();
}

/** Whether the plugin's entries are still the remembered ones. */
export function isRememberedOnly(pluginId: string): boolean {
  return rememberedOnly.has(pluginId);
}

/**
 * Every page, plugins in the order they first showed (the remembered pages in
 * install order, then plugins as they declare). Stable between changes.
 */
export function allPages(): RegisteredPage[] {
  if (snapshot) return snapshot;
  snapshot = [...byPlugin.values()].flat();
  return snapshot;
}

export function findPage(pluginId: string, pageId: string): RegisteredPage | null {
  return byPlugin.get(pluginId)?.find((p) => p.id === pageId) ?? null;
}

/** Test helper. */
export function resetPages(): void {
  byPlugin.clear();
  rememberedOnly.clear();
  changed();
}
