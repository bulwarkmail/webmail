// Buttons and menu entries plugins declare as data (`api.ui.setActions`).
// The host draws them in its own style on the surface named in the slot
// catalogue (kind: 'action'); a click goes back to the plugin with the
// surface's context, filtered by the plugin's permissions.

import { slotSpec } from '../plugin-slot-catalog';
import { isAllowedPluginCombo } from './shortcuts';
import { MAIL_ACCOUNT_KINDS, type MailAccountKind } from './account-kind';
import { ACTIONS_PREFIX } from './host-keys';
import { readAccountRecord, writeAccountRecord } from './account-records';
import { noteUserAction } from './user-actions';
import { preloadIcons } from '@/components/icons/named';
import type { InstalledPlugin } from '../plugin-types';
import { displayName } from './plugin-display';

export interface PluginAction {
  id: string;
  label: string;
  /** Name of a host icon (see components/icons); unknown names show none. */
  icon?: string;
  /** Lower comes first; default 100. */
  order?: number;
  /** Show only for these folder roles (message surfaces), e.g. ["inbox"]. */
  mailboxRoles?: string[];
  /** Show only for attachments or files of these MIME types (prefix match, "image/"). */
  mimeTypes?: string[];
  /**
   * Show only for messages in these kinds of mail account (message surfaces):
   * the user's own, a group account (a team mailbox) or a mailbox someone
   * shared. Where the host can't tell the account, the action is hidden.
   */
  accounts?: MailAccountKind[];
  /**
   * Show only when the message has this keyword (message surfaces). A
   * trailing `*` matches any keyword that starts with the rest
   * (`"$assigned:*"`). Hidden where there is no single message.
   */
  hasKeyword?: string;
  /** Show only when the message lacks this keyword; `*` as in hasKeyword. */
  notKeyword?: string;
  /**
   * Show only when the message list row carries a plugin row badge
   * (onEmailListItemRender) with this key: a state the plugin knows and the
   * message's keywords don't, such as a follow-up of the user's own on a
   * team mailbox's message. Hidden where the surface draws no row badges.
   */
  hasBadge?: string;
  /** Show only when the row carries no badge with this key; as hasBadge. */
  notBadge?: string;
  /**
   * Show only for an event whose meeting link starts with this address
   * ("https://meet.example.org/"; the plugin names its own service), or that has any meeting link ("*"). On the
   * event surfaces (calendar-event-actions, calendar-event-detail), where the
   * host checks it against the event as shown, without asking the plugin;
   * hidden elsewhere. The link is the event's meeting link field, else a
   * meeting link in its location or description, as the app shows it.
   */
  hasMeetingLink?: string;
  /** Show only for an event without such a meeting link; as hasMeetingLink. */
  notMeetingLink?: string;
  /** A danger action is drawn in red. */
  danger?: boolean;
  /**
   * A key combination for the action ("Ctrl+Shift+A"), on surfaces that bind
   * one (composer-toolbar-actions: while the composer has focus). Needs Alt,
   * Ctrl/Cmd+Shift or Ctrl/Cmd+Alt, like plugin shortcuts.
   */
  shortcut?: string;
  /**
   * On menu surfaces (the composer's Options and Send menus): draw the entry
   * as a check item, ticked or not. The plugin updates it with setActions.
   */
  checked?: boolean;
  /**
   * On button surfaces (the top bar, toolbars): draw the button as a toggle,
   * pressed or not, e.g. while the plugin's filter runs. The plugin updates
   * it with setActions. Where a button lands in a menu (the phone header's,
   * a toolbar's "more") it shows as a tick. Menu surfaces use `checked`.
   */
  pressed?: boolean;
  /** A second line under the label, on menu surfaces. Up to 120 characters. */
  description?: string;
  /**
   * Drawn but not clickable (greyed out), e.g. Encrypt while a recipient has
   * no certificate. On the composer's surfaces; elsewhere ignored.
   */
  disabled?: boolean;
  /**
   * A count on the action, e.g. how many filters it applies: on buttons a
   * bubble on the tinted button, as the search's filter button draws its
   * count; in menus after the label. 0 shows none, above 99 "99+".
   */
  badge?: number;
  /**
   * A check item that, ticked, makes the message signed or encrypted (the
   * composer's Options menu). While one is ticked, proofreading sends
   * nothing. Only for plugins with crypto:full or email:raw-send.
   */
  protects?: 'sign' | 'encrypt';
  /**
   * The action looks the same whatever happens (no state of the plugin's
   * own changes it), so the host may draw it from the last start before the
   * plugin is up. Without it the host infers this: an action with `pressed`,
   * `checked`, `badge` or `disabled` waits for the plugin. Actions with
   * `hasBadge` or `notBadge` always wait, since the badges come from the plugin.
   */
  static?: boolean;
  /**
   * The plugin's main action on this surface: drawn first among the
   * plugin buttons, and in a bar that folds its items into More (the
   * reader toolbar), the last plugin button to give way. The app's own
   * buttons still stay longer.
   */
  primary?: boolean;
}

