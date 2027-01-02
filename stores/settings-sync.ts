import type { StoreApi } from 'zustand';
import { syncedThemePick, useThemeStore } from './theme-store';
import { useLocaleStore } from './locale-store';
import { policySubjectSettled, usePolicyStore } from './policy-store';
import type { EmailTemplate } from '@/lib/template-types';
import { apiFetch } from '@/lib/browser-navigation';
import { settingsHooks } from '@/lib/plugin-hooks';
import { accountIdFor } from '@/lib/account-utils';
import { useAccountStore } from './account-store';
import { getActiveClient } from './client-registry';
import { startKeepingNotificationFilters, useNotificationFilterStore, type OwnSettings } from './notification-filter-store';
import { subscriptionOwnerFor } from '@/lib/calendar-subscription-sync';
import {
  asFirstCopy,
  emptyLocalStamps,
  holdsOwnSettings,
  NEVER_CHANGED,
  parseLocalStamps,
  readStamps,
  type LocalSettingStamps,
} from '@/lib/settings-sync-stamps';
import { onPluginSyncChange, setPluginSyncAccount } from '@/lib/plugin-sandbox/synced-prefs';
import { nextStamp } from '@/lib/settings-metadata-sync';
import { getDesktopBridge } from '@/lib/desktop/bridge';
import { writeStoredRecord } from '@/lib/stored-record';
import { forgetSignedOutChoices, signedOutChoices } from '@/lib/signed-out-choices';
import { ownSettings } from './settings-layer';
import { readSettingsOwner, setShownSettingsOwner, settleSettingsLoad, shownSettingsOwner, writeSettingsOwner, type SettingsLoadOutcome } from './settings-owner';
import {
  CROSS_ACCOUNT_VIEW_KEYS,
  DEFAULT_SETTINGS,
  DEVICE_LOCAL_SETTING_KEYS,
  builtInDefault,
  type GetSettings,
  type SetSettings,
  type SettingsActionDeps,
  type SettingsState,
} from './settings-state';
import { isRecord } from '@/lib/is-record';
import { sameDismissedPairs, sanitizeDismissedPairs } from '@/lib/contacts/not-duplicates';

type SettingsStoreApi = Pick<StoreApi<SettingsState>, 'getState' | 'setState' | 'subscribe'> & {
  persist: { hasHydrated: () => boolean };
};
type SettingsSyncActions = Pick<
  SettingsState,
  'enableSync' | 'flushSync' | 'disableSync' | 'settleWithoutServerLoad' | 'loadFromServer' | 'forgetSyncedSettings' | 'applyMetadataSettings'
>;

// Settings kept on the server (/api/settings): which account they belong to,
// when each changed, the stores that ride along, and the push.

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
// Wired up in startSettingsSync; null during SSR.
let requestSync: (() => void) | null = null;
// Account whose settings could not be loaded while this browser still held
// another account's. enableSync leaves sync off for it, or the next change
// would push the other account's settings under its name (#1185).
let blockedSyncAccountId: string | null = null;
// The account the server had no settings of at the last load: what goes up is
// its first copy (asFirstCopy).
let firstCopyFor: string | null = null;
// The account the server answered for, with a copy or that it has none, and
// whose settings are on screen since. Null while they are nobody's, and while
// they only have an account's name because its copy could not be read.
let answeredFor: string | null = null;
// Sync went off for an account switch or a sign-out, and no load has ended since.
let leavingAccount = false;
// A loadFromServer call is currently waiting on the network.
let loadingFromServer = false;
// Wired up in startSettingsSync: called after each load, with whether the server answered.
let keepNotificationFilter: ((answered: boolean) => void) | null = null;
// Counts the loads from the server, and every time sync is switched off for
// an account switch or a sign-out. A load that is no longer the newest writes
// nothing: its account isn't the one on screen.
let loadTurn = 0;

/** For whoever waits for a load: another number afterwards means it was superseded. */
export function settingsLoadTurn(): number {
  return loadTurn;
}
// The settings store, once startSettingsSync has run; null during SSR.
let settingsStore: SettingsStoreApi | null = null;

