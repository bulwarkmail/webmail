// Rows plugins add to a message's details (the panel behind "Show details")
// as data, drawn like the panel's own label and value rows. A plugin answers
// the onEmailDetailRows hook for the message whose details are open with
// groups of rows: a group with a `category` goes under that block of the
// panel (after its own rows), one without at the bottom under its title.
// Answers are kept per message in memory, so opening the details again
// paints them at once while the plugin is asked again.

import { emailHooks } from '../plugin-hooks';
import type { EmailReadView } from '../plugin-types';
import { get as getActive, subscribe as subscribeActive } from './registry';
import { pluginHasPermission } from './permissions';
import { surfaceId, surfaceLink, surfaceText, surfaceTone, type PluginTone } from './surface-data';
import { subscribeSurfaceSignals, surfaceSignalVersion } from './surface-signals';
import { AskRounds } from './ask-rounds';
import { onForgetPluginAccount } from './storage-scope';
import { displayName } from './plugin-display';
import { createListeners } from '../listeners';

/** The blocks of the details panel a group may go under. */
export const DETAIL_CATEGORIES = ['recipients_routing', 'authentication_security', 'identifiers_threading', 'message_properties', 'mailing_list'] as const;
export type DetailCategory = (typeof DETAIL_CATEGORIES)[number];

export interface DetailRow {
  label: string;
  value: string;
  tone?: PluginTone;
  /** Drawn in the monospace face, as ids are. */
  mono?: boolean;
  /** The value opens this http(s) address, through the user's link checks. */
  link?: string;
}

export interface DetailGroup {
  id: string;
  /** Under this block of the panel; at the bottom without. */
  category?: DetailCategory;
  /** The heading of a group at the bottom; the plugin's name without one. */
  title?: string;
  rows: DetailRow[];
}

export interface DrawnDetailGroup extends DetailGroup {
  pluginId: string;
  pluginName: string;
  key: string;
}

export const MAX_DETAIL_GROUPS = 3;
export const MAX_DETAIL_ROWS = 20;
const MAX_LABEL = 40;
const MAX_VALUE = 500;
const MAX_TITLE = 60;
const REMEMBERED_MESSAGES = 200;

/** Check and copy a plugin's answer; entries of the wrong shape are left out. */
export function checkDetailGroups(value: unknown): DetailGroup[] {
  if (!Array.isArray(value)) return [];
  const out: DetailGroup[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (out.length >= MAX_DETAIL_GROUPS) break;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const g = raw as Record<string, unknown>;
    const id = surfaceId(g.id);
    if (!id || seen.has(id) || !Array.isArray(g.rows)) continue;
    const rows: DetailRow[] = [];
    for (const r of g.rows) {
      if (rows.length >= MAX_DETAIL_ROWS) break;
      if (!r || typeof r !== 'object') continue;
      const row = r as Record<string, unknown>;
      const label = surfaceText(row.label, MAX_LABEL);
      const text = surfaceText(typeof row.value === 'number' ? String(row.value) : row.value, MAX_VALUE);
      if (!label || !text) continue;
      const kept: DetailRow = { label, value: text };
      if (row.tone !== undefined) kept.tone = surfaceTone(row.tone);
      if (row.mono === true) kept.mono = true;
      const link = surfaceLink(row.link);
      if (link) kept.link = link;
      rows.push(kept);
    }
    if (rows.length === 0) continue;
    seen.add(id);
    const group: DetailGroup = { id, rows };
    if ((DETAIL_CATEGORIES as readonly unknown[]).includes(g.category)) group.category = g.category as DetailCategory;
    const title = surfaceText(g.title, MAX_TITLE);
    if (title) group.title = title;
    out.push(group);
  }
  return out;
}

const answers = new Map<string, Map<string, DetailGroup[]>>();
const snapshots = new Map<string, readonly DrawnDetailGroup[]>();
const listeners = createListeners();
const EMPTY: readonly DrawnDetailGroup[] = Object.freeze([]);

function changed(key?: string): void {
  if (key === undefined) snapshots.clear();
  else snapshots.delete(key);
  listeners.notify();
}

export function subscribeDetailRows(listener: () => void): () => void {
  const unsubscribe = listeners.subscribe(listener);
  const unsubscribeSignals = subscribeSurfaceSignals(listener);
  return () => { unsubscribe(); unsubscribeSignals(); };
}

/** Whether any plugin gives detail rows: the panel mounts nothing for them otherwise. */
export function detailRowsWanted(): boolean {
  return emailHooks.onEmailDetailRows.size > 0;
}

export function detailRowsVersion(): number {
  return surfaceSignalVersion('detail-rows');
}

/** One message's groups as drawn, in the plugins' order. Stable until something changes. */
export function detailGroupsFor(key: string): readonly DrawnDetailGroup[] {
  const cached = snapshots.get(key);
  if (cached) return cached;
  const out: DrawnDetailGroup[] = [];
  for (const [pluginId, groups] of answers.get(key) ?? []) {
    const entry = getActive(pluginId);
    if (!entry) continue;
    for (const g of groups) out.push({ ...g, pluginId, pluginName: displayName(entry.plugin), key: `${pluginId}:${g.id}` });
  }
  const snapshot = out.length === 0 ? EMPTY : Object.freeze(out);
  snapshots.set(key, snapshot);
  return snapshot;
}

function remember(key: string, pluginId: string, groups: DetailGroup[]): void {
  let perPlugin = answers.get(key);
  if (!perPlugin) {
    if (groups.length === 0) return;
    if (answers.size >= REMEMBERED_MESSAGES) {
      const oldest = answers.keys().next().value;
      if (oldest !== undefined) { answers.delete(oldest); snapshots.delete(oldest); }
    }
    perPlugin = new Map();
    answers.set(key, perPlugin);
  }
  watchRunning();
  if (groups.length === 0) perPlugin.delete(pluginId);
  else perPlugin.set(pluginId, groups);
  if (perPlugin.size === 0) answers.delete(key);
  changed(key);
}

/** Ask the plugins for the rows of one message's details; each answer is drawn as it comes. */
export function askDetailRows(key: string, view: () => EmailReadView): void {
  rounds.ask(key, view);
}

const rounds = new AskRounds(emailHooks.onEmailDetailRows, (key, pluginId, given) => {
  const entry = getActive(pluginId);
  // Drawn in the details panel, as the email-details-section slot is.
  if (given && entry && pluginHasPermission(entry.plugin, 'ui:email-details')) remember(key, pluginId, checkDetailGroups(given.value));
});

// What plugins said about the account's messages goes with a sign-out, as
// the reader notices do (reader-notices.ts).
onForgetPluginAccount(() => {
  if (answers.size === 0) return;
  answers.clear();
  changed();
});

let watching = false;
/**
 * A plugin that is no longer running takes its rows with it. Subscribed when
 * the first rows come in, so importing this module does not reach into the
 * registry.
 */
function watchRunning(): void {
  if (watching) return;
  watching = true;
  subscribeActive(() => {
    let any = false;
    for (const [key, perPlugin] of answers) {
      for (const id of [...perPlugin.keys()]) if (!getActive(id)) { perPlugin.delete(id); any = true; }
      if (perPlugin.size === 0) answers.delete(key);
    }
    if (any) changed();
  });
}

/** Test helper. */
export function resetDetailRows(): void {
  answers.clear();
  snapshots.clear();
  rounds.clear();
}
