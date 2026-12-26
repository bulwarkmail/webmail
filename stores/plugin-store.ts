// Plugin store - manages installed plugins and lifecycle. Slot registrations
// are owned by `lib/plugin-sandbox/registry` (per-iframe), not by the store.

import { setKnownPlugins } from '@/lib/plugin-sandbox/known-plugins';
import { cancelConnectFor, forgetCredentialsOfAllAccounts } from '@/lib/plugin-sandbox/connect-dialog';
import { create } from 'zustand';
import { persist, type PersistStorage, type StorageValue } from 'zustand/middleware';
import type { InstalledPlugin, PluginStatus, PluginTier } from '@/lib/plugin-types';
import { PLUGIN_ADMIN_OFF_ERROR, SMIME_PLUGIN_ID, PLUGIN_SERVER_REFUSED_ERROR, PLUGIN_SIGNATURE_UNCHECKED_ERROR, PLUGIN_SIGNING_KEY_CHANGED_ERROR, PLUGIN_SIGNING_KEY_GONE_ERROR } from '@/lib/plugin-types';
import { PLUGIN_REFUSED_ERROR } from '@/lib/outgoing-hosts';
import { pluginStorage } from '@/lib/plugin-storage';
import { useLocaleStore } from '@/stores/locale-store';
import { useAccountStore } from '@/stores/account-store';
import { useSettingsStore } from '@/stores/settings-store';
import { withoutPluginEntries } from '@/lib/hover-actions';
import {
  connectSyncedPrefs, forgetSyncedPlugin, stampPluginOn, stampPluginSettings, syncedPluginOn, syncedPluginSettings,
} from '@/lib/plugin-sandbox/synced-prefs';
import { getEffectiveLocale } from '@/i18n/detect-locale';
import { removeAllPluginHooks } from '@/lib/plugin-hooks';
import { pluginStartWait } from '@/lib/plugin-sandbox/start-gate';
import { readAccountSettings, writeAccountSettings } from '@/lib/plugin-sandbox/storage-scope';
import { keepLocales } from '@/lib/plugin-sandbox/plugin-locales';
import { requestConsent } from '@/lib/plugin-sandbox/consent';
import { askedOfUser } from '@/lib/plugin-sandbox/frame-features';
import { ALWAYS_ASK_USER, userGrantsKey } from '@/lib/plugin-sandbox/permissions';
import type { ValidatedPluginManifest } from '@/lib/extension-package';
import { sha256Hex } from '@/lib/plugin-sandbox/bundle-integrity';
import { checkManagedShape, downloadManagedBundle, type ShapeCheck, type UncheckedState } from '@/lib/plugin-sandbox/bundle-fetch';
import { parseStatement, statementMismatch } from '@/lib/plugin-sandbox/bundle-statement';
import { get as getActivePlugin } from '@/lib/plugin-sandbox/registry';
import { coerceSetting, effectiveSettings } from '@/lib/plugin-settings';
import { settingsWithoutSecrets } from '@/lib/plugin-setting-fields';
import { usePolicyStore } from '@/stores/policy-store';
import { parseMailboxLabels } from '@/lib/plugin-mailbox-labels';
import { apiFetch } from '@/lib/browser-navigation';
import { fetchServerPluginList } from '@/lib/server-plugin-list';
import { IMPLICIT_PERMISSIONS } from '@/lib/plugin-types';
import type * as PluginRuntimeModule from '@/lib/plugin-runtime';
import type { Permission } from '@/lib/plugin-types';
import { IS_LITE } from '@/lib/lite';
import { PLUGIN_POLICY_REFUSED_ERROR, onDesktopPolicyChange, pluginAllowedByDesktopPolicy, pluginMayRunByDesktopPolicy, pluginUploadsAllowedByDesktopPolicy } from '@/lib/desktop/policy';
import { onFullSignOut } from '@/lib/sign-out-cleanup';
import { forgetDeclaredHooks, rememberedHooks, setSendGuardSource, takesPartInSending } from '@/lib/plugin-send-guards';
import { dropRememberedPages } from '@/lib/plugin-sandbox/pages';
import { forgetRememberedPages, settleRememberedPages, showRememberedPagesOf } from '@/lib/plugin-sandbox/remembered-pages';
import { forgetSidebarSection, settleRememberedSidebarSections, showRememberedSidebarSectionsOf } from '@/lib/plugin-sandbox/sidebar-sections';
import { clearKeywordBadges, settleRememberedKeywordBadges, showRememberedKeywordBadgesOf } from '@/lib/plugin-sandbox/keyword-badges';
import { dropRememberedActions, settleRememberedActionsOf, showRememberedActionsOf } from '@/lib/plugin-sandbox/actions';
import { errorMessage } from '@/lib/error-message';
import { forgetAllPluginHostKeys, forgetHostKeysOf } from '@/lib/plugin-sandbox/host-keys';
import { confirmGone } from '@/lib/plugin-gone';
import { markPluginStart } from '@/lib/plugin-sandbox/perf-marks';
import { loadOnce } from '@/lib/load-once';
import { whenIdle } from '@/lib/when-idle';
import { STARTS_AT_ONCE, byNoticesLately, startNeed, startPlugins } from '@/lib/plugin-sandbox/start-order';
import { pluginDeviceType, useUIStore } from '@/stores/ui-store';
import { displayName } from '@/lib/plugin-sandbox/plugin-display';
import { waitUntil } from '@/lib/wait-until';
import { removeKeys } from '@/lib/browser-storage';
import { hasStoredFlag, storeFlag } from '@/lib/stored-record';

type SetPluginStore = (partial: Partial<PluginStoreState> | ((state: PluginStoreState) => Partial<PluginStoreState>)) => void;

let pluginInitializationPromise: Promise<void> | null = null;
// Plugins being turned on or off because another device did (#1327): not a change made here.
const applyingSynced = new Set<string>();
// One-time guard so we attach the locale and regional subscriptions only once.
let regionalSubscribed = false;

// ─── Store Interface ─────────────────────────────────────────

/**
 * `reason` names why an install was refused so the settings page can say so
 * in the user's language; `error` carries the validator's details.
 */
export interface InstallResult {
  success: boolean;
  reason?: 'invalid' | 'uploads-disabled' | 'managed-id' | 'device-policy' | 'needs-version' | 'storage';
  error?: string;
  /** With `needs-version`: the Bulwark version the plugin needs, and this one. */
  needsVersion?: { required: string; current: string };
  warnings?: string[];
  approvalStatus?: InstalledPlugin['approvalStatus'];
  /** It replaced an installed version: the version it replaced. */
  updatedFrom?: string;
  /** The installed plugin's name and version. */
  name?: string;
  version?: string;
  /** An update of a plugin that was on, which stays off: the user didn't allow what the new version asks for. */
  updateLeftOff?: boolean;
}

interface PluginStoreState {
  plugins: InstalledPlugin[];
  /**
   * The account whose settings the plugins in the list have: the active one.
   * Each account's own are kept apart (readAccountSettings). null: nobody's
   * yet, or from before they were kept per account.
   */
  settingsAccount: string | null;
  initialized: boolean;
  /**
   * The admin's plugin list arrived in full this session (every bundle
   * fetched). Until then a plugin the admin forces on may be missing here
   * only because it hasn't reached this browser (plugin-send-guards.ts).
   */
  serverPluginsSynced: boolean;

  // Management
  installPlugin: (file: File) => Promise<InstallResult>;
  /**
   * Runs the plugin's onUninstall (at most 5 s) while it still runs, then
   * removes it and what the host keeps for it.
   */
  uninstallPlugin: (id: string) => Promise<void>;
  /**
   * Start a plugin that is turned on but hasn't started yet (one started on
   * demand, or still waiting for the mail list) so it hears `hook`, if it
   * registered it the last time it ran. Resolves once it can.
   */
  startForHook: (id: string, hook: string) => Promise<void>;
  enablePlugin: (id: string) => Promise<void>;
  disablePlugin: (id: string) => void;
  updatePluginSettings: (id: string, settings: Record<string, unknown>) => void;
  /**
   * The user changes what they allowed a plugin of the admin's to use of
   * their own device (askedOfUser). Allowing asks in the consent dialog; a
   * running plugin starts again either way, so open frames lose or get it.
   */
  setUserPermission: (id: string, permission: Permission, allowed: boolean) => Promise<void>;

  // Runtime (called by plugin loader)
  setPluginStatus: (id: string, status: PluginStatus, error?: string) => void;

  // Init
  initializePlugins: () => Promise<void>;
}

// ─── Persistence ─────────────────────────────────────────────

/** How long a change waits before it is written, so a burst becomes one write. */
export const PLUGIN_PERSIST_DELAY_MS = 250;

/**
 * localStorage for the plugin list, written once per burst of changes and
 * only when the stored text changes. The list carries every plugin's locale
 * tables (about 1 MB with a dozen plugins), and the stock storage serialized
 * and wrote all of it on every set(): start-up, one status change per plugin,
 * wrote 13 MB and blocked the page for ~400 ms. Status is not even persisted
 * (partialize resets it), so most of those writes stored the same text again.
 * Pending changes are written when the page is hidden or unloaded.
 */
function batchedLocalStorage<S>(): PersistStorage<S> {
  let pending: { name: string; value: StorageValue<S> } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const written = new Map<string, string>();

  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!pending) return;
    const { name, value } = pending;
    pending = null;
    try {
      const text = JSON.stringify(value);
      if (written.get(name) === text) return;
      localStorage.setItem(name, text);
      written.set(name, text);
    } catch {
      // Storage full or blocked: the list is still in memory for this page.
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
  }

  return {
    getItem: (name) => {
      const text = localStorage.getItem(name);
      if (text === null) return null;
      written.set(name, text);
      return JSON.parse(text) as StorageValue<S>;
    },
    setItem: (name, value) => {
      pending = { name, value };
      if (!timer) timer = setTimeout(flush, PLUGIN_PERSIST_DELAY_MS);
    },
    removeItem: (name) => {
      if (pending?.name === name) pending = null;
      written.delete(name);
      localStorage.removeItem(name);
    },
  };
}

// ─── The sandbox runtime ───────────────────────────────────────

type PluginRuntime = typeof PluginRuntimeModule;

/** Loaded with the first plugin to start; null until then, when no plugin runs. */
let runtime: PluginRuntime | null = null;

/**
 * The plugin loader and the sandbox bridge, as one chunk. Most people run no
 * plugin, and they were a few hundred kilobytes of the first page load.
 */
const pluginRuntime = loadOnce(async (): Promise<PluginRuntime> => {
  const loaded = await import('@/lib/plugin-runtime');
  loaded.setPluginStoreAccessor({
    setPluginStatus: (...args) => usePluginStore.getState().setPluginStatus(...args),
    markAutoDisabled: (id) => usePluginStore.setState(state => ({
      plugins: state.plugins.map(p => (p.id === id
        // enabled: false is persisted, so a reload doesn't start the
        // failing plugin again behind the user's back.
        // chosen: the admin's default must not start it again either.
        ? { ...p, enabled: false, status: 'error' as PluginStatus, error: 'auto-disabled', chosen: true, autoEnabled: false, ...(takesPartInSending(p) ? { holdsSends: true, heldSince: Date.now() } : { holdsSends: undefined, heldSince: undefined }) }
        : p)),
    })),
  });
  loaded.setupAutoDisable();
  // The administrator removes a plugin while this page is open: on the next
  // policy refresh the server says so, and the plugin gets its onUninstall
  // before it goes, as on a removal the next start would find.
  loaded.watchServerRemovals?.(
    runningServerPluginIds,
    (ids) => { void removeGoneServerPlugins(ids, runningServerPluginIds()); },
    stopServerPlugins,
  );
  loaded.setSandboxLocale(getEffectiveLocale());
  runtime = loaded;
  return loaded;
});

