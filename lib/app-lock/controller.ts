/**
 * App lock in one tab: when it locks, what locking does, what unlocking does.
 *
 * Locking saves what's being written, closes the store, drops the keys, then reloads
 * the page. The reload is how memory gets cleared: no list of stores to reset can
 * be as complete as a new document, and it takes the plugin frames, the client's
 * credentials and every module cache along. The new document stops at the lock screen
 * (components/app-lock/app-lock-gate.tsx), so nothing starts until someone unlocks.
 *
 * The lock key lives in the memory of the tab that unlocked, and in no other. It
 * never goes over a channel. That tab holds a Web Lock for as long as it lives. When it
 * goes, whichever tab inherits the store couldn't open it, so every tab locks.
 *
 * In the desktop app, main has the last word on whether the app is locked (see
 * the shell's src/main/app-lock-gate.ts). A page can tell it to lock and can prove
 * the real unlock, and has no way to just say "unlocked".
 */

import { flushComposers, composeSnapshots } from '@/lib/compose-flush-registry';
import { getDesktopBridge } from '@/lib/desktop/bridge';
import { setAppLockCheck } from '@/lib/desktop/app-lock-state';
import { restoreUrlFor } from '@/lib/desktop/window-restore';
import { IS_LITE } from '@/lib/lite';
import { markSignedOut } from '@/lib/auto-sso-guards';
import { useOfflineStore } from '@/lib/offline/state';
import { keepRescuedDraft } from '@/lib/popout/rescued-drafts';
import { closePopoutWindow, isPopoutWindow } from '@/lib/popout/window-role';
import { configureStoreKeys, getStore } from '@/lib/store/client/api';
import { forgetAccountKey, listAccountRecords, rewrapAccountKey, StoreKeyLayerMissingError, type AccountRecord, type WrapLayer } from '@/lib/store/client/keys';
import { purgeStoreFiles } from '@/lib/store/client/purge';
import { takeNotice } from '@/lib/stored-record';
import { purgeSignedOutData } from '@/lib/sign-out-cleanup';
import { OWNER_LOCK } from '@/lib/store/worker/protocol';
import type { ComposerDraftData } from '@/components/email/email-composer';
import { HELLO_SALT_BYTES, importLockKey, LOCK_LAYER, lockLayer, mainProof, ObviousPinError, pinIsObvious, pinLongEnough, randomBytes, SHELL_LAYER, ShortPinError } from './crypto';
import { watchIdle } from './idle';
import { createPasskey, passkeyPrf, PasskeyNoPrfError } from './passkey';
import { appLockHelloAllowed, appLockRequired, effectiveTimeout, onLockPolicyChange, pinMinLength } from './policy';
import { reloadSealedStores, restoreSealedStorage, scrubBrowserStorage } from './scrub';
import { shellControls, shellHasWrap, shellUnwrapCall, shellWrapCall, resetShellForTests } from './shell';
import { clearPendingCookies, markCookiesToClear, rememberMainProof, requireFreshLogin } from './sign-out';
import {
  APP_LOCK_CHANNEL,
  APP_LOCK_HOLDER,
  APP_LOCK_KEY,
  DEFAULT_TIMEOUT_MINUTES,
  headScriptFoundNoVault,
  isAppLockedNow,
  postAppLockMessage,
  readAppLockFile,
  setLockedHere,
  writeAppLockFile,
  type AppLockFile,
  type AppLockMessage,
  type AppLockUntil,
} from './state';
import {
  addVaultHello,
  addVaultPrf,
  clearVaultPrevious,
  createVault,
  deleteVault,
  openSealedDrafts,
  openVaultPrevious,
  openVaultWithHello,
  openVaultWithPin,
  openVaultWithPrf,
  readVault,
  removeVaultHello,
  removeVaultPrf,
  rotateVaultKey,
  classicalSealNoticeDue,
  clearClassicalSeal,
  sealDraft,
  SealingCodeMissingError,
  xwingRowsLeft,
  upgradeVaultSealing,
  vaultExists,
  PIN_CHANGE_CODE_WAIT_MS,
} from './vault';
import { preloadSealing, waitForSealing, whenSealingLoaded } from './sealing-code';
import { isVaultBusy } from './vault-lock';
import { createListeners } from '@/lib/listeners';

export type AppLockPhase =
  /** Off, or on and unlocked. */
  | 'open'
  /** On, and this tab asks whether another tab holds the key. */
  | 'checking'
  /** An organisation requires it and no PIN exists yet. */
  | 'setup'
  /** On its way to the lock screen: saving, closing. */
  | 'locking'
  | 'locked'
  /** Locked, in a page that couldn't reload: the app is gone from the screen. */
  | 'locked-stay';

/** Long enough for a draft save, and for a send under way to end. The screen is covered by then. */
const LOCK_FLUSH_MS = 15_000;
const STORE_CLOSE_MS = 5_000;
const OWNER_WAIT_MS = 5_000;
const HOLDER_WAIT_MS = 1_500;
const RELOAD_PROBE_MS = 2_000;
/** How long a start without the lock file holds the page for the look at the vault. */
const VAULT_LOOK_MS = 1_500;
/** Locked on a page that couldn't reload: how often it tries again. Only the server may have been down. */
export const STAY_RETRY_MS = 30_000;
/** How long a forgotten PIN waits for the sign-out, on top of the cookies' own wait. Nothing depends on it by then. */
const FORGET_LOGOUT_MS = 5_000;
const DRAFTS_SAVED_KEY = 'bulwark-app-lock-drafts-saved';
/** The lock came before an editor confirmed its document. No name: this is readable while locked. */
const DOCUMENT_UNCONFIRMED_KEY = 'bulwark-app-lock-document-unconfirmed';

let booted = false;
let phase: AppLockPhase = 'open';
const listeners = createListeners();
let hold: { promise: Promise<void>; release: () => void } | null = null;

/** Only ever in this tab's memory. Can't be read back out. */
let heldKey: CryptoKey | null = null;
let releaseHolder: (() => void) | null = null;
let holderWatch: AbortController | null = null;
let stopIdle: (() => void) | null = null;
let stopStay: (() => void) | null = null;
/** Setting up right now: the vault this tab just wrote says nothing about a lost file. */
let enabling = false;
/** Main's wrap for the keys, when it has a real one. Known once asked: unlocking and enabling ask first. */
let shellWraps = false;
let shellAsked = false;

/** See lib/app-lock/shell.ts. Taken in the first render, before any frame exists. */
const desktopControls = shellControls;

function setPhase(next: AppLockPhase): void {
  if (phase === next) return;
  phase = next;
  listeners.notify();
}

export function getAppLockPhase(): AppLockPhase {
  return phase;
}

export const subscribeAppLockPhase = listeners.subscribe;

