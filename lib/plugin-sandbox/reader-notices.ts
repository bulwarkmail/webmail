// Notices plugins put in the reader as data, drawn by the host like its own
// reader notices (remote content held back, a read receipt, an invitation):
// an icon in a tone, a title, a line or two of text and up to three actions.
//
// A plugin gives them two ways, which come together per message:
// - the onReaderNotices hook: asked for each message the reader shows (the
//   open message, every unfolded message of a conversation) with the
//   message's view, answering with that message's notices;
// - api.ui.setReaderNotices({ id, accountId }, notices): replaces what the
//   plugin shows for one message at any time, e.g. "Translating…" and then
//   the translation, without the host asking.
//
// The message shows at once; notices arrive when a plugin answers. The last
// answer per message is kept in memory, and for the last STORED_MESSAGES
// messages per plugin also in the account's record (account-records.ts:
// gone at sign-out, a wipe and with the plugin; bound to the plugin's
// bundle), so a message opened again, also after a reload, paints its
// notices with its body (and the plugin's new answer then replaces them). A click
// on an action reaches the plugin as onAction with surface "reader-notices".

import { emailHooks } from '../plugin-hooks';
import { preloadIcons } from '@/components/icons/named';
import type { EmailReadView } from '../plugin-types';
import { all as allActive, get as getActive, subscribe as subscribeActive } from './registry';
import { currentRecordAccount, readAccountRecord, writeAccountRecord } from './account-records';
import { pluginHasPermission } from './permissions';
import { runPluginAction } from './actions';
import { surfaceIcon, surfaceId, surfaceText, surfaceTone, type PluginTone } from './surface-data';
import { bumpSurfaceSignal, subscribeSurfaceSignals, surfaceSignalVersion } from './surface-signals';
import { AskRounds } from './ask-rounds';
import { pluginDeviceType, useUIStore } from '@/stores/ui-store';
import { onForgetPluginAccount } from './storage-scope';

export interface ReaderNoticeAction {
  id: string;
  label: string;
  icon?: string;
  /** Drawn first and in the text colour instead of muted. */
  primary?: boolean;
}

export interface PluginReaderNotice {
  id: string;
  tone: PluginTone;
  /** A host icon name; else the tone's icon. */
  icon?: string;
  /** First line, in medium weight. */
  title?: string;
  /** Plain text under the title; line breaks are kept (at most 8 lines). */
  text?: string;
  actions: ReaderNoticeAction[];
  /** A close button; a click hides it for this message and tells the plugin (actionId "dismiss"). */
  dismissible?: boolean;
  /** A spinner in place of the icon, e.g. while translating. */
  busy?: boolean;
}

export interface DrawnReaderNotice extends PluginReaderNotice {
  pluginId: string;
  pluginName: string;
  /** `<pluginId>:<id>`, unique in one message's notices. */
  key: string;
}

export const MAX_NOTICES_PER_PLUGIN = 3;
export const MAX_NOTICE_ACTIONS = 3;
export const MAX_NOTICE_TITLE = 120;
export const MAX_NOTICE_TEXT = 600;
export const MAX_NOTICE_ACTION_LABEL = 40;
/** The action id a dismiss arrives with; a plugin's own actions can't use it. */
export const DISMISS_ACTION_ID = 'dismiss';
/** Messages whose answers are kept in memory. */
const REMEMBERED_MESSAGES = 300;
/** Messages whose answers are kept per plugin across page loads. */
export const STORED_MESSAGES = 100;
/** Answers are written to storage this long after they came, together. */
export const STORE_DELAY_MS = 1000;

/**
 * Check and copy what a plugin sent. Entries of the wrong shape are left out
 * (a notice needs an id and a title or text); throws only when it isn't a
 * list, so a plugin's call learns it. Sizes are capped and text is plain.
 */