// When each setting changed here, and which changes the server hasn't taken
// yet (lib/settings-sync-stamps). Kept next to settings-storage, so a change
// whose push a reload, a closed window or a lost connection cut off is kept
// on the next load instead of being overwritten by the older server copy.
// Read fresh each time: tabs of one browser share it, like settings-storage.
const SETTINGS_STAMPS_KEY = 'settings-sync-stamps';

// While another tab's account has the storage, this tab goes by the ones it
// read or wrote last.
let tabStamps: LocalSettingStamps | null = null;

export function getLocalStamps(): LocalSettingStamps {
  if (storageIsAnothers()) return structuredClone(tabStamps ?? emptyLocalStamps());
  try {
    if (typeof window === 'undefined') return emptyLocalStamps();
    tabStamps = parseLocalStamps(window.localStorage.getItem(SETTINGS_STAMPS_KEY));
    return structuredClone(tabStamps);
  } catch {
    return emptyLocalStamps();
  }
}

export function saveLocalStamps(local: LocalSettingStamps): void {
  tabStamps = structuredClone(local);
  if (storageIsAnothers()) return;
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(SETTINGS_STAMPS_KEY, JSON.stringify(local));
  } catch {
    /* storage unavailable */
  }
}

// Tabs of one browser share settings-storage, template-storage and the
// stamps, and each can have another account open. `settings-sync-owner` names
// the account all three belong to; a tab that writes them for its own account
// takes them over as a whole (claimStorage), so a later start never finds one
// account's settings next to another's templates.

/** Whether what the browser keeps now is another tab's account's, not the one synced or, while sync is off, shown here. */
export function storageIsAnothers(): boolean {
  const own = syncedAccountId() ?? shownSettingsOwner();
  const owner = own ? readSettingsOwner() : null;
  return owner !== null && owner !== own;
}

/** What the tab shows and what the browser keeps are this account's from now on. */
function ownBy(accountId: string | null): void {
  if (accountId !== answeredFor) answeredFor = null;
  setShownSettingsOwner(accountId);
  writeSettingsOwner(accountId);
}

let claiming = false;

