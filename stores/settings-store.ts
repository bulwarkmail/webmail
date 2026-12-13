import { create } from 'zustand';
import { isDensity, type Density } from '@/lib/density';
import { persist } from 'zustand/middleware';
import { syncedThemePick, useThemeStore } from './theme-store';
import { useLocaleStore } from './locale-store';
import { usePolicyStore } from './policy-store';
import type { EmailTemplate } from '@/lib/template-types';
import { normalizeNotificationMutes } from '@/lib/notification-mutes';
import { apiFetch } from '@/lib/browser-navigation';
import { writePushPreferences } from '@/lib/push-preferences';
import { calendarHooks, settingsHooks } from '@/lib/plugin-hooks';
import { BIRTHDAY_CALENDAR_ID } from '@/lib/birthday-calendar';
import { generateAccountId } from '@/lib/account-utils';
import { subscriptionOwnerFor } from '@/lib/calendar-subscription-sync';
import { sanitizeVisibilityChoices } from '@/lib/calendar-visibility';
import { isEventLength } from '@/lib/calendar-event-length';
import { normalizeFilesSettings } from '@/lib/files-settings';
import { orderForMailbox, sanitizeSortLevels, type SortLevel } from '@/lib/message-list-order';
import { isSearchDefaultScope } from '@/lib/search-default-scope';
import { isUnreadSectionSize } from '@/lib/unread-first';
import { sanitizeSignatureDetails } from '@/lib/org-signature';
import { sanitizeFavoriteFolders } from '@/lib/favorite-folders';
import {
  ACCESSIBILITY_KEYS,
  isAllowedAccessibilityValue,
} from '@/lib/accessibility-settings';
import { isValidSubAddressDelimiter } from '@/lib/sub-addressing';
import {
  SETTINGS_STAMPS_FIELD,
  emptyLocalStamps,
  localChangeWins,
  parseLocalStamps,
  readStamps,
  type LocalSettingStamps,
} from '@/lib/settings-sync-stamps';
import { PLUGIN_SYNC_FIELD } from '@/lib/plugin-sync';
import { exportPluginSync, importPluginSync, onPluginSyncChange, setPluginSyncAccount } from '@/lib/plugin-sandbox/synced-prefs';
import { nextStamp } from '@/lib/settings-metadata-sync';
import { sanitizeSavedSearches } from '@/lib/jmap/search-utils';
import { getDesktopBridge } from '@/lib/desktop/bridge';
import { forgetSignedOutChoices, signedOutChoices } from '@/lib/signed-out-choices';
import {
  CROSS_ACCOUNT_VIEW_KEYS,
  DEFAULT_SETTINGS,
  DEVICE_LOCAL_SETTING_KEYS,
  PER_ACCOUNT_MAP_KEYS,
  booleanRecord,
  builtInDefault,
  hasOwn,
  isPlainRecord,
  isReplyQuoteDisplay,
  isSendDelaySeconds,
  isWritingLanguage,
  type InterfaceLayout,
  type SettingsState,
  type SidebarApp,
} from './settings-state';
import type { KeywordDefinition } from './settings-keywords';
import { migrateImportedSettings, migrateSettings, normalizeStoredSettings } from './settings-migrations';
import { adminPolicyPatch, adminPolicyReleasePatch, emailKeywordsChosenPatch, legacyExplicitSettings } from './settings-policy';
import { ACCESSIBILITY_DOM_KEYS, applyAccessibility, applyDensity, applyInterfaceLayout } from './settings-dom';

// Use console directly to avoid circular dependency with lib/debug.ts
// (debug.ts imports useSettingsStore for debugMode check)
const syncLog = (...args: unknown[]) => console.log('[SETTINGS_SYNC]', ...args);
const syncWarn = (...args: unknown[]) => console.warn('[SETTINGS_SYNC]', ...args);
const syncError = (...args: unknown[]) => console.error('[SETTINGS_SYNC]', ...args);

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

