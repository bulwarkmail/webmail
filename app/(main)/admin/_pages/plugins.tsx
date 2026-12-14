'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Upload, Loader2, Puzzle, Lock, Store, Power, AlertTriangle } from '@/components/icons';
import { usePolicyDraft } from './use-policy-draft';
import { useInstalledExtensions } from './use-installed-extensions';
import { apiFetch } from '@/lib/browser-navigation';
import { adminPath } from '@/lib/admin/admin-nav';
import { HIGH_RISK_PERMISSIONS } from '@/lib/plugin-sandbox/permission-text';
import { useAdminUnsavedChanges } from '@/stores/admin-unsaved-store';
import { SettingsSection, SettingItem, ToggleSwitch } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { AdminPageHeader } from '@/components/admin/page-header';
import { AdminButtonLink } from '@/components/admin/button-link';
import { AdminList, AdminListRow } from '@/components/admin/list';
import { AdminSaveBar } from '@/components/admin/save-bar';
import { Badge } from '@/components/admin/badge';
import { EmptyState } from '@/components/admin/empty-state';
import { useAdminFeedback } from '@/components/admin/feedback';
import { ExtensionIcon } from '@/components/admin/extension-icon';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import { PluginApprovalsPanel } from './plugin-approvals-panel';
import { offerToTurnOnPlugins, turnOnNote } from './turn-on-plugins';
import { pluginTypeLabel } from './plugin-type-label';
import { useExtensionIcons } from './use-extension-icons';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import type { PluginSigningStatus } from '@/lib/admin/plugin-signature-backfill';

