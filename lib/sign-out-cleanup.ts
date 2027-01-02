import { forgetAppLockAtSignOut } from '@/lib/app-lock/sign-out';
import { appServiceWorker } from '@/lib/app-update';
import { fileStorage } from '@/lib/plugin-storage';
import { clearHandoffs } from '@/lib/launch-handoff';
import { clearAllCheckpoints } from '@/lib/mail-import/checkpoints';
import { clearDesktopSurfaces, getDesktopBridge } from '@/lib/desktop/bridge';
import { sweepPrivateExports } from '@/lib/mail-export/sinks';
import { shownNotifications } from '@/lib/notifications/shown';
import { clearRescuedDrafts } from '@/lib/popout/rescued-drafts';
import { purgeStoreFiles } from '@/lib/store/client/purge';
import { deleteDatabase } from '@/lib/idb';
import { removeKeys } from '@/lib/browser-storage';
import { LOCAL_TRACES, removeSessionTraces } from '@/lib/mail-traces';
import { forgetMailViewShape } from '@/lib/boot-skeleton/hints';
import { SLOT_SIGN_INS_KEY } from '@/lib/auth/slot-sign-ins';
import { forgetOwnTags, readOwnTags } from '@/lib/own-tags-storage';

/**
 * What a full sign-out removes from this browser beyond the stores that
 * clearAllStores() empties: once nobody is signed in, nothing the accounts
 * produced may be left for the next person at this computer. A device wipe
 * takes the same, and only what's listed in its own file on top
 * (lib/offline/device-wipe.ts).
 *
 * Kept on purpose: device preferences (`settings-storage`, `theme-storage`,
 * `locale-storage`, the Files view settings) and `template-storage`. With
 * settings sync off they exist only here, so deleting them would destroy
 * the user's own work rather than a cache. With sync on, the settings store
 * resets settings, templates and the picked theme itself
 * (forgetSyncedSettings). Also `webmail_usernames`, the login form's
 * suggestions, and the accounts this browser's tags stay for
 * (stores/own-tags-sync.ts).
 */
const SIGNED_OUT_STORAGE_KEYS = [
  // Which account signed in to each cookie slot (lib/auth/slot-sign-ins.ts): their ids are addresses.
  SLOT_SIGN_INS_KEY,
  // What the app lock takes as well.
  ...LOCAL_TRACES,
  'identity-storage',
  'contact-storage',
  'calendar-storage',
  // A sign-out that keeps the local data writes it again after this cleanup (stores/calendar-store.ts).
  'calendar-kept-view',
  'calendar-notification-storage',
  'calendar-alert-claims',
  // Open tabs name messages, folders and searches.
  'pro-tabs',
  'search-history-storage',
  'files-favorites',
  'files-recent-files',
  'files-favorites-by-login',
  'files-recent-files-by-login',
  'files-migrated-by-login',
  // Files on this computer's Recent activity (lib/files-sync/activity-store.ts): file names.
  'bulwark-files-activity',
  // Where messages were before they went to Trash (lib/trash-origin.ts): ids.
  'bulwark.trashOrigin.v1',
  'bulwark.trashOrigin.v2',
  // The folders opened last (lib/folder-modes.ts): ids.
  'bulwark.foldersRecent.v1',
  // Each login's Inbox only and muted folders (stores/notification-filter-store.ts): by address.
  'login-notification-filters',
  // Names of the people the user gave access to (Settings > Sharing).
  'bulwark-delegate-names',
  // The bell's list (stores/notification-center-store.ts): file names, what plugins wrote.
  // The store's memory goes in the same step (onFullSignOut there).
  'notification-center',
  // Plugin sign-ins still waiting for their provider (lib/plugin-oauth.ts), and a
  // provider's answer no tab took yet.
  'plugin-oauth-states',
  'plugin-oauth-callback',
  // The global search's last scope and when sender icons were last refreshed.
  'global-search',
  'favicon-refresh',
  // Messages whose unsubscribe banner was dismissed (Message-IDs).
  'dismissed-unsub-banners',
  // The last organisation policy (stores/policy-store.ts POLICY_CACHE_KEY):
  // its scopes, labels and notices are the signed-in user's.
  'bulwark-policy-last',
  // Offline mode's "Keep mail on this device" (lib/offline/state.ts): the
  // next person signing in here starts with it off.
  'bulwark-offline-accounts',
  // Which accounts' data waits for a new sign-in, and until when.
  'bulwark-offline-evicted',
  'bulwark-offline-evicted-owners',
  // Stores set aside for the unsent mail in them, gone with the files.
  'bulwark-offline-set-aside', 'bulwark-offline-set-aside-beside',
  'bulwark-offline-changed-owners',
  // Whose each store is: as long as one waits, the next sign-in under its address is compared with it.
  'bulwark-offline-owners',
  // Which of those records are from before mount paths were noted: accounts as well.
  'bulwark-offline-owners-origin-only',
  'bulwark-store-opened',
  // What each account chose to keep, and what's known about its store.
  'bulwark-offline-scope',
  'bulwark-offline-health',
];

