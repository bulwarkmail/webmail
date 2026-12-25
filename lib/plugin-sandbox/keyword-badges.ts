// Badges plugins declare once for keywords (api.ui.setKeywordBadges): a
// message-list row whose message has the keyword shows the badge, drawn by
// the host next to the subject like the row badges of onEmailListItemRender,
// without asking the plugin for every row. Colours are tones.
//
// What a plugin declared is kept per bundle in this browser and drawn from
// the first render of the next page load (the list shows before plugins
// start); the plugin's own call replaces it, and a plugin that doesn't start
// or doesn't declare them soon after has the remembered ones taken down.

import type { InstalledPlugin } from '../plugin-types';
import { preloadIcons } from '@/components/icons/named';
import { pluginGone, surfaceIcon, surfaceText, surfaceTone, type PluginTone } from './surface-data';
import { get as getActive, subscribe as subscribeActive } from './registry';
import { KEYWORD_BADGES_PREFIX } from './host-keys';
import { readAccountRecord, writeAccountRecord } from './account-records';

export interface KeywordBadge {
  /** The JMAP keyword, e.g. "$einvoice"; matched without regard to case. */
  keyword: string;
  /** Short text; empty for an icon-only badge (then `title` names it). */
  label: string;
  icon?: string;
  tone: PluginTone;
  title?: string;
}

export interface RegisteredKeywordBadge extends KeywordBadge {
  pluginId: string;
  key: string;
}

export const MAX_KEYWORD_BADGES_PER_PLUGIN = 20;
// The keyword rule of the plugin API (host-api.ts PLUGIN_KEYWORD_RE).
const KEYWORD_RE = /^[a-z0-9$][a-z0-9$_.:-]{0,127}$/i;

/** Check and copy what a plugin sent; throws with a message the plugin sees. */
export function checkKeywordBadges(value: unknown): KeywordBadge[] {
  if (!Array.isArray(value)) throw new Error('ui.setKeywordBadges: badges must be a list');
  if (value.length > MAX_KEYWORD_BADGES_PER_PLUGIN) throw new Error(`ui.setKeywordBadges: at most ${MAX_KEYWORD_BADGES_PER_PLUGIN} badges`);
  const out: KeywordBadge[] = [];
  const seen = new Set<string>();
  value.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`ui.setKeywordBadges: badges[${i}] must be an object`);
    const b = raw as Record<string, unknown>;
    if (typeof b.keyword !== 'string' || !KEYWORD_RE.test(b.keyword)) throw new Error(`ui.setKeywordBadges: badges[${i}].keyword must be a keyword`);
    const keyword = b.keyword.toLowerCase();
    if (seen.has(keyword)) throw new Error(`ui.setKeywordBadges: badges[${i}].keyword is used twice`);
    seen.add(keyword);
    const label = surfaceText(b.label, 32) ?? '';
    const icon = surfaceIcon(b.icon);
    const title = surfaceText(b.title, 200);
    if (!label && !icon) throw new Error(`ui.setKeywordBadges: badges[${i}] needs a label or an icon`);
    if (!label && !title) throw new Error(`ui.setKeywordBadges: badges[${i}] without a label needs a title`);
    const badge: KeywordBadge = { keyword, label, tone: surfaceTone(b.tone) };
    if (icon) badge.icon = icon;
    if (title) badge.title = title;
    out.push(badge);
  });
  return out;
}

const registry = new Map<string, RegisteredKeywordBadge[]>();
const listeners = new Set<() => void>();
let snapshot: readonly RegisteredKeywordBadge[] = Object.freeze([]);

function changed(): void {
  snapshot = Object.freeze([...registry.values()].flat());
  for (const l of listeners) {
    try { l(); } catch { /* ignore */ }
  }
}

