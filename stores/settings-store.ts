import { create } from 'zustand';
import { densityVarsFor, isDensity, type Density } from '@/lib/density';
import { persist } from 'zustand/middleware';
import { useThemeStore } from './theme-store';
import { useLocaleStore } from './locale-store';
import { usePolicyStore } from './policy-store';
import type { SettingsPolicy, SettingRestriction } from '@/lib/admin/types';
import type { EmailTemplate } from '@/lib/template-types';
import type { NotificationSoundChoice } from '@/lib/notification-sound';
import { EMPTY_NOTIFICATION_MUTES, normalizeNotificationMutes, type NotificationMutes } from '@/lib/notification-mutes';
import { apiFetch } from '@/lib/browser-navigation';
import { writePushPreferences } from '@/lib/push-preferences';
import { calendarHooks, settingsHooks } from '@/lib/plugin-hooks';
import { BIRTHDAY_CALENDAR_ID } from '@/lib/birthday-calendar';
import { generateAccountId } from '@/lib/account-utils';
import { subscriptionOwnerFor } from '@/lib/calendar-subscription-sync';
import { sanitizeVisibilityChoices, type CalendarVisibilityChoices } from '@/lib/calendar-visibility';
import { DEFAULT_EVENT_LENGTH, isEventLength, type EventLength } from '@/lib/calendar-event-length';
import type { FolderCountMode } from '@/lib/folder-counts';
import { DEFAULT_FILES_SETTINGS, normalizeFilesSettings, type FilesSettings } from '@/lib/files-settings';
import { orderForMailbox, sanitizeSortLevels, type MessageListOrderScope, type SortLevel } from '@/lib/message-list-order';
import { isSearchDefaultScope, type SearchDefaultScope } from '@/lib/search-default-scope';
import { UNREAD_SECTION_SIZE, isUnreadSectionSize } from '@/lib/unread-first';
import { DEFAULT_COMPOSE_PLACEMENT, isComposePlacement, type ComposePlacement } from '@/lib/compose-placement';
import { EMPTY_SIGNATURE_DETAILS, sanitizeSignatureDetails, type SignatureDetails } from '@/lib/org-signature';
import { sanitizeFavoriteFolders } from '@/lib/favorite-folders';
import {
  ACCESSIBILITY_DEFAULTS,
  ACCESSIBILITY_KEYS,
  UNLOCKABLE_SETTING_KEYS,
  applyAccessibilityTo,
  isAllowedAccessibilityValue,
  toastDurationAtLeast,
  type AccessibilitySettings,
  type FontSize,
} from '@/lib/accessibility-settings';
import {
  DEFAULT_SUB_ADDRESS_DELIMITER,
  isValidSubAddressDelimiter,
} from '@/lib/sub-addressing';
import {
  SETTINGS_STAMPS_FIELD,
  NEVER_CHANGED,
  asFirstCopy,
  emptyLocalStamps,
  holdsOwnSettings,
  localChangeWins,
  parseLocalStamps,
  readStamps,
  type LocalSettingStamps,
} from '@/lib/settings-sync-stamps';
import { PLUGIN_SYNC_FIELD } from '@/lib/plugin-sync';
import { exportPluginSync, importPluginSync, onPluginSyncChange, setPluginSyncAccount } from '@/lib/plugin-sandbox/synced-prefs';
import { nextStamp } from '@/lib/settings-metadata-sync';
import { sanitizeSavedSearches, type SavedSearch } from '@/lib/jmap/search-utils';
import { getDesktopBridge } from '@/lib/desktop/bridge';
import { forgetSignedOutChoices, signedOutChoices } from '@/lib/signed-out-choices';
import { isValidKeywordDefinitionId, MAX_KEYWORD_LABEL_LENGTH } from '@/lib/keyword-nesting';

// Use console directly to avoid circular dependency with lib/debug.ts
// (debug.ts imports useSettingsStore for debugMode check)
const syncLog = (...args: unknown[]) => console.log('[SETTINGS_SYNC]', ...args);
const syncWarn = (...args: unknown[]) => console.warn('[SETTINGS_SYNC]', ...args);
const syncError = (...args: unknown[]) => console.error('[SETTINGS_SYNC]', ...args);

/** True for a non-null, non-array plain object (the allMailFolderIds map shape). */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Settings sync state (module-level, not persisted)
let syncEnabled = false;
let syncUsername: string | null = null;
let syncServerUrl: string | null = null;
let syncTimeout: ReturnType<typeof setTimeout> | null = null;
let pendingSync: SettingsSyncJob | null = null;
let isLoadingFromServer = false;
// Set by loadFromServer when this browser holds templates (or deletions) the
// server blob lacks, or setting changes the server never got; enableSync then
// pushes once instead of waiting for the next unrelated settings change.
let pushAfterLoad = false;
// Writes the user didn't make (an admin policy's defaults, a server copy
// being applied): they get no change stamp.
let unstampedWrites = 0;
// Wired up in the window-only init block below; null during SSR.
let requestSync: (() => void) | null = null;
// Account whose settings could not be loaded while this browser still held
// another account's. enableSync leaves sync off for it, or the next change
// would push the other account's settings under its name (#1185).
let blockedSyncAccountId: string | null = null;
// The account whose settings this tab has in memory. Another tab can write its
// own account's into the storage without this one taking them over. Undefined
// until the store has started: then the storage says it.
let shownOwner: string | null | undefined;
// The account the server had no settings of at the last load: what goes up is
// its first copy (asFirstCopy).
let firstCopyFor: string | null = null;

// settings-storage is one store for the whole browser. This key names the
// account whose server copy it currently mirrors, so a different account
// signing in can tell the local settings are not its own (#1185). Unset in
// browsers that never synced, where the local settings are the user's own
// device settings and the first sign-in adopts them.
const SETTINGS_OWNER_KEY = 'settings-sync-owner';

// Accounts whose settings load from the server has finished (with or
// without a copy) since this page loaded.
const settledLoads = new Set<string>();

/** Whether this account's settings load has finished in this page. */
export function isSettingsLoadSettled(accountId: string): boolean {
  return settledLoads.has(accountId);
}

const settledListeners = new Set<(accountId: string) => void>();

/** Called whenever an account's settings load finishes (with or without a copy). */
export function onSettingsLoadSettled(listener: (accountId: string) => void): () => void {
  settledListeners.add(listener);
  return () => settledListeners.delete(listener);
}

/** The account whose server copy the local settings (and template list) mirror; null if none. */
export function readSettingsOwner(): string | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage.getItem(SETTINGS_OWNER_KEY);
  } catch {
    return null;
  }
}

function writeSettingsOwner(accountId: string | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (accountId) window.localStorage.setItem(SETTINGS_OWNER_KEY, accountId);
    else window.localStorage.removeItem(SETTINGS_OWNER_KEY);
  } catch {
    /* storage unavailable */
  }
}

// Tabs of one browser share settings-storage, template-storage and the
// stamps, and each can have another account open. `settings-sync-owner` names
// the account all three belong to; a tab that writes them for its own account
// takes them over as a whole (claimStorage), so a later start never finds one
// account's settings next to another's templates.

/** The account the settings are pushed to, while one is set. */
function syncedAccountId(): string | null {
  return syncUsername && syncServerUrl ? generateAccountId(syncUsername, syncServerUrl) : null;
}

/** Whether what the browser keeps now is not of the account synced or, while sync is off, shown here. */
export function storageIsAnothers(): boolean {
  const own = syncedAccountId() ?? shownOwner ?? null;
  return own !== null && readSettingsOwner() !== own;
}

/** What the tab shows and what the browser keeps are this account's from now on. */
function ownBy(accountId: string | null): void {
  shownOwner = accountId;
  writeSettingsOwner(accountId);
}

let claiming = false;

/** This tab just wrote its settings over another account's: all of the storage becomes this one's. */
function claimStorage(): void {
  if (claiming || !storageIsAnothers()) return;
  claiming = true;
  try {
    const stamps = tabStamps;
    ownBy(syncedAccountId());
    saveLocalStamps(stamps ?? emptyLocalStamps());
    // Both stores write what they hold on any change.
    useSettingsStore.setState({});
    templateSyncBridge?.persist?.();
  } finally {
    claiming = false;
  }
}

// When each setting changed here, and which changes the server hasn't taken
// yet (lib/settings-sync-stamps). Kept next to settings-storage, so a change
// whose push a reload, a closed window or a lost connection cut off is kept
// on the next load instead of being overwritten by the older server copy.
// Read fresh each time: tabs of one browser share it, like settings-storage.
const SETTINGS_STAMPS_KEY = 'settings-sync-stamps';

// While another tab's account has the storage, this tab goes by the ones it
// read or wrote last.
let tabStamps: LocalSettingStamps | null = null;

function getLocalStamps(): LocalSettingStamps {
  if (storageIsAnothers()) return structuredClone(tabStamps ?? emptyLocalStamps());
  try {
    if (typeof window === 'undefined') return emptyLocalStamps();
    tabStamps = parseLocalStamps(window.localStorage.getItem(SETTINGS_STAMPS_KEY));
    return structuredClone(tabStamps);
  } catch {
    return emptyLocalStamps();
  }
}

function saveLocalStamps(local: LocalSettingStamps): void {
  tabStamps = structuredClone(local);
  if (storageIsAnothers()) return;
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(SETTINGS_STAMPS_KEY, JSON.stringify(local));
  } catch {
    /* storage unavailable */
  }
}

function markLocalChange(keys: string[]): void {
  const local = getLocalStamps();
  const seen = readSeenSettingStamps();
  const now = Date.now();
  let seenChanged = false;
  for (const key of keys) {
    // Later than the stamp it replaces, even when that came from a device
    // whose clock runs ahead: the change made here is the newer one.
    const at = nextStamp(Math.max(local.stamps[key] ?? 0, seen[key] ?? 0), now);
    local.stamps[key] = at;
    local.dirty[key] = at;
    if (key in seen) {
      delete seen[key];
      seenChanged = true;
    }
  }
  saveLocalStamps(local);
  if (seenChanged) writeSeenSettingStamps(seen);
  metadataSyncHooks?.onLocalChange(keys);
}

// Newer stamps of the account's metadata that this browser saw but didn't
// take (a value it can't use, a setting the admin pins): a change made here
// is stamped after them (stores/settings-metadata-sync).
const SETTINGS_SEEN_KEY = 'settings-sync-seen';

function readSeenSettingStamps(): Record<string, number> {
  try {
    if (typeof window === 'undefined') return {};
    return readStamps(JSON.parse(window.localStorage.getItem(SETTINGS_SEEN_KEY) ?? '{}'));
  } catch {
    return {};
  }
}

function writeSeenSettingStamps(seen: Record<string, number>): void {
  try {
    if (typeof window === 'undefined') return;
    if (Object.keys(seen).length > 0) window.localStorage.setItem(SETTINGS_SEEN_KEY, JSON.stringify(seen));
    else window.localStorage.removeItem(SETTINGS_SEEN_KEY);
  } catch {
    /* storage unavailable */
  }
}

/** Note account stamps this browser saw but didn't take; drop the ones a taken stamp has passed. */
export function noteSeenSettingStamps(seenNow: Record<string, number>, taken: Record<string, number>): void {
  const seen = readSeenSettingStamps();
  let changed = false;
  for (const [key, at] of Object.entries(taken)) {
    if (key in seen && seen[key] <= at) {
      delete seen[key];
      changed = true;
    }
  }
  for (const [key, at] of Object.entries(seenNow)) {
    if ((seen[key] ?? 0) >= at) continue;
    seen[key] = at;
    changed = true;
  }
  if (changed) writeSeenSettingStamps(seen);
}

// --- Settings in the account's metadata ----------------------------------------
// stores/settings-metadata-sync keeps the settings the mobile app has in the
// account's private Inbox metadata, next to /api/settings (lib/settings-metadata-sync).

interface MetadataSyncHooks {
  /** The user changed these settings here (they have a new stamp). */
  onLocalChange: (keys: string[]) => void;
  /** Sync was switched on or off, or moved to another account. */
  onTargetChange: () => void;
}

let metadataSyncHooks: MetadataSyncHooks | null = null;

export function registerMetadataSyncHooks(hooks: MetadataSyncHooks | null): void {
  metadataSyncHooks = hooks;
}

/** The account the settings sync with now: null while sync is off, or switched off by the user. */
export function settingsSyncTarget(): { username: string; serverUrl: string } | null {
  if (!syncEnabled || !syncUsername || !syncServerUrl) return null;
  if (useSettingsStore.getState().settingsSyncDisabled) return null;
  return { username: syncUsername, serverUrl: syncServerUrl };
}

/** When each setting last changed, by name, as this browser knows it. */
export function readLocalSettingStamps(): Record<string, number> {
  return getLocalStamps().stamps;
}

/**
 * Stamps of settings whose value here is already the account's: the stamp is
 * taken over, nothing is marked to send.
 */
export function adoptSettingStamps(stamps: Record<string, number>): void {
  if (Object.keys(stamps).length === 0) return;
  const local = getLocalStamps();
  for (const [key, at] of Object.entries(stamps)) {
    local.stamps[key] = at;
    if (key === 'theme') local.stamps.themeChosen = at;
  }
  saveLocalStamps(local);
}

function hasUnsyncedChanges(): boolean {
  return Object.keys(getLocalStamps().dirty).length > 0;
}

/** The server took a push: its changes are no longer only here. */
function acknowledgeChanges(sent: Record<string, number>): void {
  const local = getLocalStamps();
  let changed = false;
  for (const [key, at] of Object.entries(sent)) {
    if (local.dirty[key] === at) {
      delete local.dirty[key];
      changed = true;
    }
  }
  if (changed) saveLocalStamps(local);
}

function clearLocalStamps(): void {
  tabStamps = null;
  try {
    if (typeof window !== 'undefined') window.localStorage.removeItem(SETTINGS_STAMPS_KEY);
  } catch {
    /* storage unavailable */
  }
}

const SYNC_DEBOUNCE_MS = 2000;
// Browsers refuse a keepalive request body over 64 KiB.
const KEEPALIVE_MAX_BYTES = 60 * 1024;

interface SettingsSyncJob {
  username: string;
  serverUrl: string;
  settings: Record<string, unknown>;
  /** The unsynced changes this push carries, to clear once the server has them. */
  dirty: Record<string, number>;
}

// In the desktop app a closing window or quitting app waits for the pending
// push, through the shell's lifecycle bridge; only while one is pending, so
// a window with nothing to send closes at once.
let stopDesktopFlush: (() => void) | null = null;

function syncDesktopFlush(): void {
  if (!pendingSync) {
    stopDesktopFlush?.();
    stopDesktopFlush = null;
    return;
  }
  if (stopDesktopFlush) return;
  const lifecycle = getDesktopBridge()?.lifecycle;
  if (lifecycle) {
    stopDesktopFlush = lifecycle.onFlushRequest(async () => {
      await useSettingsStore.getState().flushSync();
      return {};
    });
  }
}

/** Takes the pending push off the debounce timer. */
function takePendingSync(): SettingsSyncJob | null {
  if (syncTimeout) {
    clearTimeout(syncTimeout);
    syncTimeout = null;
  }
  const job = pendingSync;
  pendingSync = null;
  syncDesktopFlush();
  return job;
}

// --- Template sync bridge ---------------------------------------------------
// Templates ride along in the synced settings blob (#825), but template-store
// cannot be imported statically from here: it reaches this module through
// lib/utils -> lib/debug, and the resulting import cycle leaves one side's
// bindings uninitialized depending on which module loads first. Instead,
// template-store registers itself here during its own module init.
interface TemplateSyncBridge {
  /**
   * The templates of the account `accountId` (the one being synced, or the
   * active one). `storedInAccount`: they live in the account's own server
   * storage (JMAP metadata, Stalwart 1.0), so a sync push leaves them out
   * and the stored blob drops them (`templatesInMetadata`).
   */
  getSyncedState: (opts?: { accountId?: string }) => {
    templates: EmailTemplate[];
    deletedTemplateIds: Record<string, string>;
    storedInAccount?: boolean;
  };
  applySyncedState: (
    templates: unknown,
    deletedTemplateIds: unknown,
    opts: { merge: boolean; accountId?: string }
  ) => void;
  /** Writes the list to the browser's storage as this tab holds it. */
  persist?: () => void;
}

let templateSyncBridge: TemplateSyncBridge | null = null;
// Wired up in the window-only init block below; null during SSR.
let onTemplateStoreChange: (() => void) | null = null;

export function registerTemplateSyncBridge(
  bridge: TemplateSyncBridge,
  subscribe: (listener: () => void) => void
): void {
  templateSyncBridge = bridge;
  subscribe(() => onTemplateStoreChange?.());
}

/** Order-independent fingerprint of a template list plus its tombstones. */
function templateStateKey(templates: unknown, deletedTemplateIds: unknown): string {
  const list = Array.isArray(templates)
    ? templates
        .filter((t): t is { id: string; updatedAt?: unknown } =>
          typeof t === 'object' && t !== null && typeof (t as { id?: unknown }).id === 'string')
        .map((t) => `${t.id}@${String(t.updatedAt)}`)
        .sort()
    : [];
  const tombstones = isPlainRecord(deletedTemplateIds) ? Object.keys(deletedTemplateIds).sort() : [];
  return JSON.stringify([list, tombstones]);
}

/**
 * Whether the local template state differs from what a server blob carries,
 * so the blob needs a push. False when there is nothing local to push.
 */
function localTemplatesAhead(serverSettings: Record<string, unknown> | null, accountId?: string): boolean {
  const local = templateSyncBridge?.getSyncedState({ accountId });
  if (!local) return false;
  // Templates kept in the account leave the blob: push once to drop them.
  if (local.storedInAccount) return !!serverSettings && Array.isArray(serverSettings.templates);
  if (local.templates.length === 0 && Object.keys(local.deletedTemplateIds).length === 0) return false;
  if (!serverSettings) return true;
  return templateStateKey(local.templates, local.deletedTemplateIds) !==
    templateStateKey(serverSettings.templates, serverSettings.deletedTemplateIds);
}

// --- Calendar subscription sync bridge ---------------------------------------
// iCal subscriptions ride along in the synced settings blob to avoid turning
// into writable/lost calendars on browser cache clear or new devices.
interface CalendarSubscriptionSyncBridge {
  getSyncedState: () => {
    icalSubscriptions: Array<{ owner?: string }>;
    deletedSubscriptionIds: Record<string, string>;
  };
  applySyncedState: (
    subscriptions: unknown,
    deletedSubscriptionIds: unknown,
    opts: { merge: boolean; owner?: string }
  ) => void;
}

let calendarSubscriptionSyncBridge: CalendarSubscriptionSyncBridge | null = null;
let onCalendarSubscriptionStoreChange: (() => void) | null = null;

export function registerCalendarSubscriptionSyncBridge(
  bridge: CalendarSubscriptionSyncBridge,
  subscribe: (listener: () => void) => void
): void {
  calendarSubscriptionSyncBridge = bridge;
  subscribe(() => onCalendarSubscriptionStoreChange?.());
}

// --- Calendar view sync bridge -----------------------------------------------
// The calendar's view (Settings > Calendar > Default view) lives in the
// calendar store, which imports this one, so it rides along in the synced
// blob as `calendarView` through this bridge, as theme and locale do (#1953).
interface CalendarViewSyncBridge {
  get: () => string;
  /** Shows the synced view; a value this build doesn't know is ignored. */
  apply: (view: unknown) => void;
}

let calendarViewSyncBridge: CalendarViewSyncBridge | null = null;
let onCalendarViewChange: (() => void) | null = null;

export function registerCalendarViewSyncBridge(bridge: CalendarViewSyncBridge): void {
  calendarViewSyncBridge = bridge;
}

/** The user picked another calendar view: it goes up with the settings. */
export function noteCalendarViewChange(): void {
  onCalendarViewChange?.();
}

