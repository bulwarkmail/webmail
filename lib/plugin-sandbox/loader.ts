// Iframe-based plugin loader. Replaces the blob-URL `import()` flow in
// `lib/plugin-loader.ts` with a postMessage-isolated sandbox.

import type { Disposable, InstalledPlugin } from '../plugin-types';
import { pluginStorage } from '../plugin-storage';
import {
  emailHooks, calendarHooks, calendarFormHooks, contactHooks, fileHooks,
  authHooks, settingsHooks, identityHooks, filterHooks,
  taskHooks, templateHooks, vacationHooks,
  uiHooks, themeHooks, toastHooks, dragDropHooks,
  keyboardHooks, appLifecycleHooks, accountSecurityHooks,
  sidebarAppHooks, avatarHooks, renderHooks, routerHooks,
  messageListTabHooks,
  removeAllPluginHooks,
} from '../plugin-hooks';
import { forgetGivenUpTakeOvers, pluginErrorTracker, setConfirmGatherer, setHookDialogGate } from '../plugin-hook-bus';
import { useMessageListTabsStore } from '@/stores/message-list-tabs-store';
import { frontMailView } from '@/stores/email/front-view';
import { openAnnouncementPending } from '@/stores/email/slices/selection';
import { emailToReadView } from '../plugin-projection';
import { verifyBundle } from './bundle-integrity';
import { readBundleRecord } from './bundle-record';
import { downloadManagedBundle, fetchFrameSignatures } from './bundle-fetch';
import { pinnedSigningKeys } from './pinned-signing-keys';
import { createBackgroundInstance, forEachInstance, snapshotRegionalSettings, type InitDoneInfo } from './host-bridge';
import { resolvePluginTier } from './tier';
import { privilegedFramePlace } from './frame-origin';
import { fetchConfig } from '@/hooks/use-config';
import { callError, register as registerActive, deregister as deregisterActive, all as allActiveEntries, get as getActive, subscribe as subscribeActive, type SlotOffer } from './registry';
import { cancelForPlugin, gatherConfirms, hasDialogFor, whenNoDialogFor } from './host-dialog';
import { registerShortcuts } from './shortcuts';
import { watchMailAccounts } from './mail-accounts-events';
import { mayOfferSlot, mayReceiveHookCall, mayRegisterHook, pluginHasPermission, slotPropsFor, userGrantsKey } from './permissions';
import { clampSlotHeight, isFillableSlot, isInlineSlot } from './slot-layout';
import { forgetSlotHeights } from './slot-heights';
import { forgetShouldShow } from './should-show-memory';
import { clearPluginActions, dropRememberedActions, restoreRememberedActions, setActionDispatcher, settleRememberedActions } from './actions';
import { clearPluginCheckers, setCheckerDispatcher } from './checkers';
import { clearDayLabels } from './day-labels';
import { clearPrintThemes } from './print-themes';
import { clearPluginListFilters } from './list-filters';
import { clearPluginPages } from './pages';
import { clearSectionTitle } from './section-titles';
import { clearSidePanel } from './side-panels';
import { closeNoticesFor } from './notices';
import { closePluginFilesOf } from './file-viewer';
import { cancelPluginProxyRequests } from './proxy-client';
import { closePluginEventStreams } from './event-streams';
import { cancelConnectFor } from './connect-dialog';
import { isHookHandedOver } from './host-features';
import { hookArgsFor, hookResultFor } from './hook-payload';
import { rememberDeclaredHooks, rememberedHooks } from '../plugin-send-guards';
import { HOOK_CATALOG } from '../plugin-hook-catalog';
import type { SlotName } from '../plugin-types';
import { PLUGIN_SERVER_REFUSED_ERROR, PLUGIN_UNCHECKED_ERRORS } from '../plugin-types';
import { PLUGIN_REFUSED_ERROR, pluginAllowed } from '../outgoing-hosts';
import { PLUGIN_POLICY_REFUSED_ERROR, pluginMayRunByDesktopPolicy } from '../desktop/policy';
import { thrownText } from '../error-message';
import { writeStoredJson } from '@/lib/stored-record';
import { SLOT_OFFERS_PREFIX } from './host-keys';
import { markPluginStart } from './perf-marks';
import { displayName } from './plugin-display';
import { withTimeout } from '@/lib/timeout';

// ─── Hook-bus lookup (one flat map for name → bus) ────────────

type AnyBus = { register: (pluginId: string, handler: (...args: unknown[]) => unknown, order?: number) => Disposable };

