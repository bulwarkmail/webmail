'use client';

import { useState, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { startsOnceForUninstall, usePluginStore } from '@/stores/plugin-store';
import { useAuthStore } from '@/stores/auth-store';
import { usePolicyStore } from '@/stores/policy-store';
import { useConfig } from '@/hooks/use-config';
import { SettingsSection, SettingItem, ToggleSwitch } from './settings-section';
import { cn } from '@/lib/cn';
import { Puzzle, Upload, Loader2, ChevronRight, ChevronDown } from '@/components/icons';
import { toast } from '@/stores/toast-store';
import { Button } from '@/components/ui/button';
import { ASKING_ROW, useAskForAccount } from '@/components/ui/use-ask-for-account';
import { PluginPermissionList } from '@/components/plugins/plugin-permission-list';
import { PluginIframeSlot } from '@/components/plugins/plugin-iframe-slot';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { PLUGIN_SERVER_REFUSED_ERROR, PLUGIN_SIGNATURE_UNCHECKED_ERROR, PLUGIN_SIGNING_KEY_CHANGED_ERROR, PLUGIN_SIGNING_KEY_GONE_ERROR } from '@/lib/plugin-types';
import { effectiveSettings } from '@/lib/plugin-settings';
import type { PluginField } from '@/lib/plugin-setting-fields';
import { PLUGIN_REFUSED_ERROR } from '@/lib/outgoing-hosts';
import { PLUGIN_POLICY_REFUSED_ERROR, pluginUploadsAllowedByDesktopPolicy, useDesktopPolicy } from '@/lib/desktop/policy';
import { OrgLockedNote } from './org-locked-note';
import { lookup } from '@/lib/plugin-sandbox/plugin-i18n';
import { displayDescription, displayName } from '@/lib/plugin-sandbox/plugin-display';
import { localesOf } from '@/lib/plugin-sandbox/plugin-locales';
import { askedOfUser } from '@/lib/plugin-sandbox/frame-features';
import { permissionKey } from '@/lib/plugin-sandbox/permission-text';
import { offersForSlot, subscribe as subscribeToRegistry } from '@/lib/plugin-sandbox/registry';
import { credentialOverview, forgetCredentials, subscribeConnectedAccounts, type ConnectedAccount } from '@/lib/plugin-sandbox/connect-dialog';
import { forwardApprovals, revokeForwardApproval } from '@/lib/plugin-sandbox/forward-approvals';
import { pluginFieldGroups, type Translate } from './plugin-fields';
import { goToSettings } from './settings-link-row';

/** Errors the store records as codes, so they can be shown translated. */
const ERROR_CODES = new Set(['user-plugins-off', 'approval-unavailable', 'approval-denied', 'approval-pending', 'auto-disabled', PLUGIN_SERVER_REFUSED_ERROR, PLUGIN_SIGNATURE_UNCHECKED_ERROR, PLUGIN_SIGNING_KEY_GONE_ERROR, PLUGIN_SIGNING_KEY_CHANGED_ERROR]);

/** The Settings page of one plugin: `plugin:<id>`. */
export function pluginSettingsTab(pluginId: string): `plugin:${string}` {
  return `plugin:${pluginId}`;
}

/** A plugin's own translations for its texts in the app's language; text without an entry as written. */
function usePluginTranslate(plugin: Pick<InstalledPlugin, 'id' | 'version' | 'bundleHash' | 'locales'> | undefined): Translate {
  const locale = useLocale();
  const tables = plugin ? localesOf(plugin) : undefined;
  return (text: string) => (tables ? lookup(tables, locale, text) ?? text : text);
}

/** Why a plugin doesn't run, in the app's language, or null. */
function usePluginErrorText(plugin: InstalledPlugin | undefined): string | null {
  const t = useTranslations('plugins.settings');
  const tThirdParty = useTranslations('third_party');
  const tDevicePolicy = useTranslations('desktop_policy');
  if (!plugin?.error) return null;
  if (plugin.error === PLUGIN_POLICY_REFUSED_ERROR) return tDevicePolicy('plugin_refused');
  if (plugin.error === PLUGIN_REFUSED_ERROR) return tThirdParty('plugin_refused');
  return ERROR_CODES.has(plugin.error) ? t(`error_${plugin.error.replace(/-/g, '_')}`) : plugin.error;
}

/** Turns a plugin on or off, with the toasts the list and its page share. */
function usePluginSwitch() {
  const t = useTranslations('plugins.settings');
  const { enablePlugin, disablePlugin, initialized } = usePluginStore();
  const isPluginForceEnabled = usePolicyStore((s) => s.isPluginForceEnabled);
  return {
    forced: (plugin: InstalledPlugin) => Boolean(plugin.forceEnabled || isPluginForceEnabled(plugin.id)),
    ready: initialized,
    toggle: async (plugin: InstalledPlugin) => {
      if (!initialized) return;
      if (plugin.forceEnabled || isPluginForceEnabled(plugin.id)) {
        toast.info(t('toast_forced', { name: displayName(plugin) }));
        return;
      }
      if (plugin.enabled) {
        disablePlugin(plugin.id);
        toast.info(t('toast_disabled', { name: displayName(plugin) }));
        return;
      }
      await enablePlugin(plugin.id);
      const after = usePluginStore.getState().plugins.find((p) => p.id === plugin.id);
      if (after?.enabled) {
        toast.success(t('toast_enabled', { name: displayName(plugin) }));
      } else if (after?.error === 'approval-pending') {
        toast.info(t('toast_approval_requested', { name: displayName(plugin) }));
      }
    },
  };
}

// ─── The list on the Add-ons page ────────────────────────────

export function PluginsSettings() {
  const t = useTranslations('plugins.settings');
  const { plugins: allPlugins, installPlugin, initializePlugins, initialized } = usePluginStore();
  // One the administrator turned off is paused with its data kept; nothing here to act on.
  const plugins = allPlugins.filter((p) => p.stoppedByServer !== 'admin-off');
  const { isFeatureEnabled, fetchPolicy, loaded } = usePolicyStore();
  const { demoMode } = useConfig();
  const tDevicePolicyPage = useTranslations('desktop_policy');
  const devicePolicy = useDesktopPolicy();
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!loaded) {
      fetchPolicy();
    }
    initializePlugins();
  }, [fetchPolicy, initializePlugins, loaded]);

  if (!isFeatureEnabled('pluginsEnabled')) {
    return null;
  }

  const uploadsAllowed = isFeatureEnabled('pluginsUploadEnabled') && !demoMode && pluginUploadsAllowedByDesktopPolicy(devicePolicy);
  const requireApproval = isFeatureEnabled('requirePluginApproval');

  const handleInstall = async (file: File | undefined) => {
    if (!file) return;
    setInstalling(true);
    setInstallError(null);
    try {
      const result = await installPlugin(file);
      if (!result.success) {
        setInstallError(
          result.reason === 'device-policy' ? tDevicePolicyPage('install_refused')
            : result.reason === 'uploads-disabled' ? t('install_uploads_off')
            : result.reason === 'managed-id' ? t('install_managed_id')
            : result.reason === 'needs-version' && result.needsVersion ? t('install_needs_version', result.needsVersion)
            : result.reason === 'storage' ? t('install_storage', { details: result.error ?? '' })
            : t('install_invalid', { details: result.error ?? '' }),
        );
        return;
      }
      const names = { name: result.name ?? '', version: result.version ?? '' };
      if (result.updateLeftOff) toast.info(t('toast_updated_off', names));
      else if (result.updatedFrom && result.approvalStatus !== 'pending') toast.success(t('toast_updated', names));
      else toast.success(result.approvalStatus === 'pending'
        ? t('toast_installed_pending')
        : t('toast_installed'));
    } finally {
      setInstalling(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  return (
    <SettingsSection
      id="plugins"
      title={t('title')}
      description={demoMode ? t('description_demo') : uploadsAllowed ? t('description_uploads') : t('description')}
      action={uploadsAllowed ? (
        <>
          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => fileInput.current?.click()} disabled={installing}>
            {installing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {t('install_button')}
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept=".zip,application/zip"
            className="sr-only"
            aria-label={t('install_button')}
            aria-describedby="plugins-install-hint"
            onChange={(e) => handleInstall(e.target.files?.[0])}
          />
          <span id="plugins-install-hint" className="sr-only">{requireApproval ? t('install_hint_approval') : t('install_hint')}</span>
        </>
      ) : undefined}
    >
      {devicePolicy.PluginsMode.locked && devicePolicy.PluginsMode.value !== 'allowed' && (
        <div data-testid="plugins-device-policy">
          <p className="text-sm text-muted-foreground">
            {tDevicePolicyPage(devicePolicy.PluginsMode.value === 'off' ? 'plugins_off' : 'plugins_allowlist')}
          </p>
          <OrgLockedNote className="mt-1" />
        </div>
      )}
      {installError && <p role="alert" className="text-sm text-destructive break-words">{installError}</p>}

      {plugins.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <Puzzle className="mb-3 h-12 w-12 text-muted-foreground/30" />
          <p className="mb-1 text-sm text-muted-foreground">{t('empty_title')}</p>
          <p className="text-xs text-muted-foreground">
            {demoMode ? t('empty_demo') : uploadsAllowed ? t('empty_uploads') : t('empty_admin')}
          </p>
        </div>
      ) : (
        <div>
          {plugins.map((plugin) => <PluginRow key={plugin.id} plugin={plugin} />)}
        </div>
      )}

      {!initialized && plugins.length > 0 && (
        <p className="text-xs text-muted-foreground">{t('syncing')}</p>
      )}
    </SettingsSection>
  );
}

/** One plugin in the list: name, what it does, a problem if it has one, its switch; the row opens its page. */
function PluginRow({ plugin }: { plugin: InstalledPlugin }) {
  const t = useTranslations('plugins.settings');
  const tPage = useTranslations('plugin_page');
  const locale = useLocale();
  const { toggle, forced, ready } = usePluginSwitch();
  const errorText = usePluginErrorText(plugin);
  const name = displayName(plugin, locale);
  const description = displayDescription(plugin, locale);
  const isForced = forced(plugin);
  const denied = !plugin.managed && plugin.approvalStatus === 'denied';
  const awaiting = !plugin.managed && plugin.approvalStatus === 'pending';
  return (
    <div data-search-label={name} className="flex items-start gap-3 border-b border-border py-3 last:border-b-0">
      <button
        type="button"
        onClick={() => goToSettings(pluginSettingsTab(plugin.id))}
        aria-label={tPage('open', { name })}
        className="group flex min-w-0 flex-1 items-start gap-2 rounded-md text-start focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-foreground">{name}</span>
          {description && (
            <span data-testid="plugin-description" className="mt-1 line-clamp-2 text-xs text-muted-foreground"><span dir="auto">{description}</span></span>
          )}
          {/* The switch says on or off; only a problem or a hold gets words of its own. */}
          {plugin.status === 'error' || errorText ? (
            <span className={cn('mt-1 block text-xs', plugin.status === 'error' ? 'text-destructive' : 'text-muted-foreground')}>
              {errorText ?? t('status_error')}
            </span>
          ) : awaiting ? (
            <span className="mt-1 block text-xs text-warning">{t('badge_awaiting')}</span>
          ) : isForced ? (
            <span className="mt-1 block text-xs text-muted-foreground">{t('badge_forced')}</span>
          ) : null}
        </span>
        <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground group-hover:text-foreground" aria-hidden="true" />
      </button>
      <ToggleSwitch
        checked={plugin.enabled}
        onChange={() => void toggle(plugin)}
        disabled={!ready || isForced || denied}
        ariaLabel={t('toggle_label', { name })}
      />
    </div>
  );
}

// ─── The page of one plugin ──────────────────────────────────

function useHasSettingsSection(pluginId: string): boolean {
  const has = () => offersForSlot('settings-section').some((offer) => offer.pluginId === pluginId);
  return useSyncExternalStore(subscribeToRegistry, has, has);
}

/**
 * A plugin's page in Settings: its name and switch, the settings its
 * manifest declares drawn like the app's own, then its own settings section
 * (a frame) if it has one, and the rarely needed details folded away.
 */
export function PluginSettingsPage({ pluginId }: { pluginId: string }) {
  const t = useTranslations('plugins.settings');
  const tPage = useTranslations('plugin_page');
  const tSafety = useTranslations('plugin_safety');
  const locale = useLocale();
  const plugin = usePluginStore((s) => s.plugins.find((p) => p.id === pluginId));
  const updatePluginSettings = usePluginStore((s) => s.updatePluginSettings);
  const uninstallPlugin = usePluginStore((s) => s.uninstallPlugin);
  const initializePlugins = usePluginStore((s) => s.initializePlugins);
  const { toggle, forced, ready } = usePluginSwitch();
  const translate = usePluginTranslate(plugin);
  const errorText = usePluginErrorText(plugin);
  const hasSection = useHasSettingsSection(pluginId);
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  // A plugin's settings are the account's.
  const ask = useAskForAccount();

  useEffect(() => { void initializePlugins(); }, [initializePlugins]);

  // Running but not in the list (yet): its own section alone.
  if (!plugin) {
    return hasSection ? (
      <div data-plugin-slot="settings-section">
        <PluginIframeSlot key={`${pluginId}:section/${activeAccountId}`} account={activeAccountId} pluginId={pluginId} slot="settings-section" />
      </div>
    ) : null;
  }

  const name = displayName(plugin, locale);
  const description = displayDescription(plugin, locale);
  const isForced = forced(plugin);
  const isManaged = Boolean(plugin.managed);
  const denied = !isManaged && plugin.approvalStatus === 'denied';
  const schema = (plugin.settingsSchema ?? {}) as Record<string, PluginField>;
  const hasFields = Object.keys(schema).length > 0;
  const values = effectiveSettings(plugin);
  const differsFromDefaults = Object.entries(schema).some(([key, field]) => JSON.stringify(values[key]) !== JSON.stringify(field.default));
  const groups = hasFields
    ? pluginFieldGroups({
        schema,
        values,
        onChange: (key, value) => updatePluginSettings(plugin.id, { [key]: value }),
        translate,
        commit: 'blur',
        idPrefix: `plugin-setting-${plugin.id}`,
      })
    : [];
  const main = groups.find((g) => g.heading === null);

  const reset = async () => {
    const ok = await ask.confirm({
      at: 'reset',
      title: tPage('reset_title', { name }),
      message: tPage('reset_message'),
      confirmText: tPage('reset_button'),
    });
    if (!ok) return;
    const defaults: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(schema)) defaults[key] = field.default;
    updatePluginSettings(plugin.id, defaults);
    toast.info(tPage('reset_done', { name }));
  };

  const remove = async () => {
    const ok = await ask.confirm({
      at: 'remove',
      title: t('remove_title', { name }),
      // One that is off starts once more for its onUninstall: the user hears it first.
      message: startsOnceForUninstall(plugin) ? `${t('remove_message')} ${tSafety('uninstall_starts_once', { name })}` : t('remove_message'),
      confirmText: t('remove_confirm'),
      variant: 'destructive',
    });
    if (!ok) return;
    // The plugin may take a few seconds to clean up (onUninstall).
    void uninstallPlugin(plugin.id).then(() => toast.info(t('toast_removed', { name })));
    goToSettings('addons', 'plugins');
  };

  return (
    <div className="space-y-8" data-plugin-page={plugin.id}>
      {/* Laid out like a SettingsSection, with the plugin's switch beside its
          name on a phone too, as a switch sits beside its row's label. */}
      <div data-search-label={name} data-settings-section="plugin" className="space-y-4 scroll-mt-4">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h3 className="text-lg font-medium text-foreground">{name}</h3>
            {description && <p className="mt-1 text-sm text-muted-foreground"><span dir="auto">{description}</span></p>}
          </div>
          <div className="pt-0.5">
            <ToggleSwitch
              checked={plugin.enabled}
              onChange={() => void toggle(plugin)}
              disabled={!ready || isForced || denied}
              ariaLabel={t('toggle_label', { name })}
            />
          </div>
        </div>
        {(errorText || isForced) && (
          <div className="space-y-1">
            {errorText && <p role="status" className="text-sm text-destructive break-words">{errorText}</p>}
            {isForced && <p className="text-sm text-muted-foreground">{t('forced_note')}</p>}
          </div>
        )}
        {main && <div>{main.rows}</div>}
      </div>

      {groups.filter((g) => g.heading !== null).map((g) => (
        <SettingsSection key={g.key} id={`group-${g.key}`} title={g.heading!}>
          <div>{g.rows}</div>
        </SettingsSection>
      ))}

      {/* The plugin's own part of the page, right under the host's rows: no box, no heading of the host's. */}
      {hasSection && plugin.enabled && (
        <div data-plugin-slot="settings-section">
          <PluginIframeSlot key={`${plugin.id}:section/${activeAccountId}`} account={activeAccountId} pluginId={plugin.id} slot="settings-section" />
        </div>
      )}

      {plugin.credentials && Object.values(plugin.credentials).some((c) => c.scope === 'user') && (
        <ConnectedAccounts key={activeAccountId} pluginId={plugin.id} />
      )}

      <UserPermissions plugin={plugin} />

      {plugin.permissions.includes('email:forward') && <ForwardApprovals key={activeAccountId} pluginId={plugin.id} />}

      <details className="group/details" data-testid="plugin-details">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
          {tPage('details')}
          <ChevronDown className="h-4 w-4 transition-transform group-open/details:rotate-180" aria-hidden="true" />
        </summary>
        <div className="mt-2">
          <SettingItem label={tPage('version')} description={plugin.author ? tPage('made_by', { author: plugin.author }) : undefined}>
            <span className="text-sm text-foreground tabular-nums">{plugin.version}</span>
          </SettingItem>
          <SettingItem label={tPage('source')}>
            <span className="text-sm text-foreground">
              {isManaged ? t('badge_managed') : plugin.approvalStatus === 'pending' ? t('badge_awaiting') : t('badge_yours')}
            </span>
          </SettingItem>
          <DetailBlock label={isManaged ? t('permissions_managed') : t('permissions')}>
            <PluginPermissionList permissions={plugin.permissions} httpOrigins={plugin.httpOrigins} apiPostPaths={plugin.apiPostPaths} compact />
          </DetailBlock>
          {hasFields && differsFromDefaults && (
            <div className={ASKING_ROW}>{ask.place('reset', (
              <SettingItem label={tPage('reset')} description={tPage('reset_description')}>
                <Button variant="outline" size="sm" onClick={() => void reset()}>{tPage('reset_button')}</Button>
              </SettingItem>
            ))}</div>
          )}
          {!isManaged && (
            <div className={ASKING_ROW}>{ask.place('remove', (
              <SettingItem label={tPage('remove')} description={t('remove_message')}>
                <Button variant="outline" size="sm" className="text-destructive hover:text-destructive" onClick={() => void remove()}>
                  {t('remove')}
                </Button>
              </SettingItem>
            ))}</div>
          )}
        </div>
      </details>

      {ask.fallback}
    </div>
  );
}