export interface RegisteredAction extends PluginAction {
  pluginId: string;
  pluginName: string;
  /** Drawn from the last start; the plugin isn't up yet. */
  remembered?: boolean;
}

export const MAX_ACTIONS_PER_SURFACE = 8;
const ID_RE = /^[a-z0-9][a-z0-9-_.]{0,39}$/i;
/** A host icon name, the one rule for plugin actions, list filters and row badges. */
export const PLUGIN_ICON_RE = /^[A-Za-z0-9-]{1,40}$/;
const ROLE_RE = /^[a-z]{1,20}$/;
const MIME_RE = /^[a-z0-9.+-]+\/[a-z0-9.+*-]*$/i;
// A JMAP keyword as plugins may set one (host-api.ts), or its start and `*`.
const KEYWORD_PATTERN_RE = /^[a-z0-9$][a-z0-9$_.:-]{0,127}\*?$/i;
// A row badge's key (components/email/plugin-row-badges.tsx keeps up to 100 characters).
const BADGE_KEY_RE = /^[a-z0-9][a-z0-9_.:-]{0,99}$/i;
/** The longest meeting link start an action may name. */
const MAX_MEETING_PREFIX = 200;

/** "*" or the start of an http(s) address, lower case; null when it is neither. */
function meetingLinkPattern(value: unknown): string | null {
  if (value === '*') return '*';
  if (typeof value !== 'string' || value.length > MAX_MEETING_PREFIX || /\s/.test(value)) return null;
  try {
    const url = new URL(value);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null;
  } catch {
    return null;
  }
  return value.toLowerCase();
}

/** Surfaces that take actions, from the slot catalogue (also frame slots that take them as data). */
export function isActionSurface(surface: string): boolean {
  const spec = slotSpec(surface);
  return spec?.kind === 'action' || spec?.actions === true;
}