const HOOK_BUSES: Record<string, AnyBus> = Object.assign({},
  emailHooks, calendarHooks, calendarFormHooks, contactHooks, fileHooks,
  authHooks, settingsHooks, identityHooks, filterHooks,
  taskHooks, templateHooks, vacationHooks,
  uiHooks, themeHooks, toastHooks, dragDropHooks,
  keyboardHooks, appLifecycleHooks, accountSecurityHooks,
  sidebarAppHooks, avatarHooks, renderHooks, routerHooks,
  messageListTabHooks,
) as Record<string, AnyBus>;

// ─── Store accessor (status updates flow through the existing store) ──

type StoreAccessor = {
  setPluginStatus: (id: string, status: InstalledPlugin['status'], error?: string) => void;
  /** Turn a failing plugin off for good (until the user turns it on again). */
  markAutoDisabled?: (id: string) => void;
};
let storeAccessor: StoreAccessor | null = null;
export function setSandboxStoreAccessor(a: StoreAccessor): void { storeAccessor = a; }

// ─── Locale (kept in step with the app locale) ────────────────

let currentLocale = 'en';
let currentRegionalKey = '';

export function setSandboxLocale(locale: string): void {
  // Ignore empty/falsy values so a not-yet-seeded locale store can't clobber a
  // good locale back to '' - the initial 'en' default stands until the real
  // locale arrives via the store subscription.
  if (!locale) return;
  const reg = snapshotRegionalSettings(locale);
  const regKey = JSON.stringify(reg);
  const changed = locale !== currentLocale || regKey !== currentRegionalKey;
  currentLocale = locale;
  currentRegionalKey = regKey;
  // Background instances read `currentLocale` at load time; the slot-iframe
  // component reads this global at spawn time (plugin-iframe-slot.tsx). Keep
  // both in step from one place.
  (globalThis as unknown as { __APP_LOCALE__?: string }).__APP_LOCALE__ = locale;
  if (!changed) return;
  // Running plugins switch too: their slots re-render in the new language
  // and their onLocaleChange handlers run.
  forEachInstance(null, (instance) => instance.setLocale(locale, reg));
  void themeHooks.onLocaleChange.emit({ locale });
}

// ─── Bundle fetch ─────────────────────────────────────────────

async function readCachedBundle(plugin: InstalledPlugin): Promise<string | null> {
  try {
    return await pluginStorage.getCode(plugin.id);
  } catch (err) {
    // IndexedDB itself is unusable (some private modes, storage disabled). A
    // managed bundle can still be fetched and run from memory; a user upload
    // has no other copy, so surface the storage error for it.
    if (!plugin.managed) throw err;
    console.warn(`[plugin-sandbox] Could not read cached bundle for "${plugin.id}":`, err);
    return null;
  }
}

async function getBundleCode(plugin: InstalledPlugin): Promise<{ code: string; hash: string }> {
  // IndexedDB is the fast path: the store's server sync (managed plugins) and
  // the upload flow (user plugins) both populate it. It is per-browser though,
  // while a managed plugin's record travels with the server registry to every
  // user - so the record can exist without a local copy of the bundle: another
  // browser or profile, a private window, cleared site data, an evicted
  // IndexedDB (#636). Managed bundles are re-fetched from the server in that
  // case, signature- and hash-checked, and cached again. User-uploaded
  // bundles only ever existed in this browser, so reinstalling is the only
  // way back for those.
  // A build that pins its signing keys runs managed bundles only straight
  // from a verified download: the copy in IndexedDB may predate the pin
  // (pinned-signing-keys.ts). The browser's HTTP cache keeps a bundle under
  // its hash (bundle-fetch.ts bundleUrl), so this costs little.
  const cached = plugin.managed && pinnedSigningKeys() ? null : await readCachedBundle(plugin);
  if (cached) {
    try {
      return { code: cached, hash: await verifyBundle(cached, plugin.bundleHash) };
    } catch (err) {
      if (!plugin.managed) throw err;
      // Stale (sync updated the record but not the bytes) or corrupt copy; the
      // server has the canonical bytes, so try those before giving up.
      console.warn(`[plugin-sandbox] Cached bundle for "${plugin.id}" failed verification, re-downloading:`, err);
    }
  }
  if (!plugin.managed) {
    throw new Error(`No bundle in storage for plugin "${plugin.id}". Reinstall to populate.`);
  }

  const code = await downloadManagedBundle(plugin);
  const hash = await verifyBundle(code, plugin.bundleHash);
  try {
    await pluginStorage.saveCode(plugin.id, code);
  } catch (err) {
    // Caching is best effort - the plugin runs from the fetched bytes either way.
    console.warn(`[plugin-sandbox] Could not cache bundle for "${plugin.id}":`, err);
  }
  return { code, hash };
}