/**
 * Pushes one snapshot. `keepalive` lets it finish after the page is gone
 * (when it is small enough). A push that can't reach the server leaves its
 * changes marked unsynced: they go out when the connection is back, and the
 * next load keeps them.
 */
async function syncSettingsJob(job: SettingsSyncJob, retries = 1, opts?: { keepalive?: boolean }): Promise<void> {
  syncLog('Syncing settings to server for', job.username);
  const body = JSON.stringify({ username: job.username, serverUrl: job.serverUrl, settings: job.settings });
  const keepalive = opts?.keepalive === true && new TextEncoder().encode(body).length <= KEEPALIVE_MAX_BYTES;
  let res: Response;
  try {
    res = await apiFetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      ...(keepalive ? { keepalive: true } : {}),
    });
  } catch (error) {
    syncWarn('Settings sync could not reach the server; the changes stay marked to send:', error);
    return;
  }
  if (res.status === 404) {
    syncWarn('Settings sync endpoint returned 404, disabling sync');
    syncEnabled = false;
  } else if (res.status === 403) {
    syncWarn('Settings sync rejected (identity mismatch), disabling sync');
    syncEnabled = false;
  } else if (res.status >= 500 && retries > 0) {
    const body = await res.json().catch(() => ({}));
    syncWarn('Settings sync got server error:', body.error || `status ${res.status}`, '- retrying...');
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return syncSettingsJob(job, retries - 1);
  } else if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    syncError('Settings sync failed:', body.error || `status ${res.status}`);
  } else {
    acknowledgeChanges(job.dirty);
    if (firstCopyFor === generateAccountId(job.username, job.serverUrl)) firstCopyFor = null;
    syncLog('Settings synced to server successfully');
    void settingsHooks.onSettingsSync.emit({ direction: 'pushed' });
  }
}

/**
 * Keys the app writes for its own bookkeeping rather than because the user
 * changed a preference. Plugins are neither asked nor told about these: a
 * plugin vetoing "the welcome banner was dismissed" would leave the banner
 * stuck, and reporting it as a preference change is noise.
 *
 * How the line is drawn: a key belongs here when only the app writes it (a
 * dismissed banner, a finished tour) and Settings shows no control for it.
 * Everything else set through updateSetting is a user preference. When the
 * app itself writes a user-facing key (a one-time migration, a default
 * resolved on first connect), the caller passes `{ internal: true }`.
 * Imports, resets and server loads have their own hooks (onSettingsImport,
 * onSettingsReset, onSettingsSync) and do not fire per-key ones.
 */
const BOOKKEEPING_SETTING_KEYS = new Set<string>(['onboardingCompleted', 'tourCompleted', 'emailKeywordsChoiceTracked']);

/**
 * Runs a user's change to one preference through the plugin hooks: asks
 * onBeforeSettingChange first (false keeps the old value), applies it, then
 * tells onSettingChange. With no interceptor registered the change applies
 * synchronously, so inputs bound to the store keep behaving as before.
 */
/**
 * Turning proofreading off, overall or for one plugin, stops text going to a
 * plugin: no plugin may hold that up (onBeforeSettingChange).
 */
function stopsSendingText(key: string, value: unknown, previous: unknown): boolean {
  if (key === 'proofreading') return value === false;
  if (key !== 'proofreadingPlugins' || !value || typeof value !== 'object') return false;
  const before = (previous && typeof previous === 'object' ? previous : {}) as Record<string, unknown>;
  return Object.entries(value as Record<string, unknown>).some(([id, on]) => on === false && before[id] !== false);
}

function changePreference(key: string, value: unknown, previous: unknown, apply: () => void): void {
  const commit = () => {
    apply();
    void settingsHooks.onSettingChange.emit({ key, value, previous });
  };
  if (settingsHooks.onBeforeSettingChange.size === 0 || stopsSendingText(key, value, previous)) {
    commit();
    return;
  }
  void settingsHooks.onBeforeSettingChange.intercept({ key, value, previous }).then((allowed) => {
    if (allowed) commit();
  });
}

// The colour goes out as stored: a palette key, or a custom #rrggbb picked in settings.
function toKeywordViews(keywords: KeywordDefinition[]): { id: string; name: string; color: string }[] {
  return keywords.map((k) => ({ id: k.id, name: k.label, color: k.color }));
}

export type { FontSize } from '@/lib/accessibility-settings';
export type { Density } from '@/lib/density';
/**
 * Which interface layout drives the shell's geometry. `default` is the app's
 * own layout; `mountain-view` is an optional alternative arrangement of the
 * chrome (search-first top bar, flat 256px navigation rail, pill Compose,
 * docked compose window) that keeps the theme's icons, type and palette.
 */
export type InterfaceLayout = 'default' | 'mountain-view';

/** A double-click on a message in the list (#1814): the reading pane as a click, or a window of its own. */
export const MESSAGE_DOUBLE_CLICK = ['reading-pane', 'new-window'] as const;
export type MessageDoubleClick = typeof MESSAGE_DOUBLE_CLICK[number];
// Mountain View's inbox: Gmail's "Default" or "Unread first" (lib/unread-first.ts).
export type MvInboxType = 'default' | 'unread-first';
export type DeleteAction = 'trash' | 'trash-and-read' | 'permanent';
export type ReplyMode = 'reply' | 'replyAll';
export type SignaturePosition = 'above_quote' | 'below_quote';
/** Whether the quoted messages in a reply start folded behind ••• (#1800). */
export type ReplyQuoteDisplay = 'collapsed' | 'expanded';
export const isReplyQuoteDisplay = (value: unknown): value is ReplyQuoteDisplay =>
  value === 'collapsed' || value === 'expanded';
export type ReplyIdentityMatch = 'exact' | 'domain';
/** How to handle an incoming Disposition-Notification-To (read-receipt) request. */
export type ReadReceiptResponse = 'ask' | 'always' | 'never';
export type MentionAddsRecipientTo = 'to' | 'cc' | 'off';
export type DateFormat = 'smart' | 'relative' | 'full';
/**
 * Regional ordering of numeric dates, independent of the `DateFormat` style.
 *   - `auto`  — follow the UI language (today's behaviour).
 *   - `iso`   — ISO 8601, `YYYY-MM-DD`.
 *   - `en-GB` — Day/Month/Year (`DD/MM/YYYY`).
 *   - `en-US` — Month/Day/Year (`MM/DD/YYYY`).
 */
export type DateLocale = 'auto' | 'iso' | 'en-GB' | 'en-US';
export type TimeFormat = '12h' | '24h';
export type FirstDayOfWeek = 0 | 1 | 6; // 0 = Sunday, 1 = Monday, 6 = Saturday
/** IANA zone id that overrides the browser's, or 'auto' to follow the browser (#755). */
export type TimeZoneSetting = 'auto' | (string & {});
export type ExternalContentPolicy = 'ask' | 'block' | 'allow';
export type MailAttachmentAction = 'preview' | 'download';
export type ToolbarPosition = 'top' | 'below-subject';
export type ArchiveMode = 'single' | 'year' | 'month';
export type MailLayout = 'split' | 'focus' | 'horizontal';

/**
 * The mail layout the mail view actually uses.
 *
 * Mountain View shows the list at full width and opens a conversation in its
 * place, which is the `focus` layout. Rather than writing `focus` into the
 * user's saved `mailLayout`, the layout in force is derived: `focus` under
 * Mountain View, the saved value otherwise. Switching back to the default
 * layout therefore restores whatever the user had chosen.
 *
 * Read the layout through this (or `useEffectiveMailLayout`) wherever it
 * decides what is drawn; read `mailLayout` itself only where the saved
 * preference is being shown or edited.
 */
export function effectiveMailLayout(mailLayout: MailLayout, interfaceLayout: InterfaceLayout, simpleMode = false): MailLayout {
  // Simple mode (Settings > Accessibility) is one column: the list, then the
  // message in its place.
  return interfaceLayout === 'mountain-view' || simpleMode ? 'focus' : mailLayout;
}

/**
 * Spacing around a message body in the reader.
 * - 'auto'  : add a gutter unless the email paints its own full-bleed background
 * - 'always': always add the gutter
 * - 'edge'  : never add one (render edge-to-edge)
 */
export type MessageSpacing = 'auto' | 'always' | 'edge';

/** Font used to render text/plain email bodies. */
export type PlainTextFont = 'mono' | 'sans';
export type CalendarHoverPreview = 'off' | 'instant' | 'delay-500ms' | 'delay-1s' | 'delay-2s';
/**
 * How the month view draws an event with a start time (#1449): a filled bar
 * like all-day events, its time and title in the calendar colour, or a dot
 * in the calendar colour before them.
 */
export type MonthTimedEventStyle = 'bar' | 'text' | 'dot';
export const MONTH_TIMED_EVENT_STYLES: readonly MonthTimedEventStyle[] = ['bar', 'text', 'dot'];
export type SendDelaySeconds = 0 | 5 | 10 | 30 | 60;
/**
 * The undo send windows a setting may hold. The page offers Off, 5, 10 and
 * 30 seconds; 60 was offered before and stays valid for those who chose it.
 */
export const SEND_DELAY_SECONDS: readonly SendDelaySeconds[] = [0, 5, 10, 30, 60];
const isSendDelaySeconds = (value: unknown): value is SendDelaySeconds =>
  SEND_DELAY_SECONDS.includes(value as SendDelaySeconds);
/** The choices the settings pages offer: 60 only to someone who has it. */
export function undoSendOptions(current: SendDelaySeconds): SendDelaySeconds[] {
  return SEND_DELAY_SECONDS.filter((seconds) => seconds !== 60 || current === 60);
}
export type ProtocolOpenMode = 'active-session' | 'new-tab';

/**
 * Settings that must never round-trip through the cross-device sync API.
 * Decided per device and kept only in the local zustand-persist storage -
 * a value already stored on the server (from a prior build) is ignored on
 * import.
 */
const DEVICE_LOCAL_SETTING_KEYS = new Set<string>(['proInterface']);

/**
 * Maps keyed by account id. Every account's server copy carries one, and a
 * server load takes only the loading account's entry.
 */
const PER_ACCOUNT_MAP_KEYS = new Set<string>(['preferredIdentityIds', 'signatureSources', 'replyOnlyIdentities', 'allMailFolderIds', 'hiddenSharedMailAccounts', 'sharedMailAccountOrder', 'unifiedExcludedSharedAccounts', 'calendarVisibility', 'savedSearches', 'favoriteFolders']);

/** A map of plugin id → boolean, whatever came in (sync, import, storage). */
function booleanRecord(value: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'boolean' && k.length <= 200 && k !== '__proto__') out[k] = v;
  }
  return out;
}

export function isWritingLanguage(value: unknown): value is string {
  return value === 'auto' || (typeof value === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8}){0,3}$/.test(value));
}

/**
 * Settings that shape views spanning every logged-in account. They are synced
 * with the active account's settings like everything else, but once a device
 * holds several logins they are that device's choice: switching to another
 * account must not turn the merged mailbox off just because that account's
 * stored settings predate it. A first login on a device still takes them from
 * the server.
 */
export const CROSS_ACCOUNT_VIEW_KEYS = new Set<string>([
  'enableUnifiedMailbox',
  'includeGroupInUnified',
  'unifiedCrossAccount',
  'enableCrossUnreadView',
  'enableCrossStarredView',
  'enableCrossAllView',
]);

export type HoverAction = 'delete' | 'star' | 'markRead' | 'archive' | 'tag' | 'spam';
/** Action fired by a mobile list-row swipe. 'none' disables that direction. */
export type SwipeAction = 'none' | 'archive' | 'delete' | 'markRead' | 'star' | 'spam';
export type HoverActionsMode = 'inline' | 'floating';
export type HoverActionsCorner = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';

export const ALL_HOVER_ACTIONS: { id: HoverAction; labelKey: string }[] = [
  { id: 'delete', labelKey: 'delete' },
  { id: 'star', labelKey: 'star' },
  { id: 'markRead', labelKey: 'mark_read' },
  { id: 'archive', labelKey: 'archive' },
  { id: 'tag', labelKey: 'tag' },
  { id: 'spam', labelKey: 'spam' },
];

export type DebugCategory = 'jmap' | 'calendar' | 'tasks' | 'auth' | 'filters' | 'email' | 'push' | 'contacts';

export const ALL_DEBUG_CATEGORIES: { id: DebugCategory; labelKey: string }[] = [
  { id: 'jmap', labelKey: 'jmap' },
  { id: 'calendar', labelKey: 'calendar' },
  { id: 'tasks', labelKey: 'tasks' },
  { id: 'auth', labelKey: 'auth' },
  { id: 'filters', labelKey: 'filters' },
  { id: 'email', labelKey: 'email' },
  { id: 'push', labelKey: 'push' },
  { id: 'contacts', labelKey: 'contacts' },
];

/** Whether a tag shows in the sidebar always, only when it has unread mail, or never. */
export type KeywordVisibility = 'show' | 'hide' | 'unread';

export interface KeywordDefinition {
  id: string;     // Used as JMAP keyword suffix: $label:<id>
  label: string;  // Display name
  color: string;  // Key from KEYWORD_PALETTE, or a custom lowercase #rrggbb (lib/tag-hex-color.ts)
  visibility?: KeywordVisibility; // Absent on tags stored before this was configurable
  addedBy?: string; // Id of the plugin that added it with keywords.add; only that plugin may update or remove it
}

/** Resolves the sidebar visibility of a tag, defaulting to always shown. */
export function getKeywordVisibility(keyword: KeywordDefinition): KeywordVisibility {
  return keyword.visibility ?? 'show';
}

export interface SidebarApp {
  id: string;
  name: string;
  url: string;
  icon: string;       // Lucide icon name (e.g. 'Globe', 'Rss')
  openMode: 'tab' | 'inline'; // Open in new tab or embed inline
  showOnMobile: boolean;
}

export interface KeywordColor {
  /** Solid swatch: the dot form and the settings swatches. */
  dot: string;
  /** The same solid colour as `dot`, for glyphs that take a text colour. */
  icon: string;
  /**
   * Lozenge background. Opaque (tag-fill-*, app/globals.css) wherever `text`
   * is a hue: a see-through fill takes on the row's colour, and the text's
   * contrast with it.
   */
  fill: string;
  /** Lozenge border. */
  border: string;
  /** Lozenge text. */
  text: string;
  /** Full-row wash when `tintListRowsByTag` is on. */
  rowTint: string;
}

/**
 * Tag colours, written out literally.
 *
 * Tailwind v4 scans this file, but only for classes that appear verbatim -
 * a composed `bg-${hue}-500` would compile to nothing. Every shade a tag can
 * take therefore has to be spelled out, which is why this map is long.
 *
 * Three shades per hue: the middle one keeps the bare hue name, so a tag
 * saved before the lighter and darker rows existed still resolves.
 */
