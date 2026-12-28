'use client';

import { useEffect, useRef, useState } from 'react';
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
import { PolicyLoadFailed } from '@/components/admin/policy-load-failed';
import { Badge } from '@/components/admin/badge';
import { EmptyState } from '@/components/admin/empty-state';
import { useAdminFeedback } from '@/components/admin/feedback';
import { ExtensionIcon } from '@/components/admin/extension-icon';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useAskInPlace } from '@/components/ui/ask-in-place';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import { PluginApprovalsPanel } from './plugin-approvals-panel';
import { offerToTurnOnPlugins, turnOnNote } from './turn-on-plugins';
import { pluginTypeLabel } from './plugin-type-label';
import { useExtensionIcons } from './use-extension-icons';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { PluginSigningNotices, usePluginSigningStatus } from './plugin-signing-notices';
import { useTranslations } from 'next-intl';
import { usePromiseDialog } from '@/hooks/use-promise-dialog';
import { anyGrants, describeReach, readGrants, type Grants } from '@/lib/admin/extension-grants';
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
  const tPermissions = useTranslations('plugins.permissions');
  const tExtension = useTranslations('admin.extension');
  const perms = visiblePermissions(added.permissions);
  return (
    <ul className="mt-3 space-y-2 text-sm" data-testid="upload-review-grants">
      {perms.map((perm) => (
        <li key={perm} data-permission={perm}>
          <span className="font-medium text-foreground">{tPermissions(`${permissionKey(perm)}.title`)}</span>
          {HIGH_RISK_PERMISSIONS.has(perm) && <span className="ms-2 text-xs text-muted-foreground">{tPermissions('high_risk')}</span>}
        </li>
      ))}
      {describeReach(added, firstInstall, tExtension).map((line) => (
        <li key={line} className="text-foreground [overflow-wrap:anywhere]">{line}</li>
      ))}
    </ul>
  );
}