/** A row of the details with content under its label (a list), ruled like a SettingItem. */
function DetailBlock({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-b border-border py-3 last:border-b-0">
      <p className="text-sm font-medium text-foreground">{label}</p>
      <div className="mt-2">{children}</div>
    </div>
  );
}

// ─── Connected accounts ──────────────────────────────────────

/** Accounts the user connected for this plugin through the secret proxy. */
function ConnectedAccounts({ pluginId }: { pluginId: string }) {
  const t = useTranslations('plugins.settings');
  const [accounts, setAccounts] = useState<ConnectedAccount[] | null>(null);
  const [renamed, setRenamed] = useState(false);
  // The account being disconnected: the plugin's onDisconnect may take up to 5 s.
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    // Only the latest answer counts: a connect and a disconnect in quick succession read twice.
    let latest = 0;
    const load = () => {
      const mine = ++latest;
      void credentialOverview(pluginId).then((overview) => {
        if (!live || mine !== latest) return;
        setAccounts(overview.credentials);
        setRenamed(overview.renamed === true);
      });
    };
    load();
    // The plugin's own Connect on this page, or its Disconnect, changes the list.
    const off = subscribeConnectedAccounts((id) => { if (id === pluginId) load(); });
    return () => { live = false; off(); };
  }, [pluginId]);

  if (!accounts) return null;
  if (accounts.length === 0) {
    return renamed && <SettingsSection id="accounts" title={t('accounts_heading')} description={t('connect_again')}>{null}</SettingsSection>;
  }

  const disconnect = async (account: ConnectedAccount) => {
    setBusy(account.credentialId);
    let done = false;
    try {
      // A plugin that starts only when needed hears the disconnect too.
      await usePluginStore.getState().startForHook(pluginId, 'onDisconnect');
      done = await forgetCredentials(pluginId, account.credentialId);
    } finally {
      setBusy(null);
    }
    if (done) {
      setAccounts((list) => (list ?? []).filter((a) => a.credentialId !== account.credentialId));
    } else {
      toast.error(t('disconnect_failed', { label: account.label }));
    }
  };

  return (
    <SettingsSection id="accounts" title={t('accounts_heading')}>
      <div>
        {accounts.map((account) => {
          const host = new URL(account.origin).host;
          return (
            <SettingItem
              key={account.credentialId}
              label={account.username ? `${account.label} (${account.username})` : account.label}
              description={account.connected ? host : t('account_waiting', { label: account.label, host })}
            >
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                disabled={busy !== null}
                aria-busy={busy === account.credentialId || undefined}
                onClick={() => void disconnect(account)}
              >
                {busy === account.credentialId && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {t('disconnect')}
              </Button>
            </SettingItem>
          );
        })}
      </div>
    </SettingsSection>
  );
}