const LOCAL_STORE_KEYS = new Set(['bulwark-offline-accounts', 'bulwark-offline-set-aside', 'bulwark-offline-set-aside-beside', 'bulwark-offline-changed-owners', 'bulwark-offline-evicted', 'bulwark-offline-evicted-owners', 'bulwark-offline-owners', 'bulwark-offline-owners-origin-only', 'bulwark-store-opened', 'bulwark-offline-scope', 'bulwark-offline-health']);

/**
 * What's the accounts' but isn't the local store's: a wipe of one account that leaves others
 * signed in takes these too, but for the ones kept by login (lib/login-leftovers.ts).
 */
export const ACCOUNT_STORAGE_KEYS = SIGNED_OUT_STORAGE_KEYS.filter((key) => !LOCAL_STORE_KEYS.has(key));

/**
 * The WebDAV area's favourites, recent files and last folder: file names and
 * paths an older version kept. Which team notes a login has seen, where the
 * server can't keep that (stores/team-mailbox-store.ts).
 */
export const SIGNED_OUT_STORAGE_PREFIXES = ['webdav-', 'bulwark-team-seen:', 'bulwark.announcement.dismissed.'];

/**
 * This tab's sessionStorage, which outlives the navigation to the login page: a
 * mailto or webcal link waiting to be applied after the next sign-in and a plugin
 * provider's answer. The rest is in lib/mail-traces.ts. `redirect_after_login` stays: the app's own sign-out at an
 * expired session writes it right before, so that signing in again comes back to
 * the same page. So does `bulwark-offline-lost`: the sign-in page says once which unsent
 * messages the sign-out deleted (lib/offline/lost.ts). Rescued drafts go through their own module (clearRescuedDrafts).
 */
const SIGNED_OUT_SESSION_KEYS = [
  'bulwark:pending-mailto', 'bulwark:pending-webcal', 'plugin-oauth-callback',
  // Which reply answered which message (lib/outgoing/held-answers.ts).
  'bulwark.heldAnswers',
];

const SIGNED_OUT_SIGNAL = 'bulwark:signed-out';
export { SIGNED_OUT_SIGNAL as SIGNED_OUT_KEY };

// Stores the auth store can't import (they import it) clear themselves here.
const signedOutCleanups = new Set<(options: SignOutCleanupOptions) => void>();

export interface SignOutCleanupOptions {
  /**
   * Keep the local store and its keys. For a sign-out the app decided on
   * because it couldn't confirm the login (an outage, an unknown refusal), or
   * when an account that was dropped that way still has data here.
   */
  keepLocalStore?: boolean;
  /** A forgotten PIN goes through this with the lock still up: it lifts the lock itself, last. */
  keepAppLock?: boolean;
  /** A device wipe clears browser-wide push keys in its own end-of-wipe step. */
  keepPushKeys?: boolean;
  /**
   * The user signed out (a click), past the sign-out gates. Not set: the app did (a session or
   * idle limit, a refused login). The Files drive keeps its folder then (lib/files-sync/lifecycle.ts).
   */
  userInitiated?: boolean;
}

/** Run `cleanup` when everyone signs out in this tab. */
export function onFullSignOut(cleanup: (options: SignOutCleanupOptions) => void): void {
  signedOutCleanups.add(cleanup);
}

// Work that has to reach the server before an account signs out (changes
// still queued for it). The auth store waits for it within its sign-out
// budget, next to the plugins' onBeforeLogout.
const beforeSignOutTasks = new Set<(accountId: string, options: SignOutCleanupOptions) => Promise<void>>();

/** Run `task` before an account signs out; `accountId` is 'all' when every account does. */
export function onBeforeSignOut(task: (accountId: string, options: SignOutCleanupOptions) => Promise<void>): () => void {
  beforeSignOutTasks.add(task);
  return () => beforeSignOutTasks.delete(task);
}

// Questions a sign-out the user asked for has to pass first, such as "2
// messages haven't been sent" (offline mode). An automatic sign-out (the
// session limits) doesn't ask.
const signOutGates = new Set<(accountId: string) => Promise<boolean>>();

/** Ask before a sign-out the user started; false from `gate` keeps everyone signed in. */
export function addSignOutGate(gate: (accountId: string) => Promise<boolean>): () => void {
  signOutGates.add(gate);
  return () => signOutGates.delete(gate);
}

export async function passSignOutGates(accountId: string): Promise<boolean> {
  for (const gate of [...signOutGates]) {
    try {
      if (!(await gate(accountId))) return false;
    } catch {
      // A broken question doesn't keep anyone signed in.
    }
  }
  return true;
}

export async function runBeforeSignOut(accountId: string, options: SignOutCleanupOptions = {}): Promise<void> {
  await Promise.all([...beforeSignOutTasks].map((task) => task(accountId, options).catch(() => {})));
}