export const KEYWORD_PALETTE: Record<string, KeywordColor> = {
  // light
  'red-light': { dot: 'bg-red-300', icon: 'text-red-300', fill: 'tag-fill-red-300', border: 'border-red-300/30', text: 'text-red-600 dark:text-red-200', rowTint: 'bg-red-50/60 dark:bg-red-950/20' },
  'orange-light': { dot: 'bg-orange-300', icon: 'text-orange-300', fill: 'tag-fill-orange-300', border: 'border-orange-300/30', text: 'text-orange-600 dark:text-orange-200', rowTint: 'bg-orange-50/60 dark:bg-orange-950/20' },
  'amber-light': { dot: 'bg-amber-300', icon: 'text-amber-300', fill: 'tag-fill-amber-300', border: 'border-amber-300/30', text: 'text-amber-600 dark:text-amber-200', rowTint: 'bg-amber-50/60 dark:bg-amber-950/20' },
  'yellow-light': { dot: 'bg-yellow-300', icon: 'text-yellow-300', fill: 'tag-fill-yellow-300', border: 'border-yellow-300/30', text: 'text-yellow-600 dark:text-yellow-200', rowTint: 'bg-yellow-50/60 dark:bg-yellow-950/20' },
  'lime-light': { dot: 'bg-lime-300', icon: 'text-lime-300', fill: 'tag-fill-lime-300', border: 'border-lime-300/30', text: 'text-lime-600 dark:text-lime-200', rowTint: 'bg-lime-50/60 dark:bg-lime-950/20' },
  'green-light': { dot: 'bg-green-300', icon: 'text-green-300', fill: 'tag-fill-green-300', border: 'border-green-300/30', text: 'text-green-600 dark:text-green-200', rowTint: 'bg-green-50/60 dark:bg-green-950/20' },
  'teal-light': { dot: 'bg-teal-300', icon: 'text-teal-300', fill: 'tag-fill-teal-300', border: 'border-teal-300/30', text: 'text-teal-600 dark:text-teal-200', rowTint: 'bg-teal-50/60 dark:bg-teal-950/20' },
  'cyan-light': { dot: 'bg-cyan-300', icon: 'text-cyan-300', fill: 'tag-fill-cyan-300', border: 'border-cyan-300/30', text: 'text-cyan-600 dark:text-cyan-200', rowTint: 'bg-cyan-50/60 dark:bg-cyan-950/20' },
  'blue-light': { dot: 'bg-blue-300', icon: 'text-blue-300', fill: 'tag-fill-blue-300', border: 'border-blue-300/30', text: 'text-blue-600 dark:text-blue-200', rowTint: 'bg-blue-50/60 dark:bg-blue-950/20' },
  'indigo-light': { dot: 'bg-indigo-300', icon: 'text-indigo-300', fill: 'tag-fill-indigo-300', border: 'border-indigo-300/30', text: 'text-indigo-600 dark:text-indigo-200', rowTint: 'bg-indigo-50/60 dark:bg-indigo-950/20' },
  'purple-light': { dot: 'bg-purple-300', icon: 'text-purple-300', fill: 'tag-fill-purple-300', border: 'border-purple-300/30', text: 'text-purple-600 dark:text-purple-200', rowTint: 'bg-purple-50/60 dark:bg-purple-950/20' },
  'pink-light': { dot: 'bg-pink-300', icon: 'text-pink-300', fill: 'tag-fill-pink-300', border: 'border-pink-300/30', text: 'text-pink-600 dark:text-pink-200', rowTint: 'bg-pink-50/60 dark:bg-pink-950/20' },
  'gray-light': { dot: 'bg-gray-300', icon: 'text-gray-300', fill: 'tag-fill-gray-300', border: 'border-gray-300/30', text: 'text-gray-600 dark:text-gray-200', rowTint: 'bg-gray-50/60 dark:bg-gray-950/20' },
  // base
  red: { dot: 'bg-red-500', icon: 'text-red-500', fill: 'tag-fill-red-500', border: 'border-red-500/30', text: 'text-red-700 dark:text-red-300', rowTint: 'bg-red-50 dark:bg-red-950/30' },
  orange: { dot: 'bg-orange-500', icon: 'text-orange-500', fill: 'tag-fill-orange-500', border: 'border-orange-500/30', text: 'text-orange-700 dark:text-orange-300', rowTint: 'bg-orange-50 dark:bg-orange-950/30' },
  amber: { dot: 'bg-amber-500', icon: 'text-amber-500', fill: 'tag-fill-amber-500', border: 'border-amber-500/30', text: 'text-amber-700 dark:text-amber-300', rowTint: 'bg-amber-50 dark:bg-amber-950/30' },
  yellow: { dot: 'bg-yellow-500', icon: 'text-yellow-500', fill: 'tag-fill-yellow-500', border: 'border-yellow-500/30', text: 'text-yellow-700 dark:text-yellow-300', rowTint: 'bg-yellow-50 dark:bg-yellow-950/30' },
  lime: { dot: 'bg-lime-500', icon: 'text-lime-500', fill: 'tag-fill-lime-500', border: 'border-lime-500/30', text: 'text-lime-700 dark:text-lime-300', rowTint: 'bg-lime-50 dark:bg-lime-950/30' },
  green: { dot: 'bg-green-500', icon: 'text-green-500', fill: 'tag-fill-green-500', border: 'border-green-500/30', text: 'text-green-700 dark:text-green-300', rowTint: 'bg-green-50 dark:bg-green-950/30' },
  teal: { dot: 'bg-teal-500', icon: 'text-teal-500', fill: 'tag-fill-teal-500', border: 'border-teal-500/30', text: 'text-teal-700 dark:text-teal-300', rowTint: 'bg-teal-50 dark:bg-teal-950/30' },
  cyan: { dot: 'bg-cyan-500', icon: 'text-cyan-500', fill: 'tag-fill-cyan-500', border: 'border-cyan-500/30', text: 'text-cyan-700 dark:text-cyan-300', rowTint: 'bg-cyan-50 dark:bg-cyan-950/30' },
  blue: { dot: 'bg-blue-500', icon: 'text-blue-500', fill: 'tag-fill-blue-500', border: 'border-blue-500/30', text: 'text-blue-700 dark:text-blue-300', rowTint: 'bg-blue-50 dark:bg-blue-950/30' },
  indigo: { dot: 'bg-indigo-500', icon: 'text-indigo-500', fill: 'tag-fill-indigo-500', border: 'border-indigo-500/30', text: 'text-indigo-700 dark:text-indigo-300', rowTint: 'bg-indigo-50 dark:bg-indigo-950/30' },
  purple: { dot: 'bg-purple-500', icon: 'text-purple-500', fill: 'tag-fill-purple-500', border: 'border-purple-500/30', text: 'text-purple-700 dark:text-purple-300', rowTint: 'bg-purple-50 dark:bg-purple-950/30' },
  pink: { dot: 'bg-pink-500', icon: 'text-pink-500', fill: 'tag-fill-pink-500', border: 'border-pink-500/30', text: 'text-pink-700 dark:text-pink-300', rowTint: 'bg-pink-50 dark:bg-pink-950/30' },
  gray: { dot: 'bg-gray-500', icon: 'text-gray-500', fill: 'tag-fill-gray-500', border: 'border-gray-500/30', text: 'text-gray-700 dark:text-gray-300', rowTint: 'bg-gray-50 dark:bg-gray-950/30' },
  // dark
  'red-dark': { dot: 'bg-red-700', icon: 'text-red-700', fill: 'tag-fill-red-700', border: 'border-red-700/30', text: 'text-red-800 dark:text-red-400', rowTint: 'bg-red-100 dark:bg-red-950/50' },
  'orange-dark': { dot: 'bg-orange-700', icon: 'text-orange-700', fill: 'tag-fill-orange-700', border: 'border-orange-700/30', text: 'text-orange-800 dark:text-orange-400', rowTint: 'bg-orange-100 dark:bg-orange-950/50' },
  'amber-dark': { dot: 'bg-amber-700', icon: 'text-amber-700', fill: 'tag-fill-amber-700', border: 'border-amber-700/30', text: 'text-amber-800 dark:text-amber-400', rowTint: 'bg-amber-100 dark:bg-amber-950/50' },
  'yellow-dark': { dot: 'bg-yellow-700', icon: 'text-yellow-700', fill: 'tag-fill-yellow-700', border: 'border-yellow-700/30', text: 'text-yellow-800 dark:text-yellow-400', rowTint: 'bg-yellow-100 dark:bg-yellow-950/50' },
  'lime-dark': { dot: 'bg-lime-700', icon: 'text-lime-700', fill: 'tag-fill-lime-700', border: 'border-lime-700/30', text: 'text-lime-800 dark:text-lime-400', rowTint: 'bg-lime-100 dark:bg-lime-950/50' },
  'green-dark': { dot: 'bg-green-700', icon: 'text-green-700', fill: 'tag-fill-green-700', border: 'border-green-700/30', text: 'text-green-800 dark:text-green-400', rowTint: 'bg-green-100 dark:bg-green-950/50' },
  'teal-dark': { dot: 'bg-teal-700', icon: 'text-teal-700', fill: 'tag-fill-teal-700', border: 'border-teal-700/30', text: 'text-teal-800 dark:text-teal-400', rowTint: 'bg-teal-100 dark:bg-teal-950/50' },
  'cyan-dark': { dot: 'bg-cyan-700', icon: 'text-cyan-700', fill: 'tag-fill-cyan-700', border: 'border-cyan-700/30', text: 'text-cyan-800 dark:text-cyan-400', rowTint: 'bg-cyan-100 dark:bg-cyan-950/50' },
  'blue-dark': { dot: 'bg-blue-700', icon: 'text-blue-700', fill: 'tag-fill-blue-700', border: 'border-blue-700/30', text: 'text-blue-800 dark:text-blue-400', rowTint: 'bg-blue-100 dark:bg-blue-950/50' },
  'indigo-dark': { dot: 'bg-indigo-700', icon: 'text-indigo-700', fill: 'tag-fill-indigo-700', border: 'border-indigo-700/30', text: 'text-indigo-800 dark:text-indigo-400', rowTint: 'bg-indigo-100 dark:bg-indigo-950/50' },
  'purple-dark': { dot: 'bg-purple-700', icon: 'text-purple-700', fill: 'tag-fill-purple-700', border: 'border-purple-700/30', text: 'text-purple-800 dark:text-purple-400', rowTint: 'bg-purple-100 dark:bg-purple-950/50' },
  'pink-dark': { dot: 'bg-pink-700', icon: 'text-pink-700', fill: 'tag-fill-pink-700', border: 'border-pink-700/30', text: 'text-pink-800 dark:text-pink-400', rowTint: 'bg-pink-100 dark:bg-pink-950/50' },
  'gray-dark': { dot: 'bg-gray-700', icon: 'text-gray-700', fill: 'tag-fill-gray-700', border: 'border-gray-700/30', text: 'text-gray-800 dark:text-gray-400', rowTint: 'bg-gray-100 dark:bg-gray-950/50' },
} as const;

/** Palette laid out as the settings picker shows it: lighter, base, darker. */
export const KEYWORD_PALETTE_ROWS: string[][] = [
  ['red-light', 'orange-light', 'amber-light', 'yellow-light', 'lime-light', 'green-light', 'teal-light', 'cyan-light', 'blue-light', 'indigo-light', 'purple-light', 'pink-light', 'gray-light'],
  ['red', 'orange', 'amber', 'yellow', 'lime', 'green', 'teal', 'cyan', 'blue', 'indigo', 'purple', 'pink', 'gray'],
  ['red-dark', 'orange-dark', 'amber-dark', 'yellow-dark', 'lime-dark', 'green-dark', 'teal-dark', 'cyan-dark', 'blue-dark', 'indigo-dark', 'purple-dark', 'pink-dark', 'gray-dark'],
];

/** The colour a tag falls back to when its definition is gone. */
export const FALLBACK_KEYWORD_COLOR = 'gray';

/**
 * The seven colour tags a new account starts with, unless the admin sets
 * `defaults.emailKeywords` (#1612). The admin console offers them as
 * ready-made tags.
 */
export const DEFAULT_KEYWORDS: KeywordDefinition[] = [
  { id: 'red', label: 'Red', color: 'red' },
  { id: 'orange', label: 'Orange', color: 'orange' },
  { id: 'yellow', label: 'Yellow', color: 'yellow' },
  { id: 'green', label: 'Green', color: 'green' },
  { id: 'blue', label: 'Blue', color: 'blue' },
  { id: 'purple', label: 'Purple', color: 'purple' },
  { id: 'pink', label: 'Pink', color: 'pink' },
];

export const DEV_KEYWORDS: KeywordDefinition[] = [
  { id: 'work', label: 'Work', color: 'blue' },
  { id: 'work/clients', label: 'Clients', color: 'teal' },
  { id: 'work/clients/acme', label: 'Acme', color: 'green' },
  { id: 'personal', label: 'Personal', color: 'purple' },
  { id: 'personal/finance', label: 'Finance', color: 'amber' },
  { id: 'receipts', label: 'Receipts', color: 'gray' },
];

const USING_MOCK_SERVER = process.env.NEXT_PUBLIC_DEV_MOCK_JMAP === 'true';

interface SettingsState extends AccessibilitySettings {
  // Appearance
  fontSize: FontSize;
  density: Density;
  interfaceLayout: InterfaceLayout;
  mvInboxType: MvInboxType;
  // How many unread messages the "Unread first" section shows (#1705).
  mvUnreadSectionSize: number;
  // The folded sections of the "Unread first" inbox; per device.
  mvUnreadSectionCollapsed: boolean;
  mvEverythingElseCollapsed: boolean;
  // Message-list ordering (#718): prioritised sort levels mapped onto the JMAP
  // Email/query sort; empty = chronological. Scope: Inbox only or every folder.
  messageListOrder: SortLevel[];
  messageListOrderScope: MessageListOrderScope;

  // Language & Region
  dateFormat: DateFormat;
  dateLocale: DateLocale;
  timeFormat: TimeFormat;
  firstDayOfWeek: FirstDayOfWeek;
  timeZone: TimeZoneSetting;

  // Email Behavior
  markAsReadDelay: number; // milliseconds (0 = instant, -1 = never)
  markReadOnReply: boolean; // Replying to or forwarding a message also marks it read, whatever markAsReadDelay says (#1756)
  deleteAction: DeleteAction;
  permanentlyDeleteJunk: boolean; // Permanently delete emails from junk/spam instead of moving to trash
  confirmBulkDelete: boolean; // Ask before moving several selected emails to Trash (permanent deletes always ask)
  messageDoubleClick: MessageDoubleClick; // What a double-click on a list row does where messages can open in their own window (#1814)
  returnToListAfterAction: boolean; // After delete / archive / move / spam / mark-unread in an open message, return to the list instead of opening the next message
  clearSearchOnFolderChange: boolean; // Reset the search query + advanced filters when switching folders, instead of re-running the search in the newly selected folder (#553 keeps it applied when this is off)
  searchDefaultScope: SearchDefaultScope; // Where a new search looks: all folders, or only the open one (#1485)
  showPreview: boolean;
  showVerificationCodes: boolean; // Offer the one-time code of a sign-in mail as a copy chip in the list and the reader
  showAttachmentChips: boolean; // Show attachment chips in the message list
  showTagChips: boolean; // Show tag badges in the message list
  groupListByDate: boolean; // Date headers (Today, Yesterday, Last week...) while the list is sorted by date
  mailLayout: MailLayout;
  listColumns: boolean; // One-line list rows as a table: From, Subject, Date and Size columns under a header (#262)
  emailsPerPage: number;
  externalContentPolicy: ExternalContentPolicy;
  messageSpacing: MessageSpacing; // Gutter around the message body in the reader
  plainTextFont: PlainTextFont; // Font for text/plain email bodies in the reader
  printTheme: string; // A plugin print style ('<pluginId>/<id>') or 'standard' (Settings > Appearance > Printing)
  mailAttachmentAction: MailAttachmentAction;
  emailAlwaysLightMode: boolean; // Always render email content in light mode
  archiveMode: ArchiveMode; // How to organize archived emails: single folder, by year, or by year+month
  hoverActions: HoverAction[]; // Quick actions shown on hover in mail list
  hoverActionsMode: HoverActionsMode; // Display mode: inline (current) or floating corner
  hoverActionsCorner: HoverActionsCorner; // Corner for floating mode
  swipeRightAction: SwipeAction; // Mobile: action when a list row is swiped right
  swipeLeftAction: SwipeAction; // Mobile: action when a list row is swiped left

  // Composer
  sendConfirmation: boolean;
  quickReplyEnabled: boolean;
  replyUnderMessage: boolean; // A reply or forward docks under its message; off, it takes the reading pane like a new message
  defaultReplyMode: ReplyMode;
  autoSelectReplyIdentity: boolean;
  replyIdentityMatch: ReplyIdentityMatch; // With autoSelectReplyIdentity on: 'exact' = configured identities only, 'domain' = also same-domain catch-all addresses (rewrites From) #1000
  plainTextMode: boolean; // Send plain text only (no rich text editor)
  /**
   * Proofreading: checker plugins (compose:check) get what the user writes
   * and underline mistakes. The admin may preset or lock it; the checker
   * reads the policy itself when it runs (lib/proofreading/gate.ts).
   */
  proofreading: boolean;
  /** The user's own on/off per checker plugin id, over `proofreading`. */
  proofreadingPlugins: Record<string, boolean>;
  /** Plugin ids whose "what is sent where" notice the user has seen. */
  proofreadingNoticeSeen: Record<string, boolean>;
  /** The language the user writes in: 'auto' or a BCP 47 tag (editor lang, checkers). */
  writingLanguage: string;
  rtlEditingSupport: boolean; // Show a per-paragraph LTR/RTL direction control in the composer (Gmail-style)
  subAddressDelimiter: string; // Character separating user from tag (e.g. "user+tag@")
  sendDelaySeconds: SendDelaySeconds;
  signaturePosition: SignaturePosition; // Position of the signature relative to quoted text in replies/forwards
  replyQuoteDisplay: ReplyQuoteDisplay; // Quoted text in a reply starts folded or shown in full
  signatureNewMailEnabled: boolean; // Insert the signature automatically in new messages
  signatureReplyForwardEnabled: boolean; // Insert the signature automatically in replies and forwards
  signatureSeparatorEnabled: boolean; // Prefix the signature with the RFC 3676 "-- " delimiter
  signatureDetails: SignatureDetails; // Title, department, phone, mobile for the organisation signature (lib/org-signature.ts)
  requestReadReceiptDefault: boolean; // Pre-check "request read receipt" in the composer
  requestDsnDefault: boolean; // Pre-check "delivery notification" in the composer where the server takes DSN (#1883)
  archiveAfterReply: boolean; // Archive an Inbox message once a reply to it or a forward of it is sent
  readReceiptResponse: ReadReceiptResponse; // How to respond to incoming read-receipt requests

  // Privacy & Security
  sessionTimeout: number; // minutes (0 = never)
  trustedSenders: string[]; // Email addresses that can load external content
  // Store trusted senders in a dedicated JMAP address book so they sync across
  // devices. On by default; a server without address books keeps the list on
  // the device (contact store: trustedSendersBookUnavailable).
  trustedSendersAddressBook: boolean;

  // Filters
  expandedFilterView: boolean;

  // Calendar
  showTimeInMonthView: boolean;
  /** Events as a light tint of their colour with a bar at the start (the Outlook look), not solid blocks. */
  calendarTintedEvents: boolean;
  /** Month view look of events with a start time (#1449). All-day and multi-day events stay bars. */
  calendarMonthTimedEvents: MonthTimedEventStyle;
  showWeekNumbers: boolean;
  /** Scroll continuously through months/weeks/days (#759) instead of one period at a time. */
  calendarFreeScroll: boolean;
  calendarHoverPreview: CalendarHoverPreview;
  /** How long a new event lasts, in minutes (lib/calendar-event-length, #1318). */
  defaultEventLength: EventLength;
  /** Draw only calendarDayStartHour..calendarDayEndHour in the day and week views (#1164). */
  calendarLimitHours: boolean;
  calendarDayStartHour: number;
  calendarDayEndHour: number;
  /** Leave the days missing from calendarWorkingDays out of the week view (#1164). */
  calendarHideNonWorkingDays: boolean;
  /**
   * Week view in a pane under 1000px wide shows all its days; else three
   * at a time, as Google Calendar does (pim-p3-13).
   */
  calendarNarrowWeekAllDays: boolean;
  /** Weekdays as `Date.getDay` numbers (0 = Sunday). */
  calendarWorkingDays: number[];
  /** An out-of-office reply with dates puts a busy event in the calendar (lib/vacation-calendar.ts). */
  vacationBlockCalendar: boolean;
  /** The times of each account's out-of-office event as Bulwark last wrote them, by account id. */
  vacationCalendarBlocks: Record<string, { start: string; end: string }>;
  /** Company calendars (organisation.calendars.feeds) the user hid, by feed id. */
  hiddenCompanyCalendars: string[];

  // Calendar Tasks
  enableCalendarTasks: boolean;
  showTasksOnCalendar: boolean;
  /** Tasks get an app of their own in the app rail, at /tasks (#1698), and leave the calendar's views. */
  showTasksApp: boolean;

  // Contact Birthday Calendar
  showBirthdayCalendar: boolean;
  // Calendars shared with the user that they haven't subscribed to (JMAP
  // isSubscribed) leave the calendar. Off by default: Stalwart makes a new
  // share unsubscribed, so every shared calendar would disappear. (#1731)
  hideUnsubscribedCalendars: boolean;
  birthdayCalendarColor: string;

  // Per-viewer color overrides for shared calendars, keyed by
  // sharedCalendarColorKey(). Lets each recipient recolor calendars shared
  // with them without changing the owner's color (see #345).
  sharedCalendarColors: Record<string, string>;
  // The calendars the user showed or hid, by login (AccountEntry.id) and
  // the calendar's id in it (lib/calendar-visibility), so they stay hidden
  // after a sign-out and in other browsers (#1845).
  calendarVisibility: CalendarVisibilityChoices;

  // Contacts Display
  groupContactsByLetter: boolean;
  // Sort (and group) the contact list by surname instead of given name so
  // family members sit together (#963).
  sortContactsByLastName: boolean;
  // The Directory entry in the Contacts sidebar (#1457). Autocomplete, the
  // share dialog and free/busy use the directory either way.
  showContactsDirectory: boolean;

  // Files: view, sort and icons (Settings > Files)
  filesSettings: FilesSettings;

  // Email Notifications
  emailNotificationsEnabled: boolean;
  emailNotificationSound: boolean;
  notificationSoundChoice: NotificationSoundChoice;
  /** Web Push only fires for mail that lands in the Inbox; Sieve-filed mail stays silent. */
  pushNotifyInboxOnly: boolean;
  /** Accounts and folders that never notify (#1169); see lib/notification-mutes. */
  notificationMutes: NotificationMutes;
  /** Chosen Web Push relay URL. Empty = the admin-configured default. */
  pushRelayUrl: string;

  // Protocol Handlers
  protocolOpenMode: ProtocolOpenMode;

  // Calendar Notifications
  calendarNotificationsEnabled: boolean;
  calendarNotificationSound: boolean;
  calendarInvitationParsingEnabled: boolean;

  // Layout
  toolbarPosition: ToolbarPosition;
  showToolbarLabels: boolean;
  hideAccountSwitcher: boolean;
  // The account switcher at the head of the folder sidebar. Off leaves the
  // rail's avatar as the one switcher.
  sidebarAccountSwitcher: boolean;
  // Where Compose sits on a desktop in the default layout.
  composePlacement: ComposePlacement;
  showRailAccountList: boolean;
  proInterface: boolean;
  // Settings marked `advanced` (power-user and integrator rows) stay hidden
  // until this is on. Synced like the rest: it is a preference, not a device.
  showAdvancedSettings: boolean;

  // Unified Mailbox
  enableUnifiedMailbox: boolean;
  // Include shared/delegated folders in the unified mailbox. Default true: the
  // account-bounded unified view is defined by spanning the account's own folders
  // plus every shared folder it can access.
  includeGroupInUnified: boolean;
  // When true, the unified mailbox merges across every logged-in account
  // (cross-account). When false (default for new installs) it stays within the
  // active account boundary (own + shared folders). Gated by the admin
  // `unifiedCrossAccountEnabled` feature.
  unifiedCrossAccount: boolean;

  // Unified Mailbox entries, each gated per-view by the admin policy. These show
  // the All mail / Unread / Starred lists, scoped by `unifiedCrossAccount` and
  // narrowed by the `allMailFolderIds` folder selection.
  enableCrossUnreadView: boolean;
  enableCrossStarredView: boolean;
  enableCrossAllView: boolean;

  // Per-account folder selection narrowing the unified All mail / Unread /
  // Starred lists, keyed by AccountEntry.id. A missing entry = "not configured"
  // -> defaults to inbox + custom folders; an explicit [] = "no own folders".
  allMailFolderIds: Record<string, string[]>;