/** Check and copy what a plugin sent; throws with a message the plugin sees. */
export function checkActions(value: unknown): PluginAction[] {
  if (!Array.isArray(value)) throw new Error('actions must be a list');
  if (value.length > MAX_ACTIONS_PER_SURFACE) throw new Error(`At most ${MAX_ACTIONS_PER_SURFACE} actions per surface`);
  const seen = new Set<string>();
  return value.map((raw, i) => {
    if (!raw || typeof raw !== 'object') throw new Error(`actions[${i}] must be an object`);
    const a = raw as Record<string, unknown>;
    if (typeof a.id !== 'string' || !ID_RE.test(a.id)) throw new Error(`actions[${i}].id is invalid`);
    if (seen.has(a.id)) throw new Error(`actions[${i}].id is used twice`);
    seen.add(a.id);
    if (typeof a.label !== 'string' || !a.label.trim() || a.label.length > 60) throw new Error(`actions[${i}].label is required (max 60 characters)`);
    const out: PluginAction = { id: a.id, label: a.label.trim() };
    if (a.icon !== undefined) {
      if (typeof a.icon !== 'string' || !PLUGIN_ICON_RE.test(a.icon)) throw new Error(`actions[${i}].icon is invalid`);
      out.icon = a.icon;
    }
    if (a.order !== undefined) {
      if (typeof a.order !== 'number' || !Number.isFinite(a.order)) throw new Error(`actions[${i}].order must be a number`);
      out.order = a.order;
    }
    if (a.mailboxRoles !== undefined) {
      if (!Array.isArray(a.mailboxRoles) || a.mailboxRoles.length > 10 || !a.mailboxRoles.every((r) => typeof r === 'string' && ROLE_RE.test(r))) {
        throw new Error(`actions[${i}].mailboxRoles must be a list of folder roles`);
      }
      out.mailboxRoles = [...a.mailboxRoles] as string[];
    }
    if (a.mimeTypes !== undefined) {
      if (!Array.isArray(a.mimeTypes) || a.mimeTypes.length > 20 || !a.mimeTypes.every((m) => typeof m === 'string' && MIME_RE.test(m))) {
        throw new Error(`actions[${i}].mimeTypes must be a list of MIME types`);
      }
      out.mimeTypes = (a.mimeTypes as string[]).map((m) => m.toLowerCase());
    }
    if (a.accounts !== undefined) {
      if (!Array.isArray(a.accounts) || a.accounts.length === 0 || !a.accounts.every((k) => (MAIL_ACCOUNT_KINDS as readonly unknown[]).includes(k))) {
        throw new Error(`actions[${i}].accounts must be a list of "personal", "group" and "shared"`);
      }
      out.accounts = [...new Set(a.accounts as MailAccountKind[])];
    }
    for (const field of ['hasKeyword', 'notKeyword'] as const) {
      if (a[field] === undefined) continue;
      if (typeof a[field] !== 'string' || !KEYWORD_PATTERN_RE.test(a[field] as string)) {
        throw new Error(`actions[${i}].${field} must be a keyword, optionally ending in *`);
      }
      out[field] = (a[field] as string).toLowerCase();
    }
    for (const field of ['hasBadge', 'notBadge'] as const) {
      if (a[field] === undefined) continue;
      if (typeof a[field] !== 'string' || !BADGE_KEY_RE.test(a[field] as string)) {
        throw new Error(`actions[${i}].${field} must be a row badge's key`);
      }
      out[field] = a[field] as string;
    }
    for (const field of ['hasMeetingLink', 'notMeetingLink'] as const) {
      if (a[field] === undefined) continue;
      const pattern = meetingLinkPattern(a[field]);
      if (!pattern) throw new Error(`actions[${i}].${field} must be "*" or the start of an http or https address (at most ${MAX_MEETING_PREFIX} characters)`);
      out[field] = pattern;
    }
    if (a.danger !== undefined) out.danger = a.danger === true;
    if (a.static !== undefined) {
      if (typeof a.static !== 'boolean') throw new Error(`actions[${i}].static must be true or false`);
      out.static = a.static;
    }
    if (a.primary !== undefined) {
      if (typeof a.primary !== 'boolean') throw new Error(`actions[${i}].primary must be true or false`);
      out.primary = a.primary;
    }
    if (a.checked !== undefined) {
      if (typeof a.checked !== 'boolean') throw new Error(`actions[${i}].checked must be true or false`);
      out.checked = a.checked;
    }
    if (a.pressed !== undefined) {
      if (typeof a.pressed !== 'boolean') throw new Error(`actions[${i}].pressed must be true or false`);
      out.pressed = a.pressed;
    }
    if (a.disabled !== undefined) {
      if (typeof a.disabled !== 'boolean') throw new Error(`actions[${i}].disabled must be true or false`);
      if (a.disabled) out.disabled = true;
    }
    if (a.protects !== undefined) {
      if (a.protects !== 'sign' && a.protects !== 'encrypt') throw new Error(`actions[${i}].protects must be "sign" or "encrypt"`);
      out.protects = a.protects;
    }
    if (a.description !== undefined) {
      if (typeof a.description !== 'string' || a.description.length > 120) throw new Error(`actions[${i}].description must be a string of up to 120 characters`);
      if (a.description.trim()) out.description = a.description.trim();
    }
    if (a.badge !== undefined) {
      if (typeof a.badge !== 'number' || !Number.isSafeInteger(a.badge) || a.badge < 0) throw new Error(`actions[${i}].badge must be a whole number from 0`);
      if (a.badge > 0) out.badge = a.badge;
    }
    if (a.shortcut !== undefined) {
      if (typeof a.shortcut !== 'string' || a.shortcut.length > 30 || !isAllowedPluginCombo(a.shortcut)) {
        throw new Error(`actions[${i}].shortcut must use Alt, Ctrl+Shift or Ctrl+Alt`);
      }
      out.shortcut = a.shortcut;
    }
    return out;
  });
}

