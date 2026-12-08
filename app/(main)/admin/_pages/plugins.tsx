'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Upload, Loader2, Puzzle, Lock, Store, Power, PowerOff, ShieldAlert, AlertTriangle } from '@/components/icons';
import type { SettingsPolicy } from '@/lib/admin/types';
import { DEFAULT_POLICY } from '@/lib/admin/types';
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
import type { ExtensionEntry } from './extension-detail';
import { useAdminNavText } from '@/components/admin/admin-nav-text';

export function PluginsPage() {
  const nav = useAdminNavText();
  const [plugins, setPlugins] = useState<ExtensionEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const setMessage = useAdminFeedback();
  const [loadFailed, setLoadFailed] = useState(false);
  // On/off per plugin waits for Save, like the policy switches below.
  const [enabledDraft, setEnabledDraft] = useState<Record<string, boolean>>({});
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [policy, setPolicy] = useState<SettingsPolicy>({ ...DEFAULT_POLICY });
  const [savedPolicy, setSavedPolicy] = useState<SettingsPolicy>({ ...DEFAULT_POLICY });
  const [savingPolicy, setSavingPolicy] = useState(false);
  // The version of the policy this page loaded (see the policy page).
  const policyETag = useRef<string | null>(null);
  const iconFor = useExtensionIcons();
  const { dialogProps: confirmProps, confirm } = useConfirmDialog();

  const fetchPlugins = useCallback(async () => {
    try {
      const res = await apiFetch('/api/admin/plugins');
      if (!res.ok) throw new Error();
      setPlugins(await res.json());
    } catch {
      setLoadFailed(true);
      setMessage({ type: 'error', text: 'Could not load the plugins' });
    } finally {
      setLoading(false);
    }
  }, [setMessage]);

  const fetchPolicy = useCallback(async () => {
    try {
      const res = await apiFetch('/api/admin/policy');
      if (res.ok) {
        const data = await res.json();
        policyETag.current = res.headers.get('ETag');
        setPolicy(data);
        setSavedPolicy(data);
      }
    } catch { /* the defaults stay */ }
  }, []);

  useEffect(() => { fetchPlugins(); fetchPolicy(); }, [fetchPlugins, fetchPolicy]);

  const features = policy.features;
  const pluginsEnabled = features.pluginsEnabled ?? false;
  const pluginsUploadEnabled = features.pluginsUploadEnabled ?? false;
  const requirePluginApproval = features.requirePluginApproval ?? true;
  const policyDirty = JSON.stringify(policy.features) !== JSON.stringify(savedPolicy.features);
  const isOn = (p: ExtensionEntry) => enabledDraft[p.id] ?? p.enabled;
  const switched = plugins.filter((p) => isOn(p) !== p.enabled);
  const dirty = policyDirty || switched.length > 0;
  useAdminUnsavedChanges('plugins', dirty);

  function setFeature(key: 'pluginsEnabled' | 'pluginsUploadEnabled' | 'requirePluginApproval', value: boolean) {
    setPolicy((prev) => ({ ...prev, features: { ...prev.features, [key]: value } }));
    setMessage(null);
  }

  /** Stores the policy; returns the error text, or null. */
  async function savePolicy(): Promise<string | null> {
    try {
      const res = await apiFetch('/api/admin/policy', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...(policyETag.current ? { 'If-Match': policyETag.current } : {}) },
        body: JSON.stringify(policy),
      });
      if (res.ok) {
        policyETag.current = res.headers.get('ETag');
        // The server sanitises; continue from what it stored.
        const stored = ((await res.json().catch(() => null)) as { policy?: SettingsPolicy } | null)?.policy;
        if (stored) {
          setPolicy(stored);
          setSavedPolicy(stored);
        } else {
          setSavedPolicy(policy);
        }
        return null;
      }
      const data = await res.json().catch(() => ({}));
      return data.error || 'Could not save the plugin policy';
    } catch {
      return 'Could not save the plugin policy';
    }
  }

  async function save() {
    setSavingPolicy(true);
    setMessage(null);
    const errors: string[] = [];
    for (const p of switched) {
      const error = await setEnabled(p.id, isOn(p));
      if (error) errors.push(`${p.name}: ${error}`);
    }
    setEnabledDraft({});
    if (policyDirty) {
      const error = await savePolicy();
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

  /** Turns one plugin on or off on the server; returns the error text, or null. */
  async function setEnabled(id: string, enabled: boolean): Promise<string | null> {
    const res = await apiFetch('/api/admin/plugins', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, enabled }),
    });
    if (res.ok) {
      setPlugins((prev) => prev.map((p) => (p.id === id ? { ...p, enabled } : p)));
      return null;
    }
    const data = await res.json().catch(() => ({}));
    return data.error || 'Could not change the plugin';
  }

  function setAll(enabled: boolean) {
    setEnabledDraft(Object.fromEntries(plugins.map((p) => [p.id, enabled])));
    setMessage(null);
  }

  const enabledCount = plugins.filter(isOn).length;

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
          {!pluginsEnabled && (
            <div role="status" data-testid="plugins-off-banner" className="flex flex-wrap items-center gap-3 rounded-md border border-warning/40 bg-warning/10 p-3">
              <AlertTriangle className="h-4 w-4 shrink-0 text-warning" />
              <p className="min-w-0 flex-1 text-sm text-foreground">
                Plugins are off for users. Nothing on this page runs for anyone until you turn them on.
              </p>
              <Button size="sm" onClick={() => setFeature('pluginsEnabled', true)}>Turn on</Button>
            </div>
          )}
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
                  <Button variant="ghost" size="xs" className="gap-1.5 text-xs" disabled={savingPolicy || enabledCount === plugins.length} onClick={() => setAll(true)}>
                    <Power className="h-3.5 w-3.5" /> Enable all
                  </Button>
                  <Button variant="ghost" size="xs" className="gap-1.5 text-xs" disabled={savingPolicy || enabledCount === 0} onClick={() => setAll(false)}>
                    <PowerOff className="h-3.5 w-3.5" /> Disable all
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
                            <Badge tone="warning" icon={<ShieldAlert className="h-3 w-3" />} title={risky.join(', ')} className="whitespace-normal">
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
                          onChange={(checked) => { setMessage(null); setEnabledDraft((prev) => ({ ...prev, [plugin.id]: checked })); }}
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
        onDiscard={() => { setPolicy(savedPolicy); setEnabledDraft({}); }}
        saveLabel="Save"
        note="Users get the change when they next open or reload Bulwark"
      />
    </div>
  );
}