// ─── Slot offers from the last start ─────────────────────────

// A plugin's slots are fixed exports of its bundle. They used to be known
// only once its background frame had booted and run activate(), so a slot
// frame (a sidebar section, say) started ~1 s after the plugin did, behind
// it. The offers are kept per bundle hash, and a plugin started with the
// same verified bundle offers them right away; its frames then boot next to
// the background one. The real list replaces them when init is done. The
// record only says where to draw: the same permission filter applies and
// the frames run the same verified code. A changed bundle has another hash.
const readSlotOffers = (pluginId: string, hash: string) =>
  readBundleRecord(() => localStorage.getItem(SLOT_OFFERS_PREFIX + pluginId), { hash }, ({ slots }) =>
    Array.isArray(slots)
      ? slots.filter((o): o is InitDoneInfo['slots'][number] => !!o && typeof o === 'object' && typeof (o as { name?: unknown }).name === 'string')
      : null);

const writeSlotOffers = (pluginId: string, hash: string, slots: InitDoneInfo['slots']) =>
  writeStoredJson(SLOT_OFFERS_PREFIX + pluginId, { hash, slots });

/** Forget a plugin's remembered slots and their heights (it was removed). */
export function forgetSlotOffers(pluginId: string): void {
  try { localStorage.removeItem(SLOT_OFFERS_PREFIX + pluginId); } catch { /* ignore */ }
  forgetSlotHeights(pluginId);
  forgetShouldShow(pluginId);
}

/**
 * The slots a plugin's frame says it offers, as the host takes them. The
 * frame reports them, and the plugin's own code runs in that frame, so the
 * host decides: a slot needs its permission, one plugin offers a slot once
 * (later entries are ignored), and a frame fills its panel only in a slot
 * made for that (slot-layout.ts FILLABLE_SLOTS).
 */
function permittedOffers(plugin: InstalledPlugin, slots: InitDoneInfo['slots'], warn: boolean): SlotOffer[] {
  const out: SlotOffer[] = [];
  const seen = new Set<string>();
  for (const offer of Array.isArray(slots) ? slots : []) {
    if (!offer || typeof offer.name !== 'string') continue;
    if (!mayOfferSlot(plugin, offer.name)) {
      if (warn) console.warn(`[plugin-sandbox] Plugin "${plugin.id}" lacks the permission for slot "${offer.name}"; not rendered`);
      continue;
    }
    if (seen.has(offer.name)) {
      if (warn) console.warn(`[plugin-sandbox] Plugin "${plugin.id}" lists slot "${offer.name}" more than once; only the first is used`);
      continue;
    }
    seen.add(offer.name);
    const fill = offer.fill === true && isFillableSlot(offer.name);
    if (offer.fill === true && !fill && warn) {
      console.warn(`[plugin-sandbox] Plugin "${plugin.id}": slot "${offer.name}" can't fill its panel; it grows with its content`);
    }
    // A frame that fills its panel has the panel's height; elsewhere at most the slot's limit.
    const placeholder = fill || isInlineSlot(offer.name) ? null : clampSlotHeight(offer.placeholderHeight, offer.name);
    out.push({
      name: offer.name,
      order: typeof offer.order === 'number' && Number.isFinite(offer.order) ? offer.order : 100,
      hasShouldShow: offer.hasShouldShow === true,
      ...(fill ? { fill: true } : {}),
      ...(offer.startFolded === true ? { startFolded: true } : {}),
      ...(placeholder ? { placeholderHeight: placeholder } : {}),
    });
  }
  return out;
}

// ─── Load ─────────────────────────────────────────────────────

// Bound on how long the sandbox iframe may take to send back init-done.
// Without this a single misbehaving plugin can hang the whole load loop.
// 30s accommodates Next.js dev-mode per-iframe compile + SSR + hydrate on
// slower machines, while still catching truly stuck plugins.
const INIT_TIMEOUT_MS = 30_000;

class InitTimeoutError extends Error {}

const loading = new Map<string, Promise<void>>();
/** Turned off while starting: a start that timed out doesn't try again. */
const startsCancelled = new Set<string>();
/** What each start still running may use of the user's device, as its plugin record said (userGrantsKey). */
const startingWith = new Map<string, string>();
/** Plugins to start once the cancelled start before is done; turning one off takes it out. */
const startAfter = new Map<string, InstalledPlugin>();