// pluginId → surface → actions
const registry = new Map<string, Map<string, RegisteredAction[]>>();
const listeners = new Set<() => void>();
const snapshots = new Map<string, RegisteredAction[]>();

// What a plugin set for one composer's copy of an action (setActionState):
// `${pluginId}\u0000${surface}\u0000${actionId}\u0000${composerId}` → state.
const composerStates = new Map<string, ActionState>();
const composerSnapshots = new Map<string, RegisteredAction[]>();

/** The parts of an action a plugin may set per composer. */
export interface ActionState {
  checked?: boolean;
  pressed?: boolean;
  label?: string;
  description?: string;
  disabled?: boolean;
}

/** The surfaces whose actions take a state per composer. */
export function isComposerActionSurface(surface: string): boolean {
  const spec = slotSpec(surface);
  return !!spec && spec.kind === 'action' && spec.area === 'composer';
}

/** A state from a plugin, checked; null clears it. */
export function checkActionState(value: unknown): ActionState | null {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('state must be an object or null');
  const v = value as Record<string, unknown>;
  const out: ActionState = {};
  for (const key of Object.keys(v)) {
    if (!['checked', 'pressed', 'label', 'description', 'disabled'].includes(key)) throw new Error(`state has an unknown property "${key}"`);
  }
  for (const key of ['checked', 'pressed', 'disabled'] as const) {
    if (v[key] === undefined) continue;
    if (typeof v[key] !== 'boolean') throw new Error(`state.${key} must be true or false`);
    out[key] = v[key] as boolean;
  }
  if (v.label !== undefined) {
    if (typeof v.label !== 'string' || !v.label.trim() || v.label.length > 80) throw new Error('state.label must be a string of 1-80 characters');
    out.label = v.label.trim();
  }
  if (v.description !== undefined) {
    if (typeof v.description !== 'string' || v.description.length > 120) throw new Error('state.description must be a string of up to 120 characters');
    out.description = v.description.trim();
  }
  return out;
}

function stateKey(pluginId: string, surface: string, actionId: string, composerId: string): string {
  return `${pluginId}\u0000${surface}\u0000${actionId}\u0000${composerId}`;
}

/** Set (or with null clear) what one composer shows for one of the plugin's actions. */
export function setActionState(pluginId: string, surface: string, actionId: string, composerId: string, state: ActionState | null): void {
  const key = stateKey(pluginId, surface, actionId, composerId);
  if (state === null) {
    if (!composerStates.delete(key)) return;
  } else {
    composerStates.set(key, state);
  }
  changed();
}

/** The composer closed: what plugins set for it goes. */
export function clearComposerActionStates(composerId: string): void {
  let any = false;
  for (const key of composerStates.keys()) {
    if (key.endsWith(`\u0000${composerId}`)) {
      composerStates.delete(key);
      any = true;
    }
  }
  if (any) changed();
}

/**
 * The actions on a composer surface as `composerId` shows them: each with
 * what its plugin set for that composer on top. Stable until something changes.
 */