/** How long plugins needed only around a message wait for an idle moment after the others started. */
export const ON_DEMAND_IDLE_TIMEOUT_MS = 3000;

/**
 * When the plugins needed only around a message start: as soon as one is
 * open (or opens), else at the first idle moment, at most
 * ON_DEMAND_IDLE_TIMEOUT_MS after the others started.
 */
function whenNeeded(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    let unsubscribe: (() => void) | null = null;
    const go = () => {
      if (done) return;
      done = true;
      unsubscribe?.();
      resolve();
    };
    void import('@/stores/email-store').then(({ useEmailStore }) => {
      if (done) return;
      if (useEmailStore.getState().selectedEmail) return go();
      unsubscribe = useEmailStore.subscribe((s) => { if (s.selectedEmail) go(); });
    }).catch(() => {});
    whenIdle(go, { timeout: ON_DEMAND_IDLE_TIMEOUT_MS, otherwise: ON_DEMAND_IDLE_TIMEOUT_MS });
  });
}

async function loadPlugin(plugin: InstalledPlugin): Promise<void> {
  await (await pluginRuntime()).loadPlugin(plugin);
}

/**
 * Without the runtime no plugin is running, so there is nothing to stop but
 * the pages remembered from the last page load (remembered-pages.ts).
 */
function deactivatePlugin(id: string): void {
  dropRememberedPages(id);
  runtime?.deactivatePlugin(id);
}

