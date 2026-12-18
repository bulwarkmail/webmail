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
import { PluginSigningNotices, usePluginSigningStatus } from './plugin-signing-notices';
import { useTranslations } from 'next-intl';
import { usePromiseDialog } from '@/hooks/use-promise-dialog';
import { anyGrants, describeReachAdded, readGrants, type Grants } from '@/lib/admin/extension-grants';
import { permissionKey, visiblePermissions } from '@/lib/plugin-sandbox/permission-text';

/** What an uploaded package asks for, before it is saved (POST /api/admin/plugins with `review`). */
interface UploadReview {
  name: string;
  version: string;
  /** Set for an upload over an installed plugin: only what it adds is listed. */
  installedVersion?: string;
  added: Grants;
}

/** The permissions and reach an upload asks for, as rows. */
function UploadGrants({ added, firstInstall }: { added: Grants; firstInstall: boolean }) {
  const t = useTranslations('plugins.permissions');
  const perms = visiblePermissions(added.permissions);
  return (
    <ul className="mt-3 space-y-2 text-sm" data-testid="upload-review-grants">
      {perms.map((perm) => (
        <li key={perm} data-permission={perm}>
          <span className="font-medium text-foreground">{t(`${permissionKey(perm)}.title`)}</span>
          {HIGH_RISK_PERMISSIONS.has(perm) && <span className="ms-2 text-xs text-muted-foreground">{t('high_risk')}</span>}
        </li>
      ))}
      {describeReachAdded(added, firstInstall).map((line) => (
        <li key={line} className="text-foreground [overflow-wrap:anywhere]">{line}</li>
      ))}
    </ul>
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
  const reviewDialog = usePromiseDialog<UploadReview, boolean>(false);
  const review = reviewDialog.request;
  const { status: signingStatus, reload: reloadSigning } = usePluginSigningStatus();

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
    const send = (review: boolean) => {
      const formData = new FormData();
      formData.append('file', file);
      if (review) formData.append('review', '1');
      return apiFetch('/api/admin/plugins', { method: 'POST', body: formData });
    };
    try {
      // What it asks for, or adds to the installed version: shown first, and
      // installed only once confirmed, as a user's update asks only for what is new.
      const asked = await send(true);
      const question = await asked.json();
      if (!asked.ok) {
        setMessage({ type: 'error', text: question.error || 'Upload failed' });
        return;
      }
      const review = question.review as { name: string; version: string; installedVersion?: string; added: unknown } | undefined;
      const added = review ? readGrants(review.added) : null;
      if (review && added && anyGrants(added)) {
        const ok = await reviewDialog.open({ name: review.name, version: review.version, ...(review.installedVersion ? { installedVersion: review.installedVersion } : {}), added });
        reviewDialog.close();
        // Cancelled: nothing was saved.
        if (!ok) return;
      }
      const res = await send(false);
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
        setMessage({
          type: 'success',
          text: data.updated
            ? `"${data.plugin.name}" updated to ${data.plugin.version}${warnings}.${turnOnNote(outcome)}`
            : `"${data.plugin.name}" installed${warnings}.${turnOnNote(outcome)}`,
        });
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
      <ConfirmDialog
        isOpen={review !== null}
        onClose={reviewDialog.close}
        onConfirm={() => reviewDialog.answer(true)}
        title={review?.installedVersion ? `Update "${review.name}" to ${review.version}?` : `Install "${review?.name ?? ''}" ${review?.version ?? ''}?`}
        message={review?.installedVersion
          ? `It may do more than ${review.installedVersion}, the installed version. What it adds:`
          : 'It runs for every user of this Bulwark once it is on. It asks for:'}
        details={review ? <UploadGrants added={review.added} firstInstall={!review.installedVersion} /> : null}
        confirmText={review?.installedVersion ? 'Update' : 'Install'}
      />

      <div className="space-y-10">
        <SettingsSection id="policy" title={nav.section('plugins', 'policy')} description="Whether plugins run for users at all, and what users may install themselves.">
          {/* A line, not a box with a second Turn on button: the switch right under it does that. */}
          {!pluginsEnabled && (
            <p role="status" data-testid="plugins-off-banner" className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              Plugins are off for users. Nothing on this page runs for anyone until you turn them on.
            </p>
          )}
          <PluginSigningNotices status={signingStatus} reload={reloadSigning} ask={confirm} setMessage={setMessage} />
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
