/**
 * Everything that takes an account's data off this device, and how a device
 * hears that it should:
 *
 * - the instance's registry (lib/devices): a wipe an admin asked for, heard at
 *   check-in. At a start the check-in runs before the local copy is shown.
 * - the user, from settings.
 * - the organisation, when it asks for deletion at once after a refused login or
 *   an idle or session limit (`organisation.devices.wipeOnForcedSignOut`).
 *
 * A refused login or an idle or session limit on its own deletes nothing. The
 * account signs out and its data hides until the next sign-in, or for 30 days
 * (EVICTED_KEEP_MS). What this file keeps for it is a number, for the sign-in page.
 * The usual cause is a password changed on another device, and deleting there
 * would lose unsent mail for very little protection against a thief. A deletion
 * the organisation asked for takes the account's own data and nothing shared.
 *
 * Only a clear word wipes. An outage, a 500, an unknown answer: nothing happens.
 *
 * The desktop app's `WipeOfflineData` policy isn't here: its main process clears
 * every partition itself (repos/desktop, src/main/features/local-wipe.ts), with no
 * page taking part, so nothing a page runs could say it was done without doing it.
 *
 * Why a device id doesn't survive a wipe: the row keeps the history at the
 * instance, and after a sign-in this is a device starting over, which the admin
 * can wipe again. Keeping the id here would leave something of the account on a
 * device that was told to remove it. What stays until the instance has heard is
 * the row's id and secret, in lib/devices/wipe-state.ts.
 *
 * Accounts without cookies: a session cookie goes with the browser and the
 * sealed one lasts 30 days, but a check-in only needs the secret, so a device
 * still hears its wipe. One that lost its key database has nothing left to wipe
 * and can't be told. Its row keeps saying the wipe is waiting.
 *
 * Wipes run one at a time across every window of this browser, under a Web Lock:
 * the last account's wipe deletes the key database with every row in it, so a
 * second wipe going on at that moment would put back a row just removed.
 */

import { clearAllCheckpoints } from '@/lib/mail-import/checkpoints';
import { sweepPrivateExports } from '@/lib/mail-export/sinks';
import { clearAllPluginStorage, clearPluginStorageForAccount } from '@/lib/plugin-sandbox/storage-scope';
import { fileStorage } from '@/lib/plugin-storage';
import { clearHandoffs } from '@/lib/launch-handoff';
import { apiFetch } from '@/lib/browser-navigation';
import { markSignedOut } from '@/lib/auto-sso-guards';
import { appServiceWorker } from '@/lib/app-update';
import { devicesForAccount, devicesForNoOne } from '@/lib/device-policy';
import { getDesktopBridge } from '@/lib/desktop/bridge';
import { IS_DESKTOP_BUILD } from '@/lib/desktop/flag';
import { shellControls } from '@/lib/app-lock/shell';
import { forgetAppLockAtSignOut } from '@/lib/app-lock/sign-out';
import { isAppLockedNow, readAppLockFile } from '@/lib/app-lock/state';
import { ownerOfRow } from '@/lib/app-lock/own-work';
import { clearSealed, dropSealed, VAULT_DB, XWING_DB } from '@/lib/app-lock/vault';
import { clearRescuedDrafts } from '@/lib/popout/rescued-drafts';
import { forgetHeldAnswersOf } from '@/lib/outgoing/held-answers';
import { isPopoutWindow } from '@/lib/popout/window-role';
import { PUSH_STATE_CACHE } from '@/lib/push-preferences';
import { loginFingerprint } from '@/lib/pwa-notify/login-fingerprint';
import { ACCOUNT_STORAGE_KEYS, clearSessionHandoffs, closeShownNotifications, onBeforeSignOut, SIGNED_OUT_STORAGE_PREFIXES } from '@/lib/sign-out-cleanup';
import {
  checkInWithInstance,
  registerWithInstance,
  reportWipeToInstance,
  type RegisteredRow,
} from '@/lib/devices/client';
import type { WipeReason } from '@/lib/devices/types';
import {
  addWipeNote,
  clearWipePending,
  dropRefusedLogin,
  dropWipeConfirmation,
  dropWipeTries,
  giveUpWipe,
  isPushEnding,
  markWipePending,
  MAX_WIPE_TRIES,
  queueWipeConfirmation,
  readBlockedDatabases,
  readPendingWipes,
  readRefusedLogins,
  readStuckRows,
  readWipeConfirmations,
  readWipeTries,
  setPushEnding,
  setRefusedCount,
  setRowStuck,
  WHOLE_DEVICE,
  writeBlockedDatabases,
  writeWipeTries,
  type WipeTries,
} from '@/lib/devices/wipe-state';
import {
  deleteDeviceRecord,
  getDeviceRecord,
  listDeviceRecords,
  putDeviceRecord,
  type DeviceRecord,
} from '@/lib/store/client/keys';
import { onAccountRemoved, useAccountStore, type AccountEntry } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { usePolicyStore } from '@/stores/policy-store';
import { onCredentialsRejected, type ForcedSignOutKind } from './credentials-rejected';
import { forgetEvictedSecrets } from './evicted-secrets';
import { deleteDatabase as deleteAnyway } from '@/lib/idb';
// Offline mode itself only when a wipe runs: the check that runs on every start
// (startDeviceWipe) doesn't need it, and it's a big module.
const offlineMode = () => import('./offline-mode');
import { clearEvicted, forgetStoreOwners, isEvicted, readEnabled, readEvicted, readEvictedOwners, serverKey, useOfflineStore } from './state';
import { runWipeCleaners, WipeIncompleteError } from './wipe-registry';
import { KEYS_BY_LOGIN, forgetLoginLeftovers } from '@/lib/login-leftovers';
import { forgetOwnTags } from '@/lib/own-tags-storage';
import { forgetLocalImportOf } from '@/lib/desktop/local-import';
import { removeKeys } from '@/lib/browser-storage';
import { forgetSlotSignIn, SLOT_SIGN_INS_KEY } from '@/lib/auth/slot-sign-ins';

/** How long a start holds the local copy back for the instance's answer. Offline, it doesn't wait at all. */
export const BOOT_CHECK_IN_BUDGET_MS = 1_000;
/** A check-in of each device row, at most this often. */
export const CHECK_IN_EVERY_MS = 60 * 60 * 1000;
/** How often a running page looks whether something is due. */
const TICK_MS = 60 * 1000;
/** How long a wipe waits to tell the instance before it goes on: it tries again at the next contact. */
const REPORT_BUDGET_MS = 3_000;
/** How long a wipe waits for the desktop app's main process: the keys come after this. */
const SHELL_FILES_BUDGET_MS = 10_000;
/** How long a wipe waits for main's own steps. Past that they count as not done. */
export const MAIN_WIPE_BUDGET_MS = 60_000;
/** How long a wipe waits for one database a running plugin frame holds open. */
const DATABASE_BUDGET_MS = 2_000;