/**
 * Start a plugin. Calling it again for a plugin that is running or still
 * starting does nothing: start-up and a force-enable sync used to both load
 * a plugin, leaving two background iframes whose hooks all fired twice.
 */
export function loadSandboxedPlugin(plugin: InstalledPlugin): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  // Before the registry: a plugin offering remembered slots is registered
  // while it is still starting.
  const pending = loading.get(plugin.id);
  if (pending) {
    // The user changed what it may use while it was starting: that start
    // goes on to its end and is dropped, then it starts with the new grants.
    if (startsCancelled.has(plugin.id) && startingWith.get(plugin.id) !== userGrantsKey(plugin)) {
      startAfter.set(plugin.id, plugin);
      return pending.catch(() => {}).then(() => {
        const next = startAfter.get(plugin.id);
        startAfter.delete(plugin.id);
        return next && loadSandboxedPlugin(next);
      });
    }
    // Turned on again: what failed before that doesn't count.
    if (startsCancelled.delete(plugin.id)) pluginErrorTracker.reset(plugin.id);
    return pending;
  }
  const existing = getActive(plugin.id);
  if (existing && !existing.failed) return Promise.resolve();
  // Failed last time: its slots only said so. Start it again.
  if (existing) deregisterActive(plugin.id);
  // Calls of the frame before that ended with it don't count against this one.
  pluginErrorTracker.reset(plugin.id);
  startingWith.set(plugin.id, userGrantsKey(plugin));
  const run = startSandboxedPlugin(plugin).finally(() => {
    loading.delete(plugin.id);
    startingWith.delete(plugin.id);
    startsCancelled.delete(plugin.id);
  });
  loading.set(plugin.id, run);
  return run;
}

/**
 * Turned off during a start with no remembered slots: unload found nothing
 * registered, so the frame is still up and the status still unset.
 */
function stopCancelledStart(pluginId: string, background: { destroy(): void } | null): void {
  try { background?.destroy(); } catch { /* ignore */ }
  storeAccessor?.setPluginStatus(pluginId, 'disabled');
}