export function actionsForComposer(surface: string, composerId: string | null | undefined): RegisteredAction[] {
  const base = actionsFor(surface);
  if (!composerId || composerStates.size === 0) return base;
  const cacheKey = `${surface}\u0000${composerId}`;
  const cached = composerSnapshots.get(cacheKey);
  if (cached) return cached;
  const out = base.map((a) => {
    const state = composerStates.get(stateKey(a.pluginId, surface, a.id, composerId));
    if (!state) return a;
    const merged: RegisteredAction = { ...a, ...state };
    if (state.description === '') delete merged.description;
    return merged;
  });
  composerSnapshots.set(cacheKey, out);
  return out;
}

function changed(): void {
  snapshots.clear();
  composerSnapshots.clear();
  for (const l of listeners) {
    try { l(); } catch { /* ignore */ }
  }
}

export function subscribeActions(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function setPluginActions(pluginId: string, pluginName: string, surface: string, actions: PluginAction[]): void {
  let surfaces = registry.get(pluginId);
  if (!surfaces) {
    surfaces = new Map();
    registry.set(pluginId, surfaces);
  }
  if (actions.length === 0) surfaces.delete(surface);
  else surfaces.set(surface, actions.map((a) => ({ ...a, pluginId, pluginName })));
  // The plugin's own list replaces what was drawn from the last start.
  rememberedSurfaces.get(pluginId)?.delete(surface);
  scheduleRemember(pluginId);
  changed();
}

/** Drop everything a plugin declared (it was turned off or removed). */
export function clearPluginActions(pluginId: string): void {
  let any = registry.delete(pluginId);
  for (const key of composerStates.keys()) {
    if (key.startsWith(`${pluginId}\u0000`)) {
      composerStates.delete(key);
      any = true;
    }
  }
  rememberedSurfaces.delete(pluginId);
  bundleHashes.delete(pluginId);
  live.delete(pluginId);
  // A click waiting for this plugin won't be delivered.
  releaseWaiters(pluginId, false);
  if (any) changed();
}

/**
 * Whether a remembered action may be drawn before its plugin is up: only
 * when nothing the plugin decides at run time changes it (see `static`).
 */
export function isStaticAction(action: PluginAction): boolean {
  if (action.hasBadge || action.notBadge) return false;
  if (action.static !== undefined) return action.static;
  return action.pressed === undefined && action.checked === undefined && !action.badge && !action.disabled;
}

/**
 * The actions on a surface, in order. The same array is returned until
 * something changes, so it can feed useSyncExternalStore. Remembered
 * actions whose look depends on the plugin wait until it is up.
 */
export function actionsFor(surface: string): RegisteredAction[] {
  const cached = snapshots.get(surface);
  if (cached) return cached;
  const out: RegisteredAction[] = [];
  for (const surfaces of registry.values()) {
    for (const action of surfaces.get(surface) ?? []) {
      if (!action.remembered || isStaticAction(action)) out.push(action);
    }
  }
  out.sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.label.localeCompare(b.label));
  snapshots.set(surface, out);
  return out;
}

// ─── Remembered actions ───────────────────────────────────────

// A plugin's buttons exist only once its background frame has booted and
// activate() has called setActions, a second or more after the toolbar
// around them. The last list per surface is kept per bundle hash, as the
// slot offers are (loader.ts), and a start with the same verified bundle
// draws it at once; the plugin's own setActions replaces it, and what it
// doesn't set again by the time it is up goes. The record holds what the
// plugin sent through setActions, checked again when it is read.

/** The bundle hash each started plugin runs; set by the loader before the plugin boots. */
const bundleHashes = new Map<string, string>();
/** Plugins whose background frame is up (activate() returned). */
const live = new Set<string>();
/** Per plugin, the surfaces still drawn from the last start. */
const rememberedSurfaces = new Map<string, Set<string>>();
const pendingWrites = new Set<string>();