const WIPE_CHANNEL = 'bulwark-device-wipe';
const WIPE_LOCK = 'bulwark-device-wipe';

/**
 * The webmail's own databases a wipe handles one by one. Any other on this origin is deleted whole
 * by deletePluginDatabases: those privileged plugins made.
 */
const APP_DATABASES = new Set([
  'bulwark-store',
  'bulwark-plugins',
  'bulwark-company-calendars',
  'bulwark-mail-import',
  'bulwark-offline',
  // The other accounts' way in: it goes when no account is left, see `forgetLockIfNobodyLeft`.
  VAULT_DB,
  // Its sealed rows: the ones known to be another account's stay (clearSealed).
  XWING_DB,
]);
/** Deleted by name too, for browsers without `indexedDB.databases()`. */
const KNOWN_PLUGIN_DATABASES = ['smime-plugin-store', 'bulwark-openpgp', 'smime-capability-probe', 'openpgp-capability-probe'];

/**
 * What a sign-out keeps on purpose and a wipe takes. Anything of a user's belongs on the
 * sign-out's list (lib/sign-out-cleanup.ts), and comes here from there. `template-storage`:
 * with settings sync off it's the user's own work and only here, which is why a sign-out
 * leaves it, but a template can hold anything, and a device told to remove everything keeps
 * no text. The question before a wipe from settings names it. `webmail_usernames`: the
 * login form's suggestions.
 */
const KEPT_BY_SIGN_OUT = ['webmail_usernames', 'template-storage'];

/**
 * What every account shared and can't be told apart by account. Not where each signed in last: the
 * sign-out at a wipe's end goes by that, and takes the account's own entry.
 */
export const SHARED_LOCAL_KEYS = [...ACCOUNT_STORAGE_KEYS.filter((key) => !KEYS_BY_LOGIN.includes(key) && key !== SLOT_SIGN_INS_KEY), ...KEPT_BY_SIGN_OUT];
export const SHARED_LOCAL_PREFIXES = SIGNED_OUT_STORAGE_PREFIXES;

const running = new Map<string, Promise<void>>();

let lockQueue: Promise<unknown> = Promise.resolve();

/** One wipe at a time. Without Web Locks: at least in this window. */
function underWipeLock(work: () => Promise<void>): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.locks) return navigator.locks.request(WIPE_LOCK, work);
  const turn = lockQueue.then(work, work);
  lockQueue = turn.catch(() => {});
  return turn;
}

// ---- Removing it ----

function deleteDatabase(name: string): Promise<boolean> {
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    const timer = setTimeout(() => resolve(false), DATABASE_BUDGET_MS);
    const finish = (done: boolean) => {
      clearTimeout(timer);
      resolve(done);
    };
    try {
      request = indexedDB.deleteDatabase(name);
    } catch {
      finish(true);
      return;
    }
    request.onsuccess = () => finish(true);
    request.onerror = () => finish(false);
  });
}

/**
 * Every database not in APP_DATABASES: plugin-owned ones. S/MIME and OpenPGP keys aren't kept per account, so a
 * wipe of one account takes everyone's: keeping them would leave a wiped user's
 * private key behind. They're encrypted and come back from the user's own backup.
 * One a running frame holds open stays on the list, and the wipe isn't reported
 * as done until it's gone.
 */
async function deletePluginDatabases(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const names = new Set([...KNOWN_PLUGIN_DATABASES, ...Object.keys(readBlockedDatabases())]);
  try {
    for (const { name } of await indexedDB.databases()) {
      if (name && !APP_DATABASES.has(name)) names.add(name);
    }
  } catch {
    // No list in this browser: the names above.
  }
  await deleteByName([...names]);
}

/** What stays held is the new list of blocked ones. */
async function deleteByName(names: string[]): Promise<void> {
  const tries = readBlockedDatabases();
  const blocked: Record<string, number> = {};
  await Promise.all(names.map(async (name) => {
    if (!(await deleteDatabase(name))) blocked[name] = (tries[name] ?? 0) + 1;
  }));
  writeBlockedDatabases(blocked);
}

/**
 * What the desktop app keeps outside this page's storage: attachment copies, files
 * on the clipboard, toasts, tray and jump list. Each is feature detected, since an
 * older shell has none of them and a browser no bridge.
 */
async function clearShellFiles(): Promise<void> {
  const bridge = getDesktopBridge();
  bridge?.os?.clearSurfaces?.();
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all([bridge?.clipboard?.clearFiles?.(), bridge?.httpCache?.clear?.()]),
    new Promise((resolve) => { timer = setTimeout(resolve, SHELL_FILES_BUDGET_MS); }),
  ]).finally(() => clearTimeout(timer));
}

/** A running frame is gone at the next load. Before any plugin starts again. Only these: the others may be new. */
async function retryBlockedDatabases(): Promise<void> {
  const names = Object.keys(readBlockedDatabases());
  if (names.length > 0) await deleteByName(names);
}

/** The accounts' connected plugin accounts, which only sit on this device in the desktop app's own server. */
async function forgetPluginAccounts(account: string | null): Promise<void> {
  if (!IS_DESKTOP_BUILD) return;
  const accounts = useAccountStore.getState().accounts;
  const slots = (account === null ? accounts : accounts.filter((entry) => entry.id === account)).map((entry) => entry.cookieSlot ?? 0);
  await Promise.all(slots.map((slot) => apiFetch('/api/plugin-secrets?all=true', {
    method: 'DELETE',
    headers: { 'X-JMAP-Cookie-Slot': String(slot) },
    signal: AbortSignal.timeout(REPORT_BUDGET_MS),
  }).catch(() => {})));
  // An account dropped earlier has no cookie left to ask with.
  await forgetEvictedSecrets(account);
}

async function forgetPluginSettings(): Promise<void> {
  const { usePluginStore } = await import('@/stores/plugin-store');
  usePluginStore.setState((state) => ({ plugins: state.plugins.map((plugin) => ({ ...plugin, settings: {} })) }));
}

/**
 * With nobody staying: every plugin stopped, its code, its place in the
 * installed list and every key of the plugin system gone. A sign-out keeps
 * the list (the plugins are this browser's, not an account's); a wipe leaves
 * nothing of them.
 */