export function checkReaderNotices(value: unknown): PluginReaderNotice[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('notices must be a list');
  const out: PluginReaderNotice[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (out.length >= MAX_NOTICES_PER_PLUGIN) break;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const n = raw as Record<string, unknown>;
    const id = surfaceId(n.id);
    if (!id || seen.has(id)) continue;
    const title = surfaceText(n.title, MAX_NOTICE_TITLE);
    const text = surfaceText(n.text, MAX_NOTICE_TEXT, { multiline: true, maxLines: 8 });
    if (!title && !text) continue;
    seen.add(id);
    const notice: PluginReaderNotice = { id, tone: surfaceTone(n.tone, 'info'), actions: [] };
    const icon = surfaceIcon(n.icon);
    if (icon) notice.icon = icon;
    if (title) notice.title = title;
    if (text) notice.text = text;
    if (n.dismissible === true) notice.dismissible = true;
    if (n.busy === true) notice.busy = true;
    if (Array.isArray(n.actions)) {
      const ids = new Set<string>();
      for (const a of n.actions) {
        if (notice.actions.length >= MAX_NOTICE_ACTIONS) break;
        if (!a || typeof a !== 'object') continue;
        const act = a as Record<string, unknown>;
        const actionId = surfaceId(act.id);
        const label = surfaceText(act.label, MAX_NOTICE_ACTION_LABEL);
        if (!actionId || !label || actionId === DISMISS_ACTION_ID || ids.has(actionId)) continue;
        ids.add(actionId);
        const action: ReaderNoticeAction = { id: actionId, label };
        const actionIcon = surfaceIcon(act.icon);
        if (actionIcon) action.icon = actionIcon;
        if (act.primary === true) action.primary = true;
        notice.actions.push(action);
      }
      // The primary action comes first, as in the app's own bars.
      notice.actions.sort((x, y) => Number(!!y.primary) - Number(!!x.primary));
    }
    out.push(notice);
  }
  return out;
}

/** The key the reader names a message by: its account and id (ids repeat across accounts). */
export function readerMessageKey(emailId: string, accountId?: string | null): string {
  return `${accountId ?? ''}/${emailId}`;
}

// message key → plugin → its notices for that message (insertion order is the plugins' order).
const answers = new Map<string, Map<string, PluginReaderNotice[]>>();
const dismissed = new Set<string>();
const snapshots = new Map<string, readonly DrawnReaderNotice[]>();
const listeners = new Set<() => void>();
/** Plugins that gave notices through the API (they count as using the surface). */
const apiUsers = new Set<string>();
const EMPTY: readonly DrawnReaderNotice[] = Object.freeze([]);

function changed(key?: string): void {
  if (key === undefined) snapshots.clear();
  else snapshots.delete(key);
  for (const l of listeners) {
    try { l(); } catch { /* ignore */ }
  }
}

export function subscribeReaderNotices(listener: () => void): () => void {
  listeners.add(listener);
  const unsubscribeSignals = subscribeSurfaceSignals(listener);
  return () => { listeners.delete(listener); unsubscribeSignals(); };
}

/** Whether any plugin uses reader notices: the reader mounts nothing for them otherwise. */
export function readerNoticesWanted(): boolean {
  return emailHooks.onReaderNotices.size > 0 || apiUsers.size > 0;
}

/**
 * Changes when the plugins that use reader notices change (a handler came or
 * went, a plugin gave notices unasked): the reader asks again.
 */
export function readerNoticesVersion(): number {
  return surfaceSignalVersion('reader-notices');
}

function remember(key: string, pluginId: string, notices: PluginReaderNotice[], keep = true): void {
  if (keep) keepForLater(key, pluginId, notices);
  let perPlugin = answers.get(key);
  if (!perPlugin) {
    if (notices.length === 0) return;
    watchRunning();
    if (answers.size >= REMEMBERED_MESSAGES) {
      const oldest = answers.keys().next().value;
      if (oldest !== undefined) { answers.delete(oldest); snapshots.delete(oldest); }
    }
    perPlugin = new Map();
    answers.set(key, perPlugin);
  } else {
    // Most recently used last.
    answers.delete(key);
    answers.set(key, perPlugin);
  }
  if (notices.length === 0) perPlugin.delete(pluginId);
  else {
    perPlugin.set(pluginId, notices);
    // An icon outside the curated set waits for the whole set: start it now.
    preloadIcons(notices.flatMap((n) => [n.icon, ...n.actions.map((a) => a.icon)]));
  }
  if (perPlugin.size === 0) answers.delete(key);
  changed(key);
}

/** Whether the plugin may draw in the reader: the email-banner slot's permission. */
function mayDraw(pluginId: string): boolean {
  const entry = getActive(pluginId);
  return !!entry && pluginHasPermission(entry.plugin, 'ui:email-banner');
}

const TONE_RANK: Record<PluginTone, number> = { danger: 0, warning: 1, success: 2, info: 2, neutral: 2 };

/**
 * One message's notices as drawn: warnings and dangers first, then the rest,
 * each group in the plugins' order and each plugin's in its own order.
 * Stable until something changes.
 */