export const usePluginStore = create<PluginStoreState>()(
  persist(
    (set, get) => ({
      plugins: [],
      settingsAccount: null,
      initialized: false,
      serverPluginsSynced: false,

      installPlugin: async (file: File) => {
        const policy = usePolicyStore.getState();
        if (!pluginUploadsAllowedByDesktopPolicy()) return { success: false, reason: 'device-policy' };
        if (!policy.isFeatureEnabled('pluginsUploadEnabled')) {
          return { success: false, reason: 'uploads-disabled' };
        }
        // The package reader (ZIP, manifest checks) loads with the first install, not with the page.
        const { extractPlugin } = await import('@/lib/plugin-validator');
        const result = await extractPlugin(file);
        if (!result.valid || !result.manifest) {
          const needsVersion = result.errors.map(parseNeedsAppVersion).find(Boolean);
          if (needsVersion) return { success: false, reason: 'needs-version', needsVersion, warnings: result.warnings };
          return { success: false, reason: 'invalid', error: result.errors.join('; '), warnings: result.warnings };
        }

        const { manifest, code } = result;
        const { plugins } = get();

        // Check for duplicate
        const existing = plugins.find(p => p.id === manifest.id);
        // An admin-deployed plugin owns its id. A user package under the same
        // id would inherit its "managed" trust (no consent, maybe the
        // privileged tier) the next time the record is marked managed.
        if (existing?.managed || getServerManagedPluginIds().has(manifest.id)) {
          return { success: false, reason: 'managed-id' };
        }
        // Compute bundleHash so the admin-approval gate can pin to this
        // specific bundle (server-side state keys on (id, hash) pairs).
        const bundleHash = await sha256Hex(code).catch(() => undefined);
        const { packageHash } = await import('@/lib/extension-package');
        const approvalHash = await packageHash(manifest as ValidatedPluginManifest, code);

        const plugin: InstalledPlugin = {
          id: manifest.id,
          name: manifest.name,
          version: manifest.version,
          author: manifest.author,
          description: manifest.description,
          type: manifest.type,
          ...(manifest.tier ? { tier: manifest.tier } : {}),
          permissions: manifest.permissions,
          entrypoint: manifest.entrypoint,
          enabled: false, // Start disabled, user must enable (an update: see below)
          status: 'installed',
          managed: false,
          forceEnabled: false,
          adminApproved: false, // Requires admin approval before it can be enabled
          settings: existing?.settings ?? settingsOnArrival(manifest),
          settingsSchema: manifest.settingsSchema,
          ...(manifest.locales ? { locales: manifest.locales } : {}),
          ...(bundleHash ? { bundleHash } : {}),
          packageManifest: manifest as unknown as Record<string, unknown>,
          approvalHash,
          ...(manifest.httpOrigins && manifest.httpOrigins.length > 0
            ? { httpOrigins: manifest.httpOrigins }
            : {}),
          ...(manifest.apiPostPaths && manifest.apiPostPaths.length > 0
            ? { apiPostPaths: manifest.apiPostPaths }
            : {}),
          ...(manifest.credentials ? { credentials: manifest.credentials } : {}),
        };

        // An update keeps what the user allowed for what the new version still
        // asks for in the same way; only what is new needs their consent.
        const asked = existing ? permissionsNewIn(existing, plugin) : [];
        if (existing) {
          const kept = (list: string[] | undefined) => list?.filter((perm) => plugin.permissions.includes(perm) && !asked.includes(perm as Permission));
          const grantedPermissions = kept(existing.grantedPermissions);
          const declinedPermissions = kept(existing.declinedPermissions);
          if (grantedPermissions?.length) plugin.grantedPermissions = grantedPermissions;
          if (declinedPermissions?.length) plugin.declinedPermissions = declinedPermissions;
          if (existing.chosen) plugin.chosen = true;
          if (existing.holdsSends) Object.assign(plugin, { holdsSends: true, heldSince: existing.heldSince });
          if (existing.sendsAnsweredAt) plugin.sendsAnsweredAt = existing.sendsAnsweredAt;
        }

        // The old version keeps running until the new one is stored: a write
        // that fails leaves it as it was.
        try {
          await pluginStorage.saveCode(manifest.id, code);
        } catch (err) {
          return { success: false, reason: 'storage', error: errorMessage(err), warnings: result.warnings };
        }

        if (policy.isFeatureEnabled('requirePluginApproval')) {
          plugin.approvalStatus = await submitApprovalRequest(plugin, code);
          // The request for the version it replaces isn't wanted any more.
          if (existing?.approvalHash && existing.approvalHash !== plugin.approvalHash) withdrawApprovalRequest(existing);
        }

        if (!existing) {
          set({ plugins: [...get().plugins, plugin], settingsAccount: settingsOwner() });
          return { success: true, warnings: result.warnings, approvalStatus: plugin.approvalStatus, name: plugin.name, version: plugin.version };
        }

        // An update of a plugin that runs: its frames reload with the new
        // version, and it stays on unless the user refuses what is new.
        let leftOff = false;
        if (existing.enabled) {
          if (asked.length > 0) {
            const accepted = await requestConsent(plugin.id, displayName(plugin), asked, {
              httpOrigins: plugin.httpOrigins,
              apiPostPaths: plugin.apiPostPaths,
            }, { updatedTo: plugin.version });
            if (accepted) plugin.grantedPermissions = [...new Set([...(plugin.grantedPermissions ?? []), ...asked])];
            else leftOff = true;
          }
          if (!leftOff) Object.assign(plugin, { enabled: true, status: 'enabled' as PluginStatus });
        }
        deactivatePlugin(manifest.id);
        // The settings of now: another account may be active since the question.
        set(state => ({ plugins: state.plugins.map(p => (p.id === manifest.id ? { ...plugin, settings: p.settings } : p)) }));
        if (plugin.enabled && pluginMayRunByDesktopPolicy(plugin) && await userPluginMayRun(plugin, set, { request: false })) {
          const latest = get().plugins.find(p => p.id === manifest.id);
          if (latest) await loadPlugin(latest);
        }
        return {
          success: true, warnings: result.warnings, approvalStatus: plugin.approvalStatus, name: plugin.name, version: plugin.version,
          updatedFrom: existing.version, ...(leftOff ? { updateLeftOff: true } : {}),
        };
      },

      startForHook: async (id: string, hook: string) => {
        if (getActivePlugin(id)) return;
        const plugin = get().plugins.find(p => p.id === id);
        if (!plugin || !plugin.enabled || plugin.status === 'error') return;
        if (!rememberedHooks(plugin)?.includes(hook)) return;
        await loadPlugin(plugin).catch(() => {});
      },

      uninstallPlugin: async (id: string) => {
        const plugin = get().plugins.find(p => p.id === id);
        if (!plugin) return;
        const forceEnabledByPolicy = usePolicyStore.getState().isPluginForceEnabled(id);
        if (plugin.forceEnabled || forceEnabledByPolicy) return;

        // The plugin cleans up what it put into the account while it still
        // has its permissions; the hook's budget bounds the wait. One the
        // user turned off starts for it, with the permissions they gave it,
        // so it can also revoke what it made on other servers: only one that
        // has an onUninstall and didn't fail (startsOnceForUninstall).
        if (!getActivePlugin(id) && await mayStartForUninstall(plugin, set)) {
          await loadPlugin({ ...plugin, enabled: true }).catch(() => {});
        }
        await runtime?.runUninstallHook?.(id, 'user').catch(() => {});
        removePluginData(id);
        // An approval request nobody decided on yet isn't wanted any more.
        if (!plugin.managed) withdrawApprovalRequest(plugin);
        set(state => ({ plugins: state.plugins.filter(p => p.id !== id) }));
      },

      enablePlugin: async (id: string) => {
        const { plugins } = get();
        const plugin = plugins.find(p => p.id === id);
        if (!plugin) return;

        if (!pluginMayRunByDesktopPolicy(plugin)) {
          set(state => ({ plugins: state.plugins.map(p => (p.id === id ? { ...p, status: 'error', error: PLUGIN_POLICY_REFUSED_ERROR } : p)) }));
          return;
        }

        // Admin approval gate for plugins the user installed. The server
        // holds the decision, pinned to the package hash (code + manifest).
        if (!plugin.managed && !(await userPluginMayRun(plugin, set, { request: true }))) {
          return;
        }

        // Per-user consent gate: prompt for any permission the user has not
        // explicitly approved yet. Managed plugins (admin-pushed) skip this -
        // the admin has already approved them at install time - but for what
        // an admin can't approve for someone else (askManagedPermissions).
        await askManagedPermissions(plugin, set);
        const implicit = new Set<string>(IMPLICIT_PERMISSIONS);
        const granted = new Set<string>(plugin.grantedPermissions ?? []);
        const missing = (plugin.permissions ?? [])
          .filter((p): p is Permission => !!p)
          .filter((p) => !implicit.has(p) && !granted.has(p));
        if (missing.length > 0 && !plugin.managed) {
          const accepted = await requestConsent(plugin.id, displayName(plugin), missing as Permission[], {
            httpOrigins: plugin.httpOrigins,
            apiPostPaths: plugin.apiPostPaths,
          });
          if (!accepted) return;
          // Persist the grants so future enables don't re-prompt.
          const allGranted = [...new Set<string>([...granted, ...missing])];
          set(state => ({
            plugins: state.plugins.map(p =>
              p.id === id ? { ...p, grantedPermissions: allGranted } : p
            ),
          }));
        }

        set(state => ({
          plugins: state.plugins.map(p =>
            p.id === id ? { ...p, enabled: true, status: 'enabled' as PluginStatus, error: undefined, chosen: true, autoEnabled: false, ...answeredNow(id) } : p
          ),
        }));
        // The admin's plugins are the same in every browser: the choice follows the account.
        if (plugin.managed && !applyingSynced.has(id)) stampPluginOn(id, true);

        // Load it immediately
        const updatedPlugin = get().plugins.find(p => p.id === id);
        if (updatedPlugin) {
          await loadPlugin(updatedPlugin);
        }
      },

      disablePlugin: (id: string) => {
        const { plugins } = get();
        const plugin = plugins.find(p => p.id === id);
        if (!plugin) return;
        const forceEnabledByPolicy = usePolicyStore.getState().isPluginForceEnabled(id);
        if (plugin.forceEnabled || forceEnabledByPolicy) return;

        deactivatePlugin(id);

        set({
          plugins: plugins.map(p =>
            p.id === id ? { ...p, enabled: false, status: 'disabled' as PluginStatus, error: undefined, chosen: true, autoEnabled: false, holdsSends: false, heldSince: undefined, ...answeredNow(id) } : p
          ),
        });
        if (plugin.managed && !applyingSynced.has(id)) stampPluginOn(id, false);
      },

      updatePluginSettings: (id: string, settings: Record<string, unknown>) => {
        const { plugins, settingsAccount } = get();
        const plugin = plugins.find(p => p.id === id);
        if (!plugin) return;
        // Keep only values the schema accepts (numbers within min/max, an
        // existing select option), so what is stored is what the plugin gets.
        const schema = plugin.settingsSchema ?? {};
        const accepted: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(settings)) {
          accepted[key] = schema[key] ? coerceSetting(schema[key], value) : value;
        }
        const updated = { ...plugin, settings: { ...plugin.settings, ...accepted } };
        set({ plugins: plugins.map(p => (p.id === id ? updated : p)) });
        if (settingsAccount) writeAccountSettings(id, settingsAccount, updated.settings);
        // They follow the account to the user's other browsers (#1327),
        // all but its secrets, which stay in this browser.
        stampPluginSettings(id, settingsWithoutSecrets(updated.settingsSchema, updated.settings), settingsAccount);
        // The subscription at the end of this file passes it on to the
        // running plugin.
      },

      setUserPermission: async (id: string, permission: Permission, allowed: boolean) => {
        const plugin = get().plugins.find(p => p.id === id);
        if (!plugin || !askedOfUser(plugin).includes(permission)) return;
        if (allowed && !(await requestConsent(plugin.id, displayName(plugin), [permission]))) return;
        recordAnswer(id, [permission], allowed, set);
      },

      setPluginStatus: (id: string, status: PluginStatus, error?: string) => {
        // It won't declare its pages now: take the remembered ones down.
        if (status === 'error' || status === 'disabled') dropRememberedPages(id);
        set(state => ({
          plugins: state.plugins.map(p =>
            p.id === id ? { ...p, status, error, ...(status === 'running' ? { holdsSends: undefined, heldSince: undefined } : {}) } : p
          ),
        }));
      },

      initializePlugins: async () => {
        // Plugins need the sandbox routes and the plugin API; both are
        // server-side, and policy pins pluginsEnabled off in the static build.
        if (IS_LITE) return;
        if (get().initialized) return;

        if (pluginInitializationPromise) {
          const joined = pluginInitializationPromise;
          await joined;
          // The run this joined may have ended signed out (it started before
          // the sign-in); then this call starts the plugins itself.
          if (!get().initialized && pluginInitializationPromise !== joined) await get().initializePlugins();
          return;
        }

        pluginInitializationPromise = (async () => {
          // The app lock takes the accounts' own keys out of storage until it opens.
          showSettingsOf(useAccountStore.getState().activeAccountId);
          // Clean up any previously persisted duplicates by plugin id.
          const deduped = dedupeInstalledPlugins(get().plugins);
          if (deduped.length !== get().plugins.length) {
            set({ plugins: deduped });
          }

          // The bridges are wired when the runtime loads (pluginRuntime).
          // Keep the sandbox locale in step with the app locale. Set it
          // synchronously *before* activation so background instances get the
          // right locale in their init payload. Subscribe once for
          // later language switches; those affect plugins/slots loaded after.
          //
          // Use getEffectiveLocale(), NOT the raw store value: the stored
          // choice is '' by default and stays '' under "Automatic" (see
          // language-switcher.tsx / settings/language-settings.tsx) - the
          // app's own UI resolves that via document.documentElement.lang /
          // detectBrowserLocale (see i18n/detect-locale.ts), so a plugin
          // reading the raw store value would see an empty string (falling
          // back to English) even when the app itself is fully localized to
          // the visitor's browser language. Found via a plugin dev report:
          // native UI in Hungarian, plugin's own i18n stuck on English.
          runtime?.setSandboxLocale(getEffectiveLocale());
          if (!regionalSubscribed) {
            regionalSubscribed = true;
            useLocaleStore.subscribe(() => runtime?.setSandboxLocale(getEffectiveLocale()));

            let lastKey = `${useSettingsStore.getState().dateLocale}|${useSettingsStore.getState().timeFormat}|${useSettingsStore.getState().timeZone}|${useSettingsStore.getState().firstDayOfWeek}`;
            useSettingsStore.subscribe((state) => {
              const key = `${state.dateLocale}|${state.timeFormat}|${state.timeZone}|${state.firstDayOfWeek}`;
              if (key !== lastKey) {
                lastKey = key;
                runtime?.setSandboxLocale(getEffectiveLocale());
              }
            });
          }

          // Sync server-managed plugins before loading. The mail view starts
          // this on mount, before the user has signed in; marking the store
          // initialized then left every plugin off after the sign-in until
          // the next page load. Stay uninitialized so the call that follows
          // the sign-in (plugin-app-events) starts them.
          // Nothing of the plugins' start (the list from the server, bundles,
          // checks, frames) before the mail page has drawn its list (start-gate.ts).
          const wait = pluginStartWait();
          if (wait) await wait;
          markPluginStart('sync');
          if (await syncServerPlugins(get, set) === 'signed-out') return;
          markPluginStart('synced');

          // Load all enabled plugins in parallel. Sequential `await` made one
          // hung/slow plugin block every subsequent one; loadSandboxedPlugin
          // catches its own errors so allSettled is just for tidy completion.
          const enabledPlugins = get().plugins.filter(p => p.enabled && p.status !== 'error');
          // A plugin the user installed is checked again on every start: the
          // admin may have revoked its approval or turned user plugins off.
          const allowed = await Promise.all(enabledPlugins.map(p =>
            p.managed ? true : userPluginMayRun(p, set, { request: false })));
          markPluginStart('allowed');
          // Plugins with a part on every page first, then the others the app
          // needs from the start, a few at a time; plugins needed only around
          // a message when one opens or the page is idle (start-order.ts).
          const startable = enabledPlugins.filter((_, i) => allowed[i]);
          const need = new Map(startable.map((p) => [p.id, startNeed(p)]));
          const now = [
            ...startable.filter((p) => need.get(p.id) === 'page'),
            ...byNoticesLately(startable.filter((p) => need.get(p.id) === 'reader')),
            ...startable.filter((p) => need.get(p.id) === 'app'),
          ];
          const later = new Set(startable.filter((p) => need.get(p.id) === 'demand').map((p) => p.id));
          const atOnce = pluginDeviceType(useUIStore.getState()) === 'mobile' ? Math.ceil(STARTS_AT_ONCE / 2) : STARTS_AT_ONCE;
          await startPlugins(now, (plugin) => loadPlugin(plugin), atOnce);
          markPluginStart('all-started');

          set({ initialized: true });
          // The list was drawn before the plugins started: those that change
          // fetched rows (onEmailsFetched) get the rows it shows now.
          if (typeof window !== 'undefined') {
            void import('@/lib/plugin-hooks').then(({ emailHooks }) => {
              if (emailHooks.onEmailsFetched.size > 0) window.dispatchEvent(new CustomEvent('plugin:rerender-fetched-emails'));
            }).catch(() => {});
          }
          // The remembered pages of a plugin that did not start come down; a
          // running one has a moment more to declare its own. Those starting
          // later settle once they have.
          const settle = (ids: (id: string) => boolean) => {
            const plugins = get().plugins.filter((p) => ids(p.id));
            settleRememberedPages(plugins);
            settleRememberedSidebarSections(plugins);
            settleRememberedKeywordBadges(plugins);
            settleRememberedActionsOf(plugins);
          };
          settle((id) => !later.has(id));
          // Then, when the page is idle, the frames a message and a composer
          // will likely want start into the lot of kept frames (prewarm.ts).
          const prewarm = () => { void import('@/lib/plugin-sandbox/prewarm').then((m) => m.prewarmFrames()).catch(() => {}); };
          if (later.size > 0) {
            void whenNeeded().then(async () => {
              markPluginStart('on-demand');
              const plugins = get().plugins.filter((p) => later.has(p.id) && p.enabled && p.status !== 'error');
              await startPlugins(plugins, (plugin) => loadPlugin(plugin), atOnce);
              markPluginStart('on-demand-started');
              settle((id) => later.has(id));
              prewarm();
            });
          } else {
            prewarm();
          }

          // After the start, which doesn't wait for anyone to answer. A plugin runs without
          // what it asks for until then, and starts again with what it was
          // given (the subscription at the end of this file).
          for (const plugin of get().plugins.filter(p => p.managed && p.enabled && p.status !== 'error')) {
            void askManagedPermissions(plugin, set).catch(() => {});
          }
        })();

        try {
          await pluginInitializationPromise;
        } finally {
          pluginInitializationPromise = null;
        }
      },
    }),
    {
      name: 'plugin-storage',
      storage: batchedLocalStorage(),
      // A plugin's translations are kept apart (plugin-locales.ts): with them
      // the list was some 2 MB, parsed before the mail list was drawn.
      partialize: (state) => ({
        settingsAccount: state.settingsAccount,
        plugins: state.plugins.map((plugin) => {
          keepLocales(plugin);
          const { locales: _locales, mailboxLabels: _mailboxLabels, ...p } = plugin;
          return {
            ...p,
            // Reset runtime state on persist
            status: p.enabled ? 'enabled' : 'installed',
            error: undefined,
            // A signature this page couldn't check is checked again at the next start.
            signatureUnchecked: undefined,
          };
        }),
      }),
      onRehydrateStorage: () => {
        return (state) => {
          if (state) {
            state.plugins = markServerManagedPlugins(state.plugins);
            state.plugins = dedupeInstalledPlugins(state.plugins);
            // The status isn't kept; a plugin the server refused stays stopped until a sync says otherwise.
            state.plugins = state.plugins.map(p => (p.managed && p.refusedByServer
              ? { ...p, status: 'error' as const, error: refusedError(p.stoppedByServer) }
              : p));
            state.initialized = false;
            // The rail lists the pages each plugin declared last time from
            // its first render, not a second later once the plugins have
            // started (lib/plugin-sandbox/remembered-pages.ts).
            showRememberedPagesOf(state.plugins);
            // So are the rows of a section given as data (sidebar-sections.ts).
            showRememberedSidebarSectionsOf(state.plugins);
            showRememberedKeywordBadgesOf(state.plugins);
            // And their buttons in the toolbars (actions.ts).
            showRememberedActionsOf(state.plugins);
          }
        };
      },
    }
  )
);