async function forgetPluginSystem(): Promise<void> {
  const { forgetPluginsOnDevice } = await import('@/stores/plugin-store');
  await forgetPluginsOnDevice();
}

/** An entry that only waits for a sign-in keeps nothing on this device for anyone. */
function isSignedIn(entry: { awaitingSignIn?: boolean }): boolean {
  return !entry.awaitingSignIn;
}

/** The subscription is the browser's, shared by every account on this origin. */
async function endWebPushIfNobodyLeft(): Promise<void> {
  if (!useAccountStore.getState().accounts.some(isSignedIn)) {
    const registration = await appServiceWorker();
    const subscription = await registration?.pushManager?.getSubscription().catch(() => null);
    await subscription?.unsubscribe();
    removeKeys((key) => key.startsWith('bulwark.push.'));
  }
  setPushEnding(false);
}

/** With nobody left after this there's nothing to lock for, and a next person shouldn't meet it. */
async function forgetLockIfNobodyStays(leaving: string | null): Promise<void> {
  if (leaving !== null && useAccountStore.getState().accounts.some((entry) => entry.id !== leaving && isSignedIn(entry))) return;
  await forgetAppLockAtSignOut();
}

type WipeSteps = Record<string, () => unknown>;

interface StepRunner {
  /**
   * Each step on its own and in this order, whatever became of the ones before it. Storage the
   * browser refuses this page (a private window, blocked site data) holds nothing.
   */
  run: (steps: WipeSteps) => Promise<void>;
  /** The names of those that failed: with one, the wipe isn't done. */
  failed: string[];
}

/** `only`: what an earlier run couldn't do. The rest is done, and what's there now came later. */
function stepRunner(only?: string[]): StepRunner {
  const failed: string[] = [];
  const run = async (steps: WipeSteps) => {
    for (const [name, step] of Object.entries(steps)) {
      if (only && !only.includes(name)) continue;
      try {
        await step();
      } catch (error) {
        if ((error as Error | undefined)?.name !== 'SecurityError') failed.push(name);
      }
    }
  };
  return { run, failed };
}

/** For a step that says by itself whether it got through. */
async function mustFinish(done: Promise<boolean>): Promise<void> {
  if (!(await done)) throw new WipeIncompleteError();
}

/** The store, for which every error means that something may be left. */
function storeStep(work: () => Promise<void>): () => Promise<void> {
  return () => mustFinish(work().then(() => true, () => false));
}

/**
 * What a wipe takes up from. `retry`: an earlier run got to its end, sign-out included, and only
 * its failed steps are due. Null: there's nothing more to try. Somebody who signed in after that
 * run keeps what they made since.
 */
function takeUpWipe(account: string, atStart: boolean | undefined, signedIn: boolean): { earlier?: WipeTries; retry: boolean } | null {
  const earlier = atStart ? readWipeTries()[account] : undefined;
  if (!earlier) return { retry: false };
  const over = earlier.finished ? signedIn : !signedIn && earlier.tries >= MAX_WIPE_TRIES;
  if (over) {
    giveUpWipe(account);
    return null;
  }
  return { earlier, retry: earlier.finished === true };
}

/** Before the sign-out, which may take this page along: a run that failed counts in any case. */
function countWipeTry(account: string, failed: string[], earlier: WipeTries | undefined): void {
  if (failed.length > 0) writeWipeTries(account, { tries: (earlier?.tries ?? 0) + 1, failed });
}

/** Off the list when it's done. With steps left it waits for the next start, a few times. */
function endWipe(account: string, failed: string[]): void {
  if (failed.length === 0) {
    clearWipePending(account);
    return;
  }
  // No entry: the storage is full, and with nothing to count by it would never end.
  const entry = readWipeTries()[account];
  if (entry && entry.tries < MAX_WIPE_TRIES) {
    writeWipeTries(account, { ...entry, finished: true });
    if (readWipeTries()[account]?.finished) return;
  }
  console.warn(`A wipe on this device could not finish. Not deleted: ${failed.join(', ')}. Clear this site's data in the browser to remove the rest.`);
  giveUpWipe(account);
}

/** What's the account's own: a deletion after a refused login goes no further than this. */
function accountSteps(account: string): WipeSteps {
  return {
    cleaners: () => mustFinish(runWipeCleaners(account)),
    import: () => forgetLocalImportOf(account),
    pluginAccounts: () => forgetPluginAccounts(account),
    pluginStorage: () => clearPluginStorageForAccount(account),
    loginLeftovers: () => forgetLoginLeftovers(account),
    templates: () => forgetTemplates(account),
    tags: () => forgetTags(account),
    // The same, sealed by a lock.
    sealed: () => clearSealed((row) => ownerOfRow(row) !== account),
  };
}

/**
 * What this browser kept under an account's id besides its store, when that has another owner. By
 * now it is under the id `id` of what was set aside (./beside-store.ts), but for what the desktop
 * app keeps by the account, and what the app lock sealed (lib/app-lock/own-work.ts): nobody but
 * the lock can read whose key is in a row, so rows stay under the account. The ones from before
 * `movedAt` go; until it is known whose they are, all of them stay. The drive on this computer
 * isn't wiped: what it hasn't uploaded is copied out by the shell, as at a sign-out.
 */
export async function clearLeftovers(id: string, account: string, movedAt = Date.now()): Promise<void> {
  const { cleaners: _wipesTheDrive, templates: _setAside, import: _byAccount, pluginAccounts: _too, sealed: _byTime, ...steps } = accountSteps(id);
  const { import: localImport, pluginAccounts } = accountSteps(account);
  const { run, failed } = stepRunner();
  await run({
    ...steps,
    import: localImport,
    pluginAccounts,
    sealed: () => dropSealed((row, at) => ownerOfRow(row) === account && at < movedAt),
    drive: async () => (await import('@/lib/files-sync/lifecycle')).leaveDrive(account),
    heldAnswers: () => forgetHeldAnswersOf(id),
  });
  if (failed.length > 0) throw new Error(`Not cleared: ${failed.join(', ')}`);
}

/**
 * The templates kept per account, unsent ones too, and with nobody staying the
 * browser's own list. The stores hold them in memory and would write them back.
 */
async function forgetTemplates(account: string | null): Promise<void> {
  const { useAccountTemplatesStore } = await import('@/stores/account-templates-store');
  useAccountTemplatesStore.getState().forgetTemplates(account);
  if (account !== null) return;
  const { useTemplateStore } = await import('@/stores/template-store');
  useTemplateStore.setState({ templates: [], recentTemplateIds: [], deletedTemplateIds: {} });
}