function readRemembered(pluginId: string): { hash: string; surfaces: Record<string, unknown> } | null {
  try {
    const raw = readAccountRecord(pluginId, 'actions', ACTIONS_PREFIX + pluginId);
    if (!raw) return null;
    const rec = JSON.parse(raw) as { hash?: unknown; surfaces?: unknown };
    if (typeof rec.hash !== 'string' || !rec.surfaces || typeof rec.surfaces !== 'object' || Array.isArray(rec.surfaces)) return null;
    return { hash: rec.hash, surfaces: rec.surfaces as Record<string, unknown> };
  } catch {
    return null;
  }
}

/** Write a plugin's lists once per task: badge counts can change many times in a row. */
function scheduleRemember(pluginId: string): void {
  if (!bundleHashes.has(pluginId) || pendingWrites.has(pluginId)) return;
  pendingWrites.add(pluginId);
  queueMicrotask(() => {
    pendingWrites.delete(pluginId);
    const hash = bundleHashes.get(pluginId);
    if (!hash) return;
    const surfaces: Record<string, PluginAction[]> = {};
    for (const [surface, actions] of registry.get(pluginId) ?? []) {
      surfaces[surface] = actions.map(({ pluginId: _p, pluginName: _n, remembered: _r, ...action }) => action);
    }
    writeAccountRecord(pluginId, 'actions', Object.keys(surfaces).length === 0 ? null : JSON.stringify({ hash, surfaces }));
  });
}

/**
 * A plugin starts with the bundle of this hash: draw the actions it set last
 * time with the same bundle. A record of another bundle is dropped.
 */
export function restoreRememberedActions(pluginId: string, pluginName: string, hash: string): void {
  bundleHashes.set(pluginId, hash);
  live.delete(pluginId);
  const rec = readRemembered(pluginId);
  if (!rec) return;
  if (rec.hash !== hash) {
    forgetRememberedActions(pluginId);
    return;
  }
  let surfaces = registry.get(pluginId);
  const restored = new Set<string>();
  for (const [surface, list] of Object.entries(rec.surfaces)) {
    if (!isActionSurface(surface)) continue;
    let actions: PluginAction[];
    try { actions = checkActions(list); } catch { continue; }
    if (actions.length === 0 || surfaces?.has(surface)) continue;
    if (!surfaces) {
      surfaces = new Map();
      registry.set(pluginId, surfaces);
    }
    surfaces.set(surface, actions.map((a) => ({ ...a, pluginId, pluginName, remembered: true })));
    restored.add(surface);
  }
  if (restored.size === 0) return;
  rememberedSurfaces.set(pluginId, restored);
  changed();
}

/**
 * The plugin is up: what it didn't set again goes, and clicks that waited
 * for it are delivered.
 */
export function settleRememberedActions(pluginId: string): void {
  live.add(pluginId);
  const left = rememberedSurfaces.get(pluginId);
  rememberedSurfaces.delete(pluginId);
  const surfaces = registry.get(pluginId);
  if (left && left.size > 0 && surfaces) {
    for (const surface of left) surfaces.delete(surface);
    scheduleRemember(pluginId);
    changed();
  }
  releaseWaiters(pluginId, true);
}

/** A bundle hash as the server gives it (maybe quoted, any case), as verifyBundle returns it. */
function normalHash(hash: string | null | undefined): string {
  return (hash ?? '').replace(/^"|"$/g, '').trim().toLowerCase();
}

/**
 * Draws the remembered actions of the plugins that are on, before any of them
 * starts, for the bundle each is installed with. Called when the plugin list
 * is read from storage, so the toolbars have them on their first render; the
 * loader checks the bundle's hash again when the plugin starts.
 */
export function showRememberedActionsOf(plugins: readonly InstalledPlugin[]): void {
  const icons: string[] = [];
  for (const plugin of plugins) {
    const hash = normalHash(plugin.bundleHash);
    if (!plugin.enabled || plugin.status === 'error' || !hash) continue;
    restoreRememberedActions(plugin.id, displayName(plugin), hash);
    for (const actions of registry.get(plugin.id)?.values() ?? []) for (const a of actions) if (a.icon) icons.push(a.icon);
  }
  // An icon outside the curated set waits for the whole set: start it now.
  if (icons.length > 0) void preloadIcons(icons);
}

