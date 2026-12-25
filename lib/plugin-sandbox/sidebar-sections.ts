// A plugin's sidebar section given as data (api.ui.setSidebarSection): a
// title, rows of icon, label, detail and count, header buttons and a line for
// when it has no rows. The host draws it with the mail sidebar's own section
// header and rows (components/plugins/plugin-sidebar-sections.tsx), folds it
// like the folders, and sends clicks to the plugin as onAction with surface
// "sidebar-rows".
//
// What a plugin gave last is kept per bundle in this browser and drawn from
// the first render of the next page load, before the plugin has started (as
// its pages are, remembered-pages.ts); the plugin's own call then replaces
// it in place. A plugin that does not start, or does not give its section
// soon after it starts, has the remembered one taken down.

import type { InstalledPlugin } from '../plugin-types';
import { preloadIcons } from '@/components/icons/named';
import { badgeText } from './actions';
import { get as getActive, subscribe as subscribeActive } from './registry';
import { SIDEBAR_ROWS_PREFIX } from './host-keys';
import { readAccountRecord, writeAccountRecord } from './account-records';
import { pluginGone, surfaceIcon, surfaceId, surfaceText, surfaceTone, type PluginTone } from './surface-data';

export interface SidebarSectionRow {
  id: string;
  icon?: string;
  label: string;
  /** Short muted text at the row's end ("Tomorrow", "14:05"). */
  detail?: string;
  /** A count at the row's end, drawn like a folder's unread count. */
  badge?: number;
  /** The icon's colour. */
  tone?: PluginTone;
  /** A tooltip with more than the row has room for; line breaks are kept (at most 6 lines). */
  title?: string;
  /**
   * A colour dot in the icon's place, in a colour of the calendar's own set:
   * the colour the user gave one of their calendars (`calendarId`), or a
   * place in the calendar colour picker's palette (`color`, 0 to 15). Never
   * a colour of the plugin's own. `calendarId` wins when both are given.
   */
  calendarId?: string;
  color?: number;
  /**
   * A heading over this row and the rows after it with the same group
   * ("Today", "Tomorrow"), drawn once where the group starts.
   */
  group?: string;
}

export interface SidebarSectionAction {
  id: string;
  label: string;
  icon: string;
}

export interface PluginSidebarSection {
  /** The header; the plugin's name without one. */
  title?: string;
  rows: SidebarSectionRow[];
  /** Icon buttons in the header, beside the fold toggle. */
  actions: SidebarSectionAction[];
  /** A muted line shown when there are no rows. */
  empty?: string;
  /** Lower comes first among plugin sections; default 100. */
  order?: number;
}

export interface DrawnSidebarSection extends PluginSidebarSection {
  pluginId: string;
  /** Drawn from the last page load; the plugin has not given it yet. */
  remembered: boolean;
}

export const MAX_SIDEBAR_ROWS = 50;
export const MAX_SIDEBAR_ACTIONS = 3;
const MAX_TITLE = 40;
const MAX_LABEL = 80;
const MAX_DETAIL = 40;
const MAX_ROW_TITLE = 200;
const MAX_ROW_TITLE_LINES = 6;
const MAX_GROUP = 40;
/** Places in the calendar colour picker's palette (lib/shared-calendar-colors.ts). */
export const SIDEBAR_PALETTE_SIZE = 16;
const MAX_EMPTY = 120;
/** How long a running plugin has to give its section before the remembered one goes. */
export const REMEMBERED_SECTION_GRACE_MS = 15_000;