/** The names and colours of the account's tags, unsent ones too, in memory as well. Null: everyone's in memory, their storage key goes with the others. */
async function forgetTags(account: string | null): Promise<void> {
  (await import('@/stores/shared-tags-store')).forgetTagsOf(account);
  if (account !== null) forgetOwnTags(account);
}

interface LeavingLogin {
  username: string;
  serverUrl: string;
}

/**
 * Who an account was, also when it's no longer in the account store (dropped after a
 * refused login, its row wiped later): what the eviction kept, else its id, which is
 * `username@host` (lib/account-utils.ts generateAccountId).
 */
function leavingLoginOf(account: string): LeavingLogin | undefined {
  const entry = useAccountStore.getState().getAccountById(account);
  if (entry) return { username: entry.username, serverUrl: entry.serverUrl };
  const owner = readEvictedOwners()[account];
  if (owner?.username && owner.serverUrl) return owner;
  const at = account.lastIndexOf('@');
  if (at <= 0 || at === account.length - 1) return undefined;
  return { username: account.slice(0, at), serverUrl: `https://${account.slice(at + 1)}` };
}

/**
 * The service worker's store (public/sw.js). All of it when nobody stays. With others
 * staying, only what was the leaving login's: its do not disturb answer, its relay
 * registrations and its lists of announced messages (under its user name, the label its
 * pushes carry), a reply typed on one of its notifications and its place in the tabs'
 * login lists (under its fingerprint), and when an alert last rang. The app lock's state,
 * the settings and the others' entries stay: their notifications go by them. Lists kept
 * per account id alone (before they were per login) stay too: account ids repeat across
 * servers, so they can't be told apart.
 */
async function scrubPushState(account: string | null, leaving: LeavingLogin | undefined): Promise<void> {
  if (typeof caches === 'undefined') return;
  const staying = account === null ? [] : useAccountStore.getState().accounts.filter((entry) => entry.id !== account && isSignedIn(entry));
  if (staying.length === 0) {
    await caches.delete(PUSH_STATE_CACHE);
    return;
  }
  if (!leaving || !(await caches.has(PUSH_STATE_CACHE))) return;
  const cache = await caches.open(PUSH_STATE_CACHE);
  const requests = await cache.keys();
  const pathOf = (request: Request) => new URL(request.url).pathname;
  const find = (path: string) => requests.find((request) => pathOf(request).endsWith(`/__push-state/${path}`));
  const readObject = async (request: Request | undefined): Promise<Record<string, unknown> | null> => {
    const value: unknown = request ? await (await cache.match(request))?.json().catch(() => null) : null;
    return value && typeof value === 'object' ? value as Record<string, unknown> : null;
  };
  const write = (request: Request, value: unknown) => cache.put(request, new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } }));

  // When an alert last rang, and for which account: the next one rings either way.
  const lastAlert = find('last-alert');
  if (lastAlert) await cache.delete(lastAlert);

  // The fingerprint names server and user (lib/pwa-notify/login-fingerprint.ts).
  const fingerprint = await loginFingerprint(leaving.serverUrl, leaving.username);
  const replyKey = find('pending-reply');
  const reply = await readObject(replyKey);
  // One kept by an older worker names no login.
  if (replyKey && (!reply || typeof reply.login !== 'string' || reply.login === fingerprint)) await cache.delete(replyKey);
  const tabsKey = find('client-logins');
  const tabs = await readObject(tabsKey);
  if (tabsKey && tabs) {
    const next = Object.fromEntries(Object.entries(tabs).map(([tab, held]) => [tab, Array.isArray(held) ? held.filter((login) => login !== fingerprint) : held]));
    await write(tabsKey, next);
  }

  // A push names its login by the user name (lib/web-push.ts). Logins that share one share these entries.
  const name = leaving.username;
  if (staying.some((entry) => entry.username === name)) return;
  const quietKey = find('quiet-logins');
  const quiet = await readObject(quietKey);
  if (quietKey && quiet && name in quiet) {
    delete quiet[name];
    await write(quietKey, quiet);
  }
  const relayKey = find('relay-registrations');
  const relays = await readObject(relayKey);
  const entries = (relays?.entries && typeof relays.entries === 'object' ? relays.entries : {}) as Record<string, { accountLabel?: unknown } | null>;
  const accountIds = Object.keys(entries).filter((id) => entries[id]?.accountLabel === name);
  if (relayKey && relays && accountIds.length > 0) {
    for (const id of accountIds) delete entries[id];
    await write(relayKey, relays);
  }
  const ownLists = `/__push-state/notified/${encodeURIComponent(name)}/`;
  for (const request of requests) {
    if (pathOf(request).includes(ownLists)) await cache.delete(request);
  }
}

/** The service worker hears the lock's state again from this page, as at each start (lib/app-lock/controller.ts). */
function tellWorkerAppLock(): void {
  const message = { type: 'app-lock', state: !readAppLockFile().on ? 'off' : isAppLockedNow() ? 'locked' : 'unlocked', at: Date.now() };
  try {
    const worker = navigator.serviceWorker;
    if (worker?.controller) worker.controller.postMessage(message);
    else void worker?.ready.then((registration) => registration.active?.postMessage(message)).catch(() => {});
  } catch {
    // No service worker, no push notifications. The next page start tells it.
  }
}

/**
 * Everything accounts share, or that can't be told apart by account. `account`: the one a
 * wipe of one account takes, null for everyone.
 */