/**
 * Everything a plugin left in this browser: its running iframes and hooks,
 * its code and preview, and what it stored for any account. Used when the
 * user removes a plugin and when the admin does.
 */
function removePluginData(id: string): void {
  deactivatePlugin(id);
  removeAllPluginHooks(id);
  runtime?.forgetSlotOffers(id);
  forgetDeclaredHooks(id);
  forgetRememberedPages(id);
  // What it gave last time, drawn before the plugins start.
  forgetSidebarSection(id);
  clearKeywordBadges(id);
  dropRememberedActions(id);
  // The folded sidebar section, the side panel left open, and what the
  // account keeps for it in synced settings, on every browser.
  forgetHostKeysOf(id);
  forgetSyncedPlugin(id);
  forgetPreferencesOf(id);
  runtime?.unwatchPluginConfig?.(id);
  void pluginStorage.deleteCode(id).catch(() => {});
  void pluginStorage.deletePreview(id).catch(() => {});
  // Accounts the user connected for it live on the server, per mail account:
  // those of every login in this browser go.
  cancelConnectFor(id);
  void forgetCredentialsOfAllAccounts(id);
  removeKeys((key) => key.startsWith(`plugin:${id}:`));
}

/**
 * What an update of a user's plugin asks for that the installed version
 * didn't have the user's consent for: a permission it didn't have, and
 * http:fetch or http:post again when the hosts or paths they reach widen
 * (the user allowed them for the hosts the old version named).
 */
function permissionsNewIn(installed: InstalledPlugin, next: InstalledPlugin): Permission[] {
  const implicit = new Set<string>(IMPLICIT_PERMISSIONS);
  const granted = new Set<string>(installed.grantedPermissions ?? []);
  const widens = (before: string[] | undefined, after: string[] | undefined) => (after ?? []).some((x) => !(before ?? []).includes(x));
  return (next.permissions ?? []).filter((perm): perm is Permission => !!perm && !implicit.has(perm) && (
    !granted.has(perm)
    || (perm === 'http:fetch' && widens(installed.httpOrigins, next.httpOrigins))
    || (perm === 'http:post' && widens(installed.apiPostPaths, next.apiPostPaths))
  ));
}

/** `Needs Bulwark 1.30.0 or later (this is 1.23.0)` from the package check, as numbers. */
function parseNeedsAppVersion(error: string): { required: string; current: string } | undefined {
  const m = /^Needs Bulwark (\S+) or later \(this is (\S+)\)$/.exec(error);
  return m ? { required: m[1], current: m[2] } : undefined;
}

/**
 * The account's preferences that name the plugin: its proofreading switch and
 * notice, its print style when chosen (back to the standard one), and the
 * places of its hover buttons (#2136).
 */
function forgetPreferencesOf(id: string): void {
  const settings = useSettingsStore.getState();
  const without = (record: Record<string, boolean> | undefined) => {
    if (!record || !(id in record)) return null;
    const { [id]: _gone, ...rest } = record;
    return rest;
  };
  const plugins = without(settings.proofreadingPlugins);
  if (plugins) settings.updateSetting('proofreadingPlugins', plugins);
  const seen = without(settings.proofreadingNoticeSeen);
  if (seen) settings.updateSetting('proofreadingNoticeSeen', seen);
  if (typeof settings.printTheme === 'string' && settings.printTheme.startsWith(`${id}/`)) settings.updateSetting('printTheme', 'standard');
  const hoverActions = withoutPluginEntries(settings.hoverActions, id);
  if (hoverActions.length < settings.hoverActions.length) settings.updateSetting('hoverActions', hoverActions);
}

/**
 * An admin's install doesn't cover what is on this person's own device (their certificates,
 * microphone, camera and screen), so they're asked for that alone, in one question, also when
 * an update adds something. The plugin runs with or without it, as with any optional permission.
 */
async function askManagedPermissions(plugin: InstalledPlugin, set: SetPluginStore): Promise<void> {
  const answered = new Set([...(plugin.grantedPermissions ?? []), ...(plugin.declinedPermissions ?? [])]);
  const missing = askedOfUser(plugin).filter((perm) => !answered.has(perm));
  if (missing.length === 0) return;
  const allowed = await requestConsent(plugin.id, displayName(plugin), missing);
  // Closed by a change of account: asked again at the next start.
  if (allowed !== null) recordAnswer(plugin.id, missing, allowed, set);
}

/** Keeps the user's answer about these permissions: allowed or declined, never both. */
function recordAnswer(id: string, permissions: readonly string[], allowed: boolean, set: SetPluginStore): void {
  const without = (list: string[] | undefined) => (list ?? []).filter((perm) => !permissions.includes(perm));
  set(state => ({
    plugins: state.plugins.map(p => (p.id === id ? {
      ...p,
      grantedPermissions: [...without(p.grantedPermissions), ...(allowed ? permissions : [])],
      declinedPermissions: [...without(p.declinedPermissions), ...(allowed ? [] : permissions)],
    } : p)),
  }));
}

// ─── Server Plugin Sync ──────────────────────────────────────

interface ServerPluginInfo {
  mailboxLabelDefault?: string;
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  type: string;
  /** Requested execution tier (privileged plugins run same-origin). */
  tier?: PluginTier;
  permissions: string[];
  entrypoint: string;
  forceEnabled: boolean;
  /** On for users who haven't chosen; absent from older servers, which counts as on. */
  defaultOn?: boolean;
  /** Content hash of the bundle - changes whenever code changes, even if the version doesn't */
  bundleHash?: string;
  updatedAt?: string;
  /** True when the plugin was loaded from the server's PLUGIN_DEV_DIR */
  dev?: boolean;
  /** The device's OS policy refuses it. Its data stays, and it doesn't run. */
  refused?: boolean;
  /** Installed, but the server doesn't hand it out now (comes with `refused`). */
  stopped?: InstalledPlugin['stoppedByServer'];
  /** Allowlist of origins this plugin may target via api.http.fetch(). */
  httpOrigins?: string[];
  /** Allowlist of same-origin /api/* paths this plugin may target via api.http.post(). */
  apiPostPaths?: string[];
  /** The outside pages the plugin's frames may embed. */
  frameOrigins?: string[];
  /** Per-user settings schema, captured from the manifest server-side. */
  settingsSchema?: InstalledPlugin['settingsSchema'];
  /** Plugin-declared i18n tables (locale -> key -> string), from the manifest. */
  locales?: InstalledPlugin['locales'];
  credentials?: InstalledPlugin['credentials'];
}

const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === 'string');

/**
 * One entry of the server's plugin list, as the store takes it: null when it
 * has no id, and refused, with its lists and credentials dropped, when a list
 * isn't a list of strings or the credentials aren't an object. Such an entry
 * is never fetched or run (fetchServerBundles), and nothing downstream sees a
 * string where it expects a list: on a string, `.includes` is a substring test.
 */
export function serverPluginEntry(raw: unknown): ServerPluginInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entry = raw as ServerPluginInfo & Record<string, unknown>;
  if (typeof entry.id !== 'string' || !entry.id) return null;
  const listBroken = (['permissions', 'httpOrigins', 'apiPostPaths', 'frameOrigins'] as const)
    .some((field) => entry[field] !== undefined && !isStringList(entry[field]));
  const credentials = entry.credentials as unknown;
  const credentialsBroken = credentials !== undefined && (credentials === null || typeof credentials !== 'object' || Array.isArray(credentials));
  if (listBroken || credentialsBroken) {
    const { httpOrigins: _h, apiPostPaths: _a, frameOrigins: _f, credentials: _c, ...rest } = entry;
    return { ...rest, permissions: [], refused: true };
  }
  const stopped = entry.stopped === 'admin-off' || entry.stopped === 'outside-hosts' ? entry.stopped : undefined;
  return { ...entry, permissions: entry.permissions ?? [], stopped, ...(stopped ? { refused: true } : {}) };
}

/**
 * What a plugin may do: from its verified statement when the server lists a
 * hybrid key (checkManagedShape), else from the server's answer, as before.
 */
function signedShape(sp: ServerPluginInfo, shape: ShapeCheck) {
  const statement = shape.kind === 'verified' ? parseStatement(shape.signature.statement) : null;
  if (!statement) {
    return {
      permissions: sp.permissions,
      ...(sp.tier ? { tier: sp.tier } : {}),
      httpOrigins: sp.httpOrigins,
      apiPostPaths: sp.apiPostPaths,
      frameOrigins: sp.frameOrigins,
      credentials: sp.credentials,
      signedStatement: undefined,
    };
  }
  return {
    permissions: statement.permissions,
    ...(statement.tier ? { tier: statement.tier as PluginTier } : {}),
    httpOrigins: statement.httpOrigins,
    apiPostPaths: statement.apiPostPaths,
    frameOrigins: statement.frameOrigins,
    credentials: (statement.credentials ?? undefined) as InstalledPlugin['credentials'],
    signedStatement: (shape as { signature: InstalledPlugin['signedStatement'] }).signature,
  };
}

/**
 * Server-owned metadata, passed through verbatim on every sync. Centralised in
 * ONE place so a newly added passthrough field can't be silently dropped at one
 * of several copy sites - which is exactly what previously lost `settingsSchema`
 * (hence the old "schema drift" special-case) and then `locales`. Excludes
 * fields the client owns (id, type, enabled/status, settings, adminApproved).
 * What the plugin may do comes from signedShape.
 */
function serverMeta(sp: ServerPluginInfo, shape: ShapeCheck) {
  return {
    name: sp.name,
    version: sp.version,
    author: sp.author,
    description: sp.description,
    entrypoint: sp.entrypoint,
    tier: undefined,
    ...signedShape(sp, shape),
    managed: true as const,
    forceEnabled: sp.forceEnabled,
    defaultOn: sp.defaultOn !== false,
    bundleHash: sp.bundleHash,
    settingsSchema: sp.settingsSchema,
    locales: sp.locales,
    mailboxLabels: undefined,
    refusedByServer: undefined,
    stoppedByServer: undefined,
    signatureUnchecked: undefined,
  };
}

const SERVER_MANAGED_KEY = 'server-managed-plugin-ids';

function getServerManagedPluginIds(): Set<string> {
  try {
    const raw = localStorage.getItem(SERVER_MANAGED_KEY);
    return raw ? new Set(JSON.parse(raw)) : new Set();
  } catch { return new Set(); }
}