export function PluginsPage() {
  const nav = useAdminNavText();
  const t = useTranslations('admin.plugins');
  const tExtension = useTranslations('admin.extension');
  const tAdminCommon = useTranslations('admin.common');
  const tOrg = useTranslations('admin.org');
  const tCommon = useTranslations('common');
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
  } = useInstalledExtensions('plugins', { loadError: t('load_failed'), changeError: tExtension('change_failed', { kind: 'plugin' }) });
  const { policy, setPolicy, savedPolicy, setSavedPolicy, loadPolicy, loadFailed: policyLoadFailed, savePolicy } = usePolicyDraft();
  const [uploading, setUploading] = useState(false);
  const setMessage = useAdminFeedback();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const iconFor = useExtensionIcons();
  const { dialogProps: confirmProps, confirm } = useConfirmDialog();
  const ask = useAskInPlace();
  const reviewDialog = usePromiseDialog<UploadReview, boolean>(false);
  const review = reviewDialog.request;
  const { status: signingStatus, reload: reloadSigning } = usePluginSigningStatus();

  useEffect(() => { fetchPlugins(); void loadPolicy(); }, [fetchPlugins, loadPolicy]);

  const features = policy.features;
  const pluginsEnabled = features.pluginsEnabled ?? false;
  const pluginsUploadEnabled = features.pluginsUploadEnabled ?? false;
  const requirePluginApproval = features.requirePluginApproval ?? true;
  const policyDirty = JSON.stringify(policy.features) !== JSON.stringify(savedPolicy.features);
  const dirty = policyDirty || switched.length > 0;
  useAdminUnsavedChanges('plugins', dirty);

  function setFeature(key: 'pluginsEnabled' | 'pluginsUploadEnabled' | 'requirePluginApproval', value: boolean) {
    setPolicy((prev) => ({ ...prev, features: { ...prev.features, [key]: value } }));
  }

  async function save() {
    setSavingPolicy(true);
    const errors = await saveSwitches();
    if (policyDirty) {
      const error = await savePolicy(t('policy_save_failed'));
      if (error) errors.push(error);
    }
    setSavingPolicy(false);
    setMessage(errors.length > 0
      ? { type: 'error', text: tExtension('save_partial', { errors: errors.join('; ') }) }
      : { type: 'success', text: t('saved') });
  }

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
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
        setMessage({ type: 'error', text: question.error || tExtension('upload_failed') });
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
        const warnings: number = data.warnings?.length ?? 0;
        // Only asks when plugins are off as saved, not about an unsaved switch below.
        const outcome = savedPolicy.features.pluginsEnabled ? 'already-on' : await offerToTurnOnPlugins((question) => ask.confirm({ ...question, at: 'upload' }), tExtension);
        if (outcome === 'turned-on') {
          setPolicy((prev) => ({ ...prev, features: { ...prev.features, pluginsEnabled: true } }));
          setSavedPolicy((prev) => ({ ...prev, features: { ...prev.features, pluginsEnabled: true } }));
          void loadPolicy();
        }
        setMessage({
          type: 'success',
          text: data.updated
            ? t('upload_updated', { name: data.plugin.name, version: data.plugin.version, warnings }) + turnOnNote(outcome, tExtension)
            : t('upload_installed', { name: data.plugin.name, warnings }) + turnOnNote(outcome, tExtension),
        });
        await fetchPlugins();
      } else {
        setMessage({ type: 'error', text: data.error || tExtension('upload_failed') });
      }
    } catch {
      setMessage({ type: 'error', text: tExtension('upload_failed') });
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  return (
    <div>
      <AdminPageHeader
        title={nav.page('plugins')}
        actions={(
          <>
            <AdminButtonLink href={adminPath('marketplace')}>
              <Store className="h-4 w-4" />
              {nav.page('marketplace')}
            </AdminButtonLink>
            <label className="inline-flex h-9 cursor-pointer items-center justify-center gap-2 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground shadow-sm transition-all hover:bg-primary/90 hover:shadow focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background">
              {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
              {t('upload')}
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

      {ask.place('upload', null, 'mb-6')}
      {ask.fallback}
      {/* Signing and an upload list what a plugin may do: read in a dialog first. */}
      <ConfirmDialog {...confirmProps} />
      <ConfirmDialog
        isOpen={review !== null}
        onClose={reviewDialog.close}
        onConfirm={() => reviewDialog.answer(true)}
        title={review?.installedVersion
          ? t('review_update_title', { name: review.name, version: review.version })
          : t('review_install_title', { name: review?.name ?? '', version: review?.version ?? '' })}
        message={review?.installedVersion
          ? t('review_update_message', { installed: review.installedVersion })
          : t('review_install_message')}
        details={review ? <UploadGrants added={review.added} firstInstall={!review.installedVersion} /> : null}
        confirmText={review?.installedVersion ? tExtension('update') : tExtension('install')}
      />

      <div className="space-y-8">
        <SettingsSection id="policy" title={nav.section('plugins', 'policy')} description={t('policy_description')}>
          {/* A line, not a box with a second Turn on button: the switch right under it does that. */}
          {!pluginsEnabled && !policyLoadFailed && (
            <p role="status" data-testid="plugins-off-banner" className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              {t('off_banner')}
            </p>
          )}
          <PluginSigningNotices status={signingStatus} reload={reloadSigning} ask={confirm} setMessage={setMessage} />
          {policyLoadFailed ? <PolicyLoadFailed onRetry={() => void loadPolicy()} /> : (<>
          <SettingItem label={t('switch_plugins')} description={t('switch_plugins_description')}>
            <ToggleSwitch checked={pluginsEnabled} onChange={(v) => setFeature('pluginsEnabled', v)} />
          </SettingItem>
          <SettingItem nested label={t('switch_upload')} description={t('switch_upload_description')}>
            <ToggleSwitch checked={pluginsEnabled && pluginsUploadEnabled} disabled={!pluginsEnabled} onChange={(v) => setFeature('pluginsUploadEnabled', v)} />
          </SettingItem>
          <SettingItem
            nested
            label={t('switch_approval')}
            description={t('switch_approval_description')}
          >
            <ToggleSwitch checked={pluginsEnabled && pluginsUploadEnabled && requirePluginApproval} disabled={!pluginsEnabled || !pluginsUploadEnabled} onChange={(v) => setFeature('requirePluginApproval', v)} />
          </SettingItem>
          </>)}
        </SettingsSection>

        <PluginApprovalsPanel />

        <SettingsSection
          id="installed"
          title={nav.section('plugins', 'installed')}
          description={loading || plugins.length === 0 ? undefined : t('installed_description', { on: enabledCount, count: plugins.length })}
        >
          {loading ? (
            <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
              <Loader2 className="me-2 h-4 w-4 animate-spin" /> {tOrg('loading')}
            </div>
          ) : plugins.length === 0 ? (
            <EmptyState
              icon={Puzzle}
              title={loadFailed ? t('load_failed') : t('empty')}
              hint={loadFailed ? undefined : t('empty_hint')}
              action={<AdminButtonLink href={adminPath('marketplace')}><Store className="h-4 w-4" /> {t('browse_marketplace')}</AdminButtonLink>}
            />
          ) : (
            <>
              {plugins.length > 1 && (
                <div className="flex items-center justify-end gap-1">
                  <Button variant="ghost" size="xs" className="gap-1.5 text-xs" disabled={savingPolicy || enabledCount === plugins.length} onClick={() => switchAll(true)}>
                    <Power className="h-3.5 w-3.5" /> {tExtension('enable_all')}
                  </Button>
                  <Button variant="ghost" size="xs" className="gap-1.5 text-xs" disabled={savingPolicy || enabledCount === 0} onClick={() => switchAll(false)}>
                    <Power className="h-3.5 w-3.5" /> {tExtension('disable_all')}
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
                          {!plugin.enabled && <Badge>{tAdminCommon('off')}</Badge>}
                          {plugin.enabled && plugin.heldBack && <Badge title={tExtension('held_back_description')}>{tExtension('held_back')}</Badge>}
                          {plugin.forceEnabled && <Badge tone="warning" icon={<Lock className="h-3 w-3" />}>{tExtension('always_on')}</Badge>}
                          {plugin.enabled && !plugin.forceEnabled && plugin.defaultOff && <Badge>{t('badge_users_turn_on')}</Badge>}
                          {plugin.dev && <Badge tone="info" title={tExtension('dev_title')}>{tExtension('dev')}</Badge>}
                          {risky.length > 0 && (
                            <Badge tone="warning" icon={<AlertTriangle className="h-3 w-3" />} title={risky.join(', ')} className="whitespace-normal">
                              {t('high_risk_count', { count: risky.length })}
                            </Badge>
                          )}
                        </>
                      )}
                      description={plugin.description}
                      meta={(
                        <>
                          {plugin.author ? tExtension('by_author', { author: plugin.author }) : tExtension('by_unknown')}
                          {plugin.type && <> &middot; {pluginTypeLabel(plugin.type, tExtension)}</>}
                          {perms.length > 0 && <> &middot; {tExtension('permission_count', { count: perms.length })}</>}
                          {plugin.source?.kind === 'marketplace' && <> &middot; {tExtension('from_marketplace')}</>}
                        </>
                      )}
                      control={(
                        <ToggleSwitch
                          checked={isOn(plugin)}
                          disabled={savingPolicy}
                          onChange={(checked) => switchOne(plugin.id, checked)}
                          ariaLabel={tExtension('switch_label', { name: plugin.name })}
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
        saveLabel={tCommon('save')}
        note={tExtension('save_note')}
      />
    </div>
  );
}