function sharedSteps(account: string | null, leaving?: LeavingLogin, nobodyStays = account === null): WipeSteps {
  const keys = nobodyStays ? [...SHARED_LOCAL_KEYS, ...KEYS_BY_LOGIN, 'account-templates'] : SHARED_LOCAL_KEYS;
  return {
    shellFiles: clearShellFiles,
    // Before clearAllCheckpoints takes the job records: they're how the shell's paths get named.
    allImports: () => forgetLocalImportOf('all'),
    pluginDatabases: deletePluginDatabases,
    pluginSettings: forgetPluginSettings,
    // Before the keys below go: stopping the plugins makes other stores write theirs once more.
    pluginSystem: () => (nobodyStays ? forgetPluginSystem() : undefined),
    pluginFiles: () => fileStorage.clearFiles(),
    checkpoints: clearAllCheckpoints,
    exports: () => sweepPrivateExports({ force: true }),
    companyCalendars: () => { void deleteAnyway('bulwark-company-calendars'); },
    handoffs: clearHandoffs,
    sessionHandoffs: clearSessionHandoffs,
    setAside: async () => (await offlineMode()).deleteSetAside(account),
    rescuedDrafts: clearRescuedDrafts,
    // Sealed like what accountSteps leaves the others: their templates, starred folders and plugin values.
    allSealed: () => clearSealed((row) => !nobodyStays && ownerOfRow(row) !== null && ownerOfRow(row) !== account),
    notificationCenter: async () => (await import('@/stores/notification-center-store')).useNotificationCenterStore.getState().clear(),
    notifications: closeShownNotifications,
    pushState: () => scrubPushState(account, leaving),
    allTemplates: () => (nobodyStays ? forgetTemplates(null) : undefined),
    allTags: () => (nobodyStays ? forgetTags(null) : undefined),
    localStorage: () => removeKeys((key) => keys.includes(key) || SHARED_LOCAL_PREFIXES.some((prefix) => key.startsWith(prefix))),
  };
}

/**
 * Sends what's ready to go. A wipe's confirmation is queued before anything is
 * deleted, so that a crash can't lose it, and isn't sent until the deletion is
 * done: `finished` is the wipe that just got there. What's still pending, or a
 * plugin database that's still there, isn't a wipe that can be reported.
 */
async function flushConfirmations(finished?: string): Promise<void> {
  const pending = readPendingWipes();
  const blocked = Object.keys(readBlockedDatabases()).length > 0;
  const deviceOpen = WHOLE_DEVICE in pending && finished !== WHOLE_DEVICE;
  const ready = readWipeConfirmations().filter((entry) => {
    if (entry.drop) return true;
    if (deviceOpen || (blocked && entry.reason !== 'rejected')) return false;
    return !entry.account || !(entry.account in pending) || entry.account === finished;
  });
  await Promise.all(ready.map(async (entry) => {
    if (await reportWipeToInstance(entry, AbortSignal.timeout(REPORT_BUDGET_MS))) dropWipeConfirmation(entry.id);
  }));
}

/**
 * The desktop app's main process deletes what no page can reach: every partition, the HTTP cache,
 * copies of edited files, crash files, import jobs, the servers it knows and its copy of the lock
 * key. `account`: that account's part only. False when a step didn't finish, and then the wipe is
 * neither reported nor over: it's tried again at the next start. An older shell has none of it.
 */
async function wipeInMain(reason: WipeReason, account: string | null): Promise<boolean> {
  const run = shellControls()?.localWipe;
  if (!run) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = await Promise.race([
      run({ reason: reason === 'user' ? 'settings' : 'remote', account }),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), MAIN_WIPE_BUDGET_MS); }),
    ]);
    return answer !== null && answer.failed.length === 0;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** The last of it: this page goes, and the app starts anew. A confirmation still queued has to outlive that. */
async function finishInMain(): Promise<void> {
  await shellControls()?.finishLocalWipe?.({ keepLocalStorage: readWipeConfirmations().length > 0 }).catch(() => {});
}

function signalSignedOut(): void {
  // The login page would otherwise sign straight back in through a provider session.
  markSignedOut();
}

/** One object for sending and hearing: a channel doesn't hear itself, so this window doesn't reload. */
let wipeChannel: BroadcastChannel | null = null;

function otherWindows(): BroadcastChannel | null {
  try {
    wipeChannel ??= new BroadcastChannel(WIPE_CHANNEL);
    return wipeChannel;
  } catch {
    return null;
  }
}

type WipePhase = 'start' | 'end';

function tellOtherWindows(account: string | null, phase: WipePhase): void {
  otherWindows()?.postMessage({ account, phase });
}

async function signOutAccount(account: string): Promise<void> {
  const auth = useAuthStore.getState();
  signalSignedOut();
  if (auth.activeAccountId === account) await auth.logout({ endProviderSession: false });
  else auth.removeAccount(account, 'explicit');
  // Also when the list here no longer had the account.
  forgetSlotSignIn(account);
}

/** The key database goes with the last account's store, and the other accounts' rows with it. */
async function putRowsBack(rows: DeviceRecord[], wiped: string): Promise<void> {
  const still = await listDeviceRecords().catch(() => [] as DeviceRecord[]);
  for (const row of rows) {
    if (row.account !== wiped && !still.some((entry) => entry.account === row.account)) await putDeviceRecord(row).catch(() => {});
  }
}

export interface WipeAccountOptions {
  /** Heard for this row: another window that got there first has removed it, and there's nothing to do. */
  ifRow?: string;
  /**
   * The account was signed out in this tab a moment ago, with nobody asking: it
   * is hidden already, but whoever is here was signed in to it, so the sign-in
   * page names the unsent messages that go.
   */
  justSignedOut?: boolean;
  /** A page start going on with a wipe an earlier page left, not one just asked for. */
  atStart?: boolean;
}

/**
 * Takes one account off this device. A refused login's sign-out is the auth
 * store's own, and what it deletes is only the account's: no shared key database,
 * no plugin settings, and with nothing kept here nothing of offline mode either.
 */
export function wipeAccountFromDevice(account: string, reason: WipeReason, options: WipeAccountOptions = {}): Promise<void> {
  const under = running.get(account);
  if (under) return under;
  // Now, not when the lock comes: a window closed while it waits still finishes this.
  // At a start it's on the list already, unless another window has just finished it.
  if (!options.atStart) {
    // Asked for anew: all of it again, whatever an earlier one left. Heard for a row, that's only
    // known once the lock is here.
    if (!options.ifRow) dropWipeTries(account);
    markWipePending(account, reason);
  }
  const work = underWipeLock(() => eraseAccount(account, reason, options)).finally(() => running.delete(account));
  running.set(account, work);
  return work;
}