// When each setting changed here, and which changes the server hasn't taken
// yet (lib/settings-sync-stamps). Kept next to settings-storage, so a change
// whose push a reload, a closed window or a lost connection cut off is kept
// on the next load instead of being overwritten by the older server copy.
// Read fresh each time: tabs of one browser share it, like settings-storage.
const SETTINGS_STAMPS_KEY = 'settings-sync-stamps';

function getLocalStamps(): LocalSettingStamps {
  try {
    if (typeof window === 'undefined') return emptyLocalStamps();
    return parseLocalStamps(window.localStorage.getItem(SETTINGS_STAMPS_KEY));
  } catch {
    return emptyLocalStamps();
  }
}

function saveLocalStamps(local: LocalSettingStamps): void {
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
  try {
    if (typeof window !== 'undefined') window.localStorage.removeItem(SETTINGS_STAMPS_KEY);
  } catch {
    /* storage unavailable */
  }
}

const SYNC_DEBOUNCE_MS = 2000;

/** The picked theme in a settings blob; null when the blob doesn't carry one. */
function readThemePick(settings: unknown): { activeThemeId: string | null; themeChoiceMade: boolean } | null {
  if (!isPlainRecord(settings) || typeof settings.themeChoiceMade !== 'boolean') return null;
  const id = settings.activeThemeId;
  return {
    activeThemeId: typeof id === 'string' && id.length > 0 && id.length <= 200 ? id : null,
    themeChoiceMade: settings.themeChoiceMade,
  };
}

/**
 * A theme picked here before the account's settings kept the pick: the
 * server copy doesn't know it yet, and a sign-out would lose it.
 */