async function startSandboxedPlugin(plugin: InstalledPlugin, retried = false): Promise<void> {
  // The server's last answer refused it, or this page couldn't check its signature
  // (plugin-store.ts stopRefusedPlugin, holdUncheckedPlugin).
  if (plugin.managed && (plugin.refusedByServer || plugin.signatureUnchecked)) {
    storeAccessor?.setPluginStatus(plugin.id, 'error', plugin.refusedByServer || !plugin.signatureUnchecked
      ? PLUGIN_SERVER_REFUSED_ERROR
      : PLUGIN_UNCHECKED_ERRORS[plugin.signatureUnchecked]);
    return;
  }
  // The device's OS policy. On an instance this is the only gate there is: the
  // instance's server knows nothing of this device's policy.
  if (!pluginMayRunByDesktopPolicy(plugin)) {
    storeAccessor?.setPluginStatus(plugin.id, 'error', PLUGIN_POLICY_REFUSED_ERROR);
    return;
  }
  // A plugin that declares network access doesn't start while third-party
  // traffic is off; the rest run (#903).
  if (!pluginAllowed(plugin)) {
    storeAccessor?.setPluginStatus(plugin.id, 'error', PLUGIN_REFUSED_ERROR);
    console.warn(`[plugin-sandbox] "${plugin.id}" not started: it declares network access and third-party traffic is off`);
    return;
  }

  let background: ReturnType<typeof createBackgroundInstance> | null = null;
  let wiring: HookWiring | null = null;
  let offeredEarly = false;
  try {
    // Decide the execution tier BEFORE creating any iframe. A refused privileged
    // request is a hard error (never silently downgraded to null-origin).
    const resolution = resolvePluginTier(plugin);
    if (resolution.tier === null) {
      storeAccessor?.setPluginStatus(plugin.id, 'error', resolution.error);
      console.error(`[plugin-sandbox] "${plugin.id}" tier refused: ${resolution.error}`);
      return;
    }
    const tier = resolution.tier;

    // A privileged frame loads from the plugin origin when one is set
    // (frame-origin.ts), and the setting comes with the config: read it
    // before the frame is created, so the frame is never placed by a guess.
    if (tier === 'privileged') {
      await fetchConfig();
      if (privilegedFramePlace().kind === 'none') {
        const error = 'Privileged plugins need the webmail to be opened by its host name, not by IP address';
        storeAccessor?.setPluginStatus(plugin.id, 'error', error);
        console.error(`[plugin-sandbox] "${plugin.id}" not started: ${error}`);
        return;
      }
    }

    markPluginStart(`bundle-read:${plugin.id}`);
    const { code, hash } = await getBundleCode(plugin);
    markPluginStart(`bundle-checked:${plugin.id}`);
    // A frame on the plugin origin checks the bundle itself before it runs it.
    const codeSignatures = tier === 'privileged' && privilegedFramePlace().kind === 'separate'
      ? await fetchFrameSignatures(plugin.id, plugin.bundleHash)
      : undefined;
    // Turned off before it had a frame: none is made.
    if (startsCancelled.has(plugin.id)) {
      stopCancelledStart(plugin.id, null);
      return;
    }
    background = createBackgroundInstance({
      plugin,
      code,
      codeSignatures,
      locale: currentLocale,
      tier,
    });

    // The plugin's hooks, from the moment its frame exists: those its last
    // start with this bundle declared at once, then those the frame declares
    // as soon as it has run the bundle, before activate() is done (wireHooks).
    wiring = wireHooks(plugin, background);
    wiring.wire(rememberedHooks({ ...plugin, bundleHash: hash }) ?? [], true);
    const wiringNow = wiring;
    const bgNow = background;
    void background.hooksDeclared.then((names) => {
      if (bgNow.closed) return;
      wiringNow.wire(names, false);
      wiringNow.keepOnly(names);
    }, () => {});

    restoreRememberedActions(plugin.id, displayName(plugin), hash);
    const remembered = readSlotOffers(plugin.id, hash);
    if (remembered && remembered.length > 0) {
      offeredEarly = true;
      registerActive({ plugin, code, bundleHash: hash, codeSignatures, tier, background, slotOffers: permittedOffers(plugin, remembered, false), hookDisposables: wiring.disposables });
    }

    // Wait for the background runtime to evaluate the bundle, register hooks,
    // and enumerate slots. Bounded so a stuck iframe doesn't hang activation.
    const bg = background;
    const info = await withTimeout(
      bg.initPromise,
      INIT_TIMEOUT_MS,
      () => new InitTimeoutError(`[plugin-sandbox] "${plugin.id}" init timed out after ${INIT_TIMEOUT_MS}ms`),
    );
    markPluginStart(`init-done:${plugin.id}`);
    if (startsCancelled.has(plugin.id)) {
      wiring.disposeAll();
      stopCancelledStart(plugin.id, bg);
      return;
    }

    // Hooks: those the frame declared (wired as soon as it ran the bundle).
    wiring.wire(info.hooks, false);
    wiring.keepOnly(info.hooks);
    const hookDisposables = wiring.disposables;

    // Install plugin-declared keyboard shortcuts. A shortcut sees every
    // key press outside text fields, so it needs ui:keyboard like the hooks.
    if ((info.shortcuts ?? []).length > 0) {
      if (pluginHasPermission(plugin, 'ui:keyboard')) {
        const shortcutDispose = registerShortcuts(bg, info.shortcuts ?? [], plugin);
        hookDisposables.push({ dispose: shortcutDispose });
      } else {
        console.warn(`[plugin-sandbox] Plugin "${plugin.id}" declares shortcuts without the ui:keyboard permission; not registered`);
      }
    }

    const slotOffers = permittedOffers(plugin, info.slots, true);
    writeSlotOffers(plugin.id, hash, info.slots);
    // Whether it checks mail before sending, for the next start (plugin-send-guards.ts).
    rememberDeclaredHooks(plugin, hash, info.hooks);

    registerActive({
      plugin,
      code,
      bundleHash: hash,
      codeSignatures,
      tier,
      background: bg,
      slotOffers,
      hookDisposables,
    });

    storeAccessor?.setPluginStatus(plugin.id, 'running');
    settleRememberedActions(plugin.id);

    // onEmailOpen fires when a message is selected. A plugin that starts
    // while one is already open (page load on a message URL, a plugin turned
    // on later) would otherwise not see it until the next one; one whose hook
    // was already wired when it opened has it (queued until the frame ran).
    const openHandler = wiring.openHandler();
    const openEmail = openHandler ? frontMailView().getState().selectedEmail : null;
    if (openHandler && openEmail && !wiring.sawOpen(openEmail.id) && !openAnnouncementPending(openEmail.id)) {
      Promise.resolve(openHandler(emailToReadView(openEmail))).catch((err) => pluginErrorTracker.record(plugin.id, err));
    }
    console.info(`[plugin-sandbox] "${plugin.id}" activated (hooks=${info.hooks.length}, slots=${info.slots.length})`);
  } catch (err) {
    // The hooks wired for this start go with it.
    wiring?.disposeAll();
    // Turned off while it was starting: unload took it down and has set the
    // status. A frame closed otherwise navigated away, which is an error.
    if (offeredEarly && background?.closed && getActive(plugin.id)?.background !== background) return;
    if (startsCancelled.has(plugin.id)) {
      stopCancelledStart(plugin.id, background);
      return;
    }
    // Offered from the last start: take the slots back down.
    const shown = background && getActive(plugin.id)?.background === background ? getActive(plugin.id) : undefined;
    if (shown) deregisterActive(plugin.id);
    // A busy machine can take longer than the limit to boot a frame, and the
    // plugin then stayed off until the next page load: its pages and buttons
    // missing. One more go; plugins start in parallel, so a plugin that
    // really hangs holds up nobody else.
    if (err instanceof InitTimeoutError && !retried && !startsCancelled.has(plugin.id)) {
      console.warn(`[plugin-sandbox] "${plugin.id}" took too long to start, trying once more`);
      try { background?.destroy(); } catch { /* ignore */ }
      return startSandboxedPlugin(plugin, true);
    }
    // Under a pin the loader downloads (getBundleCode), so a server key that
    // isn't pinned shows up here before the store's sync holds the plugin.
    const notPinned = ((err as { cause?: { name?: unknown } } | null)?.cause?.name) === 'SigningKeyNotPinnedError';
    const msg = notPinned ? PLUGIN_UNCHECKED_ERRORS['key-not-pinned'] : thrownText(err);
    dropRememberedActions(plugin.id);
    storeAccessor?.setPluginStatus(plugin.id, 'error', msg);
    console.error(`[plugin-sandbox] Failed to load "${plugin.id}":`, err);
    // Tear down the hung/failed iframe so it can't keep posting messages or
    // occupy DOM and resources after we've given up on it.
    if (background) {
      try { background.destroy(); } catch { /* ignore */ }
    }
    // Its slots from the last start don't vanish without a word: each draws
    // a line saying the plugin could not be shown (plugin-iframe-slot.tsx).
    if (shown) registerActive({ ...shown, hookDisposables: [], failed: msg });
  }
}