function setServerManagedPluginIds(ids: Set<string>): void {
  try {
    localStorage.setItem(SERVER_MANAGED_KEY, JSON.stringify([...ids]));
  } catch { /* ok */ }
}

function dedupeInstalledPlugins(plugins: InstalledPlugin[]): InstalledPlugin[] {
  const byId = new Map<string, InstalledPlugin>();

  for (const plugin of plugins) {
    const existing = byId.get(plugin.id);
    if (!existing) {
      byId.set(plugin.id, plugin);
      continue;
    }

    byId.set(plugin.id, {
      ...existing,
      ...plugin,
      enabled: existing.enabled || plugin.enabled,
      status: existing.enabled || plugin.enabled ? 'enabled' : plugin.status,
      settings: { ...existing.settings, ...plugin.settings },
      error: plugin.error ?? existing.error,
      managed: existing.managed || plugin.managed,
      forceEnabled: existing.forceEnabled || plugin.forceEnabled,
    });
  }

  return [...byId.values()];
}

function markServerManagedPlugins(plugins: InstalledPlugin[]): InstalledPlugin[] {
  const serverIds = getServerManagedPluginIds();
  if (serverIds.size === 0) return plugins;
  return plugins.map(plugin =>
    serverIds.has(plugin.id) ? { ...plugin, managed: true } : plugin
  );
}

/** The administrator's plugins running on this page: the ones a removal check asks about. */
function runningServerPluginIds(): string[] {
  return usePluginStore.getState().plugins.filter(p => p.managed && getActivePlugin(p.id)).map(p => p.id);
}

/**
 * The administrator removed these plugins while the app was open: `asked`
 * were asked about. Only once a second answer says so (lib/plugin-gone.ts).
 */
async function removeGoneServerPlugins(ids: string[], asked: string[]): Promise<void> {
  for (const id of confirmGone(asked, ids)) {
    const plugin = usePluginStore.getState().plugins.find(p => p.id === id);
    if (!plugin?.managed) continue;
    await runtime?.runUninstallHook?.(id, 'admin').catch(() => {});
    removePluginData(id);
    usePluginStore.setState(state => ({ plugins: state.plugins.filter(p => p.id !== id) }));
    const serverIds = getServerManagedPluginIds();
    serverIds.delete(id);
    setServerManagedPluginIds(serverIds);
  }
}

/**
 * Sync server-managed plugins to the client.
 * Downloads missing plugin bundles and installs them into IndexedDB + store.
 * Force-enabled plugins are auto-enabled.
 * Plugins removed from the server are cleaned up from the client.
 */
async function syncServerPlugins(
  get: () => PluginStoreState,
  set: SetPluginStore,
): Promise<'signed-out' | void> {
  try {
    const res = await fetchServerPluginList();
    markPluginStart('list');
    if (res.status === 401) return 'signed-out';
    if (!res.ok) {
      set({ serverPluginsSynced: false });
      return;
    }

    const data = res.data as { plugins: unknown[] };
    if (!data?.plugins || !Array.isArray(data.plugins)) return;

    const serverPlugins = data.plugins.map(serverPluginEntry).filter((sp): sp is ServerPluginInfo => sp !== null);
    const serverPluginIds = new Set(serverPlugins.map(p => p.id));

    // Track which plugins came from the server (so we can clean up stale ones)
    const prevServerIds = getServerManagedPluginIds();

    // Which bundles this browser has, in one IndexedDB request. The loop used
    // to read every bundle in full, one plugin after another, only to see
    // whether it was there; with a dozen plugins that held up the start by
    // most of a second. A storage error counts as "none cached" (#636).
    const cachedIds = new Set(await pluginStorage.codeIds().catch(() => [] as string[]));

    markPluginStart('cached-ids');
    const outcomes = await fetchServerBundles(serverPlugins, get, cachedIds);
    const labels = new Map<string, InstalledPlugin['mailboxLabels']>();
    await Promise.all(outcomes.map(async outcome => {
      if (!outcome || outcome.refused || outcome.shape.kind === 'refused' || outcome.shape.kind === 'unchecked') return;
      const { sp, shape } = outcome;
      if (typeof sp.mailboxLabelDefault !== 'string' || !signedShape(sp, shape).permissions.includes('admin:config')) return;
      try {
        const response = await apiFetch(`/api/admin/plugins/${encodeURIComponent(sp.id)}/config?public=1`, {
          signal: AbortSignal.timeout(3000),
        });
        if (!response.ok) return;
        const saved = await response.json();
        labels.set(sp.id, parseMailboxLabels(saved.mailboxDisplayNamesV1 ?? sp.mailboxLabelDefault));
      } catch { /* Missing labels must not prevent plugin sync. */ }
    }));
    markPluginStart('bundles');

    for (const outcome of outcomes) {
      if (!outcome) continue;
      const { sp, isNew, needsBundle } = outcome;
      const local = get().plugins.find(p => p.id === sp.id);

      // The server refuses it, or no signature covers what it lists now: it stops,
      // on what it was verified as before, and its data stays.
      const refusal = outcome.refused
        ? (sp.stopped === 'admin-off' ? 'the administrator turned it off'
          : sp.stopped === 'outside-hosts' ? 'it reaches outside hosts while the server must not'
            : sp.refused ? 'the server refuses it' : null)
        : outcome.shape.kind === 'refused' ? `its signature does not cover what the server lists now (${outcome.shape.reason})` : null;
      if (refusal) {
        if (local) stopRefusedPlugin(local, refusal, set, sp.stopped);
        continue;
      }
      if (outcome.refused) continue;
      // The signature couldn't be checked and what the server lists differs from what was:
      // not on this page.
      if (outcome.shape.kind === 'unchecked') {
        if (local) holdUncheckedPlugin(local, outcome.shape.state, set);
        continue;
      }

      if (isNew || !local) {
        const plugin = newServerPlugin(sp, outcome.shape);
        plugin.mailboxLabels = labels.get(sp.id);
        set(state =>
          state.plugins.some(p => p.id === sp.id)
            ? {}
            : { plugins: [...state.plugins, plugin], settingsAccount: settingsOwner() },
        );
        continue;
      }

      const { next, deactivate } = followServerPlugin(local, sp, outcome.shape);
      next.mailboxLabels = labels.get(sp.id);
      if (deactivate) deactivatePlugin(sp.id);
      if (needsBundle || JSON.stringify(next) !== JSON.stringify(local)) {
        set(state => ({
          plugins: state.plugins.map(p => (p.id === sp.id ? next : p)),
        }));
      }
    }

    // Ensure no duplicate IDs remain after sync.
    set(state => ({ plugins: dedupeInstalledPlugins(state.plugins) }));

    // Remove plugins that were previously server-managed but no longer on the
    // server, once a second list says so too (lib/plugin-gone.ts).
    const missing = [...prevServerIds].filter(id => !serverPluginIds.has(id));
    const staleIds = confirmGone(prevServerIds, missing);
    if (staleIds.length > 0) {
      // The admin removed them: same cleanup as an uninstall, so their data
      // doesn't come back if the admin installs the plugin again.
      for (const id of staleIds) removePluginData(id);
      const staleSet = new Set(staleIds);
      set(state => ({
        plugins: state.plugins.filter(p => !staleSet.has(p.id)),
      }));
    }

    // Persist current server plugin IDs for future cleanup, with those that
    // wait for a second list.
    setServerManagedPluginIds(new Set([...serverPluginIds, ...missing.filter(id => !staleIds.includes(id))]));
    // A bundle that couldn't be fetched leaves its plugin out: not in full.
    set({ serverPluginsSynced: outcomes.every((outcome) => outcome !== null) });
  } catch {
    // Sync failure is non-fatal - client continues with local plugins
    console.warn('[plugin-store] Server plugin sync failed, using local plugins only');
    set({ serverPluginsSynced: false });
  }
}

/**
 * The bundles a sync of the server's plugins needs, fetched side by side.
 * null for a plugin whose bundle couldn't be fetched.
 */
async function fetchServerBundles(
  serverPlugins: ServerPluginInfo[],
  get: () => PluginStoreState,
  cachedIds: ReadonlySet<string>,
) {
  // Install or update server plugins that are missing/outdated locally.
  // Downloads run side by side; the store is updated afterwards in the
  // server's order, so the list keeps that order.
  return Promise.all(serverPlugins.map(async (sp) => {
    const local = get().plugins.find(p => p.id === sp.id);

    // Refused by the device's policy: fetch nothing and change nothing. It stays in
    // the sync's server ids, so it isn't taken for removed and its data stays.
    if (sp.refused || !pluginAllowedByDesktopPolicy(sp.id)) return { sp, isNew: false, needsBundle: false, refused: true as const };

    if (!local) {
      // New server plugin - download bundle and install.
      const code = await downloadPluginBundle(sp);
      if (!code) return null;
      const shape = await pluginShape(sp, null);
      if (shape.kind === 'refused' || shape.kind === 'unchecked') return null;
      await cacheManagedBundle(sp.id, code);
      return { sp, isNew: true, needsBundle: true, refused: false as const, shape };
    }

    // Existing plugin. Re-download the bundle only when the code actually
    // changed or the local copy is gone, but ALWAYS re-derive server-owned
    // metadata from one place (serverMeta) so no passthrough field is
    // silently dropped on a metadata-only change. Only write when something
    // differs, to avoid a needless persist/re-render on every sync.
    //
    // The record (persisted store) and the bundle (IndexedDB) have separate
    // lifetimes: the bundle can be evicted, cleared, or never have been
    // written in this browser while the record says everything is current.
    // The loader used to strand such plugins on "No bundle in storage" with
    // no way for a non-admin to recover (#636); a missing local copy is
    // treated exactly like a changed one instead.
    const needsBundle =
      !cachedIds.has(sp.id) ||
      local.version !== sp.version ||
      // bundleHash mismatch covers re-uploads of the same version with new
      // code; a falsy local hash (older installs) also forces a refresh so
      // we capture the hash on the next sync.
      (!!sp.bundleHash && local.bundleHash !== sp.bundleHash);

    let code: string | null = null;
    if (needsBundle) {
      code = await downloadPluginBundle(sp);
      if (!code) {
        // The new version can't be had or checked now. The old one keeps running only when the
        // server lists the same shape for it (an update of the code alone); an admin's narrowing
        // or widening by a new version waits for a check.
        if (local.signedStatement && !keptShapeMatches(local, sp)) {
          return { sp, isNew: false, needsBundle: false, refused: false as const, shape: { kind: 'unchecked' as const, state: 'unchecked' as const } };
        }
        return null;
      }
    }
    // Also with the bundle cached: what the server lists must be what a signature covers.
    let shape = await pluginShape(sp, local.signedStatement);
    if (shape.kind === 'unchecked') {
      // The check can't run. The kept statement, verified before, still decides: the plugin
      // runs on it only when the server lists exactly that (an admin's narrowing or widening
      // waits for a check), and a new bundle isn't taken.
      if (code !== null || !keptStatementMatches(local, sp)) return { sp, isNew: false, needsBundle: false, refused: false as const, shape };
      shape = { kind: 'verified', signature: local.signedStatement! };
    }
    // A download verified its signature against the same answer, so its shape check holds.
    if (code !== null) await cacheManagedBundle(sp.id, code);
    return { sp, isNew: false, needsBundle, refused: false as const, shape };
  }));
}