function themePickAhead(settings: unknown): boolean {
  return readThemePick(settings) === null && syncedThemePick().themeChoiceMade;
}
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
          // The theme the account picked is in its settings too: the sign-in
          // page and the next account get the operator's theme.
          useThemeStore.getState().resetThemePick();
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
          alwaysCollapseQuotes: state.alwaysCollapseQuotes,
          showConversationInReader: state.showConversationInReader,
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
          // The picked theme: activeThemeId and themeChoiceMade.
          ...syncedThemePick(),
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

          migrateImportedSettings(settings);

          // A server copy doesn't replace a setting changed here after that
          // copy was written, whose push never got through (a reload inside
          // the debounce, a closed window, no connection). A later change on
          // another device still wins for that setting.
          const serverStamps = fromServer ? readStamps(settings[SETTINGS_STAMPS_FIELD]) : null;
          const local = serverStamps ? getLocalStamps() : null;
          const keepsLocal = (key: string) => serverStamps !== null && local !== null && localChangeWins(local, serverStamps, key);
          const takeOverStamp = (key: string) => {
            if (!serverStamps || !local) return;
            if (serverStamps[key]) local.stamps[key] = serverStamps[key];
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
              if (DEVICE_LOCAL_SETTING_KEYS.has(key)) {
                return;
              }
              if (opts?.keepCrossAccountViews && CROSS_ACCOUNT_VIEW_KEYS.has(key)) {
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
          // device knew. A blob from before explicitSettings existed counts a
          // value that differs from the build default as chosen.
          const takenOver = new Set(imported);
          for (const key of takenOver) takeOverStamp(key);
          const blobExplicit: string[] = Array.isArray(settings.explicitSettings)
            ? settings.explicitSettings.filter((key: unknown): key is string => typeof key === 'string')
            : legacyExplicitSettings(settings);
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
          if (settings.theme && !keepsLocal('theme')) {
            // A mode the user never chose leaves room for the operator's
            // default (#1280). Blobs from before themeChosen count any mode
            // but the built-in default as chosen.
            const themeChosen = typeof settings.themeChosen === 'boolean' ? settings.themeChosen : settings.theme !== 'system';
            useThemeStore.getState().setTheme(settings.theme, { chosen: themeChosen });
            takeOverStamp('theme');
            takeOverStamp('themeChosen');
          }
          // The picked theme. A blob from before it was kept there has no
          // themeChoiceMade and leaves the theme of this browser as it is.
          const themePick = readThemePick(settings);
          if (themePick && !keepsLocal('activeThemeId')) {
            useThemeStore.getState().applySyncedThemePick(themePick);
            takeOverStamp('activeThemeId');
            takeOverStamp('themeChoiceMade');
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
            if (themePick) imported.push('activeThemeId');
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
        writeSettingsOwner(accountId);
        syncUsername = username;
        syncServerUrl = serverUrl;
        syncEnabled = true;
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
        const owner = readSettingsOwner();
        const heldByOther = owner !== null && owner !== accountId;
        // The local settings belong to another account and this one's could
        // not be read: show defaults and keep sync off, rather than showing
        // the other account's settings or pushing them under this name.
        const failWithoutForeignState = () => {
          if (heldByOther) {
            resetSyncedState({ keepSavedSearches: true });
            writeSettingsOwner(null);
            blockedSyncAccountId = accountId;
          }
          forgetSignedOutChoices();
          return false;
        };
        blockedSyncAccountId = null;
        try {
          syncLog('Loading settings from server for', username);
          pushAfterLoad = false;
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
            // A new account starts from defaults, not from whatever the
            // previous account left in this browser (#1185).
            if (heldByOther) resetSyncedState({ keepCrossAccountViews, keepSavedSearches: true });
            writeSettingsOwner(accountId);
            forgetSignedOutChoices();
            pushAfterLoad = localTemplatesAhead(null, accountId) || hasUnsyncedChanges() || themePickAhead(null);
            return false;
          }
          if (settings && typeof settings === 'object') {
            // Importing merges templates and leaves keys the blob lacks as
            // they are, so another account's state would carry over into
            // this one and be pushed back to its server copy.
            if (heldByOther) resetSyncedState({ keepCrossAccountViews, keepSavedSearches: true });
            isLoadingFromServer = true;
            // Merge (not replace) per-account maps for the account being loaded,
            // so multi-account logins don't clobber each other by login order.
            get().importSettings(JSON.stringify(settings), {
              serverAccountId: accountId,
              keepCrossAccountViews,
              subscriptionOwner: subscriptionOwnerFor(serverUrl, username),
            });
            isLoadingFromServer = false;
            writeSettingsOwner(accountId);
            forgetSignedOutChoices();
            // Changes kept over the server copy go up now.
            pushAfterLoad = localTemplatesAhead(settings, accountId) || hasUnsyncedChanges() || themePickAhead(settings);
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
        resetSyncedState();
        writeSettingsOwner(null);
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
            normalizeStoredSettings(state);
            applyAccessibility(state);
            applyDensity(state.density, state.interfaceLayout);
            applyInterfaceLayout(state.interfaceLayout, state.density);
          }
        };
      },
    }
  )
);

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
  // The theme the user picks. One the operator puts in place is no pick.
  useThemeStore.subscribe((state, prev) => {
    if (stampsPaused()) return;
    const pick = syncedThemePick(state);
    const before = syncedThemePick(prev);
    if (pick.activeThemeId !== before.activeThemeId || pick.themeChoiceMade !== before.themeChoiceMade) {
      markLocalChange(['activeThemeId', 'themeChoiceMade']);
    }
  });
  useLocaleStore.subscribe((state, prev) => {
    if (stampsPaused() || state.locale === prev.locale) return;
    markLocalChange(['locale']);
  });

  const triggerSync = () => {
    if (!syncEnabled || !syncUsername || !syncServerUrl || isLoadingFromServer) return;
    pendingSync = {
      username: syncUsername,
      serverUrl: syncServerUrl,
      settings: JSON.parse(useSettingsStore.getState().exportSettings({
        forSync: true,
        subscriptionOwner: subscriptionOwnerFor(syncServerUrl, syncUsername),
      })),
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