  // Per-account default sender identity, keyed by AccountEntry.id -> JMAP
  // Identity id. Synced (and exported) so the chosen default survives clearing
  // site data and follows the user across browsers/devices (issue #507). Kept
  // per account because JMAP identity ids are account-scoped and would collide.
  preferredIdentityIds: Record<string, string>;
  // Addresses that use another address's signature (#1190): AccountEntry.id ->
  // identity id -> source identity id (lib/shared-signatures.ts).
  signatureSources: Record<string, Record<string, string>>;
  // Addresses left out of From for new mail, kept for replies (#1673):
  // AccountEntry.id -> JMAP Identity ids (lib/reply-only-identities.ts).
  replyOnlyIdentities: Record<string, string[]>;

  // Email Display
  disableThreading: boolean; // Show emails as individual messages instead of grouped by conversation

  senderFavicons: boolean;
  showAvatarsInJunk: boolean; // Show profile images/favicons in the junk folder
  faviconUnreadBadge: boolean; // Badge the browser-tab icon with the inbox unread count
  unreadBadgeAllAccounts: boolean; // That badge (and the desktop tray) counts every signed-in account's inbox, not only the open one

  // Sidebar
  colorfulSidebarIcons: boolean; // Tint folder icons by role (inbox blue, junk red, etc.)
  tintListRowsByTag: boolean; // Tint mail-list rows by the first tag color
  tintListRowsByAccount: boolean; // In the unified view, tint rows by account colour instead of showing the account dot
  showAccountDot: boolean; // In the unified view, show the account colour dot next to the sender
  showFolderTotalCount: boolean; // Show total message count next to folders/tags (alongside unread)
  // Own folders unsubscribed on the server (JMAP isSubscribed) leave the
  // sidebar. Off by default: folders made through JMAP before #951 are
  // unsubscribed and would disappear. (#1398)
  hideUnsubscribedFolders: boolean;
  // Mail folders of shared (group/delegated) JMAP accounts in the sidebar.
  // Turning it off hides every shared account's folders; their calendars,
  // contacts and files stay. (#1228)
  showSharedMailAccounts: boolean;
  // Each shared account's mail as one row that is its inbox, its folders
  // below it and its empty Drafts, Scheduled, Junk and Trash left out (#1342).
  compactSharedMailboxes: boolean;
  // Shared accounts whose mail folders are hidden one by one, keyed by
  // AccountEntry.id -> JMAP accountIds, since those ids are per server.
  hiddenSharedMailAccounts: Record<string, string[]>;
  // The shared accounts' order in the sidebar, keyed by AccountEntry.id ->
  // JMAP accountIds in display order. Accounts not listed follow, by name.
  sharedMailAccountOrder: Record<string, string[]>;
  // Shared accounts left out of the unified mailbox one by one, keyed like
  // hiddenSharedMailAccounts (#962).
  unifiedExcludedSharedAccounts: Record<string, string[]>;

  // Folders
  folderIcons: Record<string, string>; // mailboxId -> icon name
  folderCountModes: Record<string, FolderCountMode>; // mailboxId -> counter override (#982)
  savedSearches: Record<string, SavedSearch[]>; // AccountEntry.id -> saved searches
  // Favourite folders at the top of the folder list, keyed by AccountEntry.id
  // -> the folders' sidebar ids in display order (#1965).
  favoriteFolders: Record<string, string[]>;

  // Keywords (labels/tags)
  emailKeywords: KeywordDefinition[];
  nestedTags: boolean; // Treat "/" in a tag id as a parent/child separator
  /**
   * Written by a build that records a tag edit in explicitSettings (#1612).
   * A stored tag list without it predates that, and counts as chosen.
   */
  emailKeywordsChoiceTracked: boolean;

  // Attachment Reminder
  attachmentReminderEnabled: boolean;
  attachmentReminderKeywords: string[];

  // Ask for confirmation when sending a message with an empty subject
  emptySubjectWarningEnabled: boolean;

  // Ask for confirmation when sending a message with unfilled placeholders
  placeholderWarningEnabled: boolean;

  // "@" in the message body offers the recipients and inserts a first name
  recipientMentionsEnabled: boolean;
  // Where an "@" puts a picked contact who isn't a recipient yet; 'off'
  // offers the recipients only
  mentionAddsRecipientTo: MentionAddsRecipientTo;
  // Sending from a shared mailbox's address also suggests the people that
  // mailbox has written to (read from its Sent folder at sign-in)
  sharedSentRecipientSuggestions: boolean;

  // Hide inline images (images referenced by cid in the HTML body) from the
  // attachment list shown above the message body.
  hideInlineImageAttachments: boolean;

  // Render image attachments as thumbnail cards (preview the actual image
  // contents inside the chip) instead of generic file icons.
  attachmentImagePreviewsEnabled: boolean;

  // Sidebar Apps
  sidebarApps: SidebarApp[];
  keepAppsLoaded: boolean;

  // Onboarding
  onboardingCompleted: boolean; // Welcome banner dismissed
  tourCompleted: boolean; // Interactive tour completed
  showOnboardingOnNewDevices: boolean; // When true, onboarding shows again on each new device

  // Downloads
  emailDownloadTemplate: string;
  attachmentDownloadTemplate: string;
  bundleDownloadTemplate: string;
  filenameSpaceReplacement: 'keep' | 'underscore' | 'dash';
  filenameLowercase: boolean;
  filenameStripDiacritics: boolean;
  filenameCollapseSeparators: boolean;
  postExportAction: 'keep' | 'archive' | 'trash';

  // Advanced
  debugMode: boolean;
  debugCategories: Record<DebugCategory, boolean>;
  settingsSyncDisabled: boolean;
  /**
   * Keys the user changed themselves (#1248). An admin policy default
   * (`policy.defaults`) only fills in settings that are not listed here, so a
   * choice the user made survives the operator setting or changing a default.
   * Synced with the rest of the settings.
   */
  explicitSettings: string[];

  // Actions
  /**
   * Changes one preference. Plugins may stop the change (onBeforeSettingChange)
   * and are told about it afterwards (onSettingChange). Pass `internal: true`
   * for writes the app makes on its own; those skip the plugin hooks.
   */
  updateSetting: <K extends keyof SettingsState>(
    key: K,
    value: SettingsState[K],
    opts?: { internal?: boolean }
  ) => void;
  resetToDefaults: () => void;
  /**
   * Forgets the user's own value for each of `keys`: the setting loses its
   * "chosen by the user" mark and takes the admin default (policy.defaults)
   * again, or the built-in one when the admin set none.
   */
  resetSettings: (keys: readonly string[]) => void;
  /**
   * Applies the admin policy (#1248): `policy.defaults` to every setting the
   * user has not chosen, and a locked restriction's value to its setting
   * whatever the user chose. Runs when the policy loads and after every
   * import, reset and server load. With the `previous` policy, values it
   * imposed and the current one no longer does go back to the default.
   */
  applyAdminPolicy: (previous?: SettingsPolicy) => void;
  /** `forSync` builds the snapshot pushed to the server; it is not a user export. */
  exportSettings: (opts?: { forSync?: boolean; subscriptionOwner?: string }) => string;
  importSettings: (json: string, opts?: { serverAccountId?: string; keepCrossAccountViews?: boolean; subscriptionOwner?: string }) => boolean;

  // Folder icons
  setFolderIcon: (mailboxId: string, icon: string) => void;
  removeFolderIcon: (mailboxId: string) => void;

  // Shared-calendar color overrides
  setSharedCalendarColor: (key: string, color: string) => void;
  removeSharedCalendarColor: (key: string) => void;

  // Trusted senders
  addTrustedSender: (email: string) => void;
  removeTrustedSender: (email: string) => void;
  isSenderTrusted: (email: string) => boolean;

  // Keywords
  addKeyword: (keyword: KeywordDefinition) => void;
  updateKeyword: (id: string, updates: Partial<Omit<KeywordDefinition, 'id'>>) => void;
  renameKeyword: (oldId: string, newKeyword: KeywordDefinition) => void;
  removeKeyword: (id: string) => void;
  reorderKeywords: (keywords: KeywordDefinition[]) => void;
  getKeywordById: (id: string) => KeywordDefinition | undefined;

  // Sidebar Apps
  addSidebarApp: (app: SidebarApp) => void;
  updateSidebarApp: (id: string, updates: Partial<Omit<SidebarApp, 'id'>>) => void;
  removeSidebarApp: (id: string) => void;
  reorderSidebarApps: (apps: SidebarApp[]) => void;

  // Settings sync
  enableSync: (username: string, serverUrl: string) => void;
  flushSync: () => Promise<void>;
  disableSync: () => void;
  loadFromServer: (username: string, serverUrl: string) => Promise<boolean>;
  /**
   * Take settings the account's metadata holds newer (stores/settings-metadata-sync):
   * `values` by name, already checked with acceptMetadataSettingValue, and
   * the names put back to their default. They count as chosen or not as they
   * do there, keep the stamps they have there, and go up to /api/settings.
   */
  applyMetadataSettings: (values: Record<string, unknown>, resets: string[], stamps: Record<string, number>) => void;
  /**
   * Called on a full sign-out: drops the settings and templates this browser
   * mirrored from an account's server copy, so the next person to sign in
   * does not start from them (#1185). Device-only settings are kept.
   */
  forgetSyncedSettings: () => void;
}

/**
 * German words for an attachment, added to the built-in list (#1672). The
 * list is matched as text inside the message, so a word that is also part
 * of other words stays out: "anlage" (Geldanlage, Solaranlage) and
 * "anhänge" (Anhänger).
 */
const GERMAN_ATTACHMENT_KEYWORDS_1672 = ['beigefügt', 'beiliegend', 'angefügt', 'in der anlage', 'als anlage'];

const DEFAULT_SETTINGS = {
  // Appearance
  fontSize: 'medium' as FontSize,
  density: 'regular' as Density,
  interfaceLayout: 'default' as InterfaceLayout,
  mvInboxType: 'unread-first' as MvInboxType,
  mvUnreadSectionSize: UNREAD_SECTION_SIZE,
  mvUnreadSectionCollapsed: false,
  mvEverythingElseCollapsed: false,
  // Settings > Accessibility (lib/accessibility-settings.ts)
  ...ACCESSIBILITY_DEFAULTS,
  messageListOrder: [] as SortLevel[],
  messageListOrderScope: 'inbox' as MessageListOrderScope,

  // Language & Region
  dateFormat: 'smart' as DateFormat,
  dateLocale: 'auto' as DateLocale,
  timeFormat: '24h' as TimeFormat,
  firstDayOfWeek: 1 as FirstDayOfWeek, // Monday
  timeZone: 'auto' as TimeZoneSetting,

  // Email Behavior
  markAsReadDelay: 0, // Instant
  markReadOnReply: true,
  deleteAction: 'trash' as DeleteAction,
  permanentlyDeleteJunk: false,
  confirmBulkDelete: true,
  messageDoubleClick: 'reading-pane' as MessageDoubleClick,
  returnToListAfterAction: true,
  clearSearchOnFolderChange: false,
  searchDefaultScope: 'all' as SearchDefaultScope,
  showPreview: true,
  showVerificationCodes: true,
  showAttachmentChips: true,
  showTagChips: true,
  groupListByDate: false,
  mailLayout: 'split' as MailLayout,
  listColumns: false,
  emailsPerPage: 50,
  externalContentPolicy: 'ask' as ExternalContentPolicy,
  messageSpacing: 'auto' as MessageSpacing,
  plainTextFont: 'sans' as PlainTextFont,
  printTheme: 'standard',
  mailAttachmentAction: 'preview' as MailAttachmentAction,
  emailAlwaysLightMode: false,
  archiveMode: 'single' as ArchiveMode,
  hoverActions: ['delete', 'star', 'markRead', 'archive'] as HoverAction[],
  hoverActionsMode: 'inline' as HoverActionsMode,
  hoverActionsCorner: 'top-right' as HoverActionsCorner,
  swipeRightAction: 'archive' as SwipeAction,
  swipeLeftAction: 'delete' as SwipeAction,

  // Composer
  sendConfirmation: false,
  quickReplyEnabled: true,
  replyUnderMessage: true,
  defaultReplyMode: 'reply' as ReplyMode,
  autoSelectReplyIdentity: false,
  replyIdentityMatch: 'domain' as ReplyIdentityMatch,
  plainTextMode: false,
  proofreading: false,
  proofreadingPlugins: {} as Record<string, boolean>,
  proofreadingNoticeSeen: {} as Record<string, boolean>,
  writingLanguage: 'auto',
  rtlEditingSupport: false,
  subAddressDelimiter: DEFAULT_SUB_ADDRESS_DELIMITER,
  // Undo send is on out of the box, as in other mail apps (v13).
  sendDelaySeconds: 5 as SendDelaySeconds,
  signaturePosition: 'below_quote' as SignaturePosition,
  replyQuoteDisplay: 'collapsed' as ReplyQuoteDisplay,
  // On, as before the toggles existed: saved settings and server copies
  // from older builds lack these keys and fall back to this default.
  signatureNewMailEnabled: true,
  signatureReplyForwardEnabled: true,
  signatureSeparatorEnabled: true,
  signatureDetails: EMPTY_SIGNATURE_DETAILS,
  requestReadReceiptDefault: false,
  requestDsnDefault: false,
  archiveAfterReply: false,
  readReceiptResponse: 'ask' as ReadReceiptResponse,

  // Privacy & Security
  sessionTimeout: 0, // Never
  trustedSenders: [] as string[],
  trustedSendersAddressBook: true,

  // Filters
  expandedFilterView: false,

  // Calendar
  showTimeInMonthView: false,
  calendarTintedEvents: false,
  calendarMonthTimedEvents: 'bar' as MonthTimedEventStyle,
  showWeekNumbers: false,
  calendarFreeScroll: true,
  calendarHoverPreview: 'delay-500ms' as CalendarHoverPreview,
  defaultEventLength: DEFAULT_EVENT_LENGTH as EventLength,
  calendarLimitHours: true,
  calendarDayStartHour: 8,
  calendarDayEndHour: 20,
  calendarHideNonWorkingDays: false,
  calendarNarrowWeekAllDays: false,
  calendarWorkingDays: [1, 2, 3, 4, 5] as number[],
  vacationBlockCalendar: true,
  vacationCalendarBlocks: {} as Record<string, { start: string; end: string }>,
  hiddenCompanyCalendars: [] as string[],

  // Calendar Tasks
  // On: tasks show where the server has calendars (pim-8). Both Stalwarts
  // keep tasks as CalendarEvent objects of @type Task, with no capability
  // of their own to check.
  enableCalendarTasks: true,
  showTasksOnCalendar: true,
  showTasksApp: false,

  // Contact Birthday Calendar
  showBirthdayCalendar: false,
  hideUnsubscribedCalendars: false,
  birthdayCalendarColor: '#eab308',

  sharedCalendarColors: {} as Record<string, string>,
  calendarVisibility: {} as CalendarVisibilityChoices,

  // Contacts Display
  groupContactsByLetter: true,
  sortContactsByLastName: false,
  showContactsDirectory: true,

  // Files
  filesSettings: DEFAULT_FILES_SETTINGS,

  // Email Notifications
  emailNotificationsEnabled: true,
  emailNotificationSound: true,
  notificationSoundChoice: 'involved' as NotificationSoundChoice,
  pushNotifyInboxOnly: false,
  notificationMutes: EMPTY_NOTIFICATION_MUTES,
  pushRelayUrl: '',

  // Protocol Handlers
  protocolOpenMode: 'new-tab' as ProtocolOpenMode,

  // Calendar Notifications
  calendarNotificationsEnabled: true,
  calendarNotificationSound: true,
  calendarInvitationParsingEnabled: true,

  // Layout
  toolbarPosition: 'top' as ToolbarPosition,
  showToolbarLabels: true,
  hideAccountSwitcher: false,
  sidebarAccountSwitcher: true,
  composePlacement: DEFAULT_COMPOSE_PLACEMENT,
  showRailAccountList: false,
  proInterface: false,
  showAdvancedSettings: false,

  // Unified Mailbox
  enableUnifiedMailbox: false,
  includeGroupInUnified: true,
  unifiedCrossAccount: false,

  allMailFolderIds: {} as Record<string, string[]>,
  preferredIdentityIds: {} as Record<string, string>,
  signatureSources: {} as Record<string, Record<string, string>>,
  replyOnlyIdentities: {} as Record<string, string[]>,

  enableCrossUnreadView: false,
  enableCrossStarredView: false,
  enableCrossAllView: false,

  // Email Display
  disableThreading: false,

  senderFavicons: true,
  showAvatarsInJunk: false,
  faviconUnreadBadge: true,
  unreadBadgeAllAccounts: true,

  // Sidebar
  colorfulSidebarIcons: true,
  tintListRowsByTag: false,
  tintListRowsByAccount: false,
  showAccountDot: true,
  showFolderTotalCount: true,
  hideUnsubscribedFolders: false,
  showSharedMailAccounts: true,
  compactSharedMailboxes: false,
  hiddenSharedMailAccounts: {} as Record<string, string[]>,
  sharedMailAccountOrder: {} as Record<string, string[]>,
  savedSearches: {} as Record<string, SavedSearch[]>,
  unifiedExcludedSharedAccounts: {} as Record<string, string[]>,

  // Folders
  folderIcons: {} as Record<string, string>,
  folderCountModes: {} as Record<string, FolderCountMode>,
  favoriteFolders: {} as Record<string, string[]>,

  // Keywords
  // The admin's defaults.emailKeywords replaces these for users who haven't
  // chosen their tags (#1612).
  emailKeywords: USING_MOCK_SERVER ? DEV_KEYWORDS : DEFAULT_KEYWORDS,
  nestedTags: USING_MOCK_SERVER,
  emailKeywordsChoiceTracked: true,

  // Attachment Reminder
  attachmentReminderEnabled: true,
  attachmentReminderKeywords: [
    // English
    'attached', 'attachment', 'attachments', 'see attached', 'find attached', 'please find attached',
    // German
    'angehängt', 'anhang', 'anbei', 'im anhang', ...GERMAN_ATTACHMENT_KEYWORDS_1672,
    // French
    'ci-joint', 'pièce jointe',
    // Spanish
    'adjunto', 'adjunta', 'en adjunto',
    // Italian
    'allegato', 'in allegato',
    // Dutch
    'bijgevoegd', 'bijlage',
    // Portuguese
    'em anexo', 'anexo',
    // Polish
    'w załączniku',
    // Russian
    'во вложении',
    // Japanese
    '添付',
    // Chinese
    '附件',
    // Korean
    '첨부',
    // Latvian
    'pielikumā',
  ] as string[],

  emptySubjectWarningEnabled: true,
  placeholderWarningEnabled: true,
  recipientMentionsEnabled: true,
  mentionAddsRecipientTo: 'to' as MentionAddsRecipientTo,
  sharedSentRecipientSuggestions: false,

  hideInlineImageAttachments: true,
  attachmentImagePreviewsEnabled: true,

  // Sidebar Apps
  sidebarApps: [] as SidebarApp[],
  keepAppsLoaded: false,

  // Onboarding
  onboardingCompleted: false,
  tourCompleted: false,
  showOnboardingOnNewDevices: false,

  // Downloads
  emailDownloadTemplate: '{date} ({from}-{to}) {subject}',
  attachmentDownloadTemplate: '{filename}',
  bundleDownloadTemplate: 'emails-{count}',
  filenameSpaceReplacement: 'keep' as 'keep' | 'underscore' | 'dash',
  filenameLowercase: false,
  filenameStripDiacritics: false,
  filenameCollapseSeparators: true,
  postExportAction: 'keep' as 'keep' | 'archive' | 'trash',

  // Advanced
  debugMode: false,
  debugCategories: {
    jmap: true,
    calendar: true,
    tasks: true,
    auth: true,
    filters: true,
    email: true,
    push: true,
  } as Record<DebugCategory, boolean>,
  settingsSyncDisabled: false,
  explicitSettings: [] as string[],
};