/**
 * checkManagedShape, logged. `unchecked` when the check can't run (a key or
 * signature document that can't be had, an error in the check, a hybrid key
 * gone or changed); the sync then decides on the kept statement
 * (keptStatementMatches) and stores nothing of it.
 */
async function pluginShape(sp: ServerPluginInfo, known: InstalledPlugin['signedStatement'] | null): Promise<ShapeCheck | { kind: 'unchecked'; state: UncheckedState }> {
  try {
    const shape = await checkManagedShape(sp, known);
    if (shape.kind === 'refused') console.error(`[plugin-store] Refusing plugin "${sp.id}": ${shape.reason}`);
    return shape;
  } catch (err) {
    console.error(`[plugin-store] Could not check the signature of plugin "${sp.id}": ${errorMessage(err)}`);
    const state = (err as { name?: unknown } | null)?.name === 'ShapeUncheckedError' ? (err as { state?: UncheckedState }).state : undefined;
    return { kind: 'unchecked', state: state === 'key-gone' || state === 'key-changed' ? state : 'unchecked' };
  }
}

/** Whether the server lists exactly what the record's kept statement says, for the cached bundle. */
function keptStatementMatches(local: InstalledPlugin, sp: ServerPluginInfo): boolean {
  const kept = parseStatement(local.signedStatement?.statement);
  return !!kept && !!sp.bundleHash && sp.bundleHash === local.bundleHash && statementMismatch(kept, sp, sp.bundleHash) === null;
}

/** Whether the server lists the kept statement's shape (tier, permissions, reach), whatever version and code. */
function keptShapeMatches(local: InstalledPlugin, sp: ServerPluginInfo): boolean {
  const kept = parseStatement(local.signedStatement?.statement);
  return !!kept && statementMismatch(kept, { ...sp, version: kept.version }, kept.bundleHash) === null;
}

/** Doesn't start a plugin this page couldn't check; nothing of it is stored, the next start checks again. */
function holdUncheckedPlugin(
  local: InstalledPlugin,
  why: UncheckedState,
  set: SetPluginStore,
): void {
  deactivatePlugin(local.id);
  set(state => ({
    plugins: state.plugins.map(p => (p.id === local.id
      ? { ...p, signatureUnchecked: why, status: 'error' as const, error: uncheckedError(why) }
      : p)),
  }));
}

/** The card's code for a plugin this page couldn't check (plugins.settings.error_*). */
function uncheckedError(why: UncheckedState): string {
  return why === 'key-gone' ? PLUGIN_SIGNING_KEY_GONE_ERROR : why === 'key-changed' ? PLUGIN_SIGNING_KEY_CHANGED_ERROR : PLUGIN_SIGNATURE_UNCHECKED_ERROR;
}

/** Stops a plugin the server's last answer refuses; its record, data and bundle stay. */
function stopRefusedPlugin(
  local: InstalledPlugin,
  reason: string,
  set: SetPluginStore,
  stopped?: InstalledPlugin['stoppedByServer'],
): void {
  deactivatePlugin(local.id);
  set(state => ({
    plugins: state.plugins.map(p => (p.id === local.id
      ? { ...p, refusedByServer: reason, stoppedByServer: stopped, status: 'error' as const, error: refusedError(stopped) }
      : p)),
  }));
}

/** The card's code for a plugin the server stopped. */
function refusedError(stopped: InstalledPlugin['stoppedByServer']): string {
  return stopped === 'admin-off' ? PLUGIN_ADMIN_OFF_ERROR : stopped === 'outside-hosts' ? PLUGIN_REFUSED_ERROR : PLUGIN_SERVER_REFUSED_ERROR;
}

/** The administrator turned these plugins off while the app was open: they stop, their data stays. */
function stopServerPlugins(ids: string[]): void {
  for (const id of ids) {
    const plugin = usePluginStore.getState().plugins.find(p => p.id === id);
    if (plugin?.managed) stopRefusedPlugin(plugin, 'the administrator turned it off', usePluginStore.setState, 'admin-off');
  }
}

/** The record of a server plugin this browser doesn't have yet. */
function newServerPlugin(sp: ServerPluginInfo, shape: ShapeCheck): InstalledPlugin {
  // An admin's plugin is on for everyone unless the admin chose
  // "Off until users turn it on".
  // What the user chose for it in another browser comes first (#1327).
  const synced = syncedPluginOn(sp.id);
  const on = sp.forceEnabled || (synced ?? sp.defaultOn !== false);
  return {
    id: sp.id,
    type: sp.type as InstalledPlugin['type'],
    enabled: on,
    status: on ? 'enabled' : 'installed',
    ...(synced !== undefined ? { chosen: true } : on && !sp.forceEnabled ? { autoEnabled: true } : {}),
    adminApproved: true, // Server-managed plugins are always approved
    settings: settingsOnArrival(sp),
    ...serverMeta(sp, shape),
  };
}

/**
 * A server plugin this browser has, with the server's metadata and, while the
 * user hasn't chosen, the admin's default; `deactivate` when that turns it off.
 */
function followServerPlugin(local: InstalledPlugin, sp: ServerPluginInfo, shape: ShapeCheck): { next: InstalledPlugin; deactivate: boolean } {
  // Force-enable in the same pass when the server flips it on, so the user
  // doesn't need a second refresh for it to run. Until the user chooses,
  // the admin's default decides: on, or off ("Off until users turn it
  // on"), which only takes back what the default turned on.
  const followsDefault = !local.chosen && !sp.forceEnabled;
  // Not chosen here, but in another browser of the account (#1327).
  const synced = followsDefault ? syncedPluginOn(sp.id) : undefined;
  const defaultOn = sp.defaultOn !== false;
  const shouldAutoEnable = !local.enabled && (sp.forceEnabled || synced === true || (followsDefault && synced === undefined && defaultOn));
  const shouldAutoDisable = local.enabled && followsDefault && (synced === false || (synced === undefined && !defaultOn && !!local.autoEnabled));
  const next: InstalledPlugin = {
    ...local,
    // Refused at the last start and accepted now: it runs again as the user left it.
    ...(local.refusedByServer || local.signatureUnchecked ? { status: local.enabled ? 'enabled' as const : 'installed' as const, error: undefined } : {}),
    ...serverMeta(sp, shape),
    ...(shouldAutoEnable ? { enabled: true, status: 'enabled' as const, ...(sp.forceEnabled ? {} : synced ? { chosen: true } : { autoEnabled: true }) } : {}),
    ...(shouldAutoDisable ? { enabled: false, status: 'installed' as const, autoEnabled: false, ...(synced === false ? { chosen: true } : {}) } : {}),
  };
  return { next, deactivate: shouldAutoDisable };
}

/**
 * Download + signature-check a managed bundle; `null` (after logging) on any
 * failure so the sync loop skips that plugin and carries on with the rest.
 * The sandbox loader shares the same download path
 * (`lib/plugin-sandbox/bundle-fetch`) to refill a missing bundle at load time.
 */
async function downloadPluginBundle(sp: ServerPluginInfo): Promise<string | null> {
  try {
    return await downloadManagedBundle(sp);
  } catch (err) {
    console.error(`[plugin-store] ${errorMessage(err)}`);
    return null;
  }
}

/**
 * Caching is best effort. Where IndexedDB can't be written (some private
 * windows, storage disabled) the plugin must still be listed: the loader
 * fetches a managed bundle again when no local copy exists (#1327).
 */
async function cacheManagedBundle(pluginId: string, code: string): Promise<void> {
  try {
    await pluginStorage.saveCode(pluginId, code);
  } catch (err) {
    console.warn(`[plugin-store] Could not cache bundle for "${pluginId}":`, err);
  }
}

// ─── Server-side admin-approval helpers ───────────────────────