function newHold(): { promise: Promise<void>; release: () => void } {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** While this is pending, the app under the gate doesn't hydrate. */
export function appLockHold(): Promise<void> | null {
  return hold?.promise ?? null;
}

function markDocument(locked: boolean): void {
  if (typeof document === 'undefined') return;
  if (locked) document.documentElement.setAttribute('data-app-locked', '');
  else document.documentElement.removeAttribute('data-app-locked');
}

function hasAccounts(): boolean {
  try {
    const parsed = JSON.parse(localStorage.getItem('account-registry') ?? 'null') as { state?: { accounts?: unknown[] } } | null;
    return (parsed?.state?.accounts?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

function setupNeeded(): boolean {
  return !readAppLockFile().on && appLockRequired() && hasAccounts();
}

/**
 * Decides this tab's start, synchronously, in the first client render. A tab that
 * finds the lock on doesn't start the app until it knows a tab holds the key.
 */
export function bootAppLock(): void {
  if (booted || typeof window === 'undefined' || IS_LITE) return;
  booted = true;
  setAppLockCheck(isAppLockedNow);
  // Before anything can open the store: the app may ask for it before offline mode has loaded.
  configureStoreKeys({ keyLayers: storeKeyLayers, onKeyLocked: onStoreKeyMissing });
  desktopControls();
  const file = readAppLockFile();
  if (file.on) {
    // The X-Wing code from the start: a lock never waits for it (lib/app-lock/vault.ts).
    void preloadSealing();
    // This tab just enabled the lock and already holds the key: don't hold or
    // unmount the app for a startup check (#2524).
    if (heldKey && !file.locked) {
      setLockedHere(false);
      markDocument(false);
      return;
    }
    setLockedHere(true);
    hold = newHold();
    if (file.locked) {
      phase = 'locked';
      tellDesktopLocked();
      startScrub = scrubBrowserStorage({ waitForCodeMs: STARTUP_CODE_WAIT_MS }).catch(() => {});
    } else {
      phase = 'checking';
      void settleCheck();
    }
    return;
  }
  markDocument(false);
  void clearOrphanedDesktopLock();
  // The look already came back empty: nothing to hold back for.
  if (headScriptFoundNoVault() && !setupNeeded()) return;
  hold = newHold();
  if (setupNeeded()) {
    phase = 'setup';
  } else {
    setLockedHere(true);
    phase = 'checking';
  }
  void settleNoFile();
}

/**
 * Main keeps a lock and there is no vault for it: a same-origin plugin frame enrolled one, or
 * this profile's storage went. Nothing here could ever prove it, so tray, toasts and titles would
 * stay blank for good. No page can lift main's lock on its word, so main asks the user.
 */
async function clearOrphanedDesktopLock(): Promise<void> {
  const member = getDesktopBridge()?.appLock;
  if (!member?.clearOrphan) return;
  const status = await member.status().catch(() => null);
  if (!status?.enrolled || await vaultExists() || enabling || readAppLockFile().on) return;
  await member.clearOrphan().catch(() => false);
}

function lockedFromNow(): void {
  writeAppLockFile({ ...readAppLockFile(), on: true, locked: true });
  setLockedHere(true);
  markDocument(true);
  hold ??= newHold();
  tellDesktopLocked();
  tellServiceWorker('locked');
  startScrub = scrubBrowserStorage({ waitForCodeMs: STARTUP_CODE_WAIT_MS }).catch(() => {});
  setPhase('locked');
}

/**
 * No file says the lock is on. Most often that's the truth, and this takes one look at
 * IndexedDB. But the file can go on its own (a cleared site setting, an extension, someone
 * at the keyboard), and the vault is what really decides: it holds the key the store's
 * keys depend on. A look that takes too long lets the page go on, and locks it if it ends in a vault.
 */
async function settleNoFile(): Promise<void> {
  const looking = vaultExists();
  let waited = false;
  const found = await Promise.race([
    looking,
    new Promise<boolean>((resolve) => setTimeout(() => {
      waited = true;
      resolve(false);
    }, VAULT_LOOK_MS)),
  ]);
  if (readAppLockFile().on) {
    // Another tab turned it on meanwhile.
    if (phase === 'checking') void settleCheck();
    return;
  }
  if (found && !enabling) {
    lockedFromNow();
    return;
  }
  if (phase === 'checking') {
    setLockedHere(false);
    const next = setupNeeded() ? 'setup' : 'open';
    const held = next === 'open' ? hold : null;
    if (next === 'open') hold = null;
    setPhase(next);
    tellServiceWorker('off');
    held?.release();
  }
  if (waited) {
    void looking.then((late) => {
      if (late && !enabling && !readAppLockFile().on) void lockLate();
    });
  }
}

async function lockLate(): Promise<void> {
  writeAppLockFile({ ...readAppLockFile(), on: true, locked: true });
  postAppLockMessage({ type: 'lock' });
  await applyLockHere();
}

async function holderAlive(): Promise<boolean> {
  if (!navigator.locks?.query) return false;
  try {
    const { held } = await navigator.locks.query();
    return (held ?? []).some((lock) => lock.name === APP_LOCK_HOLDER);
  } catch {
    return false;
  }
}

async function desktopSaysLocked(): Promise<boolean> {
  const member = getDesktopBridge()?.appLock;
  if (!member) return false;
  try {
    return (await member.status()).locked;
  } catch {
    return true;
  }
}

async function settleCheck(): Promise<void> {
  if (phase !== 'checking') return;
  const open = await holderAlive() && !(await desktopSaysLocked());
  // Locked or opened by another word while this waited: that one counts.
  if (phase !== 'checking') return;
  if (open && !readAppLockFile().locked) {
    openUp();
    return;
  }
  // Nobody holds the key: a crash, or the browser was closed without saying so.
  lockedFromNow();
}

/** Main's gate, and the OS integration's own state: tray, jump list and toasts (the shell's os-hub.ts). */
function tellDesktopLocked(): void {
  desktopControls()?.lock();
  getDesktopBridge()?.os?.setLocked(true);
}

/**
 * The service worker shows push notifications with no page around. Kept across its restarts.
 * Stamped with the time it's sent: a word that reaches the worker after a later one (through
 * `ready` while the page had no controller yet, say) doesn't count.
 */
function tellServiceWorker(state: 'locked' | 'unlocked' | 'off'): void {
  try {
    const message = { type: 'app-lock', state, at: Date.now() };
    const worker = navigator.serviceWorker;
    if (!worker) return;
    if (worker.controller) worker.controller.postMessage(message);
    else void worker.ready.then((registration) => registration.active?.postMessage(message));
  } catch {
    // No service worker, no push notifications.
  }
}

/**
 * What this tab knows of the lock now, for the service worker. "Off" too: the worker
 * takes a state it doesn't have for locked once the lock was on. A wipe tells it the
 * same way (lib/offline/device-wipe.ts).
 */
function tellServiceWorkerAppLock(): void {
  if (!readAppLockFile().on) tellServiceWorker('off');
  else tellServiceWorker(isAppLockedNow() ? 'locked' : 'unlocked');
}

function startIdle(): void {
  stopIdle?.();
  const file = readAppLockFile();
  if (!file.on) {
    stopIdle = null;
    return;
  }
  stopIdle = watchIdle({
    timeoutMs: timeoutMsNow,
    onIdle: () => lockOnItsOwn('idle'),
  });
}

/** Read on every check, so a change in settings reaches every window's watcher. */
function timeoutMsNow(): number {
  const file = readAppLockFile();
  const timeout = effectiveTimeout(file.timeoutMinutes, file.until);
  return timeout.until ? Infinity : timeout.minutes * 60_000;
}

/**
 * A tab with no key watches for the one that has it to go. The request waits as long
 * as the holder lives. Being granted means it's gone.
 */
function watchHolder(): void {
  holderWatch?.abort();
  holderWatch = null;
  if (!navigator.locks?.request || releaseHolder) return;
  const watch = new AbortController();
  holderWatch = watch;
  void navigator.locks.request(APP_LOCK_HOLDER, { signal: watch.signal }, () => {
    if (heldKey) return keepHolder();
    if (readAppLockFile().on && !readAppLockFile().locked) lockOnItsOwn('the tab with the key went');
    return undefined;
  }).catch(() => {});
}

function keepHolder(): Promise<void> {
  return new Promise<void>((resolve) => {
    releaseHolder = resolve;
  });
}

async function becomeHolder(): Promise<void> {
  holderWatch?.abort();
  holderWatch = null;
  if (releaseHolder || !navigator.locks?.request) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, HOLDER_WAIT_MS);
    void navigator.locks.request(APP_LOCK_HOLDER, () => {
      clearTimeout(timer);
      resolve();
      return keepHolder();
    }).catch(() => resolve());
  });
}

function dropKey(): void {
  heldKey = null;
  rememberMainProof(null);
  releaseHolder?.();
  releaseHolder = null;
}

/** The app starts, or goes on, in this tab. */
function openUp(): void {
  stopStay?.();
  setLockedHere(false);
  markDocument(false);
  const held = hold;
  hold = null;
  setPhase('open');
  startIdle();
  if (readAppLockFile().on) {
    if (!heldKey) watchHolder();
    // The worker counts the app as unlocked only while a tab that said so is open.
    tellServiceWorker('unlocked');
    // Locking seals what can't stay in plain storage, with code that loads on demand (lib/pqc). Loaded
    // while the app is open and kept, so a lock needs no network; a lock that finds it missing seals
    // with P-256 instead (lib/app-lock/vault.ts).
    void preloadSealing();
  }
  held?.release();
}

/** A lock sealed with P-256 for want of the X-Wing code; the main window's unlock after it says so. */
let classicalSealNotice = false;

/**
 * How long the lock at a start waits for the X-Wing code before it seals: nothing else is loaded
 * yet, and the values have been on disk in plain since the browser closed, so a moment more costs
 * nothing. A lock of a running page never waits.
 */
const STARTUP_CODE_WAIT_MS = 2_000;

/**
 * Bumped when a lock starts and when an unlock starts. Work an unlock began goes on after an await
 * only while this is still its number and the tab still holds its key: a lock in between stops it.
 */
let unlockEpoch = 0;

/**
 * The scrub of the lock at a start, which may wait a moment for the sealing code. An unlock waits
 * for it before it puts anything back: a value the scrub seals after the restore would go missing
 * from storage until the next unlock.
 */
let startScrub: Promise<void> = Promise.resolve();

function stillOpenWith(key: CryptoKey, epoch: number): () => boolean {
  return () => heldKey === key && unlockEpoch === epoch;
}

/** True when the notice is due. The vault keeps it until classicalSealNoticeShown(). */
export function takeClassicalSealNotice(): boolean {
  const due = classicalSealNotice;
  classicalSealNotice = false;
  return due;
}

/** The notice was on screen: it isn't due again. */
export async function classicalSealNoticeShown(): Promise<void> {
  await clearClassicalSeal().catch(() => {});
}

/**
 * Once the X-Wing code is here, with this tab still unlocked under the same key: a vault without an
 * X-Wing key gets one, and X-Wing rows the unlock had to leave are opened now.
 */
function whenSealingArrives(key: CryptoKey, openRows: boolean, epoch: number): void {
  const current = stillOpenWith(key, epoch);
  void preloadSealing();
  void whenSealingLoaded().then(async () => {
    if (!current() || phase !== 'open') return;
    await upgradeVaultSealing(key).catch(() => {});
    if (!openRows || !current()) return;
    await restoreSealedStorage(key, current, { late: true });
    if (!current()) return;
    await reloadSealedStores();
    if (!current()) return;
    // The windows that are open already read their stores again.
    postAppLockMessage({ type: 'unlocked' });
    await deliverSealedDrafts(key, current);
  });
}

// ---- Locking ----

/** When this tab last saw an unlock, its own or another window's. 0: none since it started. */
let unlockedAt = 0;
/** A lock this soon after an unlock is a bug somewhere, whoever asked for it. */
const RELOCK_ERROR_MS = 1_000;

function noteUnlocked(): void {
  unlockedAt = Date.now();
}

/**
 * A lock the app decides on by itself: the idle timeout, the tab with the key gone, a store key
 * this tab can't open. Within the timeout after an unlock none of them can be right: the user was
 * just here. A bug in one would lock again after every unlock, and nobody could get back in. So
 * they wait out the timeout; the user's own lock (the menu, the tray, settings, the screen
 * locking) always goes through.
 */
function lockOnItsOwn(cause: string): void {
  const since = Date.now() - unlockedAt;
  // With no timeout, the default's worth of time.
  const timeout = timeoutMsNow();
  const grace = Number.isFinite(timeout) ? timeout : DEFAULT_TIMEOUT_MINUTES * 60_000;
  if (unlockedAt > 0 && since < grace) {
    console.error(`[app-lock] Not locking again ${since} ms after an unlock: ${cause}`);
    return;
  }
  lockEverywhere();
}

/** Every window and tab. Safe to call at any time; it only ever makes things more locked. */
export function lockEverywhere(): void {
  const file = readAppLockFile();
  if (!file.on) return;
  writeAppLockFile({ ...file, locked: true });
  postAppLockMessage({ type: 'lock' });
  void applyLockHere();
}

async function saveComposers(): Promise<{ closing: boolean; saved: number }> {
  const snapshots = composeSnapshots();
  const flushed = await flushComposers(LOCK_FLUSH_MS);
  const after = composeSnapshots();
  let closing = false;
  let saved = 0;
  const trouble = flushed.failed > (flushed.documents?.length ?? 0) || flushed.timedOut;
  for (const snapshot of after) {
    const state = snapshot.state();
    const draft = snapshot.draft();
    if (trouble && state) {
      // Not on the server. Sealed, it waits for the lock key.
      await sealDraft(state).catch(() => {});
      if (snapshot.ownWindow) closing = true;
      continue;
    }
    if (draft) saved += 1;
    if (!snapshot.ownWindow) continue;
    if (draft) {
      // This window's address names no text of its own after a reload: it opens this draft.
      window.history.replaceState(window.history.state, '', restoreUrlFor(draft));
    } else {
      closing = true;
    }
  }
  if (flushed.documents?.length) {
    try {
      sessionStorage.setItem(DOCUMENT_UNCONFIRMED_KEY, '1');
    } catch {
      // Only the notice goes.
    }
  }
  if (snapshots.length > 0 && saved > 0) {
    try {
      sessionStorage.setItem(DRAFTS_SAVED_KEY, '1');
    } catch {
      // Only the notice goes.
    }
  }
  return { closing, saved };
}

/** A flush under way stops at its next item (lib/offline/flush.ts). This waits for that item. */
async function outboxAtRest(): Promise<void> {
  if (!navigator.locks?.query) return;
  const until = Date.now() + LOCK_FLUSH_MS;
  while (Date.now() < until) {
    const { held } = await navigator.locks.query();
    if (!(held ?? []).some((lock) => lock.name?.startsWith('bulwark-offline-flush:'))) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

let reloadSeam: (() => void) | null = null;

/**
 * In the desktop app in a new renderer process: what JS can't overwrite is only gone with the
 * process it's in, and a reload stays in the same one. A browser gives a page no such thing, so
 * there the old heap is unreachable, not gone.
 */
function reloadPage(): void {
  if (reloadSeam) {
    reloadSeam();
    return;
  }
  const replace = desktopControls()?.replaceRenderer;
  if (replace) replace();
  else window.location.reload();
}

/** Tests only: jsdom can't reload. */
export function setReloadForTests(run: (() => void) | null): void {
  reloadSeam = run;
}

/**
 * Whether a reload would land on a page. The service worker answers this as it would answer
 * the reload (public/sw.js), from its copy of the shell when offline, so a lock with no
 * network still clears memory. Only a page with neither stays where it is.
 */
async function pageReachable(): Promise<boolean> {
  try {
    const response = await fetch(window.location.href, {
      method: 'GET',
      cache: 'no-store',
      headers: { 'x-bulwark-reload-probe': '1' },
      signal: AbortSignal.timeout(RELOAD_PROBE_MS),
    });
    void response.body?.cancel().catch(() => {});
    return response.status < 500;
  } catch {
    return false;
  }
}

/** Off the screen now, out of memory as soon as a reload can land somewhere. */
function stayUntilReachable(): void {
  setPhase('locked-stay');
  const tryNow = () => {
    void pageReachable().then((reachable) => {
      if (reachable && isAppLockedNow() && phase === 'locked-stay') {
        stopStay?.();
        reloadPage();
      }
    });
  };
  const timer = setInterval(tryNow, STAY_RETRY_MS);
  window.addEventListener('online', tryNow);
  stopStay = () => {
    clearInterval(timer);
    window.removeEventListener('online', tryNow);
    stopStay = null;
  };
}

async function applyLockHere(): Promise<void> {
  // Whatever an unlock still has in flight stops here (stillOpenWith), one still behind the lock
  // screen included.
  unlockEpoch += 1;
  if (phase === 'locking' || phase === 'locked' || phase === 'locked-stay') return;
  const sinceUnlock = Date.now() - unlockedAt;
  if (unlockedAt > 0 && sinceUnlock < RELOCK_ERROR_MS) console.error(`[app-lock] Locked again ${sinceUnlock} ms after an unlock`);
  const wasRunning = phase === 'open';
  setLockedHere(true);
  markDocument(true);
  setPhase('locking');
  tellDesktopLocked();
  tellServiceWorker('locked');
  stopIdle?.();
  stopIdle = null;
  holderWatch?.abort();
  holderWatch = null;

  let closing = false;
  if (wasRunning) {
    try {
      ({ closing } = await saveComposers());
      await outboxAtRest();
    } catch {
      // The lock goes on: what's on screen is covered either way.
    }
    await scrubBrowserStorage();
  }
  await lockStore();
  dropKey();
  if (closing) closePopoutWindow();
  if (await pageReachable()) {
    reloadPage();
    return;
  }
  // The server is out of reach and there's no copy of the page: a reload would land on the
  // browser's error page, with no way to unlock.
  stayUntilReachable();
}

async function lockStore(): Promise<void> {
  try {
    await getStore().lock?.(STORE_CLOSE_MS);
  } catch {
    // Its worker is stopped either way.
  }
}

// ---- Unlocking ----

/**
 * Main has to agree before this tab opens: a page can't go on while main says locked. A no
 * on a good PIN means main lost its record or keeps one from before. Having the proof shows
 * the PIN was right, so it enrolls again. Main refuses that while it holds another lock, and
 * then only the user can let that one go, natively.
 */
async function proveToMain(proof: Uint8Array): Promise<void> {
  const member = getDesktopBridge()?.appLock;
  if (!member) return;
  if (await member.prove(proof).catch(() => false)) return;
  if (await member.enroll(proof).catch(() => false)) return;
  if (await member.forget().catch(() => false) && await member.enroll(proof).catch(() => false)) return;
  throw new Error('The desktop app stays locked');
}

async function askShell(): Promise<void> {
  const member = getDesktopBridge()?.appLock;
  shellWraps = member ? await shellHasWrap() : false;
  shellAsked = true;
}

/** An unlock stopped because the app locked again before it opened. The lock screen stays, usable. */
export class UnlockStoppedError extends Error {
  constructor() {
    super('Locked again during the unlock');
    this.name = 'UnlockStoppedError';
  }
}

async function holdAndOpen(raw: Uint8Array): Promise<void> {
  const epoch = ++unlockEpoch;
  try {
    const proof = await mainProof(raw);
    const key = await importLockKey(raw);
    await proveToMain(proof);
    // Locked again already: this unlock takes nothing.
    if (unlockEpoch !== epoch) throw new UnlockStoppedError();
    rememberMainProof(proof);
    heldKey = key;
  } finally {
    raw.fill(0);
  }
  const key = heldKey!;
  // After every await below: still this unlock, with this key (a lock in between stops it).
  const current = stillOpenWith(key, epoch);
  const stop = async (): Promise<never> => {
    await abandonUnlock(key);
    throw new UnlockStoppedError();
  };
  // Another tab holding the vault lock past its deadline doesn't keep anyone out: the steps that
  // need the vault are skipped once, and done in the background or at the next unlock.
  let vaultBusy = false;
  const vaultStep = async (run: () => Promise<unknown>): Promise<void> => {
    if (vaultBusy) return;
    await run().catch((error: unknown) => {
      if (isVaultBusy(error)) vaultBusy = true;
    });
  };
  await askShell();
  if (!current()) return stop();
  await becomeHolder();
  if (!current()) return stop();
  // Only with the code already here: an unlock never waits on the network.
  await vaultStep(() => upgradeVaultSealing(key));
  if (!current()) return stop();
  if (!isPopoutWindow()) {
    classicalSealNotice = await classicalSealNoticeDue().catch(() => false);
    if (!current()) return stop();
    // A first lock after an upgrade from a build before X-Wing (`no-key`) isn't worth a word.
    if (!classicalSealNotice) await vaultStep(() => clearClassicalSeal());
    if (!current()) return stop();
  }
  await moveFromPreviousKey(key, current, (tag) => vaultStep(() => clearVaultPrevious(tag)));
  if (!current()) return stop();
  await addLayerWhereMissing(key, current);
  if (!current()) return stop();
  await getStore().unlock?.(OWNER_WAIT_MS);
  if (!current()) return stop();
  // Before the app below starts, and before the others hear: they read it again when they do. In a
  // pop-out too: storage is every window's, and one opened later finds the app unlocked.
  await startScrub;
  if (!current()) return stop();
  if (!vaultBusy) vaultBusy = await restoreSealedStorage(key, current) === 'busy';
  if (!current()) return stop();
  await reloadSealedStores();
  if (!current()) return stop();
  writeAppLockFile({ ...readAppLockFile(), on: true, locked: false });
  noteUnlocked();
  postAppLockMessage({ type: 'unlocked' });
  openUp();
  // From here a lock is the lock's to handle: the app is open.
  if (!vaultBusy) await deliverSealedDrafts(key, current);
  if (!current()) return abandonUnlock(key);
  // A busy vault: what the unlock left waits for the vault in the background.
  whenSealingArrives(key, vaultBusy || await xwingRowsLeft().catch(() => false), epoch);
}

/**
 * An unlock that stopped because the app locked again before it opened: the store it opened and the
 * key it took go again, and the lock screen stays. One that had opened is the lock's to undo.
 */
async function abandonUnlock(key: CryptoKey): Promise<void> {
  if (heldKey !== key || (phase !== 'locked' && phase !== 'locked-stay') || !readAppLockFile().locked) return;
  await lockStore();
  if (heldKey === key) dropKey();
}

/** A pop-out is about to close and nothing listens for it with no main window: they wait for one. */
async function deliverSealedDrafts(key: CryptoKey, stillOpen: () => boolean): Promise<void> {
  if (isPopoutWindow()) return;
  try {
    // Kept before the rows come off the list: a failure in between costs a duplicate, never a draft.
    // Locked again meanwhile: nothing is kept and the rows stay sealed.
    await openSealedDrafts(key, (drafts) => {
      if (!stillOpen()) throw new Error('Locked again');
      for (const state of drafts) keepRescuedDraft(state as ComposerDraftData);
    });
  } catch {
    // They stay sealed for the next unlock.
  }
}

export async function unlockWithPin(pin: string): Promise<void> {
  await holdAndOpen(await openVaultWithPin(pin));
}

export async function unlockWithPasskey(): Promise<void> {
  const vault = await readVault();
  if (!vault?.prf) throw new PasskeyNoPrfError();
  const output = await passkeyPrf(vault.prf.credentialId, vault.prf.salt);
  if (!output) throw new PasskeyNoPrfError();
  await holdAndOpen(await openVaultWithPrf(output));
}

/** Touch ID. Main asks, and only hands over the key after a yes. */
export async function unlockWithOs(): Promise<boolean> {
  const member = desktopControls();
  if (!member) return false;
  const answer = await member.osUnlock();
  if (!answer.ok) return false;
  await holdAndOpen(new Uint8Array(answer.key));
  return true;
}

// ---- Windows Hello ----

/** Why Windows Hello said no, or couldn't be asked. The PIN works either way. */
export class HelloError extends Error {
  constructor(readonly reason: string) {
    super(`Windows Hello: ${reason}`);
    this.name = 'HelloError';
  }
}

export interface HelloState {
  /** The switch shows: the desktop app on Windows with Hello set up, the policy allows it, and the lock is on. */
  shown: boolean;
  /** Hello unlocks the app: there's a wrap here and main has the key credential for it. */
  on: boolean;
}

/**
 * Whether Hello can unlock, and whether it does. A wrap whose key credential main no longer has
 * (Hello was reset, the policy removed it) opens nothing, so it goes.
 */
export async function helloState(): Promise<HelloState> {
  const member = getDesktopBridge()?.appLock;
  const controls = desktopControls();
  if (!member || !controls?.helloEnroll || !controls.helloSign) return { shown: false, on: false };
  const status = await member.status().catch(() => null);
  const hello = status?.hello;
  if (!hello) return { shown: false, on: false };
  const vault = await readVault().catch(() => null);
  const allowed = hello.allowed && appLockHelloAllowed();
  if (vault?.hello && (!allowed || !hello.enrolled)) await removeVaultHello().catch(() => {});
  const shown = allowed && hello.available && Boolean(vault);
  return { shown, on: shown && Boolean(vault?.hello) && hello.enrolled };
}

/**
 * Turns Hello on: the PIN gives the lock key, main makes a key credential and signs its challenge
 * (Hello's prompt), and the lock key goes under a key from that signature.
 */
export async function enableHello(pin: string): Promise<void> {
  const controls = desktopControls();
  if (!controls?.helloEnroll || !appLockHelloAllowed()) throw new HelloError('unavailable');
  const raw = await openVaultWithPin(pin);
  try {
    const salt = randomBytes(HELLO_SALT_BYTES);
    const answer = await controls.helloEnroll(await mainProof(raw), salt);
    if (!answer.ok) throw new HelloError(answer.reason);
    try {
      await addVaultHello(raw, salt, answer.signature);
    } catch (error) {
      await controls.helloRemove?.().catch(() => {});
      throw error;
    } finally {
      answer.signature.fill(0);
    }
  } finally {
    raw.fill(0);
  }
}

/** Off: the wrap and the key credential both go. */
export async function disableHello(): Promise<void> {
  await removeVaultHello();
  await desktopControls()?.helloRemove?.().catch(() => {});
}

/**
 * The lock screen's way in with Hello. Main signs only while it's locked, and the page proves the
 * unlock with the lock key as after a PIN. A no from Hello costs no PIN try.
 */
export async function unlockWithHello(): Promise<void> {
  const controls = desktopControls();
  const vault = await readVault();
  if (!vault?.hello || !controls?.helloSign) throw new HelloError('missing');
  const answer = await controls.helloSign(vault.hello.salt);
  if (!answer.ok) {
    // Nothing will open this wrap again: Windows lost the key credential, or the policy took it.
    if (answer.reason === 'missing' || answer.reason === 'policy') await removeVaultHello().catch(() => {});
    throw new HelloError(answer.reason);
  }
  let raw: Uint8Array;
  try {
    raw = await openVaultWithHello(answer.signature);
  } catch {
    throw new HelloError('failed');
  } finally {
    answer.signature.fill(0);
  }
  await holdAndOpen(raw);
}

/** "Use PIN instead" while Hello's prompt is up. */
export function cancelHello(): void {
  desktopControls()?.helloCancel?.();
}

/** A policy forced Hello off: a wrap left here goes, as main deletes the key credential. */
async function dropHelloIfNotAllowed(): Promise<void> {
  if (appLockHelloAllowed()) return;
  if ((await readVault().catch(() => null))?.hello) await disableHello().catch(() => {});
}

/**
 * After a new lock key: Hello's prompt for a new wrap. A no turns Hello off, with its key
 * credential, and says so: nothing may stay that opens the old key. True when it's on again.
 */
async function redoHelloWrap(newRaw: Uint8Array, newProof: Uint8Array): Promise<boolean> {
  const controls = desktopControls();
  if (controls?.helloSign && appLockHelloAllowed()) {
    const salt = randomBytes(HELLO_SALT_BYTES);
    const answer = await controls.helloSign(salt, newProof).catch(() => null);
    if (answer?.ok) {
      try {
        await addVaultHello(newRaw, salt, answer.signature);
        return true;
      } catch {
        // Off, below.
      } finally {
        answer.signature.fill(0);
      }
    }
  }
  await controls?.helloRemove?.().catch(() => {});
  return false;
}

// ---- The account keys ----

/**
 * A store record made when the lock was off, or before a crash: it gets the layer now. Whatever
 * wraps it already has to come off to get at the key, and goes back on under the lock. One that
 * can't (a copied profile) doesn't keep the others shut, and the app says so.
 */
async function addLayerWhereMissing(key: CryptoKey, stillOpen: () => boolean = () => true): Promise<void> {
  const layer = lockLayer(key);
  const shell = shellLayer();
  const wanted = shell ? [shell, layer] : [layer];
  for (const record of await listAccountRecords().catch(() => [] as AccountRecord[])) {
    if (!stillOpen()) return;
    if (record.layers.join() === wanted.map((entry) => entry.name).join()) continue;
    await rewrapAccountKey(record.account, wanted, wanted).catch((error: unknown) => {
      console.warn('[app-lock] A record stays without the layer:', (error as Error)?.name);
      useOfflineStore.setState({ keyUnprotected: true });
    });
  }
}

/** Off again. The OS's layer stays: it's there with the lock off as well. */
async function removeLayerEverywhere(key: CryptoKey): Promise<void> {
  const layer = lockLayer(key);
  const shell = shellLayer();
  for (const record of await listAccountRecords().catch(() => [] as AccountRecord[])) {
    if (record.layers.includes(LOCK_LAYER)) await rewrapAccountKey(record.account, shell ? [shell, layer] : [layer], shell ? [shell] : []);
  }
}

/** A busy vault leaves the key before for the next unlock to clear: the PIN change itself is done. */
async function clearPreviousUnlessBusy(tag: string): Promise<void> {
  await clearVaultPrevious(tag).catch((error: unknown) => {
    if (!isVaultBusy(error)) throw error;
  });
}

/** A changed PIN made a new lock key. Every store key moves over before the old one goes. */
async function moveFromPreviousKey(key: CryptoKey, stillOpen: () => boolean, clear: (tag: string) => Promise<void> = clearPreviousUnlessBusy): Promise<void> {
  const previous = await openVaultPrevious(key).catch(() => null);
  if (!previous) return;
  if (!stillOpen()) {
    previous.raw.fill(0);
    return;
  }
  const oldKey = await importLockKey(previous.raw);
  previous.raw.fill(0);
  const shell = shellLayer();
  const layers = (lock: CryptoKey) => (shell ? [shell, lockLayer(lock)] : [lockLayer(lock)]);
  let allMoved = true;
  for (const record of await listAccountRecords().catch(() => [] as AccountRecord[])) {
    // Locked meanwhile: the rest, and the old key's removal, wait for the next unlock.
    if (!stillOpen()) return;
    if (!record.layers.includes(LOCK_LAYER)) continue;
    try {
      await rewrapAccountKey(record.account, layers(oldKey), layers(key), { rekey: true });
    } catch {
      // Under the new key already, from a try that stopped halfway? Then this goes through.
      await rewrapAccountKey(record.account, layers(key), layers(key), { rekey: true }).catch(() => {
        allMoved = false;
      });
    }
  }
  if (allMoved && stillOpen()) await clear(previous.tag);
}

/** The desktop's safeStorage around the database key (the build prompt's second layer), lock or no lock. */
function shellLayer(): WrapLayer | null {
  const wrap = shellWrapCall();
  const unwrap = shellUnwrapCall();
  if (!shellWraps || !wrap || !unwrap) return null;
  const through = async (run: (data: Uint8Array) => Promise<Uint8Array | null>, data: Uint8Array) => {
    const out = await run(data);
    if (!out) throw new StoreKeyLayerMissingError(SHELL_LAYER);
    return out;
  };
  return {
    name: SHELL_LAYER,
    wrap: (data) => through(wrap, data),
    unwrap: (data) => through(unwrap, data),
  };
}

/** What the store's key handling uses. Throws while this tab has no key, so nothing opens or gets written unwrapped. */
export function appLockKeyLayers(): readonly WrapLayer[] {
  const shell = shellLayer();
  if (!readAppLockFile().on) return shell ? [shell] : [];
  if (!heldKey) throw new StoreKeyLayerMissingError(LOCK_LAYER);
  return shell ? [shell, lockLayer(heldKey)] : [lockLayer(heldKey)];
}

/** The same, for a start that hasn't asked main yet whether it has a real key store. */
export async function storeKeyLayers(): Promise<readonly WrapLayer[]> {
  if (!shellAsked) await askShell();
  return appLockKeyLayers();
}

/** This tab inherited the store and has no key for it. */
export function onStoreKeyMissing(): void {
  lockOnItsOwn(heldKey ? 'the store asked for the key this tab holds' : 'this tab has the store and no key');
}

async function ownerIsElsewhere(): Promise<boolean> {
  if (!navigator.locks?.query) return false;
  const { held } = await navigator.locks.query();
  return (held ?? []).some((lock) => lock.name === OWNER_LOCK) && !getStore().ownsStoreHere?.();
}

// ---- Settings ----

export async function enableAppLock(pin: string): Promise<void> {
  enabling = true;
  try {
    await enable(pin);
  } finally {
    enabling = false;
  }
}

async function enable(pin: string): Promise<void> {
  if (!pinLongEnough(pin, pinMinLength())) throw new ShortPinError();
  const raw = await createVault(pin);
  const proof = await mainProof(raw);
  const member = getDesktopBridge()?.appLock;
  if (member && !(await member.enroll(proof))) {
    // Main still knows an earlier lock this profile lost. It asks the user natively.
    if (!(await member.forget()) || !(await member.enroll(proof))) {
      raw.fill(0);
      await deleteVault();
      throw new Error('The desktop app refused the lock');
    }
  }
  const key = await importLockKey(raw);
  raw.fill(0);
  heldKey = key;
  rememberMainProof(proof);
  await askShell();
  await becomeHolder();
  await addLayerWhereMissing(key);
  const file: AppLockFile = { ...readAppLockFile(), on: true, locked: false };
  writeAppLockFile(file);
  try {
    localStorage.removeItem('email-snapshot');
  } catch {
    // Storage blocked: there's no snapshot either.
  }
  noteUnlocked();
  postAppLockMessage({ type: 'enabled' });
  openUp();
  // A vault made without the X-Wing code here gets its key once the code has loaded.
  whenSealingArrives(key, false, unlockEpoch);
  // Another tab has the store open and no key for what comes next. Everyone starts over.
  if (await ownerIsElsewhere()) lockEverywhere();
  else void getStore().rekeyPending?.();
}

/** Off again. The PIN proves it's the owner of the lock, in this tab or any other. */
export async function disableAppLock(pin: string): Promise<void> {
  if (appLockRequired()) throw new Error('The organisation requires the app lock');
  const raw = await openVaultWithPin(pin);
  let key: CryptoKey;
  try {
    const proof = await mainProof(raw);
    await letMainGo(proof);
    key = await importLockKey(raw);
  } finally {
    raw.fill(0);
  }
  await askShell();
  await removeLayerEverywhere(key);
  await deleteVault();
  writeAppLockFile({ on: false, locked: false });
  postAppLockMessage({ type: 'off' });
  tellServiceWorker('off');
  afterOff();
}

/** A no means main keeps a lock from before this PIN. Only the user can let that go, natively. */
async function letMainGo(proof: Uint8Array): Promise<void> {
  const member = getDesktopBridge()?.appLock;
  if (!member || await member.disable(proof).catch(() => false)) return;
  const status = await member.status().catch(() => null);
  if (status && !status.enrolled) return;
  if (!(await member.forget().catch(() => false))) throw new Error('The desktop app keeps the lock');
}

function afterOff(): void {
  stopStay?.();
  stopIdle?.();
  stopIdle = null;
  holderWatch?.abort();
  holderWatch = null;
  dropKey();
  setLockedHere(false);
  markDocument(false);
  const held = hold;
  hold = null;
  setPhase('open');
  held?.release();
}

/**
 * A new PIN takes a new lock key and, in the background, new store keys: the old PIN's record can
 * stay in the browser's files, and must not open anything any more. Main hears first, so that
 * wherever this stops the vault can still be opened. `reenroll`: the passkey and the OS's unlock
 * held the old key, and have to be set up again. Windows Hello is asked for a new wrap at once;
 * `helloOff` says it said no and is off now.
 */
export async function changeAppLockPin(currentPin: string, newPin: string): Promise<{ reenroll: boolean; helloOff: boolean }> {
  if (!pinLongEnough(newPin, pinMinLength())) throw new ShortPinError();
  if (pinIsObvious(newPin)) throw new ObviousPinError();
  const member = getDesktopBridge()?.appLock;
  const before = await readVault();
  const hadOther = Boolean(before?.prf) || Boolean((await member?.status().catch(() => null))?.osEnrolled);
  const hadHello = Boolean(before?.hello);
  // The new sealing keys need the X-Wing code: without it nothing changes, main included.
  if (!(await waitForSealing(PIN_CHANGE_CODE_WAIT_MS))) throw new SealingCodeMissingError();
  const oldRaw = await openVaultWithPin(currentPin);
  const newRaw = randomBytes(32);
  try {
    const hadKey = heldKey !== null;
    const epoch = unlockEpoch;
    // Locked meanwhile: the new key stays out of this tab, and the next unlock finishes the move.
    const stillOpen = () => !hadKey || (unlockEpoch === epoch && heldKey !== null);
    const newProof = await mainProof(newRaw);
    const oldProof = await mainProof(oldRaw);
    if (member) {
      await letMainGo(oldProof);
      if (!(await member.enroll(newProof))) {
        await member.enroll(oldProof).catch(() => false);
        throw new Error('The desktop app refused the lock');
      }
    }
    try {
      await rotateVaultKey(newPin, oldRaw, newRaw);
    } catch (error) {
      // All or nothing: main goes back to the lock key the vault still has.
      if (member) {
        await letMainGo(newProof).catch(() => {});
        await member.enroll(oldProof).catch(() => false);
      }
      throw error;
    }
    // Setting the new PIN went through main's count too.
    await member?.prove(newProof).catch(() => false);
    const helloOff = hadHello && !(await redoHelloWrap(newRaw, newProof));
    const key = await importLockKey(newRaw);
    await askShell();
    await moveFromPreviousKey(key, stillOpen);
    if (!hadKey) {
      // Another tab holds the old key: everyone starts over with the new one.
      lockEverywhere();
      return { reenroll: hadOther, helloOff };
    }
    if (!stillOpen()) return { reenroll: hadOther, helloOff };
    heldKey = key;
    rememberMainProof(newProof);
    void getStore().rekeyPending?.();
    return { reenroll: hadOther, helloOff };
  } finally {
    oldRaw.fill(0);
    newRaw.fill(0);
  }
}

/** Minutes without use, or a desktop event instead. */
export function setAppLockTimeout(choice: number | AppLockUntil): void {
  const { until: _until, ...file } = readAppLockFile();
  writeAppLockFile(typeof choice === 'number' ? { ...file, timeoutMinutes: choice } : { ...file, until: choice });
  // Main locks on the screen lock by itself. A shell that can't be told keeps doing that.
  void desktopControls()?.setScreenLock?.(choice !== 'session').catch(() => {});
}

/** The desktop events this shell can lock on instead of a timeout. None in a browser. */
export function appLockUntilChoices(): AppLockUntil[] {
  const bridge = getDesktopBridge();
  if (!bridge?.appLock) return [];
  // Linux tells Electron nothing when the screen locks, so main never locks on it there.
  if (bridge.platform === 'linux') return ['session'];
  return desktopControls()?.setScreenLock ? ['screen', 'session'] : ['screen'];
}

export async function addPasskey(pin: string, appName: string): Promise<void> {
  const passkey = await createPasskey(appName);
  const raw = await openVaultWithPin(pin);
  try {
    await addVaultPrf(raw, passkey.credentialId, passkey.salt, passkey.prfOutput);
  } finally {
    raw.fill(0);
  }
}

export function removePasskey(): Promise<void> {
  return removeVaultPrf();
}

export async function hasPasskey(): Promise<boolean> {
  return Boolean((await readVault())?.prf);
}

export async function addOsUnlock(pin: string): Promise<boolean> {
  const member = getDesktopBridge()?.appLock;
  if (!member) return false;
  const raw = await openVaultWithPin(pin);
  try {
    return await member.osEnroll(await mainProof(raw), raw);
  } finally {
    raw.fill(0);
  }
}

let leaveSeam: (() => void) | null = null;

/** Tests only: jsdom can't navigate. */
export function setLeaveForTests(run: (() => void) | null): void {
  leaveSeam = run;
}

function leaveForLogin(): void {
  if (leaveSeam) leaveSeam();
  else window.location.replace(new URL(process.env.NEXT_PUBLIC_BASE_PATH || '/', window.location.origin).href);
}

/** The keys, for sure: with them gone the store's files can't be read, and no record is left wanting the vault. */
async function removeAccountKeys(): Promise<boolean> {
  await purgeStoreFiles().catch(() => {});
  const left = await listAccountRecords(true).catch(() => [] as AccountRecord[]);
  for (const record of left) await forgetAccountKey(record.account).catch(() => {});
  return left.length === 0 || (await listAccountRecords(true).catch(() => left)).length === 0;
}

/**
 * The way out when the PIN is gone: all local data, and every login on this device. The
 * server keeps everything except what waited in the outbox here.
 *
 * In an order that doesn't depend on the server. The registry and the keys go first, with
 * no network, and the lock stays up meanwhile, so wherever this stops nobody is signed in
 * without a PIN and no record wants a vault that's gone. The lock lifts last. Only then the
 * sign-out, which needs the server and may hang: nothing waits for it beyond its time.
 *
 * What it leaves: the HttpOnly cookies when the server is out of reach, under a mark the
 * start-up clears first (lib/app-lock/sign-out.ts). And the identity provider's session,
 * which stays open: the next login asks the provider for a real one.
 *
 * `cancelled`: the user said no to the desktop app's own question, and nothing was touched.
 * `failed`: the keys wouldn't go, and the lock stays.
 */
export async function forgetEverything(): Promise<'done' | 'cancelled' | 'failed'> {
  const member = getDesktopBridge()?.appLock;
  // Native: a page's word alone can't lift the desktop's lock.
  if (member && !(await member.forget())) return 'cancelled';
  markCookiesToClear();
  requireFreshLogin();
  markSignedOut();
  const { forgetDeviceRows } = await import('@/lib/offline/device-wipe');
  await forgetDeviceRows().catch(() => {});
  const { useAccountStore } = await import('@/stores/account-store');
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null } as never);
  try {
    localStorage.removeItem('account-registry');
  } catch {
    // Storage blocked: nothing was kept there either.
  }
  if (!(await removeAccountKeys())) return 'failed';
  purgeSignedOutData({ keepAppLock: true });

  await deleteVault();
  writeAppLockFile({ on: false, locked: false });
  postAppLockMessage({ type: 'off' });
  tellServiceWorker('off');
  rememberMainProof(null);

  const { useAuthStore } = await import('@/stores/auth-store');
  await Promise.race([
    Promise.resolve().then(() => useAuthStore.getState().logoutAll({ endProviderSession: false })).catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, FORGET_LOGOUT_MS)),
  ]);
  await clearPendingCookies();
  // This tab stays behind its lock screen until the new page: nothing of the app starts here.
  leaveForLogin();
  return 'done';
}