/** What this tab holds for the next page or sign-in, which can carry a message's text. */
export function clearSessionHandoffs(): void {
  removeSessionTraces();
  for (const key of SIGNED_OUT_SESSION_KEYS) {
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      /* storage unavailable */
    }
  }
}

/**
 * Everyone signed out in another window: that one's clean-up can't reach what this window
 * keeps for itself, and this window may have written its tab list again since.
 */
export function forgetOpenTabs(): void {
  clearSessionHandoffs();
  try {
    window.localStorage.removeItem('pro-tabs');
  } catch {
    /* storage unavailable */
  }
}

/** Remove the accounts' leftovers from browser storage. */
export function purgeSignedOutData(options: SignOutCleanupOptions = {}): void {
  if (typeof window === 'undefined') return;
  for (const key of SIGNED_OUT_STORAGE_KEYS) {
    if (options.keepLocalStore && LOCAL_STORE_KEYS.has(key)) continue;
    try {
      window.localStorage.removeItem(key);
    } catch {
      /* storage unavailable */
    }
  }
  removeKeys((key) => SIGNED_OUT_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix)));
  // The names of the accounts' tags; what a server hasn't got waits for its login.
  for (const login of Object.keys(readOwnTags())) forgetOwnTags(login, { keepUnsent: true });
  forgetMailViewShape();
  clearSessionHandoffs();
  // Text a closing pop-out couldn't save: the next sign-in in this tab would be offered it.
  clearRescuedDrafts({ keepSetAside: options.keepLocalStore });
  void closeShownNotifications().catch(() => {});
  // Attachment bytes a plugin staged for an upload that never started.
  void fileStorage.clearFiles().catch(() => {});
  // Company calendar events (lib/company-calendars.ts), also when the
  // calendar was never opened in this tab.
  void deleteDatabase('bulwark-company-calendars');
  // Where mail imports stopped: file names and folders of the accounts.
  void clearAllCheckpoints().catch(() => {});
  // Mail exports written to the browser's private files and not deleted yet.
  void sweepPrivateExports({ force: true }).catch(() => {});
  // Offline mode (#523): the local store with the mail and the outbox, the keys
  // it was encrypted with, and the app shell the service worker kept. Also the
  // database of older versions, in case it wasn't moved yet.
  if (!options.keepLocalStore) {
    if (!options.keepPushKeys) removeKeys((key) => key.startsWith('bulwark.push.'));
    void purgeStoreFiles().catch(() => {});
    void deleteDatabase('bulwark-offline');
    forgetOfflineShell();
  }
  // With no store left, the app lock has nothing to guard, and a next person shouldn't meet it.
  if (!options.keepLocalStore && !options.keepAppLock) void forgetAppLockAtSignOut();
  // Files and links on their way into a draft or an import.
  clearHandoffs();
  clearDesktopSurfaces();
  // Nothing new goes in the HTTP cache, but a profile from an older version has mail in it.
  // A browser gives a page no way to empty it.
  void getDesktopBridge()?.httpCache?.clear().catch(() => {});
  for (const cleanup of signedOutCleanups) {
    try {
      cleanup(options);
    } catch {
      /* one store failing must not keep the others' data */
    }
  }
}

/** Senders, subjects and event titles can sit on screen, and in the system's list, long after the sign-out. */
export async function closeShownNotifications(): Promise<void> {
  const registration = await appServiceWorker();
  if (!registration?.getNotifications) return;
  for (const notification of await shownNotifications(registration) ?? []) notification.close();
}

/** The service worker stops keeping the app shell and its copies go. */
function forgetOfflineShell(): void {
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: 'offline-shell', on: false });
  } catch {
    /* no service worker */
  }
  try {
    if (typeof caches === 'undefined') return;
    void caches.keys()
      // The shell, and the push notifications' state (which messages were
      // shown, the quiet hours), which belongs to the accounts too.
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('bulwark-shell-') || key === 'bulwark-push-state-v1').map((key) => caches.delete(key))))
      .then(() => caches.open('bulwark-sw-state-v1'))
      .then((cache) => cache.put('/__bulwark/offline-shell', new Response(JSON.stringify({ on: false }), { headers: { 'Content-Type': 'application/json' } })))
      .catch(() => {});
  } catch {
    /* no Cache API */
  }
}

/** Tell the other tabs of this browser that everyone signed out. */
export function broadcastSignOut(): void {
  if (typeof window === 'undefined') return;
  try {
    // Other tabs see the write as a `storage` event; the key need not stay.
    window.localStorage.setItem(SIGNED_OUT_SIGNAL, String(Date.now()));
    window.localStorage.removeItem(SIGNED_OUT_SIGNAL);
  } catch {
    /* storage unavailable */
  }
}

/** Run `onSignedOut` when another tab signs everyone out. */
export function onSignedOutElsewhere(onSignedOut: () => void): () => void {
  const listener = (event: StorageEvent) => {
    if (event.key === SIGNED_OUT_SIGNAL && event.newValue !== null) onSignedOut();
  };
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
}