async function checkServerApproval(pluginId: string, bundleHash: string): Promise<{ status: 'pending' | 'approved' | 'denied' | 'not-requested' } | null> {
  try {
    const url = `/api/plugin-approval-status?pluginId=${encodeURIComponent(pluginId)}&bundleHash=${encodeURIComponent(bundleHash)}`;
    const res = await apiFetch(url);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * Whether a user's plugin that isn't running starts once more when it is
 * removed, for its onUninstall: the last time it ran it registered one, with
 * every permission it asks for granted, and it wasn't switched off for failing
 * (the circuit breaker, a refusal). Nothing more than it last ran with: the
 * same permissions, and only while device policy and the admin still let it
 * run (mayStartForUninstall). The removal question says so (plugins-settings).
 */
export function startsOnceForUninstall(plugin: InstalledPlugin): boolean {
  if (plugin.managed || getActivePlugin(plugin.id) || plugin.status === 'error') return false;
  if (!pluginMayRunByDesktopPolicy(plugin)) return false;
  if (!rememberedHooks(plugin)?.includes('onUninstall')) return false;
  const implicit = new Set<string>(IMPLICIT_PERMISSIONS);
  const granted = new Set(plugin.grantedPermissions ?? []);
  return (plugin.permissions ?? []).every((perm) => implicit.has(perm) || granted.has(perm));
}

/** {@link startsOnceForUninstall}, and the admin's approval and the policy still let it run. */
async function mayStartForUninstall(
  plugin: InstalledPlugin,
  set: SetPluginStore,
): Promise<boolean> {
  if (!startsOnceForUninstall(plugin)) return false;
  return userPluginMayRun(plugin, set, { request: false });
}

/**
 * Take back this package's approval request; the server drops it only while
 * it is pending and the request is this user's. Best effort.
 */
function withdrawApprovalRequest(plugin: InstalledPlugin): void {
  if (!plugin.approvalHash) return;
  const url = `/api/plugin-approval-status?pluginId=${encodeURIComponent(plugin.id)}&bundleHash=${encodeURIComponent(plugin.approvalHash)}`;
  void Promise.resolve().then(() => apiFetch(url, { method: 'DELETE' })).catch(() => {});
}

/**
 * Send the package to the server for an admin to review. The server reads
 * the manifest and code from the ZIP and pins the request to the hash it
 * computes itself. Returns the resulting status, or undefined when the
 * server could not be reached.
 */
async function submitApprovalRequest(
  plugin: InstalledPlugin,
  code?: string,
): Promise<InstalledPlugin['approvalStatus']> {
  if (!plugin.packageManifest) return undefined;
  try {
    const source = code ?? await pluginStorage.getCode(plugin.id);
    if (!source) return undefined;
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    zip.file('manifest.json', JSON.stringify(plugin.packageManifest));
    zip.file(String(plugin.packageManifest.entrypoint ?? plugin.entrypoint), source);
    const form = new FormData();
    form.append('file', await zip.generateAsync({ type: 'blob' }), `${plugin.id}.zip`);
    const res = await apiFetch('/api/plugin-approval-status', { method: 'POST', body: form });
    if (!res.ok) return undefined;
    const data = await res.json() as { status?: InstalledPlugin['approvalStatus'] };
    return data.status;
  } catch {
    return undefined;
  }
}

/**
 * Whether a plugin the user installed may run now: user plugins must be
 * allowed by policy, and when approval is required the server must have
 * approved this exact package. Records the outcome on the plugin so the
 * settings page can explain it. With `request`, an unknown package is sent
 * for review.
 */
async function userPluginMayRun(
  plugin: InstalledPlugin,
  set: SetPluginStore,
  opts: { request: boolean },
): Promise<boolean> {
  const policy = usePolicyStore.getState();
  const mark = (patch: Partial<InstalledPlugin>) => set(state => ({
    plugins: state.plugins.map(p => (p.id === plugin.id ? { ...p, ...patch } : p)),
  }));
  if (!policy.isFeatureEnabled('pluginsUploadEnabled')) {
    mark({ status: 'error', error: 'user-plugins-off' });
    return false;
  }
  if (plugin.id === SMIME_PLUGIN_ID && !policy.isFeatureEnabled('smimeEnabled')) {
    mark({ status: 'error', error: PLUGIN_SERVER_REFUSED_ERROR });
    return false;
  }
  if (!policy.isFeatureEnabled('requirePluginApproval')) return true;
  if (!plugin.approvalHash) {
    mark({ status: 'error', error: 'approval-unavailable' });
    return false;
  }
  let status = (await checkServerApproval(plugin.id, plugin.approvalHash))?.status;
  if (opts.request && (status === 'not-requested' || status === undefined)) {
    status = await submitApprovalRequest(plugin) ?? status;
  }
  if (status === 'approved') {
    mark({ approvalStatus: 'approved' });
    return true;
  }
  mark({ approvalStatus: status, status: 'error', error: status === 'denied' ? 'approval-denied' : 'approval-pending' });
  return false;
}

// The device's OS policy changed while the app runs: what it now refuses stops, with
// its record and data left alone, and what it allows again starts as the user left it.
function applyDesktopPluginPolicy(): void {
  const { plugins, setPluginStatus } = usePluginStore.getState();
  for (const plugin of plugins) {
    const allowed = pluginMayRunByDesktopPolicy(plugin);
    if (!allowed && getActivePlugin(plugin.id)) {
      deactivatePlugin(plugin.id);
      setPluginStatus(plugin.id, 'error', PLUGIN_POLICY_REFUSED_ERROR);
    } else if (allowed && plugin.error === PLUGIN_POLICY_REFUSED_ERROR) {
      setPluginStatus(plugin.id, plugin.enabled ? 'enabled' : 'installed');
      if (plugin.enabled) void loadPlugin(plugin);
    }
  }
}
onDesktopPolicyChange(applyDesktopPluginPolicy);

// Whatever changed a plugin's settings (Settings, a server sync, an
// import), the running plugin hears it right away, and slots it opens later
// start with the new values: they are built from the running plugin's record.
usePluginStore.subscribe((state, prev) => {
  if (state.plugins === prev.plugins) return;
  for (const plugin of state.plugins) {
    const before = prev.plugins.find((p) => p.id === plugin.id);
    if (!before || before.settings === plugin.settings) continue;
    const active = getActivePlugin(plugin.id);
    if (active) active.plugin = { ...active.plugin, settings: plugin.settings };
    const next = effectiveSettings(plugin);
    runtime?.forEachInstance(plugin.id, (instance) => instance.setSettings(next));
  }
});

/**
 * A frame gets the microphone, camera and screen when it is created, and
 * keeps them. So whenever a running plugin's grants change, for whatever
 * reason (Settings, a sign-out, another tab), its frames are closed at once,
 * and it starts again with what it may use now.
 */
usePluginStore.subscribe((state, prev) => {
  if (state.plugins === prev.plugins || !runtime) return;
  const changed = state.plugins.filter((plugin) => {
    const before = prev.plugins.find((p) => p.id === plugin.id);
    return before && before !== plugin && before.enabled && plugin.enabled && userGrantsKey(before) !== userGrantsKey(plugin);
  }).map((plugin) => plugin.id);
  for (const id of changed) {
    deactivatePlugin(id);
    // Also those of a start that isn't done yet.
    runtime.forEachInstance(id, (instance) => instance.destroy());
    const latest = usePluginStore.getState().plugins.find((p) => p.id === id);
    if (latest?.enabled && latest.status !== 'error') void loadPlugin(latest).catch(() => {});
  }
});

// Another tab of this browser: a permission taken back there is taken back
// here too, or this tab's frames would keep it, and its next write would put
// the grant back. Only ever takes away; a new grant starts with the next load.
// The user's answer about a plugin that holds mail after errors counts here
// too: left off there, it holds nothing here; turned on there, it starts here
// as well, and mail waits until it runs. A list that only lacks the hold is no
// answer: that window never knew of it. One that is off here takes the hold
// over, so that this window's list doesn't drop it for the next page load.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== 'plugin-storage' || !event.newValue) return;
    if (!event.newValue.includes('"declinedPermissions"') && !event.newValue.includes('"holdsSends":true') && !usePluginStore.getState().plugins.some((p) => p.holdsSends)) return;
    let stored: InstalledPlugin[];
    try {
      stored = (JSON.parse(event.newValue) as { state?: { plugins?: InstalledPlugin[] } }).state?.plugins ?? [];
    } catch {
      return;
    }
    for (const { id, declinedPermissions, enabled, holdsSends, heldSince = 0, sendsAnsweredAt = 0 } of stored) {
      const plugin = usePluginStore.getState().plugins.find((p) => p.id === id);
      const takenBack = (declinedPermissions ?? []).filter((perm) => ALWAYS_ASK_USER.has(perm) && plugin?.grantedPermissions?.includes(perm));
      if (takenBack.length > 0) recordAnswer(id, takenBack, false, usePluginStore.setState);
      // One turned on here holds mail only until it runs.
      if (!plugin || plugin.enabled) continue;
      if (holdsSends) {
        if (!plugin.holdsSends && heldSince > (plugin.sendsAnsweredAt ?? 0)) patchPlugin(id, { holdsSends, heldSince });
        continue;
      }
      if (!plugin.holdsSends || sendsAnsweredAt <= (plugin.heldSince ?? 0)) continue;
      if (enabled) void usePluginStore.getState().enablePlugin(id);
      else if (holdsSends === false) leaveOff(id, sendsAnsweredAt);
    }
  });
}

// A plugin the user installed runs on that user's consent and settings. Once
// everyone has signed out, the next person at this browser must be asked
// again: the code stays, the grants and settings go, and it is left off.
// The admin's plugins stay, on or off as the admin has them: that person's
// settings, switches and answers about their own certificates go. One the
// admin has on and that person turned off comes on with the next sync.
onFullSignOut(() => {
  const { plugins } = usePluginStore.getState();
  const forced = (plugin: InstalledPlugin) => !!plugin.forceEnabled || usePolicyStore.getState().isPluginForceEnabled(plugin.id);
  const staysOn = (plugin: InstalledPlugin) => !!plugin.managed && plugin.enabled && (forced(plugin) || plugin.defaultOn !== false);
  for (const plugin of plugins) {
    if (plugin.enabled && !staysOn(plugin)) deactivatePlugin(plugin.id);
  }
  usePluginStore.setState({
    settingsAccount: null,
    plugins: plugins.map((plugin) => {
      if (plugin.managed) {
        const { grantedPermissions: _kept, declinedPermissions: _declined, chosen: _chosen, holdsSends: _held, heldSince: _since, sendsAnsweredAt: _answered, ...kept } = plugin;
        if (!plugin.enabled) return { ...kept, settings: {} };
        if (staysOn(plugin)) return { ...kept, settings: {}, ...(forced(plugin) ? {} : { autoEnabled: true }) };
        return { ...kept, settings: {}, enabled: false, autoEnabled: false, ...(plugin.status === 'error' ? {} : { status: 'installed' as PluginStatus }) };
      }
      const { grantedPermissions: _granted, holdsSends: _held, heldSince: _since, sendsAnsweredAt: _answered, ...rest } = plugin;
      return { ...rest, enabled: false, status: 'disabled' as PluginStatus, error: undefined, settings: {} };
    }),
  });
});

/**
 * A wipe of the whole device: no plugin keeps running, listed, or stored
 * here. The admin's plugins come back from the server at the next sign-in;
 * the user's own are gone, as everything else of theirs is.
 */
export async function forgetPluginsOnDevice(): Promise<void> {
  const { plugins } = usePluginStore.getState();
  for (const plugin of plugins) deactivatePlugin(plugin.id);
  usePluginStore.setState({ plugins: [], settingsAccount: null, initialized: false, serverPluginsSynced: false });
  const ids = new Set([...plugins.map((plugin) => plugin.id), ...await pluginStorage.codeIds().catch(() => [] as string[])]);
  await Promise.all([...ids].flatMap((id) => [pluginStorage.deleteCode(id).catch(() => {}), pluginStorage.deletePreview(id).catch(() => {})]));
  // Last: dropping the list above writes the ids it removed (plugin-section-owners.ts).
  forgetAllPluginHostKeys();
}

/** The toasts and the plugin list's texts about `plugin`, in the user's language. */
async function pluginToasts(plugin: InstalledPlugin) {
  const [{ toast }, { messagesFor }, { getByPath }] = await Promise.all([
    import('@/stores/toast-store'), import('@/lib/plugin-sandbox/host-api-app'), import('@/lib/get-by-path'),
  ]);
  const messages = await messagesFor(getEffectiveLocale());
  const say = (key: string) => {
    const value = getByPath(messages, `plugins.settings.${key}`);
    return typeof value === 'string' ? value.replace('{name}', displayName(plugin)) : key;
  };
  return { toast, say };
}