async function eraseAccount(account: string, reason: WipeReason, options: WipeAccountOptions): Promise<void> {
  // Another window finished it while this one waited for the lock.
  if (!(account in readPendingWipes())) return;
  const records = await listDeviceRecords().catch(() => [] as DeviceRecord[]);
  const record = records.find((entry) => entry.account === account);
  if (options.ifRow && record?.id !== options.ifRow) {
    // One that window couldn't finish goes on waiting for the next start.
    if (!(account in readWipeTries())) clearWipePending(account);
    return;
  }
  if (!options.atStart) dropWipeTries(account);
  const ownOnly = reason === 'rejected' || reason === 'session';
  // Hidden data of a wiped account is from a later sign-in too. After a refused login it's what was to go.
  const signedInHere = useAccountStore.getState().accounts.some((entry) => entry.id === account && isSignedIn(entry)) || (!ownOnly && isEvicted(account));
  const from = takeUpWipe(account, options.atStart, signedInHere);
  if (!from) return;
  const { earlier, retry } = from;
  // The other windows let go of the account in the run before a retry. What they show now came later.
  if (!retry) tellOtherWindows(account, 'start');
  (await offlineMode()).registerOfflineHooks();
  const leaving = leavingLoginOf(account);

  const unsent = retry ? 0 : await (await offlineMode()).unsentForWipe(account);
  if (!retry && record && !readWipeConfirmations().some((entry) => entry.id === record.id)) {
    queueWipeConfirmation({ account, id: record.id, secret: record.secret, reason, unsent });
    if (reason === 'admin') addWipeNote(unsent);
  }

  const shown = useOfflineStore.getState();
  const keepsMail = readEnabled().includes(account) || shown.outbox.some((row) => row.account === account) || shown.localDrafts.some((row) => row.account === account);
  if (!ownOnly && !retry) (await offlineMode()).confirmLoss(account);
  const { run, failed } = stepRunner(retry ? earlier?.failed : undefined);
  if (retry || !ownOnly || keepsMail) {
    // Tried again at the next start: the row keeps waiting until then.
    await run({ store: storeStep(async () => (await offlineMode()).wipeAccount(account, { justSignedOut: options.justSignedOut })) });
  }
  if (!retry) {
    clearEvicted(account);
    dropRefusedLogin(account);
  }
  // A copy a program still holds, a script that didn't load: tried again at the next start, like the store.
  await run(accountSteps(account));
  // A refused login takes what's the account's own, also when it was the last one.
  const nobodyLeft = !ownOnly && !useAccountStore.getState().accounts.some((entry) => entry.id !== account && isSignedIn(entry));
  if (!ownOnly) await run(sharedSteps(account, leaving, nobodyLeft));

  await deleteDeviceRecord(account).catch(() => { if (record) setRowStuck(record.id, true); });
  await putRowsBack(records, account);
  await run({ main: () => mustFinish(wipeInMain(reason, nobodyLeft ? null : account)) });
  const deleted = failed.length === 0;
  await flushConfirmations(deleted ? account : undefined);
  countWipeTry(account, failed, earlier);
  const wasLocked = isAppLockedNow();
  if (!ownOnly && !retry) {
    await forgetLockIfNobodyStays(account).catch(() => {});
    await signOutAccount(account);
  }
  // Before anything else is waited for: the sign-out may be taking this page along, and what
  // is still on the list then runs again, over whatever the next sign-in made.
  if (!ownOnly && !retry) setPushEnding(true);
  endWipe(account, failed);
  if (!ownOnly && !retry) await endWebPushIfNobodyLeft().catch(() => {});
  if (!ownOnly && deleted) forgetStoreOwners((id) => id === account);
  tellWorkerAppLock();
  if (!retry) tellOtherWindows(account, 'end');
  if (deleted && nobodyLeft && shellControls()?.finishLocalWipe) {
    await finishInMain();
    return;
  }
  // Heard at the lock screen: signing out may have started the next account here, and with
  // nobody left a new page is what takes the lock screen away. A retry signs nobody out, and
  // whoever is typing the PIN goes on.
  if (wasLocked && !ownOnly && !retry) reloadPage();
}

let reloadSeam: (() => void) | null = null;

function reloadPage(): void {
  if (reloadSeam) reloadSeam();
  else window.location.reload();
}

/** Test helper: jsdom can't reload. */
export function setWipeReloadForTests(run: (() => void) | null): void {
  reloadSeam = run;
}

/**
 * Test helper: resolves once no wipe and no check-in is running. A wipe that goes on behind the
 * start's budget would otherwise finish in the next test, with its shell, fetch and windows.
 */
export async function wipesIdleForTests(): Promise<void> {
  while (running.size > 0 || checkInFlight) {
    await Promise.allSettled([...running.values(), checkInFlight]);
  }
}

/** Everything on this device, for everyone. The app's device preferences stay: they hold no mail. */
export function wipeWholeDevice(reason: WipeReason, options: Pick<WipeAccountOptions, 'atStart'> = {}): Promise<void> {
  const under = running.get(WHOLE_DEVICE);
  if (under) return under;
  if (!options.atStart) {
    dropWipeTries(WHOLE_DEVICE);
    markWipePending(WHOLE_DEVICE, reason);
  }
  const work = underWipeLock(() => eraseDevice(reason, options.atStart)).finally(() => running.delete(WHOLE_DEVICE));
  running.set(WHOLE_DEVICE, work);
  return work;
}

async function eraseDevice(reason: WipeReason, atStart?: boolean): Promise<void> {
  if (!(WHOLE_DEVICE in readPendingWipes())) return;
  const from = takeUpWipe(WHOLE_DEVICE, atStart, useAccountStore.getState().accounts.some(isSignedIn) || Object.keys(readEvicted()).length > 0);
  if (!from) return;
  const { earlier, retry } = from;
  // The other windows let go of everything in the run before a retry.
  if (!retry) tellOtherWindows(null, 'start');
  (await offlineMode()).registerOfflineHooks();
  if (!retry) {
    await queueDeviceConfirmations(reason);
    (await offlineMode()).confirmLoss('all');
  }
  const { run, failed } = stepRunner(retry ? earlier?.failed : undefined);
  await run({
    cleaners: () => mustFinish(runWipeCleaners(null)),
    pluginAccounts: () => forgetPluginAccounts(null),
    pluginStorage: clearAllPluginStorage,
    ...sharedSteps(null),
    store: storeStep(async () => (await offlineMode()).wipeEverything()),
  });
  if (!retry) {
    for (const account of Object.keys(readEvicted())) clearEvicted(account);
    for (const account of Object.keys(readRefusedLogins())) dropRefusedLogin(account);
  }
  await run({ main: () => mustFinish(wipeInMain(reason, null)) });
  const deleted = failed.length === 0;
  await flushConfirmations(deleted ? WHOLE_DEVICE : undefined);
  countWipeTry(WHOLE_DEVICE, failed, earlier);
  if (!retry) {
    signalSignedOut();
    await forgetLockIfNobodyStays(null).catch(() => {});
    await useAuthStore.getState().logoutAll({ endProviderSession: false });
  }
  // As in eraseAccount: before anything else is waited for.
  if (!retry) setPushEnding(true);
  endWipe(WHOLE_DEVICE, failed);
  if (!retry) await endWebPushIfNobodyLeft().catch(() => {});
  tellWorkerAppLock();
  if (!retry) tellOtherWindows(null, 'end');
  if (deleted) await finishInMain();
}