const hasOwn = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);
const builtInDefault = (key: string) => (DEFAULT_SETTINGS as Record<string, unknown>)[key];

const HOVER_ACTION_IDS: readonly unknown[] = ALL_HOVER_ACTIONS.map((action) => action.id);

/**
 * The list settings a policy may set too (#1564, #1672), each with the check
 * its entries must pass (the ones the settings pages and lib/settings-schema
 * hold them to). Every list also has each entry once. The tag list has its
 * own check (policyKeywordList). Other lists and maps (folder icons,
 * per-account maps) stay the user's own.
 */
const POLICY_LIST_SETTINGS: Record<string, (value: unknown[]) => boolean> = {
  // Known actions only; an empty list is a choice too.
  hoverActions: (value) => value.every((entry) => HOVER_ACTION_IDS.includes(entry)),
  // Up to 50 lowercase words, each at most 40 characters on one line.
  attachmentReminderKeywords: (value) => value.length <= 50 && value.every((word) =>
    typeof word === 'string' && word.length >= 1 && word.length <= 40
    && word === word.trim() && word === word.toLowerCase() && !/\p{Cc}/u.test(word)),
  // Days as Date.getDay() numbers, at least one.
  calendarWorkingDays: (value) => value.length >= 1 && value.every((day) =>
    typeof day === 'number' && Number.isInteger(day) && day >= 0 && day <= 6),
};

/** Settings a policy may give a default but never lock (#1612). */
const POLICY_DEFAULT_ONLY_KEYS = new Set<string>(['emailKeywords']);

/** The most tags a `defaults.emailKeywords` list may hold. */
const MAX_POLICY_KEYWORDS = 50;

/**
 * A `defaults.emailKeywords` value (#1612), reduced to the id, label and
 * colour of each tag, or null when it isn't one: at most 50 tags, each with
 * a valid label id (unique without case, as servers fold keywords), a name
 * and a palette colour. An empty list is valid.
 */
function policyKeywordList(value: unknown): KeywordDefinition[] | null {
  if (!Array.isArray(value) || value.length > MAX_POLICY_KEYWORDS) return null;
  const seen = new Set<string>();
  const out: KeywordDefinition[] = [];
  for (const entry of value) {
    if (!isPlainRecord(entry)) return null;
    const { id, label, color } = entry;
    if (typeof id !== 'string' || !isValidKeywordDefinitionId(id) || seen.has(id.toLowerCase())) return null;
    if (typeof label !== 'string' || label.trim().length === 0 || label.length > MAX_KEYWORD_LABEL_LENGTH) return null;
    if (typeof color !== 'string' || !hasOwn(KEYWORD_PALETTE, color)) return null;
    seen.add(id.toLowerCase());
    out.push({ id, label: label.trim(), color });
  }
  return out;
}

/**
 * A policy value as it is applied: a tag list without the fields it can't
 * set, the attachment reminder's words trimmed and in lowercase (they match
 * without case, and policy.json is written by hand).
 */
function policyValueFor(key: string, value: unknown): unknown {
  if (key === 'emailKeywords') return policyKeywordList(value) ?? value;
  if (key === 'attachmentReminderKeywords' && Array.isArray(value)) {
    return value.map((word) => (typeof word === 'string' ? word.trim().toLowerCase() : word));
  }
  return value;
}

/** Same tag: id, name and colour. */
function sameKeywordEntry(a: unknown, b: unknown): boolean {
  return isPlainRecord(a) && isPlainRecord(b) && a.id === b.id && a.label === b.label && a.color === b.color;
}

/** Equal values, lists compared entry by entry (tags by id, name and colour). */
export function sameSettingValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length
    && a.every((entry, i) => entry === b[i] || sameKeywordEntry(entry, b[i]));
}

/**
 * Settings an admin policy may set (#1248): plain values (boolean, number,
 * string), the lists in POLICY_LIST_SETTINGS, and the tag list.
 */
function isPolicySettingKey(key: string): boolean {
  if (key === 'explicitSettings' || key === 'emailKeywordsChoiceTracked' || !hasOwn(DEFAULT_SETTINGS, key)) return false;
  if (hasOwn(POLICY_LIST_SETTINGS, key) || key === 'emailKeywords') return true;
  const type = typeof builtInDefault(key);
  return type === 'boolean' || type === 'number' || type === 'string';
}

/**
 * policy.json is written by hand, so a value only applies when it has the
 * build default's type, passes the checks an import makes, and stays within
 * the restriction's allowed values and bounds.
 */
function isAllowedPolicyValue(key: string, value: unknown, restriction?: SettingRestriction): boolean {
  if (!isPolicySettingKey(key)) return false;
  if (key === 'emailKeywords') return policyKeywordList(value) !== null;
  if (hasOwn(POLICY_LIST_SETTINGS, key)) {
    return Array.isArray(value) && POLICY_LIST_SETTINGS[key](value) && new Set(value).size === value.length;
  }
  if (typeof value !== typeof builtInDefault(key)) return false;
  if (typeof value === 'number' && !Number.isFinite(value)) return false;
  if (key === 'sendDelaySeconds' && !isSendDelaySeconds(value)) return false;
  if (key === 'subAddressDelimiter' && !isValidSubAddressDelimiter(value as string)) return false;
  if (key === 'messageListOrderScope' && value !== 'inbox' && value !== 'all') return false;
  if (key === 'searchDefaultScope' && !isSearchDefaultScope(value)) return false;
  if (key === 'composePlacement' && !isComposePlacement(value)) return false;
  if (key === 'replyQuoteDisplay' && !isReplyQuoteDisplay(value)) return false;
  if (key === 'messageDoubleClick' && !MESSAGE_DOUBLE_CLICK.includes(value as MessageDoubleClick)) return false;
  if (key === 'density' && !isDensity(value)) return false;
  if (key === 'calendarMonthTimedEvents' && !MONTH_TIMED_EVENT_STYLES.includes(value as MonthTimedEventStyle)) return false;
  if (key === 'defaultEventLength' && !isEventLength(value)) return false;
  if (!isAllowedAccessibilityValue(key, value)) return false;
  if (restriction && typeof restriction === 'object') {
    if (Array.isArray(restriction.allowedValues) && !restriction.allowedValues.includes(value)) return false;
    // 0 keeps toasts until they're closed, which meets any minimum.
    if (key === 'toastDuration' && typeof restriction.min === 'number') {
      return toastDurationAtLeast(value as number, restriction.min);
    }
    if (typeof value === 'number') {
      if (typeof restriction.min === 'number' && value < restriction.min) return false;
      if (typeof restriction.max === 'number' && value > restriction.max) return false;
    }
  }
  return true;
}

/** The built-in default of a setting, before any admin policy. */
export function builtInSettingDefault(key: string): unknown {
  return key === 'theme' ? 'system' : builtInDefault(key);
}

/** A sidebar app list from elsewhere, or null when it isn't one: http(s) links only. */
function syncedSidebarApps(value: unknown): SidebarApp[] | null {
  if (!Array.isArray(value)) return null;
  const apps: SidebarApp[] = [];
  for (const raw of value) {
    if (!isPlainRecord(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.name !== 'string' || typeof raw.url !== 'string') return null;
    try {
      if (!['http:', 'https:'].includes(new URL(raw.url).protocol)) return null;
    } catch {
      return null;
    }
    apps.push({
      id: raw.id,
      name: raw.name,
      url: raw.url,
      icon: typeof raw.icon === 'string' && raw.icon ? raw.icon : 'Globe',
      openMode: raw.openMode === 'inline' ? 'inline' : 'tab',
      showOnMobile: raw.showOnMobile !== false,
    });
  }
  return apps;
}

/**
 * A value another client (the mobile app) keeps in the account's metadata
 * for `key`, as this browser would store it, or undefined when it can't use
 * it: the wrong type, or one the admin policy doesn't allow here. The values
 * the settings pages offer are checked by the caller (lib/settings-schema,
 * kept out of the first script); `checked` says it did for this setting.
 */
export function acceptMetadataSettingValue(key: string, value: unknown, checked: boolean): unknown {
  if (key === 'theme') return value === 'light' || value === 'dark' || value === 'system' ? value : undefined;
  if (!hasOwn(DEFAULT_SETTINGS, key) || key === 'explicitSettings' || DEVICE_LOCAL_SETTING_KEYS.has(key)) return undefined;
  if (key === 'sidebarApps') return syncedSidebarApps(value) ?? undefined;
  if (isPolicySettingKey(key)) {
    const restriction = usePolicyStore.getState().policy.restrictions?.[key];
    return isAllowedPolicyValue(key, value, restriction) ? value : undefined;
  }
  return checked ? value : undefined;
}

/**
 * A policy.json written for builds before Reduce motion (v9) presets or
 * locks `animationsEnabled`; it now means the same `reduceMotion` value.
 */
function withLegacyPolicyKeys<T>(record: Record<string, T>): Record<string, T> {
  if (!hasOwn(record, 'animationsEnabled') || hasOwn(record, 'reduceMotion')) return record;
  const { animationsEnabled: legacy, ...rest } = record as Record<string, unknown>;
  const toMotion = (v: unknown) => (v === false ? 'on' : v === true ? 'system' : v);
  const mapped = isPlainRecord(legacy)
    ? { ...legacy, ...(hasOwn(legacy, 'value') ? { value: toMotion(legacy.value) } : {}) }
    : toMotion(legacy);
  return { ...rest, reduceMotion: mapped } as Record<string, T>;
}

/**
 * Local state and server blobs from before #1248 carry no explicitSettings.
 * There, a value that differs from the build default can only have come from
 * the user, so it counts as their choice. One that matches it is taken as
 * never chosen and picks up the operator's default.
 */
export function legacyExplicitSettings(source: Record<string, unknown>): string[] {
  return Object.keys(source).filter(
    (key) => isPolicySettingKey(key) && !sameSettingValue(source[key], builtInDefault(key)),
  );
}

const warnedDefaults = new Set<string>();

/**
 * Say once per key why a policy default had no effect (#1564): policy.json
 * is written by hand, and a skipped key otherwise just looks ignored.
 */
function warnSkippedDefault(key: string): void {
  if (warnedDefaults.has(key)) return;
  warnedDefaults.add(key);
  console.warn(`[policy] defaults.${key} skipped: not a setting a policy may set, or a value it can't take`);
}

/**
 * What the admin policy changes in `state` (#1248): each `policy.defaults`
 * value for a setting the user has not chosen, then each locked
 * restriction's value (`value`, or the default when it has none) whatever
 * the user chose. Exported for tests.
 */
export function adminPolicyPatch(
  state: Record<string, unknown>,
  policy: Partial<Pick<SettingsPolicy, 'defaults' | 'restrictions'>>,
): Record<string, unknown> {
  const explicit = new Set(Array.isArray(state.explicitSettings) ? (state.explicitSettings as string[]) : []);
  const defaults = withLegacyPolicyKeys(isPlainRecord(policy.defaults) ? policy.defaults : {});
  const restrictions = withLegacyPolicyKeys<SettingRestriction>(isPlainRecord(policy.restrictions) ? policy.restrictions : {});
  const restrictionFor = (key: string) =>
    (hasOwn(restrictions, key) && !POLICY_DEFAULT_ONLY_KEYS.has(key) ? restrictions[key] : undefined);
  const patch: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(defaults)) {
    if (explicit.has(key)) continue;
    const value = policyValueFor(key, raw);
    if (!isAllowedPolicyValue(key, value, restrictionFor(key))) {
      warnSkippedDefault(key);
      continue;
    }
    if (!sameSettingValue(state[key], value)) patch[key] = value;
  }
  for (const [key, restriction] of Object.entries(restrictions)) {
    if (!isPlainRecord(restriction) || restriction.locked !== true) continue;
    if (POLICY_DEFAULT_ONLY_KEYS.has(key)) continue;
    const value = policyValueFor(key, hasOwn(restriction, 'value') ? restriction.value : hasOwn(defaults, key) ? defaults[key] : undefined);
    if (!isAllowedPolicyValue(key, value, restriction)) continue;
    // Text size, contrast, motion and the other reading aids can't be
    // locked: a lock on one of them works as a default the user may change.
    if (UNLOCKABLE_SETTING_KEYS.has(key) && explicit.has(key)) continue;
    if (!sameSettingValue(state[key], value)) patch[key] = value;
    else delete patch[key];
  }
  return patch;
}

/**
 * What goes back to the built-in default when a policy stops applying a
 * value: a default or lock that the previous policy had and the next one
 * doesn't (another account's scopes, or the admin removed it). Only for
 * settings the user hasn't chosen and that still hold the imposed value.
 * Exported for tests.
 */
export function adminPolicyReleasePatch(
  state: Record<string, unknown>,
  previous: Partial<Pick<SettingsPolicy, 'defaults' | 'restrictions'>>,
  next: Partial<Pick<SettingsPolicy, 'defaults' | 'restrictions'>>,
): Record<string, unknown> {
  const explicit = new Set(Array.isArray(state.explicitSettings) ? (state.explicitSettings as string[]) : []);
  const imposed = (policy: typeof previous) => {
    const out = new Map<string, unknown>();
    const defaults = isPlainRecord(policy.defaults) ? policy.defaults : {};
    const restrictions = isPlainRecord(policy.restrictions) ? (policy.restrictions as Record<string, SettingRestriction>) : {};
    for (const [key, value] of Object.entries(defaults)) out.set(key, policyValueFor(key, value));
    for (const [key, restriction] of Object.entries(restrictions)) {
      if (!isPlainRecord(restriction) || restriction.locked !== true || POLICY_DEFAULT_ONLY_KEYS.has(key)) continue;
      out.set(key, policyValueFor(key, hasOwn(restriction, 'value') ? restriction.value : hasOwn(defaults, key) ? defaults[key] : undefined));
    }
    return out;
  };
  const before = imposed(previous);
  const after = imposed(next);
  const patch: Record<string, unknown> = {};
  for (const [key, value] of before) {
    if (after.has(key) || explicit.has(key) || !isPolicySettingKey(key)) continue;
    if (sameSettingValue(state[key], value) && !sameSettingValue(value, builtInDefault(key))) patch[key] = builtInDefault(key);
  }
  return patch;
}

/**
 * What marks the tag list as the user's choice (#1612), to go into the same
 * write as the change to it. Plugins' keywords.* writes use it too.
 */