export function subscribeKeywordBadges(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Every plugin's keyword badges; the same array until something changes. */
export function allKeywordBadges(): readonly RegisteredKeywordBadge[] {
  return snapshot;
}

type PluginKey = Pick<InstalledPlugin, 'id' | 'version' | 'bundleHash'>;
const normalHash = (hash: string | null | undefined) => (hash ?? '').replace(/^"|"$/g, '').trim().toLowerCase();
const bundleOf = (plugin: PluginKey): { hash: string } | { version: string } => {
  const hash = normalHash(plugin.bundleHash);
  return hash ? { hash } : { version: plugin.version };
};
/** Plugins whose badges come from the last page load. */
const rememberedOnly = new Set<string>();
const graceTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** How long a running plugin has to declare its badges before the remembered ones go. */
export const REMEMBERED_BADGES_GRACE_MS = 15_000;

function put(pluginId: string, badges: KeywordBadge[]): void {
  // An icon outside the curated set waits for the whole set: start it now.
  preloadIcons(badges.map((b) => b.icon));
  if (badges.length === 0) registry.delete(pluginId);
  else registry.set(pluginId, badges.map((b) => ({ ...b, pluginId, key: `${pluginId}:${b.keyword}` })));
  watchRunning();
  changed();
}

/** `api.ui.setKeywordBadges(badges)`: replaces the plugin's badges and keeps them for the next page load. */
export function setKeywordBadges(plugin: PluginKey, badges: KeywordBadge[]): void {
  rememberedOnly.delete(plugin.id);
  clearTimeout(graceTimers.get(plugin.id));
  graceTimers.delete(plugin.id);
  writeAccountRecord(plugin.id, 'keyword-badges', badges.length === 0 ? null : JSON.stringify({ ...bundleOf(plugin), badges }));
  if (badges.length === 0 && !registry.has(plugin.id)) return;
  put(plugin.id, badges);
}

/** The badges this bundle of the plugin declared last time, checked again. */
export function rememberedKeywordBadgesOf(plugin: PluginKey): KeywordBadge[] {
  try {
    const raw = readAccountRecord(plugin.id, 'keyword-badges', KEYWORD_BADGES_PREFIX + plugin.id);
    if (!raw) return [];
    const rec = JSON.parse(raw) as { hash?: unknown; version?: unknown; badges?: unknown };
    const want = bundleOf(plugin);
    const same = 'hash' in want ? rec.hash === want.hash : rec.version === want.version;
    return same ? checkKeywordBadges(rec.badges) : [];
  } catch {
    return [];
  }
}

/** Draws the remembered badges of the plugins that are on, before any of them starts. */
export function showRememberedKeywordBadgesOf(plugins: readonly InstalledPlugin[]): void {
  for (const plugin of plugins) {
    if (!plugin.enabled || plugin.status === 'error' || registry.has(plugin.id)) continue;
    const badges = rememberedKeywordBadgesOf(plugin);
    if (badges.length === 0) continue;
    rememberedOnly.add(plugin.id);
    put(plugin.id, badges);
  }
}

/** Once the plugins have started: as the remembered sidebar sections (sidebar-sections.ts). */
export function settleRememberedKeywordBadges(plugins: readonly Pick<InstalledPlugin, 'id' | 'status'>[]): void {
  for (const plugin of plugins) {
    if (!rememberedOnly.has(plugin.id)) continue;
    if (plugin.status !== 'running') {
      rememberedOnly.delete(plugin.id);
      put(plugin.id, []);
      continue;
    }
    clearTimeout(graceTimers.get(plugin.id));
    graceTimers.set(plugin.id, setTimeout(() => {
      graceTimers.delete(plugin.id);
      if (!rememberedOnly.delete(plugin.id)) return;
      put(plugin.id, []);
    }, REMEMBERED_BADGES_GRACE_MS));
  }
}

export function clearKeywordBadges(pluginId: string): void {
  rememberedOnly.delete(pluginId);
  if (registry.delete(pluginId)) changed();
}

let watching = false;
/**
 * A plugin that stops running takes its badges with it (remembered ones wait
 * for settling). Subscribed when the first badges come in, so importing this
 * module does not reach into the registry.
 */
const seenRunning = new Set<string>();
function watchRunning(): void {
  // A plugin can give its first badges long after its start.
  for (const id of registry.keys()) if (getActive(id)) seenRunning.add(id);
  if (watching) return;
  watching = true;
  subscribeActive(() => {
    // Badges given in activate(), before the plugin counts as running, stay.
    for (const id of [...registry.keys()]) if (!rememberedOnly.has(id) && pluginGone(id, !!getActive(id), seenRunning)) clearKeywordBadges(id);
  });
}

/** Test helper. */
export function resetKeywordBadges(): void {
  registry.clear();
  seenRunning.clear();
  rememberedOnly.clear();
  for (const t of graceTimers.values()) clearTimeout(t);
  graceTimers.clear();
  changed();
}

/** The badges for a message's keywords (a JMAP keywords object), in the plugins' order. */
export function keywordBadgesFor(defs: readonly RegisteredKeywordBadge[], keywords: Record<string, boolean> | undefined): RegisteredKeywordBadge[] {
  if (defs.length === 0 || !keywords) return [];
  const has = new Set(Object.keys(keywords).filter((k) => keywords[k]).map((k) => k.toLowerCase()));
  return defs.filter((d) => has.has(d.keyword));
}