/** Check and copy what a plugin sent; null clears. Throws with a message the plugin sees. */
export function checkSidebarSection(value: unknown): PluginSidebarSection | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('ui.setSidebarSection: pass { title?, rows, actions?, empty? } or null');
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.rows)) throw new Error('ui.setSidebarSection: rows must be a list');
  const ids = new Set<string>();
  const rows: SidebarSectionRow[] = [];
  for (const raw of v.rows) {
    if (rows.length >= MAX_SIDEBAR_ROWS) break;
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const id = surfaceId(r.id);
    const label = surfaceText(r.label, MAX_LABEL);
    if (!id || !label || ids.has(id)) continue;
    ids.add(id);
    const row: SidebarSectionRow = { id, label };
    const icon = surfaceIcon(r.icon);
    if (icon) row.icon = icon;
    const detail = surfaceText(r.detail, MAX_DETAIL);
    if (detail) row.detail = detail;
    if (typeof r.badge === 'number' && Number.isSafeInteger(r.badge) && r.badge > 0) row.badge = r.badge;
    if (r.tone !== undefined) row.tone = surfaceTone(r.tone);
    const title = surfaceText(r.title, MAX_ROW_TITLE, { multiline: true, maxLines: MAX_ROW_TITLE_LINES });
    if (title) row.title = title;
    if (typeof r.calendarId === 'string' && r.calendarId.length <= 256 && surfaceText(r.calendarId, 256) === r.calendarId) row.calendarId = r.calendarId;
    if (typeof r.color === 'number' && Number.isInteger(r.color) && r.color >= 0 && r.color < SIDEBAR_PALETTE_SIZE) row.color = r.color;
    const group = surfaceText(r.group, MAX_GROUP);
    if (group) row.group = group;
    rows.push(row);
  }
  const actions: SidebarSectionAction[] = [];
  if (Array.isArray(v.actions)) {
    for (const raw of v.actions) {
      if (actions.length >= MAX_SIDEBAR_ACTIONS) break;
      if (!raw || typeof raw !== 'object') continue;
      const a = raw as Record<string, unknown>;
      const id = surfaceId(a.id);
      const label = surfaceText(a.label, 60);
      const icon = surfaceIcon(a.icon);
      // Ids are shared with the rows: a click names one or the other.
      if (!id || !label || !icon || ids.has(id)) continue;
      ids.add(id);
      actions.push({ id, label, icon });
    }
  }
  const out: PluginSidebarSection = { rows, actions };
  const title = surfaceText(v.title, MAX_TITLE);
  if (title) out.title = title;
  const empty = surfaceText(v.empty, MAX_EMPTY);
  if (empty) out.empty = empty;
  if (typeof v.order === 'number' && Number.isFinite(v.order)) out.order = v.order;
  return out;
}

/**
 * An icon outside the curated set waits for the whole set: start it now, so
 * the rows are not drawn without their icons first.
 */
function preloadSectionIcons(section: PluginSidebarSection): void {
  preloadIcons([...section.rows.map((r) => r.icon), ...section.actions.map((a) => a.icon)]);
}

/** A row's count as drawn. */
export function rowBadgeText(count: number): string {
  return badgeText(count);
}

// ─── Store ────────────────────────────────────────────────────

const sections = new Map<string, DrawnSidebarSection>();
const listeners = new Set<() => void>();
let snapshot: readonly DrawnSidebarSection[] | null = null;
const EMPTY: readonly DrawnSidebarSection[] = Object.freeze([]);

function changed(): void {
  snapshot = null;
  for (const l of listeners) {
    try { l(); } catch { /* ignore */ }
  }
}