// ─── What the user decides for an admin's plugin ─────────────

/** Certificates, microphone, camera and screen: the user's own answer for a plugin the admin installed, and the way to change it. */
function UserPermissions({ plugin }: { plugin: InstalledPlugin }) {
  const t = useTranslations('plugin_page');
  const tPermission = useTranslations('plugins.permissions');
  const setUserPermission = usePluginStore((s) => s.setUserPermission);
  const asked = askedOfUser(plugin);
  if (asked.length === 0) return null;
  return (
    <SettingsSection id="allowed" title={t('allowed_heading')} description={t('allowed_hint')}>
      <div>
        {asked.map((permission) => {
          const title = tPermission(`${permissionKey(permission)}.title`);
          return (
            <SettingItem key={permission} label={title}>
              <ToggleSwitch
                checked={(plugin.grantedPermissions ?? []).includes(permission)}
                onChange={(on) => void setUserPermission(plugin.id, permission, on)}
                ariaLabel={title}
              />
            </SettingItem>
          );
        })}
      </div>
    </SettingsSection>
  );
}

// ─── Forward addresses ───────────────────────────────────────

/** Addresses the user let this plugin forward mail to (api.email.forward). */
function ForwardApprovals({ pluginId }: { pluginId: string }) {
  const t = useTranslations('plugins.settings');
  const [addresses, setAddresses] = useState<string[]>([]);

  useEffect(() => {
    setAddresses(forwardApprovals(pluginId));
  }, [pluginId]);

  if (addresses.length === 0) return null;

  const remove = (address: string) => {
    revokeForwardApproval(pluginId, address);
    setAddresses(forwardApprovals(pluginId));
  };

  return (
    <SettingsSection id="forwards" title={t('forward_heading')} description={t('forward_hint')}>
      <div>
        {addresses.map((address) => (
          <div key={address} className={cn('flex items-center justify-between gap-2 border-b border-border py-2 last:border-b-0')}>
            <span className="min-w-0 truncate text-sm text-foreground">{address}</span>
            <Button variant="ghost" size="sm" onClick={() => remove(address)} aria-label={t('forward_remove_label', { address })}>
              {t('forward_remove')}
            </Button>
          </div>
        ))}
      </div>
    </SettingsSection>
  );
}