/** A saved draft's notice, once, after the lock that saved it. */
export function takeDraftsSavedNotice(): boolean {
  return takeNotice(DRAFTS_SAVED_KEY);
}

/** Once, after a lock that couldn't wait for a document to be saved. */
export function takeDocumentUnconfirmedNotice(): boolean {
  return takeNotice(DOCUMENT_UNCONFIRMED_KEY);
}

// ---- The tab's life ----

function onMessage(message: AppLockMessage): void {
  switch (message.type) {
    case 'lock':
      void applyLockHere();
      break;
    case 'unlocked':
      if (phase === 'locked' || phase === 'checking' || phase === 'locked-stay') {
        // A lock that comes while this looks (applyLockHere counts it) keeps the tab shut.
        const epoch = unlockEpoch;
        const stillUnlocked = () => unlockEpoch === epoch && !readAppLockFile().locked;
        void desktopSaysLocked().then(async (locked) => {
          if (locked || !stillUnlocked()) return;
          await reloadSealedStores();
          if (!stillUnlocked()) return;
          noteUnlocked();
          openUp();
        });
      } else if (phase === 'open') {
        // Back in storage after this window opened (whenSealingArrives).
        void reloadSealedStores();
      }
      break;
    case 'enabled':
      if (phase === 'setup') {
        openUp();
        break;
      }
      startIdle();
      if (!heldKey) watchHolder();
      break;
    case 'off':
      afterOff();
      break;
    case 'main-ping':
      if (!isPopoutWindow()) postAppLockMessage({ type: 'main-pong' });
      break;
    case 'focus-main':
      if (!isPopoutWindow()) window.focus();
      break;
  }
}