/** What each row's instance hears when it's done, and the count for the next sign-in. */
async function queueDeviceConfirmations(reason: WipeReason): Promise<void> {
  const records = await listDeviceRecords().catch(() => [] as DeviceRecord[]);
  const accounts = [...new Set([...readEnabled(), ...records.map((record) => record.account)])];
  const counts = new Map(await Promise.all(accounts.map(async (account) => [account, await (await offlineMode()).unsentForWipe(account)] as const)));
  const queued = readWipeConfirmations();
  for (const record of records) {
    if (queued.some((entry) => entry.id === record.id)) continue;
    queueWipeConfirmation({ account: record.account, id: record.id, secret: record.secret, reason, unsent: counts.get(record.account) ?? 0 });
  }
  if (reason !== 'admin') return;
  const each = [...counts.values()];
  addWipeNote(each.includes(null) ? null : (each as number[]).reduce((sum, count) => sum + count, 0));
}

// ---- A sign-out: the row has nothing left to look after ----

function queueDrop(row: Pick<DeviceRecord, 'id' | 'secret'>): void {
  queueWipeConfirmation({ id: row.id, secret: row.secret, reason: 'user', unsent: 0, drop: true });
}

/**
 * A forgotten PIN is about to delete the key database with the rows in it: the instance hears
 * at the next start that they're over. No network here, and that's what the order there needs.
 */
export async function forgetDeviceRows(): Promise<void> {
  for (const row of await listDeviceRecords().catch(() => [] as DeviceRecord[])) queueDrop(row);
}

async function dropRows(scope: string): Promise<void> {
  const records = await listDeviceRecords().catch(() => [] as DeviceRecord[]);
  const rows = scope === 'all' ? records : records.filter((record) => record.account === scope);
  if (rows.length === 0) return;
  for (const row of rows) {
    queueDrop(row);
    await deleteDeviceRecord(row.account).catch(() => {});
  }
  await flushConfirmations();
}

// ---- Hearing about it ----

/** Whether this device has an instance to talk to. The desktop app's own server has no admin to ask. */
function hasInstance(): boolean {
  if (IS_DESKTOP_BUILD) return false;
  return getDesktopBridge()?.mode !== 'standalone';
}

function wantsRow(account: { id: string; awaitingSignIn?: boolean; impersonated?: boolean }): boolean {
  if (account.awaitingSignIn || account.impersonated) return false;
  return getDesktopBridge()?.mode === 'instance' || readEnabled().includes(account.id);
}

const lastCheckIn = new Map<string, number>();
const lastRegisterTry = new Map<string, number>();
/** An older instance, or a session cookie that isn't back yet: not a request a minute. */
const REGISTER_RETRY_MS = 15 * 60 * 1000;
let checkInFlight: Promise<void> | null = null;

async function checkInRecord(record: DeviceRecord, now: number): Promise<void> {
  lastCheckIn.set(record.account, now);
  const answer = await checkInWithInstance(record, AbortSignal.timeout(REPORT_BUDGET_MS * 3));
  if (answer === 'wipe') {
    // Wiped here already, and only the row wouldn't go: whoever signed in since keeps their data.
    if (readStuckRows().includes(record.id)) {
      await deleteDeviceRecord(record.account).then(() => setRowStuck(record.id, false)).catch(() => {});
      return;
    }
    await wipeAccountFromDevice(record.account, 'admin', { ifRow: record.id });
    return;
  }
  // The row is gone, or wiped already: what it was for is over. The account stays, and gets a new one.
  if (answer === 'forgotten' || answer === 'wiped') {
    await deleteDeviceRecord(record.account).catch(() => {});
    lastRegisterTry.delete(record.account);
    return;
  }
  // Signed out here with nothing kept: the row has nothing left to look after.
  if (answer === 'clear') {
    const known = useAccountStore.getState().accounts.some((entry) => entry.id === record.account);
    if (!known && !readEnabled().includes(record.account)) await dropRows(record.account);
  }
}

/**
 * The cookie slot decides whose row the instance makes. A slot that has moved on
 * to another account since would leave this account's mail on someone else's row,
 * where a wipe of this account never finds it. A bare name is the same person as a
 * whole address: a token sign-in can claim either.
 */
function ownsRow(row: RegisteredRow, account: AccountEntry): boolean {
  if (serverKey(row.server) !== serverKey(account.serverUrl)) return false;
  const user = row.user.toLowerCase();
  return [account.username, account.email].some((candidate) => {
    const name = candidate?.toLowerCase();
    if (!name) return false;
    if (name === user) return true;
    return (!name.includes('@') || !user.includes('@')) && name.split('@')[0] === user.split('@')[0];
  });
}

async function registerAccount(account: AccountEntry): Promise<void> {
  const register = async () => {
    // Another window may have got here while this one waited.
    if (await getDeviceRecord(account.id)) return;
    const row = await registerWithInstance(account.cookieSlot ?? 0, AbortSignal.timeout(REPORT_BUDGET_MS * 3));
    if (!row) return;
    if (ownsRow(row, account) && useAccountStore.getState().getAccountById(account.id)) {
      await putDeviceRecord({ account: account.id, id: row.id, secret: row.secret, createdAt: Date.now() });
      return;
    }
    queueDrop(row);
    await flushConfirmations();
  };
  if (typeof navigator !== 'undefined' && navigator.locks) await navigator.locks.request('bulwark-device-register', register);
  else await register();
}

/** Each row that's due, and a row for each account that needs one. `force`: every row, now. One at a time. */
export function checkInDue(force = false, now = Date.now()): Promise<void> {
  if (checkInFlight) return checkInFlight;
  checkInFlight = runCheckIns(force, now).finally(() => { checkInFlight = null; });
  return checkInFlight;
}

async function runCheckIns(force: boolean, now: number): Promise<void> {
  if (!hasInstance()) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  void flushConfirmations();
  const accounts = useAccountStore.getState().accounts;
  const wanted = accounts.filter(wantsRow);
  // No account with a reason and no database to look in: don't make one by looking.
  const records = await listDeviceRecords(wanted.length === 0).catch(() => [] as DeviceRecord[]);
  await Promise.all([
    ...records
      .filter((record) => force || now - (lastCheckIn.get(record.account) ?? 0) >= CHECK_IN_EVERY_MS)
      .map((record) => checkInRecord(record, now)),
    ...wanted
      .filter((account) => !records.some((record) => record.account === account.id))
      .filter((account) => force || now - (lastRegisterTry.get(account.id) ?? 0) >= REGISTER_RETRY_MS)
      .map((account) => {
        lastRegisterTry.set(account.id, now);
        return registerAccount(account).catch(() => {});
      }),
  ]);
}