/** Once the plugins have started: the remembered actions of one that is not running come down. */
export function settleRememberedActionsOf(plugins: readonly Pick<InstalledPlugin, 'id' | 'status'>[]): void {
  for (const plugin of plugins) {
    if (plugin.status !== 'running' && (rememberedSurfaces.has(plugin.id) || isPluginStarting(plugin.id))) clearPluginActions(plugin.id);
  }
}

/** The plugin failed to start: its remembered actions come down and aren't drawn next time. */
export function dropRememberedActions(pluginId: string): void {
  clearPluginActions(pluginId);
  forgetRememberedActions(pluginId);
}

/** Forget what a plugin set last time (it was removed, or its bundle changed). */
export function forgetRememberedActions(pluginId: string): void {
  try { localStorage.removeItem(ACTIONS_PREFIX + pluginId); } catch { /* ignore */ }
  writeAccountRecord(pluginId, 'actions', null);
}

// ─── Clicks before the plugin is up ───────────────────────────

/** How long a click on a remembered action waits for its plugin. */
export const ACTION_WAIT_MS = 15_000;

/** A click couldn't reach the plugin: it didn't come up in time, failed, or dropped the action. */
export class ActionNotReadyError extends Error {
  constructor(readonly pluginId: string, readonly pluginName: string) {
    super(`${pluginName} isn't ready`);
    this.name = 'ActionNotReadyError';
  }
}

const waiters = new Map<string, Set<(up: boolean) => void>>();

function releaseWaiters(pluginId: string, up: boolean): void {
  const set = waiters.get(pluginId);
  if (!set) return;
  waiters.delete(pluginId);
  for (const resolve of set) resolve(up);
}

/** Resolves true once the plugin is up, false when it fails or takes longer than `ms`. */
function waitForPlugin(pluginId: string, ms: number): Promise<boolean> {
  if (live.has(pluginId)) return Promise.resolve(true);
  return new Promise((resolve) => {
    let set = waiters.get(pluginId);
    if (!set) {
      set = new Set();
      waiters.set(pluginId, set);
    }
    const done = (up: boolean) => {
      clearTimeout(timer);
      set!.delete(done);
      resolve(up);
    };
    const timer = setTimeout(() => done(false), ms);
    set.add(done);
  });
}

/** Whether the plugin is starting: its actions may come from the last start, and clicks wait. */
export function isPluginStarting(pluginId: string): boolean {
  return bundleHashes.has(pluginId) && !live.has(pluginId);
}

/** An action's badge as drawn: "99+" past two digits, like the other badges. */
export function badgeText(count: number): string {
  return count > 99 ? '99+' : String(count);
}

/**
 * What an action's conditions are checked against. A missing folder role or
 * MIME type isn't checked; a missing account kind or keyword list hides the
 * actions that name one, since the surface is not about one message.
 */
export interface ActionFilter {
  mailboxRole?: string | null;
  mimeType?: string | null;
  /** The account kind of the message (or of the open folder, for the selection toolbar). */
  accountKind?: MailAccountKind | null;
  /** The message's keywords. */
  keywords?: readonly string[] | null;
  /** The keys of the row's plugin badges; none where the surface draws no row. */
  badges?: readonly string[] | null;
  /** The event's meeting link (null: it has none); undefined where the surface is not about an event. */
  meetingLink?: string | null;
}

/** Whether a meeting link matches an action's pattern ("*" or the start of the address). */
export function meetingLinkMatches(link: string | null, pattern: string): boolean {
  if (!link) return false;
  return pattern === '*' || link.trim().toLowerCase().startsWith(pattern);
}