// ─── Hooks of a starting plugin ───────────────────────────────

/** How long a call of an observer hook waits for a starting plugin's frame before it is dropped. */
const QUEUED_HOOK_MS = 30_000;

interface HookWiring {
  /** Register proxies for these hooks (those already wired stay). `early`: from the last start, quietly. */
  wire(names: readonly string[], early: boolean): void;
  /** Take down the proxies of hooks not in `names`. */
  keepOnly(names: readonly string[]): void;
  /** Live list of the proxies' disposables, for the registry entry. */
  disposables: Disposable[];
  disposeAll(): void;
  /** The onEmailOpen proxy, if wired. */
  openHandler(): ((...args: unknown[]) => unknown) | null;
  /** Whether onEmailOpen was called for this message since the hook was wired. */
  sawOpen(emailId: string): boolean;
}

/**
 * A plugin's hooks on the host's buses, from the moment its background frame
 * exists. Hooks used to be registered when the frame said init-done, after
 * activate() resolved, so a plugin that waited for anything in activate()
 * missed what happened meanwhile (new mail, a reply-all right after the
 * start). Now the loader wires the hooks the last start with this bundle
 * declared at once, and the ones the frame declares as soon as it has run
 * the bundle (hooks-declared, before activate() is done).
 *
 * A call that comes before the frame can take it: an observer is queued and
 * delivered once it can (dropped after QUEUED_HOOK_MS); an intercept or a
 * takeover waits for it within the hook's own time limit, so the plugin
 * still gets its say; a transform goes on without it (a starting plugin
 * never holds a list or a message).
 */