export function readerNoticesFor(key: string): readonly DrawnReaderNotice[] {
  const cached = snapshots.get(key);
  if (cached) return cached;
  if (!answers.has(key)) restore(key);
  const perPlugin = answers.get(key);
  let out: DrawnReaderNotice[] = [];
  if (perPlugin) {
    for (const [pluginId, notices] of perPlugin) {
      const entry = getActive(pluginId);
      if (!entry) continue;
      for (const n of notices) {
        if (dismissed.has(`${key}\u0000${pluginId}\u0000${n.id}`)) continue;
        out.push({ ...n, pluginId, pluginName: entry.plugin.name, key: `${pluginId}:${n.id}` });
      }
    }
    out = out.map((n, i) => ({ n, i })).sort((a, b) => TONE_RANK[a.n.tone] - TONE_RANK[b.n.tone] || a.i - b.i).map(({ n }) => n);
  }
  const snapshot = out.length === 0 ? EMPTY : Object.freeze(out);
  snapshots.set(key, snapshot);
  return snapshot;
}

/**
 * Ask the plugins for one message's notices. Each answer is drawn as it
 * comes; a plugin that throws or runs out of time keeps its last answer.
 * Nothing when no plugin listens. While the message is being asked, a plugin
 * that started since is asked once that round is over.
 */
export function askReaderNotices(key: string, view: () => EmailReadView): void {
  rounds.ask(key, view);
}

const rounds = new AskRounds(emailHooks.onReaderNotices, (key, pluginId, given) => {
  if (!given || !mayDraw(pluginId)) return;
  let notices: PluginReaderNotice[] = [];
  try { notices = checkReaderNotices(given.value); } catch { /* not a list: none */ }
  remember(key, pluginId, notices);
// The device the reader is laid out for, as slots' shouldShow get it: a
// plugin may offer on a phone what a desktop has elsewhere (a panel).
}, () => ({ deviceType: pluginDeviceType(useUIStore.getState()) }));

/** `api.ui.setReaderNotices(email, notices)`: replace what the plugin shows for one message. */
export function setReaderNotices(pluginId: string, email: unknown, notices: unknown): void {
  const target = typeof email === 'string' ? { id: email } : email as { id?: unknown; accountId?: unknown } | null;
  if (!target || typeof target !== 'object' || typeof target.id !== 'string' || !target.id || target.id.length > 256) {
    throw new Error('ui.setReaderNotices: pass the message as { id, accountId? }');
  }
  if (target.accountId !== undefined && target.accountId !== null && (typeof target.accountId !== 'string' || target.accountId.length > 256)) {
    throw new Error('ui.setReaderNotices: accountId must be a string');
  }
  const checked = checkReaderNotices(notices);
  if (!apiUsers.has(pluginId)) {
    watchRunning();
    apiUsers.add(pluginId);
    bumpSurfaceSignal('reader-notices');
  }
  remember(readerMessageKey(target.id, target.accountId as string | undefined), pluginId, checked);
}

/** A click on a notice's action (or its close button). */
export function runReaderNoticeAction(notice: DrawnReaderNotice, actionId: string, emailId: string, accountId: string | null | undefined): void {
  if (actionId === DISMISS_ACTION_ID) {
    const key = readerMessageKey(emailId, accountId);
    dismissed.add(`${key}\u0000${notice.pluginId}\u0000${notice.id}`);
    changed(key);
  }
  const surface = 'reader-notices';
  void runPluginAction(notice.pluginId, surface, actionId, {
    emailId,
    ...(accountId ? { accountId } : {}),
    noticeId: notice.id,
  });
}

// What plugins said about the account's messages goes with a sign-out. The
// keys name JMAP accounts, not logins, so every account's go: the plugins
// are asked again when a message is opened.
onForgetPluginAccount(() => {
  storedCache.clear();
  pendingStore.clear();
  restored.clear();
  if (storeTimer) { clearTimeout(storeTimer); storeTimer = null; }
  if (answers.size === 0 && dismissed.size === 0) return;
  answers.clear();
  dismissed.clear();
  changed();
});

/** Drop everything of a plugin that stopped (turned off, removed, failed). */
export function clearPluginReaderNotices(pluginId: string): void {
  let any = apiUsers.delete(pluginId);
  for (const [key, perPlugin] of answers) {
    if (perPlugin.delete(pluginId)) {
      any = true;
      if (perPlugin.size === 0) answers.delete(key);
    }
  }
  for (const d of [...dismissed]) {
    if (d.split('\u0000')[1] === pluginId) dismissed.delete(d);
  }
  if (any) {
    changed();
    bumpSurfaceSignal('reader-notices');
  }
}

// ─── Kept across page loads ──────────────────────────────────

interface StoredNotices {
  hash: string;
  /** [message key, notices], oldest first. */
  messages: Array<[string, PluginReaderNotice[]]>;
}