/** This tab just wrote its settings over another account's: all of the storage becomes this one's. */
function claimStorage(): void {
  if (claiming || !storageIsAnothers()) return;
  claiming = true;
  try {
    const stamps = tabStamps;
    ownBy(syncedAccountId() ?? null);
    saveLocalStamps(stamps ?? emptyLocalStamps());
    // Both stores write what they hold on any change.
    settingsStore?.setState({});
    templateSyncBridge?.persist?.();
  } finally {
    claiming = false;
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
  writeStoredRecord(SETTINGS_SEEN_KEY, seen);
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

/** Runs `write` as a write the user didn't make: it gets no change stamp. */
export function withUnstampedWrites<T>(write: () => T): T {
  unstampedWrites++;
  try {
    return write();
  } finally {
    unstampedWrites--;
  }
}

const accountIdOf = (username: string, serverUrl: string) => accountIdFor(useAccountStore.getState().accounts, username, serverUrl);

// A remembered login waiting for sign-in has no session. A login that is
// merely offline still owns its views.
function signedInFolderOwners() {
  return new Set(useAccountStore.getState().accounts.filter(a => !a.awaitingSignIn).map(a => a.id));
}

function forgetSignedOutViews(set: SetSettings, get: GetSettings, owners: ReadonlySet<string>) {
  const folders = get().customUnifiedFolders;
  const dismissed = get().dismissedContactDuplicates;
  const foldersStale = !Object.keys(folders).every(id => owners.has(id));
  const dismissedStale = !Object.keys(dismissed).every(id => owners.has(id));
  if (!foldersStale && !dismissedStale) return;
  // Removing the local copy must not replace the last pending push with
  // an empty list just before sign-out flushes it.
  const wasLoading = isLoadingFromServer;
  isLoadingFromServer = true;
  try {
    const patch: Partial<SettingsState> = {};
    if (foldersStale) patch.customUnifiedFolders = Object.fromEntries(Object.entries(folders).filter(([id]) => owners.has(id)));
    if (dismissedStale) patch.dismissedContactDuplicates = Object.fromEntries(Object.entries(dismissed).filter(([id]) => owners.has(id)));
    set(patch);
  } finally {
    isLoadingFromServer = wasLoading;
  }
}

/** The account the settings are pushed to, while sync is on. */
export function syncedAccountId(): string | undefined {
  return syncUsername && syncServerUrl ? accountIdOf(syncUsername, syncServerUrl) : undefined;
}

/**
 * The active account, while the settings on screen are not another one's.
 * All of them are its own once the server answered for it. When its copy
 * can't be read, some may be defaults that stand in for it: its own are then
 * what was changed or chosen here, and what its policy locks.
 *
 * Null while an account switch runs (the client goes first, and the account's
 * policy with it), while a load writes, and once the account has left: another
 * one, or none, is the active one before its last changes are sent.
 */
function ownSettingsOnScreen(): OwnSettings | null {
  const { activeAccountId: login } = useAccountStore.getState();
  if (!login || isLoadingFromServer || !getActiveClient()) return null;
  const shown = shownSettingsOwner();
  const currentShown = shown === undefined ? readSettingsOwner() : shown;
  if ((currentShown ?? login) !== login) return null;
  if (leavingAccount) {
    // While a switch's load is in flight, do not record anything for the
    // incoming login. Once sync was simply turned off with no load in flight
    // and no other login's settings are on screen, an explicit local change
    // still counts.
    if (loadingFromServer) return null;
    const { stamps } = getLocalStamps();
    return { login, isOwn: (key) => (stamps[key] ?? 0) > NEVER_CHANGED };
  }
  if (answeredFor === login) return { login, isOwn: () => true };
  const { stamps } = getLocalStamps();
  const chosen = settingsStore?.getState().explicitSettings ?? [];
  return {
    login,
    isOwn: (key) => (stamps[key] ?? 0) > NEVER_CHANGED || chosen.includes(key) || usePolicyStore.getState().isSettingLocked(key),
  };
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
  if (settingsStore?.getState().settingsSyncDisabled) return null;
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

/** The picked theme in a settings blob; null when the blob doesn't carry one. */
export function readThemePick(settings: unknown): { activeThemeId: string | null; themeChoiceMade: boolean } | null {
  if (!isRecord(settings) || typeof settings.themeChoiceMade !== 'boolean') return null;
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
      await settingsStore?.getState().flushSync();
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
// Templates ride along in the synced settings blob (#825). This module does
// not import template-store: template-store registers itself here during its
// own module init, and this module reaches it only through the bridge.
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
  /** Writes the list this tab holds to storage again. */
  persist?: () => void;
}

let templateSyncBridge: TemplateSyncBridge | null = null;
// Wired up in startSettingsSync; null during SSR.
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
  const tombstones = isRecord(deletedTemplateIds) ? Object.keys(deletedTemplateIds).sort() : [];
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

/** The stores that ride along in the blob, as far as they have registered. */
export function syncBridges() {
  return { templateSyncBridge, calendarSubscriptionSyncBridge, calendarViewSyncBridge };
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
  // An account switched to meanwhile keeps syncing: the answer is not about it.
  const stopSync = () => {
    if (syncUsername === job.username && syncServerUrl === job.serverUrl) syncEnabled = false;
  };
  if (res.status === 404) {
    syncWarn('Settings sync endpoint returned 404, disabling sync');
    stopSync();
  } else if (res.status === 403) {
    syncWarn('Settings sync rejected (identity mismatch), disabling sync');
    stopSync();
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
    if (firstCopyFor === accountIdOf(job.username, job.serverUrl)) firstCopyFor = null;
    syncLog('Settings synced to server successfully');
    void settingsHooks.onSettingsSync.emit({ direction: 'pushed' });
  }
}

export function createSettingsSyncActions(set: SetSettings, get: GetSettings, deps: SettingsActionDeps): SettingsSyncActions {
  const { applyAdminPolicyPatch, applyVisualSettings } = deps;

  /**
   * Back to defaults for everything an account's server copy holds:
   * settings (device-only ones kept) and templates. Never pushed, since
   * sync may still point at the account the state came from.
   */
  const resetSyncedState = (opts?: {
    keepCrossAccountViews?: boolean;
    keepSavedSearches?: boolean;
    keepFolderOwners?: ReadonlySet<string>;
    keepAccountId?: string;
  }) => {
    const defaults: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    for (const key of DEVICE_LOCAL_SETTING_KEYS) delete defaults[key];
    // What this person changed under a theme isn't the next one's.
    defaults.themeOverrides = {};
    if (opts?.keepCrossAccountViews) for (const key of CROSS_ACCOUNT_VIEW_KEYS) delete defaults[key];
    // A login syncs only its own custom views. Keep the other logins' entries
    // through the reset so the incoming copy can merge with them.
    const owners = opts?.keepFolderOwners;
    if (owners) {
      defaults.customUnifiedFolders = Object.fromEntries(
        Object.entries(get().customUnifiedFolders).filter(([id]) => owners.has(id)),
      );
    }
    // Keep dismissed marks only for logins in this browser's account list
    // (including the one signing in); drop any previous user who left without signing out.
    const dismissedOwners = signedInFolderOwners();
    if (opts?.keepAccountId) dismissedOwners.add(opts.keepAccountId);
    defaults.dismissedContactDuplicates = Object.fromEntries(
      Object.entries(get().dismissedContactDuplicates).filter(([id]) => dismissedOwners.has(id)),
    );
    if (opts?.keepSavedSearches) delete defaults.savedSearches;
    // What the visitor set on the sign-in page stays, and counts as a
    // change made here, newer than the server copy (lib/signed-out-choices.ts).
    const keptChoices = signedOutChoices();
    for (const key of keptChoices) delete defaults[key];
    // Settings left as they are keep their "chosen by the user" mark.
    defaults.explicitSettings = get().explicitSettings.filter((key) => !Object.hasOwn(defaults, key));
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

  // Put this login's remembered Inbox-only and mute choices back on screen when
  // its server copy could not be read, so the screen and the active filter are
  // always one and the same (a muted account still offers "Unmute").
  const restoreKnownNotificationFilter = (accountId: string) => {
    const { filters } = useNotificationFilterStore.getState();
    const entry = Object.hasOwn(filters, accountId)
      ? null
      : useAccountStore.getState().accounts.find((a) => accountIdOf(a.username, a.serverUrl) === accountId);
    const known = Object.hasOwn(filters, accountId)
      ? filters[accountId]
      : entry && Object.hasOwn(filters, entry.id)
        ? filters[entry.id]
        : undefined;
    if (!known) return;
    const policy = usePolicyStore.getState();
    const { stamps } = getLocalStamps();
    const patch: Partial<SettingsState> = {};
    if (
      (stamps.pushNotifyInboxOnly ?? 0) <= NEVER_CHANGED
      && !policy.isSettingLocked('pushNotifyInboxOnly')
      && get().pushNotifyInboxOnly !== known.inboxOnly
    ) {
      patch.pushNotifyInboxOnly = known.inboxOnly;
    }
    if (
      (stamps.notificationMutes ?? 0) <= NEVER_CHANGED
      && !policy.isSettingLocked('notificationMutes')
      && JSON.stringify(get().notificationMutes) !== JSON.stringify(known.mutes)
    ) {
      patch.notificationMutes = known.mutes;
    }
    if (Object.keys(patch).length === 0) return;
    const wasLoading = isLoadingFromServer;
    isLoadingFromServer = true;
    unstampedWrites++;
    try {
      set(patch);
    } finally {
      unstampedWrites--;
      isLoadingFromServer = wasLoading;
    }
  };

  const clearForeignSettingsFor = (accountId: string) => {
    const isAnothers = (owner: string | null | undefined) => owner !== null && owner !== undefined && owner !== accountId;
    const heldByOther = isAnothers(readSettingsOwner()) || isAnothers(shownSettingsOwner());
    if (heldByOther) {
      const owners = signedInFolderOwners();
      const folderOwners = owners.has(accountId) ? owners : undefined;
      resetSyncedState({ keepSavedSearches: true, keepFolderOwners: folderOwners, keepAccountId: accountId });
      ownBy(null);
      blockedSyncAccountId = accountId;
    }
    restoreKnownNotificationFilter(accountId);
    forgetSignedOutChoices();
  };

  return {
    // Settings sync methods
    enableSync: (username: string, serverUrl: string) => {
      const accountId = accountIdOf(username, serverUrl);
      if (blockedSyncAccountId === accountId) {
        syncWarn('Settings sync stays off for', username, '- its settings could not be loaded');
        return;
      }
      ownBy(accountId);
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
      loadTurn++;
      leavingAccount = true;
      loadingFromServer = false;
      syncEnabled = false;
      syncUsername = null;
      syncServerUrl = null;
      takePendingSync();
      syncLog('Settings sync disabled');
      metadataSyncHooks?.onTargetChange();
    },

    settleWithoutServerLoad: (accountId: string, outcome: 'none' | 'failed') => {
      if (outcome === 'failed') clearForeignSettingsFor(accountId);
      leavingAccount = false;
      loadingFromServer = false;
      keepNotificationFilter?.(false);
      settleSettingsLoad(accountId, outcome);
    },

    loadFromServer: async (username: string, serverUrl: string) => {
      const accountId = accountIdOf(username, serverUrl);
      const turn = ++loadTurn;
      // Sign-out removes the login before it finishes flushing pending
      // changes. A reply in that gap must not put its views back.
      const signedInAtStart = signedInFolderOwners().has(accountId);
      const superseded = () => turn !== loadTurn || (signedInAtStart && !signedInFolderOwners().has(accountId));
      // Whose settings are here is asked when the answer is applied: another
      // load or another tab may have written them since the request.
      // The storage can be this account's by now while the tab still shows
      // the one before: then what is shown isn't this account's either.
      const isAnothers = (owner: string | null | undefined) => owner !== null && owner !== undefined && owner !== accountId;
      const heldByOther = () => isAnothers(readSettingsOwner()) || isAnothers(shownSettingsOwner());
      // A successful load replaces this login's views. On a fetch error
      // keep its local copy too. Never carry over a removed login.
      const folderOwners = (loaded: boolean) => {
        const owners = signedInFolderOwners();
        if (!owners.has(accountId)) return undefined;
        if (loaded) owners.delete(accountId);
        return owners;
      };
      // The owner is named first: other tabs go by it when they hear of the writes.
      const takeOver = (keepCrossAccountViews: boolean) => {
        const foreign = heldByOther();
        ownBy(accountId);
        // A new account starts from defaults, not from whatever the
        // previous account left in this browser (#1185). Importing merges
        // templates and leaves keys the blob lacks as they are, so that
        // state would carry over and be pushed to this one's server copy.
        if (foreign) resetSyncedState({ keepCrossAccountViews, keepSavedSearches: true, keepFolderOwners: folderOwners(true), keepAccountId: accountId });
      };
      // The local settings belong to another account and this one's could
      // not be read: show defaults and keep sync off, rather than showing
      // the other account's settings or pushing them under this name.
      const failWithoutForeignState = () => {
        clearForeignSettingsFor(accountId);
        return false;
      };
      blockedSyncAccountId = null;
      let outcome: SettingsLoadOutcome = 'failed';
      let keepsNone = false;
      loadingFromServer = true;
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
          // The app's own word that it keeps no settings for this login, not a proxy's page.
          keepsNone = res.status === 404 && typeof body.error === 'string';
          return superseded() ? false : failWithoutForeignState();
        }
        const { settings } = await res.json();
        // At a switch the policy may still be the previous login's: its
        // defaults and locks would go over this login's settings, and stay
        // where this login chose the same setting itself.
        await policySubjectSettled();
        // With several logins on this device, the views spanning them stay
        // as the device has them (see CROSS_ACCOUNT_VIEW_KEYS).
        const keepCrossAccountViews = useAccountStore.getState().accounts.length > 1;
        if (superseded()) {
          syncLog('The settings of', username, 'came too late and are not used');
          return false;
        }
        if (!settings) {
          syncLog('No server settings found yet');
          outcome = 'none';
          // This browser holds the account's own copy, and the server has it no
          // longer, or under a name it doesn't go by any more: it goes up again.
          // A browser that was only signed in to holds defaults: they stay here.
          const mirrored = readSettingsOwner() === accountId && !heldByOther()
            && holdsOwnSettings(getLocalStamps(), get().explicitSettings);
          takeOver(keepCrossAccountViews);
          firstCopyFor = accountId;
          forgetSignedOutChoices();
          const dismissedAhead = Object.keys(get().dismissedContactDuplicates[accountId] ?? {}).length > 0;
          pushAfterLoad = mirrored || localTemplatesAhead(null, accountId) || hasUnsyncedChanges() || themePickAhead(null) || dismissedAhead;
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
          const localPairs = get().dismissedContactDuplicates[accountId] ?? {};
          const serverRaw = isRecord(settings.dismissedContactDuplicates)
            ? settings.dismissedContactDuplicates[accountId]
            : undefined;
          const dismissedAhead = Object.keys(localPairs).length > 0
            && !sameDismissedPairs(localPairs, sanitizeDismissedPairs(serverRaw));
          pushAfterLoad = localTemplatesAhead(settings, accountId) || hasUnsyncedChanges() || themePickAhead(settings) || dismissedAhead;
          syncLog('Settings loaded from server successfully');
          outcome = 'copy';
          void settingsHooks.onSettingsSync.emit({ direction: 'pulled' });
          // The per-account preferred sender identity (#507, #2691) is
          // re-applied from the account's private metadata and this browser's
          // copy by resumeSettingsSync() in auth-store, invoked on every
          // login / switch / restore path, so no extra hook is needed here.
          return true;
        }
        return false;
      } catch (error) {
        syncError('Failed to load settings from server:', error);
        if (superseded()) return false;
        isLoadingFromServer = false;
        return failWithoutForeignState();
      } finally {
        if (!superseded()) {
          loadingFromServer = false;
          const answered = keepsNone || outcome !== 'failed';
          if (answered) answeredFor = accountId;
          leavingAccount = false;
          keepNotificationFilter?.(answered);
          settleSettingsLoad(accountId, outcome);
        }
      }
    },

    forgetSyncedSettings: () => {
      // Never synced: the local settings are this device's own and exist
      // nowhere else. Synced but opted out: they were never uploaded either.
      if (readSettingsOwner() === null || get().settingsSyncDisabled) {
        forgetSignedOutViews(set, get, signedInFolderOwners());
        return;
      }
      resetSyncedState();
      forgetSignedOutViews(set, get, signedInFolderOwners());
      ownBy(null);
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
}

/**
 * Starts stamping changes and pushing them to the server. Runs once, in the
 * browser, after the settings store exists.
 */
export function startSettingsSync(store: SettingsStoreApi): void {
  settingsStore = store;
  setShownSettingsOwner(readSettingsOwner());
  // Removing a background login need not load settings again. The current
  // settings owner may also be unknown after an unsuccessful switch.
  useAccountStore.subscribe?.((state, before) => {
    if (state.accounts === before.accounts) return;
    const owners = signedInFolderOwners();
    const signedInBefore = new Set(before.accounts.filter(a => !a.awaitingSignIn).map(a => a.id));
    const isOneGone = [...signedInBefore].some(id => !owners.has(id));
    // Somebody signs in: what an earlier user left in this browser, without signing out, goes too.
    const isOneNew = [...owners].some(id => !signedInBefore.has(id));
    if (isOneGone || isOneNew) forgetSignedOutViews(store.setState, store.getState, owners);
  });

  // Each change the user makes gets a change time, before the push below
  // reads them. Server loads, policy defaults and the store's own hydration
  // aren't changes made here.
  const STAMPED_KEYS = Object.keys(DEFAULT_SETTINGS).filter(
    (key) => key !== 'explicitSettings' && !DEVICE_LOCAL_SETTING_KEYS.has(key),
  ) as (keyof SettingsState)[];
  const STAMPED_KEY_SET = new Set<string>(STAMPED_KEYS);
  const stampsPaused =() => isLoadingFromServer || unstampedWrites > 0;
  store.subscribe((shown, before) => {
    if (stampsPaused() || !store.persist.hasHydrated()) return;
    // What a theme lays over the settings is no change of them.
    const state = ownSettings(shown);
    const prev = ownSettings(before);
    // A setting the admin pins keeps the pinned value: a reset or an import
    // changing it for a moment is not the user's change.
    const locked = (key: string) => usePolicyStore.getState().isSettingLocked(key);
    const syncId = syncedAccountId();
    const changed: string[] = STAMPED_KEYS.filter((key) => {
      if (state[key] === prev[key] || locked(key as string)) return false;
      if (key === 'dismissedContactDuplicates' && syncId) {
        return !sameDismissedPairs(state.dismissedContactDuplicates[syncId], prev.dismissedContactDuplicates[syncId]);
      }
      return true;
    });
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
    if (!syncEnabled || !syncUsername || !syncServerUrl || isLoadingFromServer || claiming) return;
    claimStorage();
    const settings = JSON.parse(store.getState().exportSettings({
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

  // A login's notifications go by its own settings while another one's are
  // on screen, so what they need of them is kept from the first load on.
  keepNotificationFilter = startKeepingNotificationFilters(store, ownSettingsOnScreen);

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
    if (store.getState().settingsSyncDisabled || !hasUnsyncedChanges()) return;
    triggerSync();
    void store.getState().flushSync();
  });

  // Auto-sync settings to server on any state change
  let prevSyncDisabled = store.getState().settingsSyncDisabled;
  store.subscribe((state, prev) => {
    const currentSyncDisabled = state.settingsSyncDisabled;
    const syncToggleChanged = currentSyncDisabled !== prevSyncDisabled;
    prevSyncDisabled = currentSyncDisabled;
    if (syncToggleChanged) metadataSyncHooks?.onTargetChange();
    // Skip sync if disabled, unless the toggle itself just changed
    if (currentSyncDisabled && !syncToggleChanged) return;
    // Another login's dismissed marks belong to that login, not the synced target.
    const syncId = syncedAccountId();
    if (syncId && state.dismissedContactDuplicates !== prev.dismissedContactDuplicates) {
      const onlyOtherLoginDismissed = Object.keys(DEFAULT_SETTINGS).every(
        (k) => k === 'dismissedContactDuplicates' || (state as unknown as Record<string, unknown>)[k] === (prev as unknown as Record<string, unknown>)[k],
      ) && sameDismissedPairs(state.dismissedContactDuplicates[syncId], prev.dismissedContactDuplicates[syncId]);
      if (onlyOtherLoginDismissed) return;
    }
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
    if (store.getState().settingsSyncDisabled) return;
    triggerSync();
  };

  // And when the user picks another calendar view (#1953). Only a pick goes
  // up: a view a server load or an account switch puts back is no change.
  onCalendarViewChange = () => {
    if (stampsPaused()) return;
    markLocalChange(['calendarView']);
    if (store.getState().settingsSyncDisabled) return;
    triggerSync();
  };

  // And when iCal subscriptions change (they ride along in the synced blob).
  onCalendarSubscriptionStoreChange = () => {
    if (store.getState().settingsSyncDisabled) return;
    triggerSync();
  };

  // And when a plugin's on/off, settings or synced storage change (#1327).
  setPluginSyncAccount(() => {
    const target = settingsSyncTarget();
    return target ? accountIdOf(target.username, target.serverUrl) : null;
  });
  onPluginSyncChange(() => {
    if (store.getState().settingsSyncDisabled) return;
    triggerSync();
  });

  // Ensure template-store and calendar-store are loaded (and bridges registered) even before
  // any UI component imports them, so the first sync push already carries them.
  import('./template-store').catch(() => {});
  import('./calendar-store').catch(() => {});
}