export function subscribeSidebarSections(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Every plugin's data section, stable until something changes. */
export function sidebarSections(): readonly DrawnSidebarSection[] {
  if (snapshot) return snapshot;
  const list = [...sections.values()];
  snapshot = list.length === 0 ? EMPTY : Object.freeze(list);
  return snapshot;
}

export function sidebarSectionOf(pluginId: string): DrawnSidebarSection | undefined {
  return sections.get(pluginId);
}

type PluginKey = Pick<InstalledPlugin, 'id' | 'version' | 'bundleHash'>;
const normalHash = (hash: string | null | undefined) => (hash ?? '').replace(/^"|"$/g, '').trim().toLowerCase();
function bundleOf(plugin: PluginKey): { hash: string } | { version: string } {
  const hash = normalHash(plugin.bundleHash);
  return hash ? { hash } : { version: plugin.version };
}

function remember(plugin: PluginKey, section: PluginSidebarSection | null): void {
  writeAccountRecord(plugin.id, 'sidebar-rows', section ? JSON.stringify({ ...bundleOf(plugin), section }) : null);
}

/** The section this bundle of the plugin gave last time, checked again, or null. */
export function rememberedSidebarSectionOf(plugin: PluginKey): PluginSidebarSection | null {
  try {
    const raw = readAccountRecord(plugin.id, 'sidebar-rows', SIDEBAR_ROWS_PREFIX + plugin.id);
    if (!raw) return null;
    const rec = JSON.parse(raw) as { hash?: unknown; version?: unknown; section?: unknown };
    const want = bundleOf(plugin);
    const same = 'hash' in want ? rec.hash === want.hash : rec.version === want.version;
    return same ? checkSidebarSection(rec.section) : null;
  } catch {
    return null;
  }
}

/** `api.ui.setSidebarSection(section | null)`. */
export function setSidebarSection(plugin: PluginKey, value: unknown): void {
  const section = checkSidebarSection(value);
  clearTimeout(graceTimers.get(plugin.id));
  graceTimers.delete(plugin.id);
  if (section) {
    sections.set(plugin.id, { ...section, pluginId: plugin.id, remembered: false });
    watchRunning();
    preloadSectionIcons(section);
  } else sections.delete(plugin.id);
  remember(plugin, section);
  changed();
}

/**
 * Draws the remembered sections of the plugins that are on, before any of
 * them starts. Called when the plugin list is read from storage.
 */
export function showRememberedSidebarSectionsOf(plugins: readonly InstalledPlugin[]): void {
  let any = false;
  for (const plugin of plugins) {
    if (!plugin.enabled || plugin.status === 'error' || sections.has(plugin.id)) continue;
    const section = rememberedSidebarSectionOf(plugin);
    if (!section) continue;
    sections.set(plugin.id, { ...section, pluginId: plugin.id, remembered: true });
    preloadSectionIcons(section);
    any = true;
  }
  if (any) changed();
}

const graceTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Once the plugins have started: a remembered section of a plugin that is not
 * running goes now; a running one has REMEMBERED_SECTION_GRACE_MS to give its own.
 */
export function settleRememberedSidebarSections(plugins: readonly Pick<InstalledPlugin, 'id' | 'status'>[]): void {
  for (const plugin of plugins) {
    if (!sections.get(plugin.id)?.remembered) continue;
    if (plugin.status !== 'running') {
      sections.delete(plugin.id);
      changed();
      continue;
    }
    clearTimeout(graceTimers.get(plugin.id));
    graceTimers.set(plugin.id, setTimeout(() => {
      graceTimers.delete(plugin.id);
      if (sections.get(plugin.id)?.remembered) {
        sections.delete(plugin.id);
        changed();
      }
    }, REMEMBERED_SECTION_GRACE_MS));
  }
}

/** The plugin stopped: its live section goes (a remembered one waits for settling). */
export function clearSidebarSection(pluginId: string): void {
  const section = sections.get(pluginId);
  if (!section || section.remembered) return;
  sections.delete(pluginId);
  changed();
}

/** The plugin was removed: its remembered section too. */
export function forgetSidebarSection(pluginId: string): void {
  try { localStorage.removeItem(SIDEBAR_ROWS_PREFIX + pluginId); } catch { /* ignore */ }
  writeAccountRecord(pluginId, 'sidebar-rows', null);
  if (sections.delete(pluginId)) changed();
}

let watching = false;
const seenRunning = new Set<string>();
/**
 * A plugin that stops running takes its section with it; one that gave it in
 * activate(), before the host lists it as running, keeps it meanwhile.
 * Subscribed when the first live section comes in, so importing this module
 * does not reach into the registry.
 */
function watchRunning(): void {
  // A plugin can give its first section long after its start.
  for (const id of sections.keys()) if (getActive(id)) seenRunning.add(id);
  if (watching) return;
  watching = true;
  subscribeActive(() => {
    for (const [id, section] of sections) if (!section.remembered && pluginGone(id, !!getActive(id), seenRunning)) clearSidebarSection(id);
  });
}

/** Test helper. */
export function resetSidebarSections(): void {
  sections.clear();
  seenRunning.clear();
  for (const t of graceTimers.values()) clearTimeout(t);
  graceTimers.clear();
  changed();
}