const normalHash = (hash: string | null | undefined) => (hash ?? '').replace(/^"|"$/g, '').trim().toLowerCase();
/** The parsed record per account and plugin. */
const storedCache = new Map<string, StoredNotices | null>();
/** Answers waiting to be written: account and plugin → message key → notices, with the bundle. */
const pendingStore = new Map<string, { account: string; pluginId: string; hash: string; messages: Map<string, PluginReaderNotice[]> }>();
const cacheKey = (account: string, pluginId: string) => `${account} ${pluginId}`;
let storeTimer: ReturnType<typeof setTimeout> | null = null;
/** Messages already looked up in storage on this page load. */
const restored = new Set<string>();

function storedOf(account: string, pluginId: string, hash: string): StoredNotices | null {
  const ck = cacheKey(account, pluginId);
  if (!storedCache.has(ck)) {
    let rec: StoredNotices | null = null;
    try {
      const raw = readAccountRecord(pluginId, 'reader-notices', undefined, account);
      const parsed = raw ? JSON.parse(raw) as Partial<StoredNotices> : null;
      if (parsed && typeof parsed.hash === 'string' && Array.isArray(parsed.messages)) rec = { hash: parsed.hash, messages: parsed.messages };
    } catch {
      rec = null;
    }
    storedCache.set(ck, rec);
  }
  const rec = storedCache.get(ck) ?? null;
  return rec && rec.hash === hash ? rec : null;
}

function keepForLater(key: string, pluginId: string, notices: PluginReaderNotice[]): void {
  const hash = normalHash(getActive(pluginId)?.bundleHash);
  const account = currentRecordAccount();
  if (!hash || !account) return;
  const ck = cacheKey(account, pluginId);
  let pending = pendingStore.get(ck);
  if (!pending || pending.hash !== hash) pendingStore.set(ck, pending = { account, pluginId, hash, messages: new Map() });
  pending.messages.set(key, notices);
  storeTimer ??= setTimeout(flushStore, STORE_DELAY_MS);
}

function flushStore(): void {
  storeTimer = null;
  for (const [ck, { account, pluginId, hash, messages: fresh }] of pendingStore) {
    const rec = storedOf(account, pluginId, hash) ?? { hash, messages: [] };
    const messages = rec.messages.filter(([key]) => !fresh.has(key));
    for (const [key, notices] of fresh) if (notices.length > 0) messages.push([key, notices]);
    const next: StoredNotices = { hash, messages: messages.slice(-STORED_MESSAGES) };
    storedCache.set(ck, next);
    writeAccountRecord(pluginId, 'reader-notices', next.messages.length === 0 ? null : JSON.stringify(next), account);
  }
  pendingStore.clear();
}

/** What the running plugins said about this message on an earlier page load. */
function restore(key: string): void {
  if (restored.has(key)) return;
  const account = currentRecordAccount();
  if (!account) return;
  restored.add(key);
  if (restored.size > REMEMBERED_MESSAGES) restored.delete(restored.values().next().value as string);
  for (const entry of allActive()) {
    if (entry.failed || !pluginHasPermission(entry.plugin, 'ui:email-banner')) continue;
    const hash = normalHash(entry.bundleHash);
    const found = hash ? storedOf(account, entry.plugin.id, hash)?.messages.find(([k]) => k === key) : undefined;
    if (!found) continue;
    let notices: PluginReaderNotice[] = [];
    try { notices = checkReaderNotices(found[1]); } catch { continue; }
    if (notices.length === 0) continue;
    let perPlugin = answers.get(key);
    if (!perPlugin) {
      watchRunning();
      answers.set(key, perPlugin = new Map());
    }
    perPlugin.set(entry.plugin.id, notices);
  }
}

/** For tests: write what waits at once. */
export function flushStoredReaderNotices(): void {
  if (storeTimer) clearTimeout(storeTimer);
  flushStore();
}

let watching = false;
/**
 * A plugin that is no longer running takes its notices with it. Subscribed
 * when the first notices come in, so importing this module does not reach
 * into the registry.
 */
function watchRunning(): void {
  if (watching) return;
  watching = true;
  subscribeActive(() => {
    const gone = new Set<string>();
    for (const perPlugin of answers.values()) for (const id of perPlugin.keys()) if (!getActive(id)) gone.add(id);
    for (const id of apiUsers) if (!getActive(id)) gone.add(id);
    for (const id of gone) clearPluginReaderNotices(id);
    // Names and running state are read when drawn.
    if (gone.size === 0 && answers.size > 0) changed();
  });
}

/** Test helper. */
export function resetReaderNotices(): void {
  storedCache.clear();
  pendingStore.clear();
  restored.clear();
  if (storeTimer) { clearTimeout(storeTimer); storeTimer = null; }
  answers.clear();
  dismissed.clear();
  snapshots.clear();
  rounds.clear();
  apiUsers.clear();
}