/** Runs for as long as the tab does, above the part of the page that the lock holds back. */
export function startAppLock(): () => void {
  if (IS_LITE || typeof window === 'undefined') return () => {};
  bootAppLock();
  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(APP_LOCK_CHANNEL);
    channel.onmessage = (event: MessageEvent<AppLockMessage>) => onMessage(event.data);
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key !== APP_LOCK_KEY) return;
    const file = readAppLockFile();
    if (file.on && file.locked && phase === 'open') void applyLockHere();
  };
  window.addEventListener('storage', onStorage);
  const stopDesktop = getDesktopBridge()?.appLock?.onLockRequest(() => lockEverywhere());
  const reevaluate = () => {
    if (phase === 'open' && setupNeeded()) setPhase('setup');
    void dropHelloIfNotAllowed();
  };
  const stopPolicy = onLockPolicyChange(reevaluate);
  if (phase === 'open' && readAppLockFile().on) {
    startIdle();
    if (!heldKey) watchHolder();
  }
  // A tab still asking whether the lock holds tells the worker once it knows (openUp, lockedFromNow, settleNoFile).
  if (phase !== 'checking') tellServiceWorkerAppLock();
  if (readAppLockFile().on) void dropHelloIfNotAllowed();
  // A new worker that takes over has heard nothing from this tab yet.
  const onNewWorker = () => {
    if (phase !== 'checking') tellServiceWorkerAppLock();
  };
  const workers = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
  workers?.addEventListener?.('controllerchange', onNewWorker);
  return () => {
    channel?.close();
    workers?.removeEventListener?.('controllerchange', onNewWorker);
    window.removeEventListener('storage', onStorage);
    stopDesktop?.();
    stopPolicy();
    stopIdle?.();
    stopIdle = null;
  };
}

/** An account appeared in a tab that started with none: a required lock is due now. */
export function recheckAppLockSetup(): void {
  if (phase === 'open' && setupNeeded()) setPhase('setup');
}

/** Tests only. */
export function resetAppLockForTests(): void {
  booted = false;
  phase = 'open';
  hold = null;
  heldKey = null;
  releaseHolder = null;
  holderWatch = null;
  stopIdle?.();
  stopIdle = null;
  stopStay?.();
  resetShellForTests();
  configureStoreKeys(null);
  unlockedAt = 0;
  enabling = false;
  shellWraps = false;
  shellAsked = false;
  rememberMainProof(null);
  listeners.clear();
  setLockedHere(false);
}