export function emailKeywordsChosenPatch(state: Pick<SettingsState, 'explicitSettings'>): Partial<SettingsState> {
  return state.explicitSettings.includes('emailKeywords')
    ? {}
    : { explicitSettings: [...state.explicitSettings, 'emailKeywords'] };
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => {
      /**
       * Back to defaults for everything an account's server copy holds:
       * settings (device-only ones kept) and templates. Never pushed, since
       * sync may still point at the account the state came from.
       */
      const resetSyncedState = (opts?: { keepCrossAccountViews?: boolean; keepSavedSearches?: boolean }) => {
        const defaults: Record<string, unknown> = { ...DEFAULT_SETTINGS };
        for (const key of DEVICE_LOCAL_SETTING_KEYS) delete defaults[key];
        if (opts?.keepCrossAccountViews) for (const key of CROSS_ACCOUNT_VIEW_KEYS) delete defaults[key];
        if (opts?.keepSavedSearches) delete defaults.savedSearches;
        // What the visitor set on the sign-in page stays, and counts as a
        // change made here, newer than the server copy (lib/signed-out-choices.ts).
        const keptChoices = signedOutChoices();
        for (const key of keptChoices) delete defaults[key];
        // Settings left as they are keep their "chosen by the user" mark.
        defaults.explicitSettings = get().explicitSettings.filter((key) => !hasOwn(defaults, key));
        const wasLoading = isLoadingFromServer;
        isLoadingFromServer = true;
        try {
          set(defaults as Partial<SettingsState>);
          templateSyncBridge?.applySyncedState([], {}, { merge: false });
          // A new account starts from this instance's defaults (#1248).
          applyAdminPolicyPatch();
        } finally {
          isLoadingFromServer = wasLoading;
        }
        // The change times were this state's; the next one starts without any.
        clearLocalStamps();
        if (keptChoices.length > 0) markLocalChange(keptChoices);
        applyVisualSettings();
      };

      const applyVisualSettings = () => {
        const state = get();
        applyAccessibility(state);
        applyDensity(state.density, state.interfaceLayout);
        applyInterfaceLayout(state.interfaceLayout, state.density);
      };

      /** Sets what the admin policy changes; true when anything changed. */
      const applyAdminPolicyPatch = (): boolean => {
        const patch = adminPolicyPatch(
          get() as unknown as Record<string, unknown>,
          usePolicyStore.getState().policy,
        );
        if (Object.keys(patch).length === 0) return false;
        unstampedWrites++;
        try {
          set(patch as Partial<SettingsState>);
        } finally {
          unstampedWrites--;
        }
        return true;
      };

      const applySetting = <K extends keyof SettingsState>(key: K, value: SettingsState[K]) => {
        set({ [key]: value } as Partial<SettingsState>);

        // Text size, contrast, motion and the other visual accessibility
        // settings live on <html> (lib/accessibility-settings.ts).
        if (key === 'fontSize' || ACCESSIBILITY_DOM_KEYS.has(key)) {
          applyAccessibility(get());
        }

        // Apply density to document root
        if (key === 'density') {
          applyDensity(value as Density, get().interfaceLayout);
        }

        // Swap the shell geometry. Mountain View's list-then-conversation
        // layout is not written into `mailLayout`: see effectiveMailLayout().
        if (key === 'interfaceLayout') {
          applyInterfaceLayout(value as InterfaceLayout, get().density);
        }

        // Notify calendar plugins (e.g. calendar-agenda) when the virtual birthday calendar is toggled or recolored
        if (key === 'showBirthdayCalendar' || key === 'birthdayCalendarColor') {
          void calendarHooks.onCalendarChange.emit({
            calendarId: BIRTHDAY_CALENDAR_ID,
            change: key === 'showBirthdayCalendar' && !value ? 'removed' : 'updated',
          });
        }
      };

      const buildExport = (opts?: { forSync?: boolean; subscriptionOwner?: string }): string => {
        const state = get();
        const accountId = opts?.forSync && syncUsername && syncServerUrl ? generateAccountId(syncUsername, syncServerUrl) : undefined;
        const templateSync = templateSyncBridge?.getSyncedState({ accountId });
        const subscriptionSync = calendarSubscriptionSyncBridge?.getSyncedState();
        const settings = {
          fontSize: state.fontSize,
          density: state.density,
          interfaceLayout: state.interfaceLayout,
          mvInboxType: state.mvInboxType,
          mvUnreadSectionSize: state.mvUnreadSectionSize,
          messageListOrder: state.messageListOrder,
          messageListOrderScope: state.messageListOrderScope,
          dateFormat: state.dateFormat,
          dateLocale: state.dateLocale,
          timeFormat: state.timeFormat,
          firstDayOfWeek: state.firstDayOfWeek,
          timeZone: state.timeZone,
          markAsReadDelay: state.markAsReadDelay,
          markReadOnReply: state.markReadOnReply,
          deleteAction: state.deleteAction,
          returnToListAfterAction: state.returnToListAfterAction,
          messageDoubleClick: state.messageDoubleClick,
          confirmBulkDelete: state.confirmBulkDelete,
          permanentlyDeleteJunk: state.permanentlyDeleteJunk,
          clearSearchOnFolderChange: state.clearSearchOnFolderChange,
          searchDefaultScope: state.searchDefaultScope,
          showPreview: state.showPreview,
          showVerificationCodes: state.showVerificationCodes,
          showAttachmentChips: state.showAttachmentChips,
          showTagChips: state.showTagChips,
          groupListByDate: state.groupListByDate,
          mailLayout: state.mailLayout,
          listColumns: state.listColumns,
          emailsPerPage: state.emailsPerPage,
          externalContentPolicy: state.externalContentPolicy,
          messageSpacing: state.messageSpacing,
          plainTextFont: state.plainTextFont,
          printTheme: state.printTheme,
          mailAttachmentAction: state.mailAttachmentAction,
          archiveMode: state.archiveMode,
          hoverActions: state.hoverActions,
          hoverActionsMode: state.hoverActionsMode,
          hoverActionsCorner: state.hoverActionsCorner,
          swipeRightAction: state.swipeRightAction,
          swipeLeftAction: state.swipeLeftAction,
          disableThreading: state.disableThreading,
          trustedSenders: state.trustedSenders,
          sendConfirmation: state.sendConfirmation,
          quickReplyEnabled: state.quickReplyEnabled,
          replyUnderMessage: state.replyUnderMessage,
          defaultReplyMode: state.defaultReplyMode,
          autoSelectReplyIdentity: state.autoSelectReplyIdentity,
          replyIdentityMatch: state.replyIdentityMatch,
          plainTextMode: state.plainTextMode,
          proofreading: state.proofreading,
          proofreadingPlugins: state.proofreadingPlugins,
          proofreadingNoticeSeen: state.proofreadingNoticeSeen,
          writingLanguage: state.writingLanguage,
          rtlEditingSupport: state.rtlEditingSupport,
          subAddressDelimiter: state.subAddressDelimiter,
          sendDelaySeconds: state.sendDelaySeconds,
          signaturePosition: state.signaturePosition,
          replyQuoteDisplay: state.replyQuoteDisplay,
          signatureNewMailEnabled: state.signatureNewMailEnabled,
          signatureReplyForwardEnabled: state.signatureReplyForwardEnabled,
          signatureSeparatorEnabled: state.signatureSeparatorEnabled,
          signatureDetails: state.signatureDetails,
          requestReadReceiptDefault: state.requestReadReceiptDefault,
          requestDsnDefault: state.requestDsnDefault,
          archiveAfterReply: state.archiveAfterReply,
          readReceiptResponse: state.readReceiptResponse,
          sessionTimeout: state.sessionTimeout,
          emailNotificationsEnabled: state.emailNotificationsEnabled,
          emailNotificationSound: state.emailNotificationSound,
          notificationSoundChoice: state.notificationSoundChoice,
          pushNotifyInboxOnly: state.pushNotifyInboxOnly,
          notificationMutes: state.notificationMutes,
          pushRelayUrl: state.pushRelayUrl,
          protocolOpenMode: state.protocolOpenMode,
          calendarNotificationsEnabled: state.calendarNotificationsEnabled,
          calendarNotificationSound: state.calendarNotificationSound,
          calendarInvitationParsingEnabled: state.calendarInvitationParsingEnabled,
          enableCalendarTasks: state.enableCalendarTasks,
          showTasksOnCalendar: state.showTasksOnCalendar,
          showTasksApp: state.showTasksApp,
          showBirthdayCalendar: state.showBirthdayCalendar,
          hideUnsubscribedCalendars: state.hideUnsubscribedCalendars,
          birthdayCalendarColor: state.birthdayCalendarColor,
          sharedCalendarColors: state.sharedCalendarColors,
          calendarVisibility: state.calendarVisibility,
          groupContactsByLetter: state.groupContactsByLetter,
          sortContactsByLastName: state.sortContactsByLastName,
          showContactsDirectory: state.showContactsDirectory,
          filesSettings: state.filesSettings,
          expandedFilterView: state.expandedFilterView,
          showTimeInMonthView: state.showTimeInMonthView,
          calendarTintedEvents: state.calendarTintedEvents,
          calendarMonthTimedEvents: state.calendarMonthTimedEvents,
          showWeekNumbers: state.showWeekNumbers,
          calendarFreeScroll: state.calendarFreeScroll,
          calendarHoverPreview: state.calendarHoverPreview,
          defaultEventLength: state.defaultEventLength,
          calendarLimitHours: state.calendarLimitHours,
          calendarDayStartHour: state.calendarDayStartHour,
          calendarDayEndHour: state.calendarDayEndHour,
          calendarHideNonWorkingDays: state.calendarHideNonWorkingDays,
          calendarNarrowWeekAllDays: state.calendarNarrowWeekAllDays,
          calendarWorkingDays: state.calendarWorkingDays,
          vacationBlockCalendar: state.vacationBlockCalendar,
          vacationCalendarBlocks: state.vacationCalendarBlocks,
          hiddenCompanyCalendars: state.hiddenCompanyCalendars,
          toolbarPosition: state.toolbarPosition,
          hideAccountSwitcher: state.hideAccountSwitcher,
          sidebarAccountSwitcher: state.sidebarAccountSwitcher,
          composePlacement: state.composePlacement,
          showRailAccountList: state.showRailAccountList,
          showAdvancedSettings: state.showAdvancedSettings,
          // proInterface is intentionally omitted - it's a per-device choice
          // (see DEVICE_LOCAL_SETTING_KEYS) and must not be synced.
          enableUnifiedMailbox: state.enableUnifiedMailbox,
          includeGroupInUnified: state.includeGroupInUnified,
          unifiedCrossAccount: state.unifiedCrossAccount,
          allMailFolderIds: state.allMailFolderIds,
          preferredIdentityIds: state.preferredIdentityIds,
          signatureSources: state.signatureSources,
          replyOnlyIdentities: state.replyOnlyIdentities,
          enableCrossUnreadView: state.enableCrossUnreadView,
          enableCrossStarredView: state.enableCrossStarredView,
          enableCrossAllView: state.enableCrossAllView,
          senderFavicons: state.senderFavicons,
          showAvatarsInJunk: state.showAvatarsInJunk,
          faviconUnreadBadge: state.faviconUnreadBadge,
          unreadBadgeAllAccounts: state.unreadBadgeAllAccounts,
          colorfulSidebarIcons: state.colorfulSidebarIcons,
          tintListRowsByTag: state.tintListRowsByTag,
          tintListRowsByAccount: state.tintListRowsByAccount,
          showAccountDot: state.showAccountDot,
          showFolderTotalCount: state.showFolderTotalCount,
          hideUnsubscribedFolders: state.hideUnsubscribedFolders,
          showSharedMailAccounts: state.showSharedMailAccounts,
          compactSharedMailboxes: state.compactSharedMailboxes,
          hiddenSharedMailAccounts: state.hiddenSharedMailAccounts,
          sharedMailAccountOrder: state.sharedMailAccountOrder,
          unifiedExcludedSharedAccounts: state.unifiedExcludedSharedAccounts,
          folderIcons: state.folderIcons,
          folderCountModes: state.folderCountModes,
          // Search text can be private. Only the sync target's entry goes to its server.
          savedSearches: accountId
            ? { [accountId]: state.savedSearches[accountId] ?? [] }
            : state.savedSearches,
          favoriteFolders: state.favoriteFolders,
          emailKeywords: state.emailKeywords,
          nestedTags: state.nestedTags,
          emailKeywordsChoiceTracked: state.emailKeywordsChoiceTracked,
          attachmentReminderEnabled: state.attachmentReminderEnabled,
          attachmentReminderKeywords: state.attachmentReminderKeywords,
          emptySubjectWarningEnabled: state.emptySubjectWarningEnabled,
          placeholderWarningEnabled: state.placeholderWarningEnabled,
          recipientMentionsEnabled: state.recipientMentionsEnabled,
          mentionAddsRecipientTo: state.mentionAddsRecipientTo,
          sharedSentRecipientSuggestions: state.sharedSentRecipientSuggestions,
          hideInlineImageAttachments: state.hideInlineImageAttachments,
          attachmentImagePreviewsEnabled: state.attachmentImagePreviewsEnabled,
          sidebarApps: state.sidebarApps,
          keepAppsLoaded: state.keepAppsLoaded,
          onboardingCompleted: state.onboardingCompleted,
          tourCompleted: state.tourCompleted,
          showOnboardingOnNewDevices: state.showOnboardingOnNewDevices,
          debugMode: state.debugMode,
          debugCategories: state.debugCategories,
          settingsSyncDisabled: state.settingsSyncDisabled,
          explicitSettings: state.explicitSettings,
          // When each setting last changed, so the server keeps whichever
          // device changed it last (lib/settings-sync-stamps).
          ...(opts?.forSync ? { [SETTINGS_STAMPS_FIELD]: { ...getLocalStamps().stamps } } : {}),
          emailAlwaysLightMode: state.emailAlwaysLightMode,
          showToolbarLabels: state.showToolbarLabels,
          ...Object.fromEntries(ACCESSIBILITY_KEYS.map((key) => [key, state[key]])),
          // Cross-store settings
          theme: useThemeStore.getState().theme,
          themeChosen: useThemeStore.getState().themeChosen,
          locale: useLocaleStore.getState().locale,
          ...(calendarViewSyncBridge ? { calendarView: calendarViewSyncBridge.get() } : {}),
          // Omitted entirely (rather than emitted empty) if the bridge has
          // not registered, so an importing device leaves its templates alone.
          // Templates the account keeps itself are left out of a sync push;
          // the flag has the stored blob drop its old copy (mergeStoredTemplates).
          // Only in a push: a settings file is for this browser's own settings.
          // Plugins' on/off, settings and synced storage, per account (#1327).
          ...(opts?.forSync && syncUsername && syncServerUrl
            ? { [PLUGIN_SYNC_FIELD]: exportPluginSync(generateAccountId(syncUsername, syncServerUrl)) }
            : {}),
          ...(templateSync && opts?.forSync && templateSync.storedInAccount
            ? { templatesInMetadata: true }
            : templateSync
              ? {
                  templates: templateSync.templates,
                  deletedTemplateIds: templateSync.deletedTemplateIds,
                }
              : {}),
          // Omitted entirely if the bridge has not registered, so an importing
          // device leaves its calendar subscriptions alone.
          ...(subscriptionSync
            ? {
                // A server blob carries only its own login's subscriptions:
                // feed URLs are secrets, and another login's (or an unowned
                // one's) would reappear there after that login signs out.
                icalSubscriptions: opts?.subscriptionOwner
                  ? subscriptionSync.icalSubscriptions.filter(
                      (sub) => sub.owner === opts.subscriptionOwner,
                    )
                  : subscriptionSync.icalSubscriptions,
                deletedSubscriptionIds: subscriptionSync.deletedSubscriptionIds,
              }
            : {}),
        };
        return JSON.stringify(settings, null, 2);
      };

      return {
      ...DEFAULT_SETTINGS,

      updateSetting: (key, value, opts) => {
        if (opts?.internal || BOOKKEEPING_SETTING_KEYS.has(key)) {
          applySetting(key, value);
          return;
        }
        changePreference(key, value, get()[key], () => {
          applySetting(key, value);
          // The user chose this value, so an admin default no longer replaces it.
          const { explicitSettings } = get();
          if (hasOwn(DEFAULT_SETTINGS, key) && key !== 'explicitSettings' && !explicitSettings.includes(key)) {
            set({ explicitSettings: [...explicitSettings, key] });
            // Whether the focus outline was chosen shows on <html> too.
            if (ACCESSIBILITY_DOM_KEYS.has(key)) applyAccessibility(get());
          }
        });
      },

      applyAdminPolicy: (previous) => {
        const released = previous
          ? adminPolicyReleasePatch(get() as unknown as Record<string, unknown>, previous, usePolicyStore.getState().policy)
          : {};
        if (Object.keys(released).length > 0) {
          unstampedWrites++;
          try {
            set(released as Partial<SettingsState>);
          } finally {
            unstampedWrites--;
          }
        }
        if (applyAdminPolicyPatch() || Object.keys(released).length > 0) applyVisualSettings();
      },

      resetToDefaults: () => {
        // The choice to keep settings in sync stays: the confirm says other
        // devices change only when sync is on (settings-p2-18), and a reset
        // turning sync back on would push these defaults to all of them.
        const { savedSearches, settingsSyncDisabled } = get();
        set({ ...DEFAULT_SETTINGS, savedSearches, settingsSyncDisabled });
        // The defaults of this instance are the operator's, then the build's.
        applyAdminPolicyPatch();
        applyVisualSettings();
        void settingsHooks.onSettingsReset.emit({});
      },

      resetSettings: (keys) => {
        const own = keys.filter((key) => hasOwn(DEFAULT_SETTINGS, key) && key !== 'explicitSettings' && !BOOKKEEPING_SETTING_KEYS.has(key));
        if (own.length === 0) return;
        const before = get() as unknown as Record<string, unknown>;
        const previous = Object.fromEntries(own.map((key) => [key, before[key]]));
        const dropped = new Set(own);
        set({
          ...Object.fromEntries(own.map((key) => [key, builtInDefault(key)])),
          explicitSettings: get().explicitSettings.filter((key) => !dropped.has(key)),
        } as Partial<SettingsState>);
        applyAdminPolicyPatch();
        applyVisualSettings();
        const after = get() as unknown as Record<string, unknown>;
        for (const key of own) {
          if (after[key] !== previous[key]) {
            void settingsHooks.onSettingChange.emit({ key, value: after[key], previous: previous[key] });
          }
        }
      },

      exportSettings: (opts) => {
        const json = buildExport(opts);
        if (!opts?.forSync) {
          void settingsHooks.onSettingsExport.emit({ keys: Object.keys(JSON.parse(json)) });
        }
        return json;
      },

      importSettings: (json: string, opts?: { serverAccountId?: string; keepCrossAccountViews?: boolean; subscriptionOwner?: string }) => {
        // A server copy is not a change made here: it gets no change stamp.
        const fromServer = Boolean(opts?.serverAccountId);
        if (fromServer) unstampedWrites++;
        try {
          const settings = JSON.parse(json);

          // Validate settings
          if (typeof settings !== 'object' || settings === null) {
            return false;
          }

          if (typeof settings.protocolOpenMode !== 'string' && typeof settings.protocolMailtoOpenMode === 'string') {
            settings.protocolOpenMode = settings.protocolMailtoOpenMode;
          }
          migrateAnimationsSetting(settings);
          migrateNotificationSoundDefault(settings);
          migrateTintListRowsDefault(settings);
          migrateCalendarTasksDefault(settings);
          migrateAttachmentKeywordsDefault(settings);
          migrateUndoSendDefault(settings);
          migrateTrustedSendersBookDefault(settings);
          migrateFocusOutlineDefault(settings);
          dropAttachmentPosition(settings);
          migrateUntrackedKeywords(settings);

          // What the blob says the user chose. A blob from before
          // explicitSettings existed counts a value that differs from the
          // build default as chosen.
          const blobExplicit: string[] = Array.isArray(settings.explicitSettings)
            ? settings.explicitSettings.filter((key: unknown): key is string => typeof key === 'string')
            : legacyExplicitSettings(settings);

          // A server copy doesn't replace a setting changed here after that
          // copy was written, whose push never got through (a reload inside
          // the debounce, a closed window, no connection). A later change on
          // another device still wins for that setting.
          const serverStamps = fromServer ? readStamps(settings[SETTINGS_STAMPS_FIELD]) : null;
          const local = serverStamps ? getLocalStamps() : null;
          const chosenHere = new Set(get().explicitSettings);
          const keepsLocal = (key: string) => serverStamps !== null && local !== null && localChangeWins(local, serverStamps, key, chosenHere.has(key));
          const takeOverStamp = (key: string) => {
            if (!serverStamps || !local) return;
            // A chosen setting keeps the oldest stamp too: it was set before anybody noted when.
            const at = serverStamps[key] ?? 0;
            if (at > NEVER_CHANGED || (at && blobExplicit.includes(key))) local.stamps[key] = at;
            else delete local.stamps[key];
            delete local.dirty[key];
          };

          // Apply settings, noting which keys were taken over for the
          // onSettingsImport hook.
          const imported: string[] = [];
          const put = (key: string, patch: Record<string, unknown>) => {
            set(patch as Partial<SettingsState>);
            imported.push(key);
          };
          Object.keys(settings).forEach((key) => {
            if (key in DEFAULT_SETTINGS) {
              // Merged below, once it is known which settings were taken over.
              if (key === 'explicitSettings') {
                return;
              }
              if (DEVICE_LOCAL_SETTING_KEYS.has(key)) {
                return;
              }
              if (opts?.keepCrossAccountViews && CROSS_ACCOUNT_VIEW_KEYS.has(key)) {
                return;
              }
              const perAccountMap = Boolean(opts?.serverAccountId) && PER_ACCOUNT_MAP_KEYS.has(key);
              if (keepsLocal(key) && !perAccountMap) {
                return;
              }
              if (key === 'subAddressDelimiter' && !isValidSubAddressDelimiter(settings[key])) {
                return;
              }
              if (key === 'sendDelaySeconds' && !isSendDelaySeconds(settings[key])) {
                put(key, { sendDelaySeconds: 0 });
                return;
              }
              // An enum the page doesn't know (an older or newer export, a
              // hand-edited file) keeps the current value.
              if (!isAllowedAccessibilityValue(key, settings[key])) {
                return;
              }
              if (key === 'defaultEventLength' && !isEventLength(settings[key])) {
                return;
              }
              if (key === 'density' && !isDensity(settings[key])) {
                return;
              }
              // Validity of the zone id itself is checked at use time
              // (lib/timezone resolveTimeZone falls back to the browser zone),
              // so only reject non-strings here.
              if (key === 'timeZone' && typeof settings[key] !== 'string') {
                return;
              }
              // Ignore a legacy global allMailFolderIds (string[] | null) or any
              // non-record value - this build keys it per account.
              if (key === 'allMailFolderIds' && !isPlainRecord(settings[key])) {
                return;
              }
              // Per-account map (accountId -> identityId); ignore any legacy
              // global/non-record value rather than corrupting the map.
              if (key === 'preferredIdentityIds' && !isPlainRecord(settings[key])) {
                return;
              }
              if (key === 'proofreadingPlugins' || key === 'proofreadingNoticeSeen') {
                put(key, { [key]: booleanRecord(settings[key]) });
                return;
              }
              if (key === 'writingLanguage' && !isWritingLanguage(settings[key])) {
                return;
              }
              if ((key === 'hiddenSharedMailAccounts' || key === 'sharedMailAccountOrder' || key === 'unifiedExcludedSharedAccounts' || key === 'replyOnlyIdentities' || key === 'signatureSources') && !isPlainRecord(settings[key])) {
                return;
              }
              if (key === 'calendarVisibility') {
                if (!isPlainRecord(settings[key])) return;
                settings[key] = sanitizeVisibilityChoices(settings[key]);
              }
              if (key === 'savedSearches') settings[key] = sanitizeSavedSearches(settings[key]);
              if (key === 'favoriteFolders') {
                if (!isPlainRecord(settings[key])) return;
                settings[key] = sanitizeFavoriteFolders(settings[key]);
              }
              if (key === 'signatureDetails') {
                put(key, { signatureDetails: sanitizeSignatureDetails(settings[key]) });
                return;
              }
              if (key === 'notificationMutes') {
                put(key, { notificationMutes: normalizeNotificationMutes(settings[key]) });
                return;
              }
              if (key === 'filesSettings') {
                put(key, { filesSettings: normalizeFilesSettings(settings[key]) });
                return;
              }
              // The list order is sent to the server as a sort array, so an
              // unknown criterion from a newer/older client must never get
              // through (an unsupportedSort refusal empties the folder).
              if (key === 'messageListOrder') {
                put(key, { messageListOrder: sanitizeSortLevels(settings[key]) });
                return;
              }
              if (key === 'messageListOrderScope' && settings[key] !== 'inbox' && settings[key] !== 'all') {
                return;
              }
              if (key === 'mvUnreadSectionSize' && !isUnreadSectionSize(settings[key])) {
                return;
              }
              if (key === 'composePlacement' && !isComposePlacement(settings[key])) {
                return;
              }
              if (key === 'replyQuoteDisplay' && !isReplyQuoteDisplay(settings[key])) {
                return;
              }
              if (key === 'searchDefaultScope' && !isSearchDefaultScope(settings[key])) {
                return;
              }
              // Anything but a real true must not turn on deleting junk for good.
              if (key === 'permanentlyDeleteJunk' && typeof settings[key] !== 'boolean') {
                return;
              }
              // Per-account maps (accountId -> value) live in every account's
              // synced settings blob, so a per-account server load must NOT
              // replace the whole map - each account's server is authoritative
              // only for its OWN entry. Merging preserves the other accounts'
              // local values; without this the last account to load clobbers
              // the map and the composer picks another account's default sender
              // (login-order dependent). File imports (no serverAccountId)
              // still replace wholesale.
              if (perAccountMap && opts?.serverAccountId) {
                const existing = (get() as unknown as Record<string, unknown>)[key];
                const merged: Record<string, unknown> = isPlainRecord(existing) ? { ...existing } : {};
                const incoming = settings[key] as Record<string, unknown>;
                // A map changed here that the server never got keeps this
                // device's entry, and only fills one it lacks.
                const localWins = keepsLocal(key);
                if (Object.prototype.hasOwnProperty.call(incoming, opts.serverAccountId) &&
                    !(localWins && Object.prototype.hasOwnProperty.call(merged, opts.serverAccountId))) {
                  merged[opts.serverAccountId] = incoming[opts.serverAccountId];
                }
                if (localWins) set({ [key]: merged } as Partial<SettingsState>);
                else put(key, { [key]: merged });
                return;
              }
              put(key, { [key]: settings[key] });
            }
          });

          // Which settings the user chose (#1248): for every setting taken
          // over from the blob, what the blob says; for the rest, what this
          // device knew.
          const takenOver = new Set(imported);
          for (const key of takenOver) takeOverStamp(key);
          set({
            explicitSettings: [
              ...new Set([
                ...get().explicitSettings.filter((key) => !takenOver.has(key)),
                ...blobExplicit.filter((key) => takenOver.has(key)),
              ]),
            ],
          });
          // A blob carries whatever defaults applied when it was written, so
          // the operator's current ones go over the settings nobody chose.
          applyAdminPolicyPatch();

          applyVisualSettings();

          // Apply cross-store settings
          // The mark goes with the mode, also when this browser's stay.
          const keepsTheme = [keepsLocal('theme'), keepsLocal('themeChosen')].includes(true);
          if (settings.theme && !keepsTheme) {
            // A mode the user never chose leaves room for the operator's
            // default (#1280). Blobs from before themeChosen count any mode
            // but the built-in default as chosen.
            const themeChosen = typeof settings.themeChosen === 'boolean' ? settings.themeChosen : settings.theme !== 'system';
            useThemeStore.getState().setTheme(settings.theme, { chosen: themeChosen });
            takeOverStamp('theme');
            takeOverStamp('themeChosen');
          }
          if (settings.locale && !keepsLocal('locale')) {
            useLocaleStore.getState().setLocale(settings.locale);
            takeOverStamp('locale');
          }
          if (settings.calendarView !== undefined && calendarViewSyncBridge && !keepsLocal('calendarView')) {
            calendarViewSyncBridge.apply(settings.calendarView);
            takeOverStamp('calendarView');
          }
          if (local) saveLocalStamps(local);
          // Templates live in their own store but ride along in the synced
          // settings blob (#825). Server loads merge, because every account's
          // blob carries the full (account-agnostic) template list and a stale
          // blob must not clobber it; file imports replace wholesale like the
          // rest of the settings. Blobs from builds that predate template sync
          // have no `templates` key and leave the local store untouched.
          templateSyncBridge?.applySyncedState(
            settings.templates,
            settings.deletedTemplateIds,
            { merge: Boolean(opts?.serverAccountId), accountId: opts?.serverAccountId }
          );
          if (opts?.serverAccountId) importPluginSync(opts.serverAccountId, settings[PLUGIN_SYNC_FIELD]);
          calendarSubscriptionSyncBridge?.applySyncedState(
            settings.icalSubscriptions,
            settings.deletedSubscriptionIds,
            { merge: Boolean(opts?.serverAccountId), owner: opts?.subscriptionOwner }
          );

          // A load from the server reports itself as a sync (loadFromServer);
          // only a file import the user picked is an import.
          if (!opts?.serverAccountId) {
            if (settings.theme) imported.push('theme');
            if (settings.locale) imported.push('locale');
            if (settings.templates !== undefined) imported.push('templates');
            void settingsHooks.onSettingsImport.emit({ keys: imported });
          }

          return true;
        } catch (error) {
          console.error('Failed to import settings:', error);
          return false;
        } finally {
          if (fromServer) unstampedWrites--;
        }
      },

      // Folder icon methods
      // These map-valued preferences go through updateSetting so plugins see
      // them like any other preference change.
      setFolderIcon: (mailboxId: string, icon: string) => {
        get().updateSetting('folderIcons', { ...get().folderIcons, [mailboxId]: icon });
      },

      removeFolderIcon: (mailboxId: string) => {
        const { [mailboxId]: _, ...rest } = get().folderIcons;
        get().updateSetting('folderIcons', rest);
      },

      // Shared-calendar color override methods
      setSharedCalendarColor: (key: string, color: string) => {
        get().updateSetting('sharedCalendarColors', { ...get().sharedCalendarColors, [key]: color });
      },

      removeSharedCalendarColor: (key: string) => {
        const { [key]: _, ...rest } = get().sharedCalendarColors;
        get().updateSetting('sharedCalendarColors', rest);
      },

      // Trusted senders methods
      addTrustedSender: (email: string) => {
        // Parse "Name <email>" format to extract just the email address
        const trimmed = email.trim();
        const angleMatch = trimmed.match(/^(.+?)\s*<([^>]+)>$/);
        const emailAddress = (angleMatch ? angleMatch[2] : trimmed).toLowerCase().trim();
        const current = get().trustedSenders;
        if (!current.includes(emailAddress)) {
          set({ trustedSenders: [...current, emailAddress] });
          void settingsHooks.onTrustedSenderChange.emit({ email: emailAddress, trusted: true });
        }
      },

      removeTrustedSender: (email: string) => {
        // Parse "Name <email>" format to extract just the email address
        const trimmed = email.trim();
        const angleMatch = trimmed.match(/^(.+?)\s*<([^>]+)>$/);
        const emailAddress = (angleMatch ? angleMatch[2] : trimmed).toLowerCase().trim();
        const current = get().trustedSenders;
        if (!current.includes(emailAddress)) return;
        set({ trustedSenders: current.filter(e => e !== emailAddress) });
        void settingsHooks.onTrustedSenderChange.emit({ email: emailAddress, trusted: false });
      },

      isSenderTrusted: (email: string) => {
        // Parse "Name <email>" format to extract just the email address
        const trimmed = email.trim();
        const angleMatch = trimmed.match(/^(.+?)\s*<([^>]+)>$/);
        const emailAddress = (angleMatch ? angleMatch[2] : trimmed).toLowerCase().trim();
        return get().trustedSenders.includes(emailAddress);
      },

      // Keyword methods. Each edit makes the list the user's own, so an
      // admin default no longer replaces it (#1612).
      addKeyword: (keyword: KeywordDefinition) => {
        const current = get().emailKeywords;
        if (current.some(k => k.id === keyword.id)) return;
        set((state) => ({ emailKeywords: [...current, keyword], ...emailKeywordsChosenPatch(state) }));
      },

      updateKeyword: (id: string, updates: Partial<Omit<KeywordDefinition, 'id'>>) => {
        set((state) => ({
          emailKeywords: state.emailKeywords.map(k =>
            k.id === id ? { ...k, ...updates } : k
          ),
          ...emailKeywordsChosenPatch(state),
        }));
      },

      renameKeyword: (oldId: string, newKeyword: KeywordDefinition) => {
        set((state) => ({
          emailKeywords: state.emailKeywords.map(k =>
            k.id === oldId ? newKeyword : k
          ),
          ...emailKeywordsChosenPatch(state),
        }));
      },

      removeKeyword: (id: string) => {
        set((state) => ({ emailKeywords: state.emailKeywords.filter(k => k.id !== id), ...emailKeywordsChosenPatch(state) }));
      },

      reorderKeywords: (keywords: KeywordDefinition[]) => {
        set((state) => ({ emailKeywords: keywords, ...emailKeywordsChosenPatch(state) }));
      },

      getKeywordById: (id: string) => {
        return get().emailKeywords.find(k => k.id === id);
      },

      // Sidebar Apps methods
      addSidebarApp: (app: SidebarApp) => {
        const current = get().sidebarApps;
        if (current.some(a => a.id === app.id)) return;
        get().updateSetting('sidebarApps', [...current, app]);
      },

      updateSidebarApp: (id: string, updates: Partial<Omit<SidebarApp, 'id'>>) => {
        get().updateSetting('sidebarApps', get().sidebarApps.map(a =>
          a.id === id ? { ...a, ...updates } : a
        ));
      },

      removeSidebarApp: (id: string) => {
        get().updateSetting('sidebarApps', get().sidebarApps.filter(a => a.id !== id));
      },

      reorderSidebarApps: (apps: SidebarApp[]) => {
        get().updateSetting('sidebarApps', apps);
      },

      // Settings sync methods
      enableSync: (username: string, serverUrl: string) => {
        const accountId = generateAccountId(username, serverUrl);
        if (blockedSyncAccountId === accountId) {
          syncWarn('Settings sync stays off for', username, '- its settings could not be loaded');
          return;
        }
        syncUsername = username;
        syncServerUrl = serverUrl;
        syncEnabled = true;
        // Another tab may have written its account's settings since the load.
        const owner = readSettingsOwner();
        if (owner !== null && owner !== accountId) claimStorage();
        else ownBy(accountId);
        syncLog('Settings sync enabled for', username);
        if (pushAfterLoad) {
          pushAfterLoad = false;
          if (!get().settingsSyncDisabled) requestSync?.();
        }
        metadataSyncHooks?.onTargetChange();
      },

      flushSync: async () => {
        const job = takePendingSync();
        if (job) await syncSettingsJob(job);
      },

      disableSync: () => {
        syncEnabled = false;
        syncUsername = null;
        syncServerUrl = null;
        takePendingSync();
        syncLog('Settings sync disabled');
        metadataSyncHooks?.onTargetChange();
      },

      loadFromServer: async (username: string, serverUrl: string) => {
        const accountId = generateAccountId(username, serverUrl);
        // Whose settings are here is asked when the answer is applied: another
        // tab may have written them since the request. And the storage can be
        // this account's by now while the tab still shows the one before.
        const isAnothers = (owner: string | null | undefined) => owner !== null && owner !== undefined && owner !== accountId;
        const heldByOther = () => isAnothers(readSettingsOwner()) || isAnothers(shownOwner);
        // The owner is named first: other tabs go by it when they hear of the writes.
        const takeOver = (keepCrossAccountViews: boolean) => {
          const foreign = heldByOther();
          ownBy(accountId);
          // A new account starts from defaults, not from whatever the
          // previous account left in this browser (#1185). Importing merges
          // templates and leaves keys the blob lacks as they are, so that
          // state would carry over and be pushed to this one's server copy.
          if (foreign) resetSyncedState({ keepCrossAccountViews, keepSavedSearches: true });
        };
        // The local settings belong to another account and this one's could
        // not be read: show defaults and keep sync off, rather than showing
        // the other account's settings or pushing them under this name.
        const failWithoutForeignState = () => {
          if (heldByOther()) {
            ownBy(null);
            resetSyncedState({ keepSavedSearches: true });
            blockedSyncAccountId = accountId;
          }
          forgetSignedOutChoices();
          return false;
        };
        blockedSyncAccountId = null;
        try {
          syncLog('Loading settings from server for', username);
          pushAfterLoad = false;
          firstCopyFor = null;
          const res = await apiFetch('/api/settings', {
            headers: {
              'x-settings-username': username,
              'x-settings-server': serverUrl,
            },
          });
          if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            syncLog('Settings fetch failed:', body.error || `status ${res.status}`);
            return failWithoutForeignState();
          }
          const { settings } = await res.json();
          // With several logins on this device, the views spanning them stay
          // as the device has them (see CROSS_ACCOUNT_VIEW_KEYS).
          const { useAccountStore } = await import('./account-store');
          const keepCrossAccountViews = useAccountStore.getState().accounts.length > 1;
          if (!settings) {
            syncLog('No server settings found yet');
            // This browser holds the account's own copy, and the server has it no
            // longer, or under a name it doesn't go by any more: it goes up again.
            // A browser that was only signed in to holds defaults: they stay here.
            const mirrored = readSettingsOwner() === accountId && !heldByOther()
              && holdsOwnSettings(getLocalStamps(), get().explicitSettings);
            takeOver(keepCrossAccountViews);
            firstCopyFor = accountId;
            forgetSignedOutChoices();
            pushAfterLoad = mirrored || localTemplatesAhead(null, accountId) || hasUnsyncedChanges();
            return false;
          }
          if (settings && typeof settings === 'object') {
            takeOver(keepCrossAccountViews);
            isLoadingFromServer = true;
            // Merge (not replace) per-account maps for the account being loaded,
            // so multi-account logins don't clobber each other by login order.
            get().importSettings(JSON.stringify(settings), {
              serverAccountId: accountId,
              keepCrossAccountViews,
              subscriptionOwner: subscriptionOwnerFor(serverUrl, username),
            });
            isLoadingFromServer = false;
            forgetSignedOutChoices();
            // Changes kept over the server copy go up now.
            pushAfterLoad = localTemplatesAhead(settings, accountId) || hasUnsyncedChanges();
            syncLog('Settings loaded from server successfully');
            void settingsHooks.onSettingsSync.emit({ direction: 'pulled' });
            // The per-account preferred sender identity (#507) is re-applied by
            // applyPreferredIdentity() in auth-store, invoked from the
            // loadFromServer().finally() of every login / switch / restore path,
            // so no extra hook is needed here.
            return true;
          }
          return false;
        } catch (error) {
          syncError('Failed to load settings from server:', error);
          isLoadingFromServer = false;
          return failWithoutForeignState();
        } finally {
          settledLoads.add(accountId);
          for (const listener of settledListeners) listener(accountId);
        }
      },

      forgetSyncedSettings: () => {
        // Never synced: the local settings are this device's own and exist
        // nowhere else. Synced but opted out: they were never uploaded either.
        if (readSettingsOwner() === null || get().settingsSyncDisabled) return;
        ownBy(null);
        resetSyncedState();
      },

      applyMetadataSettings: (values, resets, stamps) => {
        const names = [...Object.keys(values), ...resets];
        if (names.length === 0) return;
        const dropped = new Set(resets);
        unstampedWrites++;
        try {
          const patch: Record<string, unknown> = {};
          for (const [key, value] of Object.entries(values)) {
            if (key === 'theme') useThemeStore.getState().setTheme(value as 'light' | 'dark' | 'system', { chosen: true });
            else patch[key] = value;
          }
          for (const key of resets) {
            // A mode nobody chose leaves room for the operator's default.
            if (key === 'theme') useThemeStore.getState().setTheme('system', { chosen: false });
            else patch[key] = builtInDefault(key);
          }
          const explicit = new Set(get().explicitSettings.filter((key) => !dropped.has(key)));
          for (const key of Object.keys(patch)) if (!dropped.has(key)) explicit.add(key);
          set({ ...patch, explicitSettings: [...explicit] } as Partial<SettingsState>);
          applyAdminPolicyPatch();
        } finally {
          unstampedWrites--;
        }
        applyVisualSettings();
        // The browsers that sync through /api/settings get them too, with the
        // stamps they have in the account.
        const local = getLocalStamps();
        for (const key of names) {
          const at = stamps[key];
          if (!at) continue;
          local.stamps[key] = at;
          local.dirty[key] = at;
          if (key === 'theme') {
            local.stamps.themeChosen = at;
            local.dirty.themeChosen = at;
          }
        }
        saveLocalStamps(local);
        void settingsHooks.onSettingsSync.emit({ direction: 'pulled' });
        if (!get().settingsSyncDisabled) requestSync?.();
      },
      };
    },
    {
      name: 'settings-storage',
      version: 17,
      migrate: migrateSettings,
      onRehydrateStorage: () => {
        return (state) => {
          if (state) {
            // Defensive: a legacy global array or any non-record value (e.g.
            // synced from an older client) is coerced to an empty map so
            // per-account consumers never see a non-record.
            if (!isPlainRecord(state.allMailFolderIds)) {
              state.allMailFolderIds = {};
            }
            if (!isPlainRecord(state.preferredIdentityIds)) {
              state.preferredIdentityIds = {};
            }
            state.proofreadingPlugins = booleanRecord(state.proofreadingPlugins);
            state.proofreadingNoticeSeen = booleanRecord(state.proofreadingNoticeSeen);
            if (!isWritingLanguage(state.writingLanguage)) state.writingLanguage = 'auto';
            if (!isEventLength(state.defaultEventLength)) state.defaultEventLength = DEFAULT_EVENT_LENGTH;
            if (!isPlainRecord(state.hiddenSharedMailAccounts)) {
              state.hiddenSharedMailAccounts = {};
            }
            if (!isPlainRecord(state.sharedMailAccountOrder)) {
              state.sharedMailAccountOrder = {};
            }
            state.favoriteFolders = sanitizeFavoriteFolders(state.favoriteFolders);
            state.calendarVisibility = sanitizeVisibilityChoices(state.calendarVisibility);
            state.savedSearches = sanitizeSavedSearches(state.savedSearches);
            if (!isPlainRecord(state.unifiedExcludedSharedAccounts)) {
              state.unifiedExcludedSharedAccounts = {};
            }
            if (!isPlainRecord(state.signatureSources)) {
              state.signatureSources = {};
            }
            if (!isPlainRecord(state.replyOnlyIdentities)) {
              state.replyOnlyIdentities = {};
            }
            if (!Array.isArray(state.explicitSettings)) {
              state.explicitSettings = [];
            }
            // Stored before tasks were on by default; no version step of its own.
            migrateCalendarTasksDefault(state as unknown as Record<string, unknown>);
            migrateAttachmentKeywordsDefault(state as unknown as Record<string, unknown>);
            state.notificationMutes = normalizeNotificationMutes(state.notificationMutes);
            state.messageListOrder = sanitizeSortLevels(state.messageListOrder);
            if (state.messageListOrderScope !== 'inbox' && state.messageListOrderScope !== 'all') {
              state.messageListOrderScope = 'inbox';
            }
            // Left behind by a newer build (a downgrade) or a newer synced copy.
            if (!isDensity(state.density)) state.density = 'regular';
            if (!isSearchDefaultScope(state.searchDefaultScope)) {
              state.searchDefaultScope = 'all';
            }
            applyAccessibility(state);
            applyDensity(state.density, state.interfaceLayout);
            applyInterfaceLayout(state.interfaceLayout, state.density);
          }
        };
      },
    }
  )
);