function patchPlugin(id: string, patch: Partial<InstalledPlugin>): void {
  usePluginStore.setState((state) => ({ plugins: state.plugins.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));
}

/** The user sends without a plugin that was turned off after errors; `at`: when they said so. */
function leaveOff(id: string, at = Date.now()): void {
  patchPlugin(id, { holdsSends: false, heldSince: undefined, sendsAnsweredAt: at });
}

/** For a switch the user turned here, which other windows follow; one that came with the account's settings isn't. */
function answeredNow(id: string): Pick<InstalledPlugin, 'sendsAnsweredAt'> {
  return applyingSynced.has(id) ? {} : { sendsAnsweredAt: Date.now() };
}

/** A send waits because these plugins were turned off after errors: say so, with the two ways on. */
async function tellSendHeld(ids: readonly string[]): Promise<void> {
  for (const plugin of usePluginStore.getState().plugins.filter((p) => ids.includes(p.id))) {
    const { toast, say } = await pluginToasts(plugin);
    toast.error(say('send_held'), {
      message: say('send_held_hint'),
      group: `plugin-holds-sends:${plugin.id}`,
      action: { label: say('toast_approved_turn_on'), onClick: () => { void usePluginStore.getState().enablePlugin(plugin.id); } },
      secondaryAction: {
        label: say('send_held_leave_off'),
        onClick: () => leaveOff(plugin.id),
      },
    });
  }
}

/**
 * A plugin the user installed waits for an administrator's approval. The
 * answer used to reach the browser only when the user flipped the switch
 * again: the list said "Waiting for approval" after the approval, through
 * reloads. Now each policy refresh (tab back in view, at most once a minute,
 * and every 15 minutes) asks the server about the plugins still waiting, and
 * an approval clears the line and says so, with Turn on (the consent for its
 * permissions comes with that click). A denial shows as one.
 */
export async function refreshPendingApprovals(): Promise<void> {
  const waiting = usePluginStore.getState().plugins.filter((p) => !p.managed && p.approvalStatus === 'pending' && p.approvalHash);
  for (const plugin of waiting) {
    const status = (await checkServerApproval(plugin.id, plugin.approvalHash as string))?.status;
    if (status !== 'approved' && status !== 'denied') continue;
    usePluginStore.setState((state) => ({
      plugins: state.plugins.map((p) => {
        if (p.id !== plugin.id || p.approvalHash !== plugin.approvalHash) return p;
        return status === 'approved'
          ? { ...p, approvalStatus: 'approved', status: p.enabled ? p.status : 'disabled', error: undefined }
          : { ...p, approvalStatus: 'denied', status: 'error', error: 'approval-denied' };
      }),
    }));
    if (status !== 'approved') continue;
    const { toast, say } = await pluginToasts(plugin);
    toast.info(say('toast_approved'), {
      action: { label: say('toast_approved_turn_on'), onClick: () => { void usePluginStore.getState().enablePlugin(plugin.id); } },
    });
  }
}

// Send guards the admin requires hold sends while they aren't running
// (lib/plugin-send-guards.ts). No plugins run in Lite.
if (!IS_LITE) {
  usePolicyStore.subscribe((state, previous) => {
    // A policy fetch has landed: the moment to look, as often as the policy is looked at.
    if (previous.fetching && !state.fetching) void refreshPendingApprovals();
  });
  setSendGuardSource({
    snapshot: () => {
      const state = usePluginStore.getState();
      const policy = usePolicyStore.getState();
      return {
        plugins: state.plugins,
        forced: (plugin) => !!plugin.forceEnabled || policy.isPluginForceEnabled(plugin.id),
        pluginsOff: !policy.isFeatureEnabled('pluginsEnabled'),
        complete: state.initialized && state.serverPluginsSynced,
        forcedIds: policy.policy.forceEnabledPlugins ?? [],
      };
    },
    subscribe: (listener) => {
      const offPlugins = usePluginStore.subscribe(listener);
      const offPolicy = usePolicyStore.subscribe(listener);
      return () => { offPlugins(); offPolicy(); };
    },
    // A start that ended signed out (a 401 before the session was renewed)
    // is not tried again by itself; joins one that is running.
    start: () => {
      if (!usePluginStore.getState().initialized) void usePluginStore.getState().initializePlugins();
    },
    tellHeld: (ids) => { void tellSendHeld(ids); },
  });
}

/**
 * Resolves once this page started its plugins (initializePlugins ran, so
 * their hooks are registered), or after `timeoutMs`: whatever waits for
 * them never waits for ever, also where plugins are off.
 */
export async function whenPluginsStarted(timeoutMs = 20_000): Promise<void> {
  await waitUntil(usePluginStore.subscribe, () => usePluginStore.getState().initialized, timeoutMs);
}

// The list for code that shouldn't import this store (lib/plugin-sandbox/known-plugins.ts).
setKnownPlugins(usePluginStore.getState().plugins, false);
usePluginStore.subscribe((state) => setKnownPlugins(state.plugins, state.initialized && state.serverPluginsSynced));

// ─── Plugin sync (#1327) ──────────────────────────────────────
// Whether an admin's plugin is on and each plugin's settings follow the
// account through Settings Sync, as do api.storage keys a plugin stored with
// { sync: true } (lib/plugin-sandbox/synced-prefs.ts).

/** Another browser of the account turned an admin's plugin on or off. */
function applySyncedOn(id: string, on: boolean): void {
  const state = usePluginStore.getState();
  const plugin = state.plugins.find((p) => p.id === id);
  // Not here yet: the server sync takes the choice when it arrives.
  if (!plugin?.managed || plugin.forceEnabled || usePolicyStore.getState().isPluginForceEnabled(id)) return;
  if (plugin.enabled === on && plugin.chosen) return;
  if (!state.initialized) {
    // Plugins haven't started: the start takes it from the record.
    usePluginStore.setState({
      plugins: state.plugins.map((p) => (p.id === id
        ? { ...p, enabled: on, status: on ? 'enabled' as PluginStatus : 'installed' as PluginStatus, chosen: true, autoEnabled: false }
        : p)),
    });
    return;
  }
  applyingSynced.add(id);
  if (!on) {
    try { state.disablePlugin(id); } finally { applyingSynced.delete(id); }
    return;
  }
  void state.enablePlugin(id).finally(() => applyingSynced.delete(id));
}

/**
 * Synced settings as the plugin takes them. A secret never comes from another
 * browser (an older version sent them): the one in `here` stays.
 */
function takeSynced(plugin: InstalledPlugin, synced: Record<string, unknown>, here: Record<string, unknown>): Record<string, unknown> {
  const schema = plugin.settingsSchema ?? {};
  const accepted: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(settingsWithoutSecrets(schema, synced))) {
    accepted[key] = schema[key] ? coerceSetting(schema[key], value) : value;
  }
  for (const [key, value] of Object.entries(here)) {
    if (schema[key]?.type === 'secret') accepted[key] = value;
  }
  return accepted;
}

/** Another browser of the account changed a plugin's settings. */
function applySyncedSettings(id: string, settings: Record<string, unknown>, accountId: string): void {
  const plugin = usePluginStore.getState().plugins.find((p) => p.id === id);
  if (!plugin) return;
  const accepted = takeSynced(plugin, settings, settingsFor(plugin, accountId));
  writeAccountSettings(id, accountId, accepted);
  if (!showsSettingsOf(accountId) || JSON.stringify(accepted) === JSON.stringify(plugin.settings)) return;
  usePluginStore.setState((state) => ({
    plugins: state.plugins.map((p) => (p.id === id ? { ...p, settings: accepted } : p)),
  }));
}

// ─── Settings per account ─────────────────────────────────────
// Each account has its own settings for a plugin, under a key of its own
// (storage-scope.ts). The list has the active account's.

/** Whether the settings in the list are this account's, or nobody else's. */
function showsSettingsOf(accountId: string): boolean {
  const { settingsAccount } = usePluginStore.getState();
  return settingsAccount === null || settingsAccount === accountId;
}

/** The account a plugin that joins the list gets its settings from. */
function settingsOwner(): string | null {
  return usePluginStore.getState().settingsAccount ?? useAccountStore.getState().activeAccountId ?? null;
}

/** What an account has for a plugin that isn't in the list yet; nothing gives the plugin's defaults. */
function settingsOnArrival(plugin: Pick<InstalledPlugin, 'id' | 'settingsSchema'>, accountId = settingsOwner()): Record<string, unknown> {
  return (accountId ? readAccountSettings(plugin.id, accountId) : null)
    ?? settingsWithoutSecrets(plugin.settingsSchema, syncedPluginSettings(plugin.id, accountId ?? undefined) ?? {});
}

/** An account's settings for a plugin in the list. */
function settingsFor(plugin: InstalledPlugin, accountId: string): Record<string, unknown> {
  return showsSettingsOf(accountId) ? plugin.settings ?? {} : settingsOnArrival(plugin, accountId);
}

/**
 * Kept once the settings from before each account had its own have been given
 * out. It says nothing about anyone, and a sign-out leaves it: the plugin list
 * stays then too, and one that a tab of an older version saves again would
 * otherwise go to the next person, secrets included.
 */
const SETTINGS_GIVEN_OUT_KEY = 'plugin-settings-per-account';

/**
 * Once in a browser: until then every account in it used the settings in the
 * list, so each gets them as its own. With several accounts, what one last
 * synced goes first. An account added later starts with the defaults, also
 * when an older version in another tab saves such a list again.
 */
function giveOutSettings(): void {
  if (IS_LITE || hasStoredFlag(SETTINGS_GIVEN_OUT_KEY)) return;
  const { plugins, settingsAccount } = usePluginStore.getState();
  const { accounts, activeAccountId } = useAccountStore.getState();
  let kept = true;
  if (settingsAccount === null) {
    const syncedFirst = accounts.length > 1 && !useSettingsStore.getState().settingsSyncDisabled;
    // Someone an admin only looks in on never used them.
    const own = accounts.filter((account) => !account.impersonated);
    for (const { id } of own) {
      for (const plugin of plugins) {
        if (readAccountSettings(plugin.id, id)) continue;
        const shown = plugin.settings ?? {};
        const synced = syncedFirst ? syncedPluginSettings(plugin.id, id) : undefined;
        if (!writeAccountSettings(plugin.id, id, synced ? takeSynced(plugin, synced, shown) : shown)) kept = false;
      }
    }
    if (plugins.length > 0 && own.some((account) => account.id === activeAccountId)) usePluginStore.setState({ settingsAccount: activeAccountId });
  }
  if (kept) storeFlag(SETTINGS_GIVEN_OUT_KEY, true);
}

/** Another account is active: the list, and with it Settings and the running plugins, gets its settings. */
function showSettingsOf(accountId: string | null): void {
  if (IS_LITE || !accountId) return;
  const { plugins, settingsAccount } = usePluginStore.getState();
  // With no plugins there is nothing to keep; the first one brings the account (settingsOwner).
  if (plugins.length === 0 && settingsAccount === null) return;
  let changed = false;
  const next = plugins.map((plugin) => {
    // Its own, with no key of theirs: the browser didn't store it, or the app lock has it.
    if (settingsAccount === accountId && !readAccountSettings(plugin.id, accountId) && Object.keys(plugin.settings ?? {}).length > 0) return plugin;
    const settings = settingsOnArrival(plugin, accountId);
    if (JSON.stringify(settings) === JSON.stringify(plugin.settings ?? {})) return plugin;
    changed = true;
    return { ...plugin, settings };
  });
  if (changed || settingsAccount !== accountId) usePluginStore.setState({ settingsAccount: accountId, ...(changed ? { plugins: next } : {}) });
}

// As the page loads: an account that signs in later must not count among those
// that used the settings in the list. (An account store without subscribe is a
// test's stand-in, as in slot-narrowing.ts: there are no accounts to follow.)
if (typeof window !== 'undefined' && typeof useAccountStore.subscribe === 'function') {
  giveOutSettings();
  showSettingsOf(useAccountStore.getState().activeAccountId);
  // Before onAccountSwitch, which follows once the account's client is in place.
  useAccountStore.subscribe((state, prev) => {
    if (state.activeAccountId !== prev.activeAccountId) showSettingsOf(state.activeAccountId);
  });
}

connectSyncedPrefs({
  pluginIds: () => usePluginStore.getState().plugins.map((p) => p.id),
  pluginState: (id, accountId) => {
    const plugin = usePluginStore.getState().plugins.find((p) => p.id === id);
    return plugin
      ? { managed: !!plugin.managed, enabled: plugin.enabled, chosen: !!plugin.chosen, settings: settingsWithoutSecrets(plugin.settingsSchema, settingsFor(plugin, accountId)) }
      : null;
  },
  applyOn: applySyncedOn,
  applySettings: applySyncedSettings,
});