/** How plugins are signed here (/api/admin/plugin-signing); null while unknown. */
function usePluginSigningStatus(): PluginSigningStatus | null {
  const [status, setStatus] = useState<PluginSigningStatus | null>(null);
  useEffect(() => {
    let cancelled = false;
    apiFetch('/api/admin/plugin-signing')
      .then((res) => (res.ok ? res.json() : null))
      .then((doc: PluginSigningStatus | null) => { if (!cancelled && doc && typeof doc.state === 'string') setStatus(doc); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  return status;
}

const KEY_PLACE = { config: 'the data dir', store: 'the shared store' } as const;

/** One line per thing the admin has to know about plugin signing. */
function PluginSigningNotices({ status }: { status: PluginSigningStatus | null }) {
  if (!status) return null;
  const notices: Array<{ id: string; text: string }> = [];
  if (status.state === 'broken') {
    notices.push({ id: 'plugin-signing-broken-banner', text: `Plugin signing doesn't work: ${status.message}` });
  } else {
    if (status.state === 'ed25519-only') {
      notices.push({ id: 'plugin-signing-classic-banner', text: 'Plugins are signed with Ed25519 only, because the admin config is read-only and has no ML-DSA-65 key. Make a key file with node scripts/plugin-signing-pq-key.mjs <file>, set PLUGIN_SIGNING_PQ_KEY_FILE to it and restart.' });
    } else if (status.sources.ed25519 === 'file' && status.sources.hybrid && status.sources.hybrid !== 'file') {
      notices.push({ id: 'plugin-signing-key-place-banner', text: `The ML-DSA-65 signing key was made in ${KEY_PLACE[status.sources.hybrid]}, while the Ed25519 key is the file PLUGIN_SIGNING_KEY_FILE names. Set PLUGIN_SIGNING_PQ_KEY_FILE to keep both outside.` });
    }
    if (status.refused.length > 0) {
      const list = status.refused.map((p) => `${p.name} (${p.reason})`).join(', ');
      notices.push({ id: 'plugin-signing-refused-banner', text: `Browsers refuse these plugins until you install them again: ${list}.` });
    }
  }
  return (
    <>
      {notices.map((notice) => (
        <p key={notice.id} role="status" data-testid={notice.id} className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {notice.text}
        </p>
      ))}
    </>
  );
}

export function PluginsPage() {
  const nav = useAdminNavText();
  const {
    entries: plugins,
    loading,
    loadFailed,
    reload: fetchPlugins,
    isOn,
    switched,
    enabledCount,
    saveSwitches,
    switchOne,
    switchAll,
    discardSwitches,
  } = useInstalledExtensions('plugins', { loadError: 'Could not load the plugins', changeError: 'Could not change the plugin' });
  const { policy, setPolicy, savedPolicy, setSavedPolicy, loadPolicy, savePolicy } = usePolicyDraft();
  const [uploading, setUploading] = useState(false);
  const setMessage = useAdminFeedback();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const iconFor = useExtensionIcons();
  const { dialogProps: confirmProps, confirm } = useConfirmDialog();
  const signingStatus = usePluginSigningStatus();

  // A policy that can't be loaded leaves the defaults.
  const fetchPolicy = useCallback(() => loadPolicy().catch(() => {}), [loadPolicy]);

  useEffect(() => { fetchPlugins(); fetchPolicy(); }, [fetchPlugins, fetchPolicy]);

  const features = policy.features;
  const pluginsEnabled = features.pluginsEnabled ?? false;
  const pluginsUploadEnabled = features.pluginsUploadEnabled ?? false;
  const requirePluginApproval = features.requirePluginApproval ?? true;
  const policyDirty = JSON.stringify(policy.features) !== JSON.stringify(savedPolicy.features);
  const dirty = policyDirty || switched.length > 0;
  useAdminUnsavedChanges('plugins', dirty);

  function setFeature(key: 'pluginsEnabled' | 'pluginsUploadEnabled' | 'requirePluginApproval', value: boolean) {
    setPolicy((prev) => ({ ...prev, features: { ...prev.features, [key]: value } }));
    setMessage(null);
  }

  async function save() {
    setSavingPolicy(true);
    setMessage(null);
    const errors = await saveSwitches();
    if (policyDirty) {
      const error = await savePolicy('Could not save the plugin policy');
      if (error) errors.push(error);
    }
    setSavingPolicy(false);
    setMessage(errors.length > 0
      ? { type: 'error', text: `Couldn't save everything. ${errors.join('; ')}` }
      : { type: 'success', text: 'Plugins saved. Users get the change when they next open or reload Bulwark.' });
  }

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setMessage(null);
    const formData = new FormData();
    formData.append('file', file);
    try {
      const res = await apiFetch('/api/admin/plugins', { method: 'POST', body: formData });
      const data = await res.json();
      if (res.ok) {
        const warnings = data.warnings?.length ? ` (${data.warnings.length} warning${data.warnings.length === 1 ? '' : 's'})` : '';
        // Only asks when plugins are off as saved, not about an unsaved switch below.
        const outcome = savedPolicy.features.pluginsEnabled ? 'already-on' : await offerToTurnOnPlugins(confirm);
        if (outcome === 'turned-on') {
          setPolicy((prev) => ({ ...prev, features: { ...prev.features, pluginsEnabled: true } }));
          setSavedPolicy((prev) => ({ ...prev, features: { ...prev.features, pluginsEnabled: true } }));
          void fetchPolicy();
        }
        setMessage({ type: 'success', text: `"${data.plugin.name}" installed${warnings}.${turnOnNote(outcome)}` });
        await fetchPlugins();
      } else {
        setMessage({ type: 'error', text: data.error || 'Upload failed' });
      }
    } catch {
      setMessage({ type: 'error', text: 'Upload failed' });
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  return (
    <div>
      <AdminPageHeader
        title="Plugins"
        description="Plugins installed for every user of this Bulwark. Open one to configure it."
        actions={(
          <>
            <AdminButtonLink href={adminPath('marketplace')}>
              <Store className="h-4 w-4" />
              Marketplace
            </AdminButtonLink>
            <label className="inline-flex h-9 cursor-pointer items-center justify-center gap-2 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground shadow-sm transition-all hover:bg-primary/90 hover:shadow focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background">
              {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
              Upload plugin
              <input
                ref={fileInputRef}
                type="file"
                accept=".zip"
                onChange={handleUpload}
                disabled={uploading}
                className="sr-only"
              />
            </label>
          </>
        )}
      />


      <ConfirmDialog {...confirmProps} />

      <div className="space-y-10">
        <SettingsSection id="policy" title={nav.section('plugins', 'policy')} description="Whether plugins run for users at all, and what users may install themselves.">
          {/* A line, not a box with a second Turn on button: the switch right under it does that. */}
          {!pluginsEnabled && (
            <p role="status" data-testid="plugins-off-banner" className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              Plugins are off for users. Nothing on this page runs for anyone until you turn them on.
            </p>
          )}
          <PluginSigningNotices status={signingStatus} />
          <SettingItem label="Plugins" description="Load and run plugins for users at all. Off hides the plugin system everywhere.">
            <ToggleSwitch checked={pluginsEnabled} onChange={(v) => setFeature('pluginsEnabled', v)} />
          </SettingItem>
          <SettingItem nested label="Users may upload plugins" description="Let users install plugin ZIPs for their own account from their settings.">
            <ToggleSwitch checked={pluginsEnabled && pluginsUploadEnabled} disabled={!pluginsEnabled} onChange={(v) => setFeature('pluginsUploadEnabled', v)} />
          </SettingItem>
          <SettingItem
            nested
            label="Require approval"
            description="A plugin a user uploads stays off until an admin has approved that exact package here."
          >
            <ToggleSwitch checked={pluginsEnabled && pluginsUploadEnabled && requirePluginApproval} disabled={!pluginsEnabled || !pluginsUploadEnabled} onChange={(v) => setFeature('requirePluginApproval', v)} />
          </SettingItem>
        </SettingsSection>

        <PluginApprovalsPanel />

        <SettingsSection
          id="installed"
          title={nav.section('plugins', 'installed')}
          description={loading || plugins.length === 0 ? undefined : `${enabledCount} of ${plugins.length} on. The switch turns a plugin on or off for everyone; open one to choose whether users can turn it off.`}
        >
          {loading ? (
            <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
              <Loader2 className="me-2 h-4 w-4 animate-spin" /> Loading
            </div>
          ) : plugins.length === 0 ? (
            <EmptyState
              icon={Puzzle}
              title={loadFailed ? 'Could not load the plugins' : 'No plugins installed'}
              hint={loadFailed ? undefined : 'Install one from the marketplace or upload a plugin ZIP.'}
              action={<AdminButtonLink href={adminPath('marketplace')}><Store className="h-4 w-4" /> Browse the marketplace</AdminButtonLink>}
            />
          ) : (
            <>
              {plugins.length > 1 && (
                <div className="flex items-center justify-end gap-1">
                  <Button variant="ghost" size="xs" className="gap-1.5 text-xs" disabled={savingPolicy || enabledCount === plugins.length} onClick={() => switchAll(true)}>
                    <Power className="h-3.5 w-3.5" /> Enable all
                  </Button>
                  <Button variant="ghost" size="xs" className="gap-1.5 text-xs" disabled={savingPolicy || enabledCount === 0} onClick={() => switchAll(false)}>
                    <Power className="h-3.5 w-3.5" /> Disable all
                  </Button>
                </div>
              )}
              <AdminList>
                {plugins.map((plugin) => {
                  const perms = plugin.permissions ?? [];
                  const risky = perms.filter((p) => HIGH_RISK_PERMISSIONS.has(p));
                  return (
                    <AdminListRow
                      key={plugin.id}
                      data-testid={`admin-plugin-${plugin.id}`}
                      href={adminPath('plugins', plugin.id)}
                      icon={<ExtensionIcon url={iconFor(plugin)} fallback={Puzzle} />}
                      title={plugin.name}
                      titleExtra={(
                        <>
                          <span className="text-xs text-muted-foreground">v{plugin.version}</span>
                          {!plugin.enabled && <Badge>Off</Badge>}
                          {plugin.forceEnabled && <Badge tone="warning" icon={<Lock className="h-3 w-3" />}>Always on</Badge>}
                          {plugin.enabled && !plugin.forceEnabled && plugin.defaultOff && <Badge>Users turn it on</Badge>}
                          {plugin.dev && <Badge tone="info" title="Loaded from the dev plugins directory">Dev</Badge>}
                          {risky.length > 0 && (
                            <Badge tone="warning" icon={<AlertTriangle className="h-3 w-3" />} title={risky.join(', ')} className="whitespace-normal">
                              {risky.length} high-risk permission{risky.length === 1 ? '' : 's'}
                            </Badge>
                          )}
                        </>
                      )}
                      description={plugin.description}
                      meta={(
                        <>
                          by {plugin.author || 'unknown'}
                          {plugin.type && <> &middot; {pluginTypeLabel(plugin.type)}</>}
                          {perms.length > 0 && <> &middot; {perms.length} permission{perms.length === 1 ? '' : 's'}</>}
                          {plugin.source?.kind === 'marketplace' && <> &middot; Marketplace</>}
                        </>
                      )}
                      control={(
                        <ToggleSwitch
                          checked={isOn(plugin)}
                          disabled={savingPolicy}
                          onChange={(checked) => switchOne(plugin.id, checked)}
                          ariaLabel={`${plugin.name} enabled`}
                        />
                      )}
                    />
                  );
                })}
              </AdminList>
            </>
          )}
        </SettingsSection>
      </div>

      <AdminSaveBar
        dirty={dirty}
        saving={savingPolicy}
        onSave={() => void save()}
        onDiscard={() => { setPolicy(savedPolicy); discardSwitches(); }}
        saveLabel="Save"
        note="Users get the change when they next open or reload Bulwark"
      />
    </div>
  );
}