/**
 * Versioned migration for persisted settings. Exported for tests. Mutates and
 * returns the persisted record so each bump only needs to handle its own delta.
 */
export function migrateSettings(persisted: unknown, version: number): SettingsState {
  const state = persisted as Record<string, unknown>;
        if (version < 2 && state.listDensity) {
          state.density = state.listDensity;
          delete state.listDensity;
        }
        if (!isSendDelaySeconds(state.sendDelaySeconds)) {
          state.sendDelaySeconds = 0;
        }
        if (version < 3 && typeof state.protocolOpenMode !== 'string' && typeof state.protocolMailtoOpenMode === 'string') {
          state.protocolOpenMode = state.protocolMailtoOpenMode;
        }
        delete state.protocolMailtoOpenMode;
        // Plain wording became the only wording: the switch is gone.
        delete state.plainLanguage;
        // Never read: drafts save 2 s after the last change.
        delete state.autoSaveDraftInterval;
        // v4: `dateFormat` was repurposed from 'regional'|'iso'|'custom' to
        // 'smart'|'relative'|'full'. The old setting was never read anywhere,
        // so every persisted value maps to the new default.
        if (version < 4) {
          state.dateFormat = 'smart';
        }
        // v5: allMailFolderIds went from a global `string[] | null` to a
        // per-account `Record<accountId, string[]>`. The legacy global list
        // can't be attributed to a specific account here (the active account
        // isn't known at migrate time), so it's dropped - each account starts
        // "not configured" (defaults to all no-role folders).
        if (version < 5 || !isPlainRecord(state.allMailFolderIds)) {
          state.allMailFolderIds = {};
        }
        // "All accounts" was reworked into the account-bounded "Unified
        // Mailbox". The standalone __all_mail__ view (`enableAllMailView`) was
        // folded into the unified "All mail" entry (`enableCrossAllView`), and a
        // `unifiedCrossAccount` toggle now governs whether the views span every
        // logged-in account. Existing users keep their current behaviour:
        //  - if any cross view was on, they were already cross-account -> keep it on
        //  - else if only standalone All Mail was on, enable the account-bounded
        //    unified "All mail" entry (folder selection carries over via allMailFolderIds)
        // Guarded at <7 (not <6) so users who stopped at main's interim v6
        // identity-map bump - which shipped without this rework - still receive it.
        if (version < 7) {
          const hadCross = !!(state.enableCrossUnreadView || state.enableCrossStarredView || state.enableCrossAllView);
          if (hadCross) {
            state.unifiedCrossAccount = true;
          } else if (state.enableAllMailView) {
            state.enableUnifiedMailbox = true;
            state.enableCrossAllView = true;
            state.unifiedCrossAccount = false;
          }
          delete state.enableAllMailView;
          if (typeof state.unifiedCrossAccount !== 'boolean') state.unifiedCrossAccount = false;
          // The reworked unified mailbox spans the account's own folders plus its
          // shared/group folders, so enable shared inclusion for every migrated
          // configuration (matches the new-install default).
          state.includeGroupInUnified = true;
        }
        // Per-account default-identity map (issue #507). Coerce any
        // missing/legacy value to an empty record. Guarded at <6 so users who
        // already received it via main's v6 bump keep their populated map.
        if (version < 6 || !isPlainRecord(state.preferredIdentityIds)) {
          state.preferredIdentityIds = {};
        }
        // Before the v8 step: a beep or a tinted list from before
        // explicitSettings existed was the default then, and must not be
        // taken as chosen below.
        migrateNotificationSoundDefault(state);
        migrateTintListRowsDefault(state);
        migrateCalendarTasksDefault(state);
        migrateAttachmentKeywordsDefault(state);
        migrateUndoSendDefault(state);
        migrateTrustedSendersBookDefault(state);
        migrateFocusOutlineDefault(state);
        // v15: attachments always sit under the header; the setting is gone.
        dropAttachmentPosition(state);
        // v8: admin policy defaults (#1248) skip settings the user chose.
        // Earlier builds did not record that, so a setting that differs from
        // the build default is taken as chosen.
        if (version < 8 || !Array.isArray(state.explicitSettings)) {
          state.explicitSettings = legacyExplicitSettings(state);
        }
        // v17: an admin may set the tags new users start with (#1612). A tag
        // list stored before is the user's, even the untouched seven.
        if (version < 17) {
          if (Array.isArray(state.emailKeywords)) {
            state.explicitSettings = [...new Set([...(state.explicitSettings as string[]), 'emailKeywords'])];
          }
          state.emailKeywordsChoiceTracked = true;
        }
        migrateAnimationsSetting(state);
        return state as unknown as SettingsState;
}