/**
 * A wipe cut short by a crash or a closed window, or with steps that failed: finished before
 * anything else. No network.
 */
export async function finishInterruptedWipes(): Promise<void> {
  const pending = readPendingWipes();
  for (const [account, reason] of Object.entries(pending)) {
    if (account === WHOLE_DEVICE) await wipeWholeDevice(reason, { atStart: true });
    else await wipeAccountFromDevice(account, reason, { atStart: true });
  }
  await retryBlockedDatabases();
  if (isPushEnding()) await endWebPushIfNobodyLeft().catch(() => {});
}

let startWork: Promise<void> | null = null;

/** Once per page, whoever asks first: what failed a moment ago waits for the next start. */
function finishWipesOfEarlierPages(): Promise<void> {
  startWork ??= finishInterruptedWipes();
  return startWork;
}

// ---- A refused login ----

function policyKnown(): boolean {
  const { loaded, partial, missing } = usePolicyStore.getState();
  return loaded && !partial && !missing;
}

/** A number, for the sign-in page. Unknown stays unknown, and is asked again at the next look. */
async function countRefused(account: string): Promise<void> {
  if (!(account in readRefusedLogins())) return;
  (await offlineMode()).registerOfflineHooks();
  setRefusedCount(account, await (await offlineMode()).unsentForWipe(account));
}

const wipeReasonFor = (kind: ForcedSignOutKind | undefined): WipeReason => (kind === 'session' ? 'session' : 'rejected');

/**
 * The login ended with nobody asking, and the auth store is signing it out and
 * hiding the data. It goes now only if the organisation asked for that, and only
 * when it's certain: a single bad answer at a start can be a server in trouble.
 */
async function heardRefusal(account: string, certain: boolean, kind: ForcedSignOutKind): Promise<void> {
  if (certain && policyKnown() && devicesForAccount(account).wipeOnForcedSignOut) {
    await wipeAccountFromDevice(account, wipeReasonFor(kind), { justSignedOut: true });
    return;
  }
  await countRefused(account);
}

/** What the sign-in page reads: signed in again, the wait is over. A count that couldn't be had, and a policy that's new. */
export async function sweepRefusedLogins(): Promise<void> {
  for (const [account, wait] of Object.entries(readRefusedLogins())) {
    if (!isEvicted(account)) {
      dropRefusedLogin(account);
      continue;
    }
    // Nobody's signed in to it, so no groups to go by: what applies to everyone reaches it.
    if (wait.certain && policyKnown() && devicesForNoOne().wipeOnForcedSignOut) {
      await wipeAccountFromDevice(account, wipeReasonFor(wait.kind));
      continue;
    }
    if (wait.unsent === null) await countRefused(account);
  }
}

let registered = false;

/** The hooks every wipe needs, once per page. */
export function registerDeviceWipe(): void {
  if (registered) return;
  registered = true;
  onCredentialsRejected((account, certain, kind) => {
    void heardRefusal(account, certain, kind);
  });
  onBeforeSignOut(async (accountId, { keepLocalStore }) => {
    if (!keepLocalStore) await dropRows(accountId);
  });
  onAccountRemoved((accountId, reason) => {
    if (reason === 'explicit') void dropRows(accountId);
  });
}

/**
 * What a start waits for, before any local data is shown: a wipe that was cut
 * short, without limit, and the instance's answer, up to the budget. An answer
 * that comes later still wipes, from wherever the page has got to.
 */
export async function runDeviceGate(): Promise<void> {
  registerDeviceWipe();
  await finishWipesOfEarlierPages();
  await sweepRefusedLogins();
  const checks = checkInDue(true);
  await Promise.race([
    checks.catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, BOOT_CHECK_IN_BUDGET_MS)),
  ]);
}

/**
 * Another window is wiping. An account this one isn't showing leaves its lists at
 * once and in place, or the next write of the account registry here brings it back.
 * One it's showing: its mail is in this window's memory, so it reloads once the wipe
 * is done. Another account's unsaved text isn't touched.
 */
function heardFromOtherWindow(account: string | null, phase: WipePhase): void {
  const auth = useAuthStore.getState();
  if (account === null || account === auth.activeAccountId) {
    if (phase === 'end') window.location.reload();
    return;
  }
  if (useAccountStore.getState().getAccountById(account)) auth.removeAccount(account, 'wiped');
  const { enabled } = useOfflineStore.getState();
  if (enabled.includes(account)) useOfflineStore.setState({ enabled: enabled.filter((id) => id !== account) });
}

function listenToOtherWindows(): () => void {
  const channel = otherWindows();
  if (!channel) return () => {};
  channel.onmessage = (event: MessageEvent<{ account: string | null; phase?: WipePhase }>) => {
    if (event.data?.account === undefined) return;
    heardFromOtherWindow(event.data.account, event.data.phase ?? 'end');
  };
  return () => { channel.onmessage = null; };
}

/** For the host component: all of it, for as long as the page runs. */
export function startDeviceWipe(): () => void {
  registerDeviceWipe();
  if (isPopoutWindow()) return listenToOtherWindows();
  const stopOthers = listenToOtherWindows();
  void (async () => {
    await finishWipesOfEarlierPages();
    await sweepRefusedLogins();
    await checkInDue();
  })().catch(() => {});
  const tick = setInterval(() => {
    void checkInDue().catch(() => {});
    void sweepRefusedLogins().catch(() => {});
  }, TICK_MS);
  const onOnline = () => { void checkInDue(true).catch(() => {}); };
  window.addEventListener('online', onOnline);
  const stopEnabled = useOfflineStore.subscribe((state, prev) => {
    if (state.enabled === prev.enabled) return;
    for (const account of state.enabled) lastRegisterTry.delete(account);
    void checkInDue().catch(() => {});
  });
  const stopPolicy = usePolicyStore.subscribe((state, prev) => {
    if (state.rawPolicy !== prev.rawPolicy || state.partial !== prev.partial) void sweepRefusedLogins().catch(() => {});
  });
  return () => {
    stopOthers();
    stopEnabled();
    stopPolicy();
    clearInterval(tick);
    window.removeEventListener('online', onOnline);
  };
}