/** Whether `keywords` holds `pattern` (exact, or a prefix ending in `*`), case-insensitively. */
export function keywordMatches(keywords: readonly string[], pattern: string): boolean {
  const p = pattern.toLowerCase();
  if (p.endsWith('*')) {
    const prefix = p.slice(0, -1);
    return keywords.some((k) => k.toLowerCase().startsWith(prefix));
  }
  return keywords.some((k) => k.toLowerCase() === p);
}

/** Whether an action applies to a folder role, a MIME type, a message's account and keywords. */
export function actionApplies(action: PluginAction, ctx: ActionFilter): boolean {
  if (action.mailboxRoles && ctx.mailboxRole !== undefined && !action.mailboxRoles.includes(ctx.mailboxRole ?? '')) return false;
  if (action.accounts && (!ctx.accountKind || !action.accounts.includes(ctx.accountKind))) return false;
  if (action.hasKeyword || action.notKeyword) {
    if (!ctx.keywords) return false;
    if (action.hasKeyword && !keywordMatches(ctx.keywords, action.hasKeyword)) return false;
    if (action.notKeyword && keywordMatches(ctx.keywords, action.notKeyword)) return false;
  }
  if (action.hasBadge || action.notBadge) {
    if (!ctx.badges) return false;
    if (action.hasBadge && !ctx.badges.includes(action.hasBadge)) return false;
    if (action.notBadge && ctx.badges.includes(action.notBadge)) return false;
  }
  if (action.hasMeetingLink || action.notMeetingLink) {
    if (ctx.meetingLink === undefined) return false;
    if (action.hasMeetingLink && !meetingLinkMatches(ctx.meetingLink, action.hasMeetingLink)) return false;
    if (action.notMeetingLink && meetingLinkMatches(ctx.meetingLink, action.notMeetingLink)) return false;
  }
  if (action.mimeTypes && ctx.mimeType !== undefined) {
    const type = (ctx.mimeType ?? '').toLowerCase();
    if (!action.mimeTypes.some((m) => (m.endsWith('/') || m.endsWith('/*') ? type.startsWith(m.replace(/\*$/, '')) : type === m))) return false;
  }
  return true;
}

/** Test helper. */
export function resetActions(): void {
  registry.clear();
  composerStates.clear();
  rememberedSurfaces.clear();
  bundleHashes.clear();
  live.clear();
  for (const id of [...waiters.keys()]) releaseWaiters(id, false);
  changed();
}

// ─── Clicks ───────────────────────────────────────────────────

/**
 * Delivers a click to the plugin. Set by the loader, which owns the running
 * plugins; it filters `context` by the surface's props and the plugin's
 * permissions before anything crosses into the sandbox.
 */
export type ActionDispatcher = (pluginId: string, surface: string, actionId: string, context: Record<string, unknown>) => Promise<void>;

let dispatcher: ActionDispatcher | null = null;

export function setActionDispatcher(next: ActionDispatcher | null): void {
  dispatcher = next;
}

/**
 * A click on one of a plugin's actions. While the plugin is still starting
 * (the button came from the last start) the click waits for it, at most
 * ACTION_WAIT_MS, and is then delivered if the plugin still offers the
 * action; otherwise it rejects with ActionNotReadyError.
 */
export async function runAction(action: RegisteredAction, surface: string, context: Record<string, unknown>): Promise<void> {
  if (isPluginStarting(action.pluginId)) {
    const up = await waitForPlugin(action.pluginId, ACTION_WAIT_MS);
    const still = up && (registry.get(action.pluginId)?.get(surface) ?? []).some((a) => a.id === action.id && !a.remembered);
    if (!still) throw new ActionNotReadyError(action.pluginId, action.pluginName);
  }
  await runPluginAction(action.pluginId, surface, action.id, context);
}

/** A click on something a plugin gave as data elsewhere (a search result's entry). */
export async function runPluginAction(pluginId: string, surface: string, actionId: string, context: Record<string, unknown>): Promise<void> {
  // The user clicked something of the plugin's: it may open its panel on a phone now.
  noteUserAction(pluginId);
  if (!dispatcher) return;
  await dispatcher(pluginId, surface, actionId, context);
}