/**
 * An admin may set the tags new users start with (#1612). A server copy or
 * export from an earlier build holds the tags that account had, even the
 * untouched seven, so its list counts as chosen and no admin default
 * replaces it. A copy from before explicitSettings existed gets the list the
 * import would work out for it, plus the tags.
 */
export function migrateUntrackedKeywords(state: Record<string, unknown>): void {
  if (!Array.isArray(state.emailKeywords) || state.emailKeywordsChoiceTracked === true) return;
  const explicit = Array.isArray(state.explicitSettings)
    ? (state.explicitSettings as unknown[])
    : legacyExplicitSettings(state);
  state.explicitSettings = [...new Set([...explicit, 'emailKeywords'])];
  state.emailKeywordsChoiceTracked = true;
}

/**
 * v15: attachments always show under the message header, so the Attachment
 * position setting is gone. A stored value ('below-message', or the older
 * 'beside-sender') and its "chosen" mark are dropped, so nothing keeps it
 * around and writes it back. Imports and server copies from older builds
 * still carry it and go through this too.
 */
export function dropAttachmentPosition(state: Record<string, unknown>): void {
  delete state.attachmentPosition;
  if (Array.isArray(state.explicitSettings)) {
    state.explicitSettings = (state.explicitSettings as unknown[]).filter((key) => key !== 'attachmentPosition');
  }
}

/**
 * v9: the Animations on/off switch became Reduce motion (System / On /
 * Off). Off meant "no animations"; On let the OS setting decide, which is
 * what System does now. Imports and server copies from older builds still
 * carry the old key and go through this too.
 */
export function migrateAnimationsSetting(state: Record<string, unknown>): void {
  if (typeof state.animationsEnabled === 'boolean') {
    if (state.reduceMotion === undefined) state.reduceMotion = state.animationsEnabled ? 'system' : 'on';
    delete state.animationsEnabled;
  }
  if (Array.isArray(state.explicitSettings)) {
    state.explicitSettings = (state.explicitSettings as unknown[]).map((key) => (key === 'animationsEnabled' ? 'reduceMotion' : key));
  }
}

/**
 * v10: the new mail sound defaults to Involved instead of the beep. A beep
 * the user never picked was only the old default and moves to Involved; one
 * they picked stays. Imports and server copies from older builds still
 * carry the beep and go through this too.
 */
export function migrateNotificationSoundDefault(state: Record<string, unknown>): void {
  if (state.notificationSoundChoice !== 'default') return;
  const chosen = Array.isArray(state.explicitSettings) && state.explicitSettings.includes('notificationSoundChoice');
  if (!chosen) state.notificationSoundChoice = 'involved';
}

/**
 * v11: list rows no longer take their first tag's color by default. A tint
 * the user never switched on was only the old default and goes; one they
 * switched on stays. Imports and server copies from older builds still
 * carry the tint and go through this too.
 */
export function migrateTintListRowsDefault(state: Record<string, unknown>): void {
  if (state.tintListRowsByTag !== true) return;
  const chosen = Array.isArray(state.explicitSettings) && state.explicitSettings.includes('tintListRowsByTag');
  if (!chosen) state.tintListRowsByTag = false;
}

/**
 * v13: undo send is on by default, with 5 seconds. Off (0) that the user
 * never picked was only the old default and moves to 5; Off they picked
 * stays. Imports and server copies from older builds still carry the 0 and
 * go through this too.
 */
export function migrateUndoSendDefault(state: Record<string, unknown>): void {
  if (state.sendDelaySeconds !== 0) return;
  const chosen = Array.isArray(state.explicitSettings) && state.explicitSettings.includes('sendDelaySeconds');
  if (!chosen) state.sendDelaySeconds = 5;
}

/**
 * v16: the focus outline is off by default. Normal that the user never
 * picked was only the old default and turns off; Normal they picked stays,
 * and so do Thick and Extra thick. Someone who switched on Always show focus
 * wants an outline, so theirs stays too. Imports and server copies from
 * older builds still carry the old default and go through this too.
 */
export function migrateFocusOutlineDefault(state: Record<string, unknown>): void {
  if (state.focusRing !== 'normal' || state.focusAlwaysVisible === true) return;
  const chosen = Array.isArray(state.explicitSettings) && state.explicitSettings.includes('focusRing');
  if (!chosen) state.focusRing = 'off';
}

/**
 * Tasks are on by default (pim-8). Off that the user never chose was only
 * the old default and turns on; off they chose stays off. Imports and
 * server copies from older builds still carry the old default and go
 * through this too.
 */
export function migrateCalendarTasksDefault(state: Record<string, unknown>): void {
  if (state.enableCalendarTasks !== false) return;
  const chosen = Array.isArray(state.explicitSettings) && state.explicitSettings.includes('enableCalendarTasks');
  if (!chosen) state.enableCalendarTasks = true;
}

/**
 * The attachment reminder's words, stored as the built-in list from before
 * #1672 by a user who never changed them, become the current built-in list.
 * A list the user changed stays as it is. No version step of its own.
 */
export function migrateAttachmentKeywordsDefault(state: Record<string, unknown>): void {
  const chosen = Array.isArray(state.explicitSettings) && state.explicitSettings.includes('attachmentReminderKeywords');
  if (chosen) return;
  const before = DEFAULT_SETTINGS.attachmentReminderKeywords.filter((k) => !GERMAN_ATTACHMENT_KEYWORDS_1672.includes(k));
  if (sameSettingValue(state.attachmentReminderKeywords, before)) {
    state.attachmentReminderKeywords = [...DEFAULT_SETTINGS.attachmentReminderKeywords];
  }
}

/**
 * v14: trusted senders are kept in their own address book by default. Off
 * (false, the default before 2026-07) or "not decided yet" (null, the
 * default since) that the user never picked turns on; off they picked
 * stays. A choice made before explicitSettings existed (v8) was never
 * recorded for this key, so it turns on too. Imports and server copies
 * from older builds go through this as well, so an older device's copy
 * doesn't switch it back off.
 */
export function migrateTrustedSendersBookDefault(state: Record<string, unknown>): void {
  if (!('trustedSendersAddressBook' in state) || state.trustedSendersAddressBook === true) return;
  const chosen = Array.isArray(state.explicitSettings) && state.explicitSettings.includes('trustedSendersAddressBook');
  if (!chosen || typeof state.trustedSendersAddressBook !== 'boolean') state.trustedSendersAddressBook = true;
}

// Helper functions to apply settings to DOM

/** The settings applyAccessibilityTo() writes onto <html>. */
const ACCESSIBILITY_DOM_KEYS: ReadonlySet<string> = new Set([
  'contrast', 'reduceTransparency', 'underlineLinks', 'appFont', 'lineSpacing', 'letterSpacing', 'wordSpacing',
  'paragraphSpacing', 'readingWidth', 'reduceMotion', 'focusRing', 'focusAlwaysVisible', 'largeTargets',
  'largeCursor', 'nativeScrollbars', 'simpleMode', 'unreadCountStyle', 'colorBlindPalette', 'showColorNames',
]);

function applyAccessibility(state: { fontSize: FontSize; explicitSettings: readonly string[] } & AccessibilitySettings) {
  if (typeof document === 'undefined') return;
  applyAccessibilityTo(document.documentElement, state);
}

// The tables live in lib/density.ts so the pre-paint boot script can use
// the same values (app/(main)/layout.tsx).
export { densityVarsFor };

function applyDensity(density: Density, layout: InterfaceLayout) {
  if (typeof document === 'undefined') return;

  const root = document.documentElement;
  for (const [prop, val] of Object.entries(densityVarsFor(density, layout))) {
    root.style.setProperty(prop, val);
  }
}

/**
 * The interface layout is a single attribute on <html>; every geometry
 * override lives in the `[data-interface-layout="mountain-view"]` block in
 * globals.css, so nothing has to re-render for the shell to change shape.
 */
function applyInterfaceLayout(layout: InterfaceLayout, density: Density) {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.interfaceLayout = layout;
  // The row rhythm depends on the layout as much as on the density, and it is
  // written as an inline custom property, which no stylesheet rule could
  // override. Re-applying it here is what keeps the two in step.
  applyDensity(density, layout);
}

// Tag definitions change from the settings editor, from plugins (host-api
// writes the store directly) and from imports and server loads. Watching the
// list catches every path once instead of hooking each writer.
useSettingsStore.subscribe((state, prev) => {
  if (state.emailKeywords === prev.emailKeywords) return;
  if (JSON.stringify(state.emailKeywords) === JSON.stringify(prev.emailKeywords)) return;
  void settingsHooks.onKeywordChange.emit({ keywords: toKeywordViews(state.emailKeywords) });
});

// Initialize settings on load
if (typeof window !== 'undefined') {
  const store = useSettingsStore.getState();
  applyAccessibility(store);
  applyDensity(store.density, store.interfaceLayout);
  applyInterfaceLayout(store.interfaceLayout, store.density);

  // The service worker shows push notifications without this store, so it
  // reads the sound preference from its own Cache store (#1289). Whether they
  // show at all goes per login (NotificationActionsHost).
  const pushSound = (s: SettingsState) => s.emailNotificationsEnabled && s.emailNotificationSound && !s.doNotDisturb;
  let lastPushSound = pushSound(store);
  void writePushPreferences({ sound: lastPushSound });
  useSettingsStore.subscribe((state) => {
    const sound = pushSound(state);
    if (sound === lastPushSound) return;
    lastPushSound = sound;
    void writePushPreferences({ sound });
  });

  // The policy arrives after this store has rehydrated (and again with the
  // full scope once signed in), so its defaults apply whenever it changes.
  usePolicyStore.subscribe((policyState, prev) => {
    if (policyState.policy === prev.policy) return;
    useSettingsStore.getState().applyAdminPolicy(prev.policy);
  });

  shownOwner = readSettingsOwner();

  // Each change the user makes gets a change time, before the push below
  // reads them. Server loads, policy defaults and the store's own hydration
  // aren't changes made here.
  const STAMPED_KEYS = Object.keys(DEFAULT_SETTINGS).filter(
    (key) => key !== 'explicitSettings' && !DEVICE_LOCAL_SETTING_KEYS.has(key),
  ) as (keyof SettingsState)[];
  const STAMPED_KEY_SET = new Set<string>(STAMPED_KEYS);
  const stampsPaused =() => isLoadingFromServer || unstampedWrites > 0;
  useSettingsStore.subscribe((state, prev) => {
    if (stampsPaused() || !useSettingsStore.persist.hasHydrated()) return;
    // A setting the admin pins keeps the pinned value: a reset or an import
    // changing it for a moment is not the user's change.
    const locked = (key: string) => usePolicyStore.getState().isSettingLocked(key);
    const changed: string[] = STAMPED_KEYS.filter((key) => state[key] !== prev[key] && !locked(key as string));
    // A setting put back to its default that already had the default value
    // changes only its "chosen" mark, and that is a change all the same.
    if (state.explicitSettings !== prev.explicitSettings) {
      const before = new Set(prev.explicitSettings);
      const after = new Set(state.explicitSettings);
      for (const key of new Set([...before, ...after])) {
        if (before.has(key) !== after.has(key) && STAMPED_KEY_SET.has(key) && !changed.includes(key) && !locked(key)) changed.push(key);
      }
    }
    if (changed.length > 0) markLocalChange(changed);
  });
  // A mode the user didn't choose is the operator's default, not a change.
  useThemeStore.subscribe((state, prev) => {
    if (stampsPaused() || !state.themeChosen) return;
    if (state.theme !== prev.theme || state.themeChosen !== prev.themeChosen) markLocalChange(['theme', 'themeChosen']);
  });
  useLocaleStore.subscribe((state, prev) => {
    if (stampsPaused() || state.locale === prev.locale) return;
    markLocalChange(['locale']);
  });

  const triggerSync = () => {
    if (!syncEnabled || !syncUsername || !syncServerUrl || isLoadingFromServer || claiming) return;
    claimStorage();
    const settings = JSON.parse(useSettingsStore.getState().exportSettings({
      forSync: true,
      subscriptionOwner: subscriptionOwnerFor(syncServerUrl, syncUsername),
    }));
    pendingSync = {
      username: syncUsername,
      serverUrl: syncServerUrl,
      settings: firstCopyFor === syncedAccountId() ? asFirstCopy(settings) : settings,
      dirty: { ...getLocalStamps().dirty },
    };
    syncDesktopFlush();
    if (syncTimeout) clearTimeout(syncTimeout);
    syncTimeout = setTimeout(async () => {
      syncTimeout = null;
      const job = takePendingSync();
      if (!job) return;
      try {
        await syncSettingsJob(job);
      } catch (error) {
        syncError('Settings sync error:', error);
      }
    }, SYNC_DEBOUNCE_MS);
  };

  requestSync = triggerSync;

  // A reload, a closed tab or a tab sent to the background (where mobile
  // browsers may end it) sends the pending push now instead of after the
  // debounce. What still doesn't arrive stays marked and the next load keeps it.
  const sendPendingNow = () => {
    const job = takePendingSync();
    if (job) void syncSettingsJob(job, 0, { keepalive: true });
  };
  window.addEventListener('pagehide', sendPendingNow);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') sendPendingNow();
  });
  // Changes made without a connection go up when it's back.
  window.addEventListener('online', () => {
    if (useSettingsStore.getState().settingsSyncDisabled || !hasUnsyncedChanges()) return;
    triggerSync();
    void useSettingsStore.getState().flushSync();
  });

  // Auto-sync settings to server on any state change
  let prevSyncDisabled = useSettingsStore.getState().settingsSyncDisabled;
  useSettingsStore.subscribe(() => {
    const currentSyncDisabled = useSettingsStore.getState().settingsSyncDisabled;
    const syncToggleChanged = currentSyncDisabled !== prevSyncDisabled;
    prevSyncDisabled = currentSyncDisabled;
    if (syncToggleChanged) metadataSyncHooks?.onTargetChange();
    // Skip sync if disabled, unless the toggle itself just changed
    if (currentSyncDisabled && !syncToggleChanged) return;
    triggerSync();
  });

  // Also sync when theme or locale changes
  useThemeStore.subscribe(triggerSync);
  useLocaleStore.subscribe(triggerSync);

  // And when templates change (they ride along in the synced blob, #825).
  // Unlike theme/locale this honors the user's sync opt-out toggle. The
  // subscription itself is made by template-store when it registers the
  // template sync bridge (see registerTemplateSyncBridge).
  onTemplateStoreChange = () => {
    if (useSettingsStore.getState().settingsSyncDisabled) return;
    triggerSync();
  };

  // And when the user picks another calendar view (#1953). Only a pick goes
  // up: a view a server load or an account switch puts back is no change.
  onCalendarViewChange = () => {
    if (stampsPaused()) return;
    markLocalChange(['calendarView']);
    if (useSettingsStore.getState().settingsSyncDisabled) return;
    triggerSync();
  };

  // And when iCal subscriptions change (they ride along in the synced blob).
  onCalendarSubscriptionStoreChange = () => {
    if (useSettingsStore.getState().settingsSyncDisabled) return;
    triggerSync();
  };

  // And when a plugin's on/off, settings or synced storage change (#1327).
  setPluginSyncAccount(() => {
    const target = settingsSyncTarget();
    return target ? generateAccountId(target.username, target.serverUrl) : null;
  });
  onPluginSyncChange(() => {
    if (useSettingsStore.getState().settingsSyncDisabled) return;
    triggerSync();
  });

  // Ensure template-store and calendar-store are loaded (and bridges registered) even before
  // any UI component imports them, so the first sync push already carries them.
  import('./template-store').catch(() => {});
  import('./calendar-store').catch(() => {});
}

/**
 * The message-list order to request for a folder with the given role (#718):
 * the configured levels when they apply to every folder or this is the Inbox,
 * chronological otherwise. Pass null for views without a folder role (tag
 * views, search) - those only pick the order up under the "all folders" scope.
 */
export function getMessageListOrderFor(role: string | null | undefined): SortLevel[] {
  const { messageListOrder, messageListOrderScope } = useSettingsStore.getState();
  return orderForMailbox(messageListOrder, messageListOrderScope, role);
}