function wireHooks(plugin: InstalledPlugin, bg: ReturnType<typeof createBackgroundInstance>): HookWiring {
  const wired = new Map<string, Disposable>();
  const disposables: Disposable[] = [];
  const opened = new Set<string>();
  let openProxy: ((...args: unknown[]) => unknown) | null = null;
  const pluginId = plugin.id;
  const drop = (name: string) => {
    const d = wired.get(name);
    if (!d) return;
    wired.delete(name);
    const i = disposables.indexOf(d);
    if (i >= 0) disposables.splice(i, 1);
    try { d.dispose(); } catch { /* gone */ }
    if (name === 'onEmailOpen') openProxy = null;
  };
  return {
    disposables,
    wire(names, early) {
      for (const hookName of names) {
        if (wired.has(hookName) || hookName.startsWith('shortcut:')) continue;
        // Not a bus: the host calls it directly for clicks on this plugin's own
        // actions (see setActionDispatcher below).
        if (hookName === 'onAction') continue;
        const bus = HOOK_BUSES[hookName];
        if (!bus) {
          if (!early) console.warn(`[plugin-sandbox] Plugin "${pluginId}" registered unknown hook "${hookName}"`);
          continue;
        }
        if (!mayRegisterHook(plugin, hookName)) {
          if (!early) console.warn(`[plugin-sandbox] Plugin "${pluginId}" lacks the permission for hook "${hookName}"; not registered`);
          continue;
        }
        const kind = (HOOK_CATALOG as Record<string, { kind?: string } | undefined>)[hookName]?.kind;
        // A transform from the last start would only be skipped until the
        // frame can answer, and its bus being non-empty already costs (the
        // list asks every row for badges): wired when the frame declares it.
        if (early && kind === 'transform') continue;
        // The bus records a failure once; recording it here too made the
        // three-strikes breaker trip on the second error.
        // While Bulwark does a retired plugin's job itself, that plugin's
        // hook is skipped: copies older than the release that steps back on
        // its own would ask twice (host-features.ts). Asked per call, so
        // turning the core switch off gives the plugin its hook back.
        // Parts of the arguments that need another permission are cut per
        // plugin (hook-payload.ts). A hook whose calls carry data of two kinds
        // (a reminder of an event or of a task) hands each call only to a
        // plugin with its permission.
        const deliver = (args: unknown[]) => Promise.resolve(bg.invokeHook(hookName, hookArgsFor(plugin, hookName, args)))
          .then((result) => hookResultFor(plugin, hookName, args, result))
          .catch((err: unknown) => { throw callError(pluginId, bg, err); });
        const proxy = (...args: unknown[]) => {
          if (isHookHandedOver(pluginId, hookName) || !mayReceiveHookCall(plugin, hookName, args)) return undefined;
          if (hookName === 'onEmailOpen') {
            const id = (args[0] as { id?: unknown } | null)?.id;
            if (typeof id === 'string') opened.add(id);
          }
          if (bg.hooksReady || kind === 'intercept' || kind === 'takeover') return deliver(args);
          if (kind === 'transform') return undefined;
          // An observer: delivered once the frame can take it.
          let timer: ReturnType<typeof setTimeout> | undefined;
          void Promise.race([
            bg.hooksDeclared.then(() => true),
            new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), QUEUED_HOOK_MS); }),
          ]).then((ready) => {
            clearTimeout(timer);
            if (ready && wired.has(hookName)) return deliver(args);
          }).catch((err) => pluginErrorTracker.record(pluginId, callError(pluginId, bg, err)));
          return undefined;
        };
        const d = bus.register(pluginId, proxy as (...a: unknown[]) => unknown);
        wired.set(hookName, d);
        disposables.push(d);
        if (hookName === 'onEmailOpen') openProxy = proxy;
        // Watched only once a plugin listens (mail-accounts-events.ts).
        if (hookName === 'onMailAccountsChange') watchMailAccounts();
      }
    },
    keepOnly(names) {
      const keep = new Set(names);
      for (const name of [...wired.keys()]) if (!keep.has(name)) drop(name);
    },
    disposeAll() {
      for (const name of [...wired.keys()]) drop(name);
    },
    openHandler: () => openProxy,
    sawOpen: (emailId) => opened.has(emailId),
  };
}


// ─── Action clicks ────────────────────────────────────────────

// A click on a button a plugin declared (api.ui.setActions) goes to that
// plugin's background instance as its `onAction` hook, with the surface's
// context cut down to what the plugin may see.
setActionDispatcher(async (pluginId, surface, actionId, context) => {
  const entry = allActiveEntries().find((e) => e.plugin.id === pluginId);
  if (!entry) return;
  const visible = slotPropsFor(entry.plugin, surface as SlotName, context);
  try {
    await entry.background.invokeHook('onAction', [{ surface, actionId, context: visible }]);
  } catch (err) {
    pluginErrorTracker.record(pluginId, callError(pluginId, entry.background, err));
  }
});

// ─── Text checkers ────────────────────────────────────────────

// Requests for a checker go to the `checker:<id>` handler the plugin put in
// its background frame when it registered (api.composer.registerChecker).
// A slow or failing checker is not a broken plugin: its server may be down.
// Its errors stay with the composer that asked (shown as "checking
// unavailable") and don't count towards turning the plugin off.
// A plugin registers its checker in activate(), a moment before the loader
// counts it as running: wait for that rather than fail the first check.
async function backgroundOf(pluginId: string) {
  let entry = getActive(pluginId);
  if (!entry) {
    entry = await new Promise<ReturnType<typeof getActive>>((resolve) => {
      const timer = setTimeout(() => { unsubscribe(); resolve(getActive(pluginId)); }, 10_000);
      const unsubscribe = subscribeActive(() => {
        const found = getActive(pluginId);
        if (!found) return;
        clearTimeout(timer);
        unsubscribe();
        resolve(found);
      });
    });
  }
  if (!entry) throw new Error('plugin is not running');
  return entry.background;
}

setCheckerDispatcher({
  check: async (pluginId, checkerId, request) => (await backgroundOf(pluginId)).invokeHook(`checker:${checkerId}`, [request]),
  action: async (pluginId, checkerId, payload) => (await backgroundOf(pluginId)).invokeHook(`checker-action:${checkerId}`, [payload]),
});

// ─── Uninstall ────────────────────────────────────────────────

/**
 * Tell a running plugin it is about to be uninstalled (onUninstall), and wait
 * for it within the hook's budget. Nothing when it isn't running.
 */
export async function runUninstallHook(pluginId: string, reason: 'user' | 'admin'): Promise<void> {
  if (!getActive(pluginId)) return;
  await appLifecycleHooks.onUninstall.emitTo(pluginId, { reason });
}

// ─── Unload ───────────────────────────────────────────────────

export function unloadSandboxedPlugin(pluginId: string): void {
  if (loading.has(pluginId)) startsCancelled.add(pluginId);
  startAfter.delete(pluginId);
  pluginErrorTracker.reset(pluginId);
  const entry = deregisterActive(pluginId);
  if (!entry) return;
  for (const d of entry.hookDisposables) {
    try { d.dispose(); } catch { /* ignore */ }
  }
  removeAllPluginHooks(pluginId);
  // Drop any message-list category tabs the plugin registered so the strip
  // disappears (and the inbox unfilters) the moment the plugin is disabled.
  try { useMessageListTabsStore.getState().clearTabs(pluginId); } catch { /* ignore */ }
  // Same for the buttons, list filters, day labels and pages it declared,
  // and anything still running through the proxy for it.
  clearPluginActions(pluginId);
  clearPluginCheckers(pluginId);
  clearPluginListFilters(pluginId);
  clearDayLabels(pluginId);
  clearPrintThemes(pluginId);
  clearPluginPages(pluginId);
  clearSectionTitle(pluginId);
  clearSidePanel(pluginId);
  closeNoticesFor(pluginId);
  closePluginFilesOf(pluginId);
  cancelPluginProxyRequests(pluginId);
  closePluginEventStreams(pluginId);
  cancelConnectFor(pluginId);
  try { entry.background.destroy(); } catch { /* ignore */ }
  cancelForPlugin(pluginId);
  forgetGivenUpTakeOvers(pluginId);
  storeAccessor?.setPluginStatus(pluginId, 'disabled');
  console.info(`[plugin-sandbox] "${pluginId}" deactivated`);
}

// ─── Auto-disable ─────────────────────────────────────────────

export function setupSandboxAutoDisable(): void {
  setHookDialogGate({ hasOpenDialog: hasDialogFor, whenDialogsClosed: whenNoDialogFor });
  setConfirmGatherer(gatherConfirms);
  pluginErrorTracker.setAutoDisableCallback((pluginId) => {
    const entry = getActive(pluginId);
    const on = entry ? !entry.failed : loading.has(pluginId) && !startsCancelled.has(pluginId);
    // Off already: the calls that were waiting when its frame went away fail
    // too, which says nothing about the plugin.
    if (!on) {
      pluginErrorTracker.reset(pluginId);
      return;
    }
    unloadSandboxedPlugin(pluginId);
    if (storeAccessor?.markAutoDisabled) storeAccessor.markAutoDisabled(pluginId);
    else storeAccessor?.setPluginStatus(pluginId, 'error', 'auto-disabled');
    // PluginDialogHost turns this into a toast in the user's language.
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('plugin:auto-disabled', { detail: { pluginId } }));
    }
  });
}
