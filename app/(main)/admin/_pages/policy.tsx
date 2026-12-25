'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Plus, ArrowUp, ArrowDown, X } from '@/components/icons';
import { usePolicyDraft } from './use-policy-draft';
import { PolicyLoadFailed } from '@/components/admin/policy-load-failed';
import { iconForName } from '@/components/icons/named';
import type { SettingsPolicy, FeatureGates, PushRelayOption, AdminSidebarApp } from '@/lib/admin/types';
import { DEFAULT_FEATURE_GATES } from '@/lib/admin/types';

import { useAdminUnsavedChanges } from '@/stores/admin-unsaved-store';
import { DEFAULT_SIDEBAR_APP_ID_PREFIX, MAX_DEFAULT_SIDEBAR_APPS } from '@/lib/sidebar-apps';
import { generateUUID } from '@/lib/uuid';
import { cn } from '@/lib/cn';
import {
  DEFAULT_RELAY_BASE_URL,
  isValidRelayUrl,
  normalizeRelayUrl,
  resolveDefaultRelayUrl,
} from '@/lib/push-relays';
import { SettingsSection, SettingItem, ToggleSwitch, SectionNav } from '@/components/settings/settings-section';
import type { GlossaryId } from '@/components/ui/term';
import { Button } from '@/components/ui/button';
import { AdminPageHeader } from '@/components/admin/page-header';
import { AdminBodySkeleton } from '@/components/boot-skeleton/admin-skeleton';
import { AdminSaveBar } from '@/components/admin/save-bar';
import { Badge } from '@/components/admin/badge';
import { useAdminFeedback } from '@/components/admin/feedback';
import { inputClass } from '@/components/admin/config-items';
import { InheritLine, LockedSettingsSection, PolicyDefaultsSection, ScopePicker, useScopeId } from '@/components/admin/policy/user-settings-policy';
import { PolicySimulator } from '@/components/admin/policy/policy-simulator';
import { PolicyHistory } from '@/components/admin/policy/policy-history';
import { EVERYONE_SCOPE, featureAt, sidebarAppsAt, withFeatureAt, withSidebarAppsAt } from '@/lib/admin/policy-settings';
import { GLOBAL_ONLY_FEATURES } from '@/lib/admin/policy-scopes';
import { useAdminNavText } from '@/components/admin/admin-nav-text';

// `allMailViewEnabled` is deprecated (folded into `crossAllViewEnabled`, normalized
// forward on policy load), so it is hidden from the admin UI.
const EXCLUDED_FEATURE_GATES: (keyof FeatureGates)[] = ['pluginsEnabled', 'pluginsUploadEnabled', 'themesEnabled', 'userThemesEnabled', 'allMailViewEnabled'];

/**
 * The messages (admin.policy.*) that name and describe each feature, the
 * names they take, and the glossary term of the ones that have one.
 */
const FEATURE_GATE_TEXT: Partial<Record<keyof FeatureGates, { label: string; description: string; values?: Record<string, string>; term?: GlossaryId }>> = {
  sidebarAppsEnabled: { label: 'feature_sidebar_apps', description: 'feature_sidebar_apps_description' },
  settingsExportEnabled: { label: 'feature_settings_export', description: 'feature_settings_export_description' },
  customKeywordsEnabled: { label: 'feature_custom_keywords', description: 'feature_custom_keywords_description' },
  templatesEnabled: { label: 'feature_templates', description: 'feature_templates_description' },
  calendarEnabled: { label: 'feature_calendar', description: 'feature_calendar_description' },
  calendarTasksEnabled: { label: 'feature_tasks', description: 'feature_tasks_description' },
  contactsEnabled: { label: 'feature_contacts', description: 'feature_contacts_description' },
  smimeEnabled: { label: 'feature_smime', description: 'feature_smime_description', term: 'smime' },
  externalContentEnabled: { label: 'feature_external_content', description: 'feature_external_content_description' },
  remoteContentProxyEnabled: {
    label: 'feature_remote_content_proxy',
    description: 'feature_remote_content_proxy_description',
    values: { secret: 'SESSION_SECRET' },
  },
  debugModeEnabled: { label: 'feature_debug_mode', description: 'feature_debug_mode_description' },
  folderIconsEnabled: { label: 'feature_folder_icons', description: 'feature_folder_icons_description' },
  hoverActionsConfigEnabled: { label: 'feature_hover_actions', description: 'feature_hover_actions_description' },
  tabTitleSubjectEnabled: { label: 'feature_tab_title_subject', description: 'feature_tab_title_subject_description' },
  filesEnabled: { label: 'feature_files', description: 'feature_files_description', term: 'webdav' },
  crossUnreadViewEnabled: { label: 'feature_cross_unread', description: 'feature_cross_unread_description' },
  crossStarredViewEnabled: { label: 'feature_cross_starred', description: 'feature_cross_starred_description' },
  crossAllViewEnabled: { label: 'feature_cross_all', description: 'feature_cross_all_description' },
  unifiedCrossAccountEnabled: { label: 'feature_cross_account', description: 'feature_cross_account_description' },
  accountArchiveEnabled: {
    label: 'feature_account_archive',
    description: 'feature_account_archive_description',
    values: { path: 'SETTINGS_DATA_DIR/account-archives', secret: 'SESSION_SECRET' },
  },
  accountArchivePasswordsEnabled: { label: 'feature_account_archive_passwords', description: 'feature_account_archive_passwords_description' },
  customFromEnabled: { label: 'feature_custom_from', description: 'feature_custom_from_description' },
  archiveActionEnabled: {
    label: 'feature_archive_action',
    description: 'feature_archive_action_description',
  },
  tagsAboveSharedEnabled: { label: 'feature_tags_above_shared', description: 'feature_tags_above_shared_description' },
  structuredMailEnabled: { label: 'feature_structured_mail', description: 'feature_structured_mail_description' },
};

const fieldLabelClass = 'mb-1 block text-2xs font-medium text-muted-foreground';
const cardClass = 'rounded-md border border-border bg-muted/30 p-3';

/** Mirrors the sanitizer's URL rule so the admin sees the drop before saving. */
function isValidDefaultAppUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && !!parsed.host;
  } catch {
    return false;
  }
}

export function PolicyPage() {
  const nav = useAdminNavText();
  const t = useTranslations('admin.policy');
  const tSettings = useTranslations('settings');
  const tApps = useTranslations('sidebar_apps');
  const tAdminCommon = useTranslations('admin.common');
  const tOrg = useTranslations('admin.org');
  const subAddressing = {
    label: tSettings('identities.sub_addressing.label'),
    description: tSettings('email_behavior.allow_sub_addressing'),
    term: 'sub_addressing' as const,
  };
  // The simulator names the features as this page does.
  const featureNames: Record<string, string> = {
    ...Object.fromEntries(Object.entries(FEATURE_GATE_TEXT).map(([key, gate]) => [key, t(gate!.label)])),
    subAddressingEnabled: subAddressing.label,
  };
  const { policy, setPolicy, savedPolicy, loadPolicy, loadFailed, savePolicy } = usePolicyDraft();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const setMessage = useAdminFeedback();
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    void loadPolicy().finally(() => setLoading(false));
  }, [loadPolicy]);

  const [scopeId, setScopeId] = useScopeId(policy);
  const scoped = scopeId !== EVERYONE_SCOPE;

  /** A feature at Everyone or the picked domain or group; undefined there means Everyone's again. */
  function setFeature(key: keyof FeatureGates, value: boolean | undefined) {
    setPolicy(prev => withFeatureAt(prev, scopeId, key, value));
    setDirty(true);
    setMessage(null);
  }

  // The default relay whose address was emptied to type another one.
  const emptiedDefaultRelay = useRef<number | null>(null);

  function setPushRelayUrl(value: string) {
    emptiedDefaultRelay.current = null;
    setPolicy(prev => ({ ...prev, pushRelayUrl: value }));
    setDirty(true);
    setMessage(null);
  }

  function updatePushRelay(index: number, patch: Partial<PushRelayOption>) {
    const defaultUrl = normalizeRelayUrl(policy.pushRelayUrl);
    const isDefault = defaultUrl
      ? (policy.pushRelays ?? []).findIndex((relay) => normalizeRelayUrl(relay.url) === defaultUrl) === index
      : emptiedDefaultRelay.current === index;
    // The default is stored as an address, so it follows the relay's.
    const movedDefault = isDefault && patch.url !== undefined ? normalizeRelayUrl(patch.url) : null;
    if (movedDefault !== null) emptiedDefaultRelay.current = movedDefault ? null : index;
    setPolicy(prev => ({
      ...prev,
      pushRelays: (prev.pushRelays ?? []).map((relay, i) => (i === index ? { ...relay, ...patch } : relay)),
      ...(movedDefault !== null ? { pushRelayUrl: movedDefault } : {}),
    }));
    setDirty(true);
    setMessage(null);
  }

  function addPushRelay() {
    setPolicy(prev => ({ ...prev, pushRelays: [...(prev.pushRelays ?? []), { label: '', url: '' }] }));
    setDirty(true);
    setMessage(null);
  }

  function removePushRelay(index: number) {
    emptiedDefaultRelay.current = null;
    setPolicy(prev => {
      const remaining = (prev.pushRelays ?? []).filter((_, i) => i !== index);
      const removedUrl = normalizeRelayUrl((prev.pushRelays ?? [])[index]?.url);
      // Dropping the relay users are defaulted to would leave a dangling
      // default, so fall back to the built-in one.
      const pushRelayUrl = normalizeRelayUrl(prev.pushRelayUrl) === removedUrl ? '' : prev.pushRelayUrl;
      return { ...prev, pushRelays: remaining, pushRelayUrl };
    });
    setDirty(true);
    setMessage(null);
  }

  function togglePushRelayLocked() {
    setPolicy(prev => ({ ...prev, pushRelayUrlLocked: !prev.pushRelayUrlLocked }));
    setDirty(true);
    setMessage(null);
  }

  function toggleDirectorySameDomain() {
    setPolicy(prev => ({ ...prev, directorySameDomainOnly: !prev.directorySameDomainOnly }));
    setDirty(true);
    setMessage(null);
  }

  function setDirectoryHiddenLocalparts(value: string) {
    // Kept as typed; saving trims, lowercases and drops the empty entries.
    setPolicy(prev => ({ ...prev, directoryHiddenLocalparts: value.split(',') }));
    setDirty(true);
    setMessage(null);
  }

  /** The default apps of Everyone or the picked scope; a scope's own list replaces Everyone's (#1806). */
  function changeDefaultApps(change: (apps: AdminSidebarApp[]) => AdminSidebarApp[] | undefined) {
    setPolicy(prev => withSidebarAppsAt(prev, scopeId, change(sidebarAppsAt(prev, scopeId).value)));
    setDirty(true);
    setMessage(null);
  }

  function updateDefaultApp(index: number, patch: Partial<AdminSidebarApp>) {
    changeDefaultApps(apps => apps.map((app, i) => (i === index ? { ...app, ...patch } : app)));
  }

  function addDefaultApp() {
    changeDefaultApps(apps => apps.length >= MAX_DEFAULT_SIDEBAR_APPS ? apps : [
      ...apps,
      {
        id: `${DEFAULT_SIDEBAR_APP_ID_PREFIX}${generateUUID()}`,
        name: '',
        url: '',
        icon: 'Globe',
        openMode: 'tab' as const,
        showOnMobile: false,
      },
    ]);
  }

  function removeDefaultApp(index: number) {
    changeDefaultApps(apps => apps.filter((_, i) => i !== index));
  }

  /** Rail order follows this list, so admins need to be able to reorder it. */
  function moveDefaultApp(index: number, delta: number) {
    changeDefaultApps(apps => {
      const target = index + delta;
      if (target < 0 || target >= apps.length) return apps;
      const next = [...apps];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  /** Locks and defaults, for Everyone or a scope (components/admin/policy). */
  function changePolicy(change: (prev: SettingsPolicy) => SettingsPolicy) {
    setPolicy(change);
    setDirty(true);
    setMessage(null);
  }

  function discard() {
    emptiedDefaultRelay.current = null;
    setPolicy(savedPolicy);
    setDirty(false);
    setMessage(null);
  }

  async function handleSave() {
    setSaving(true);
    setMessage(null);

    const error = await savePolicy(tOrg('save_failed'));
    if (error) {
      setMessage({ type: 'error', text: error });
    } else {
      setMessage({ type: 'success', text: t('saved') });
      setDirty(false);
    }
    setSaving(false);
  }

  useAdminUnsavedChanges('policy', dirty);

  const defaultRelayUrl = resolveDefaultRelayUrl(policy);
  const sidebarApps = sidebarAppsAt(policy, scopeId);
  const defaultSidebarApps = sidebarApps.value;
  const appsEditable = !scoped || sidebarApps.own;

  return (
    <div>
      <AdminPageHeader title={nav.page('policy')} description={nav.description('policy')} />


      {loading ? (
        <AdminBodySkeleton status={tOrg('loading')} />
      ) : loadFailed ? (
        <PolicyLoadFailed onRetry={() => void loadPolicy()} />
      ) : (
        <div className="space-y-10">
          <SectionNav />

          <SettingsSection
            id="features"
            title={nav.section('policy', 'features')}
            description={t('features_description')}
          >
            <ScopePicker policy={policy} scopeId={scopeId} onPick={setScopeId} />
            {(Object.keys(DEFAULT_FEATURE_GATES) as (keyof FeatureGates)[])
              .filter(key => !EXCLUDED_FEATURE_GATES.includes(key))
              .map(key => {
                const gate = FEATURE_GATE_TEXT[key];
                const meta = key === 'subAddressingEnabled'
                  ? subAddressing
                  : gate && { label: t(gate.label), description: t(gate.description, gate.values), term: gate.term };
                if (!meta) return null;
                const { label, description, term } = meta;
                // The server checks these itself and can't tell users apart there.
                const globalOnly = GLOBAL_ONLY_FEATURES.has(key);
                const at = featureAt(policy, globalOnly ? EVERYONE_SCOPE : scopeId, key);
                return (
                  <SettingItem key={key} label={label} description={description} term={term}>
                    <ToggleSwitch
                      checked={at.value}
                      disabled={scoped && globalOnly}
                      onChange={(v) => setFeature(key, v)}
                    />
                    {scoped && globalOnly ? (
                      <p className="mt-1 text-xs text-muted-foreground">{t('applies_to_everyone')}</p>
                    ) : (
                      <InheritLine
                        scoped={scoped}
                        own={at.own}
                        everyone={tAdminCommon(at.everyone ? 'on' : 'off')}
                        onReset={() => setFeature(key, undefined)}
                      />
                    )}
                  </SettingItem>
                );
              })}
          </SettingsSection>

          <SettingsSection
            id="push-relays"
            title={nav.section('policy', 'push-relays')}
            description={t('relays_description')}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <span className="text-sm font-medium text-foreground">{t('relays_title')}</span>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t('relays_note')}
                </p>
              </div>
              <Button type="button" variant="outline" size="sm" className="h-8 shrink-0 gap-1.5 text-xs" onClick={addPushRelay}>
                <Plus className="h-3.5 w-3.5" />
                {t('relays_add')}
              </Button>
            </div>

            <div className={cardClass}>
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-foreground">{t('relays_built_in_name')}</span>
                    <Badge>{t('relays_built_in')}</Badge>
                  </div>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{DEFAULT_RELAY_BASE_URL}</p>
                </div>
                <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                  <input
                    type="radio"
                    name="default-push-relay"
                    checked={defaultRelayUrl === normalizeRelayUrl(DEFAULT_RELAY_BASE_URL)}
                    onChange={() => setPushRelayUrl('')}
                    className="border-input"
                  />
                  {t('relays_default')}
                </label>
              </div>
            </div>

            {(policy.pushRelays ?? []).map((relay, index) => (
              <div key={index} className={cn(cardClass, 'space-y-2')}>
                <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-12">
                  <div className="sm:col-span-4">
                    <label className={fieldLabelClass}>{t('relays_name')}</label>
                    <input
                      aria-label={t('relays_name')}
                      type="text"
                      autoComplete="off"
                      spellCheck={false}
                      value={relay.label}
                      onChange={(e) => updatePushRelay(index, { label: e.target.value })}
                      placeholder={t('relays_name_placeholder')}
                      className={cn(inputClass, 'w-full')}
                    />
                  </div>
                  <div className="sm:col-span-8">
                    <label className={fieldLabelClass}>{t('relays_url')}</label>
                    <div className="flex items-center gap-2">
                      <input
                        aria-label={t('relays_url')}
                        type="url"
                        inputMode="url"
                        autoComplete="off"
                        spellCheck={false}
                        value={relay.url}
                        onChange={(e) => updatePushRelay(index, { url: e.target.value })}
                        placeholder="https://notifications.relay.example.com"
                        className={cn(inputClass, 'w-full')}
                      />
                      <button
                        type="button"
                        onClick={() => removePushRelay(index)}
                        className="shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-destructive"
                        title={t('relays_remove')}
                        aria-label={t('relays_remove')}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
                <label className="flex w-fit cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                  <input
                    type="radio"
                    name="default-push-relay"
                    checked={isValidRelayUrl(relay.url) && defaultRelayUrl === normalizeRelayUrl(relay.url)}
                    disabled={!isValidRelayUrl(relay.url)}
                    onChange={() => setPushRelayUrl(normalizeRelayUrl(relay.url))}
                    className="border-input disabled:opacity-40"
                  />
                  {t('relays_default')}
                </label>
              </div>
            ))}

            <SettingItem label={t('relays_pin')} description={t('relays_pin_description')}>
              <ToggleSwitch checked={!!policy.pushRelayUrlLocked} onChange={togglePushRelayLocked} />
            </SettingItem>
          </SettingsSection>

          <SettingsSection
            id="recipient-directory"
            title={nav.section('policy', 'recipient-directory')}
            description={t('directory_description')}
          >
            <SettingItem label={t('directory_own_domains')} description={t('directory_own_domains_description')}>
              <ToggleSwitch checked={!!policy.directorySameDomainOnly} onChange={toggleDirectorySameDomain} />
            </SettingItem>
            <SettingItem label={t('directory_hidden')} description={t('directory_hidden_description', { example: 'noreply' })}>
              <input
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={(policy.directoryHiddenLocalparts ?? []).join(',')}
                onChange={(e) => setDirectoryHiddenLocalparts(e.target.value)}
                placeholder="noreply, spam"
                aria-label={t('directory_hidden')}
                className={cn(inputClass, 'w-full min-w-0 sm:w-64')}
              />
            </SettingItem>
          </SettingsSection>

          <SettingsSection
            id="sidebar-apps"
            title={nav.section('policy', 'sidebar-apps')}
            description={t('apps_description')}
          >
            <ScopePicker policy={policy} scopeId={scopeId} onPick={setScopeId} />
            {scoped && (
              <div className="flex flex-wrap items-center gap-2" data-testid="sidebar-apps-scope">
                {sidebarApps.own ? (
                  <>
                    <Badge tone="accent">{t('badge_set')}</Badge>
                    <span className="text-xs text-muted-foreground">
                      {t('apps_replace', { count: sidebarApps.everyone.length })}
                    </span>
                    <Button type="button" variant="ghost" size="sm" className="h-8 text-xs" onClick={() => changeDefaultApps(() => undefined)}>
                      {t('apps_use_everyone')}
                    </Button>
                  </>
                ) : (
                  <>
                    <span className="text-xs text-muted-foreground">
                      {t('apps_from_everyone', { count: sidebarApps.everyone.length })}
                    </span>
                    <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={() => changeDefaultApps(apps => [...apps])}>
                      {t('apps_set')}
                    </Button>
                  </>
                )}
              </div>
            )}
            {appsEditable && (<>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <span className="text-sm font-medium text-foreground">{t('apps_title')}</span>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t('apps_note')}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 shrink-0 gap-1.5 text-xs"
                onClick={addDefaultApp}
                disabled={defaultSidebarApps.length >= MAX_DEFAULT_SIDEBAR_APPS}
              >
                <Plus className="h-3.5 w-3.5" />
                {tApps('add_new')}
              </Button>
            </div>

            {defaultSidebarApps.length === 0 && (
              <p className="py-2 text-xs text-muted-foreground">
                {t('apps_empty')}
              </p>
            )}

            {defaultSidebarApps.map((app, index) => {
              const AppIcon = iconForName(app.icon);
              const urlInvalid = app.url.trim().length > 0 && !isValidDefaultAppUrl(app.url);
              return (
                <div key={app.id} className={cn(cardClass, 'space-y-2')}>
                  <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-12">
                    <div className="sm:col-span-4">
                      <label className={fieldLabelClass}>{tApps('name_label')}</label>
                      <input
                        aria-label={tApps('name_label')}
                        type="text"
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={50}
                        value={app.name}
                        onChange={(e) => updateDefaultApp(index, { name: e.target.value })}
                        placeholder={t('apps_name_placeholder')}
                        className={cn(inputClass, 'w-full')}
                      />
                    </div>
                    <div className="sm:col-span-5">
                      <label className={fieldLabelClass}>{tApps('url_label')}</label>
                      <input
                        aria-label={tApps('url_label')}
                        type="url"
                        inputMode="url"
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={2048}
                        value={app.url}
                        onChange={(e) => updateDefaultApp(index, { url: e.target.value })}
                        placeholder="https://intranet.example.com"
                        className={cn(inputClass, 'w-full', urlInvalid && 'border-destructive')}
                      />
                      {urlInvalid && (
                        <p className="mt-1 text-2xs text-destructive">{tApps('url_invalid')}</p>
                      )}
                    </div>
                    <div className="sm:col-span-3">
                      <label className={fieldLabelClass}>
                        {t.rich('apps_icon', {
                          name: 'Tabler',
                          link: (chunks) => (
                            <a href="https://tabler.io/icons" target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground">{chunks}</a>
                          ),
                        })}
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          aria-label={tApps('icon_label')}
                          type="text"
                          autoComplete="off"
                          spellCheck={false}
                          maxLength={64}
                          value={app.icon}
                          onChange={(e) => updateDefaultApp(index, { icon: e.target.value })}
                          placeholder="world"
                          className={cn(inputClass, 'w-full')}
                        />
                        <span
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground"
                          title={AppIcon ? app.icon : t('apps_icon_unknown', { icon: 'Globe' })}
                        >
                          {AppIcon ? <AppIcon className="h-4 w-4" /> : <span className="text-3xs">?</span>}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <div className="flex items-center gap-3">
                      <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                        <input
                          type="radio"
                          name={`default-app-mode-${app.id}`}
                          checked={app.openMode !== 'inline'}
                          onChange={() => updateDefaultApp(index, { openMode: 'tab' })}
                          className="border-input"
                        />
                        {tApps('open_new_tab')}
                      </label>
                      <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                        <input
                          type="radio"
                          name={`default-app-mode-${app.id}`}
                          checked={app.openMode === 'inline'}
                          onChange={() => updateDefaultApp(index, { openMode: 'inline' })}
                          className="border-input"
                        />
                        {tApps('open_inline')}
                      </label>
                    </div>
                    <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={app.showOnMobile}
                        onChange={() => updateDefaultApp(index, { showOnMobile: !app.showOnMobile })}
                        className="rounded border-input"
                      />
                      {tApps('show_on_mobile')}
                    </label>
                    <div className="ms-auto flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => moveDefaultApp(index, -1)}
                        disabled={index === 0}
                        className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
                        title={t('apps_move_up')}
                        aria-label={t('apps_move_up')}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveDefaultApp(index, 1)}
                        disabled={index === defaultSidebarApps.length - 1}
                        className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
                        title={t('apps_move_down')}
                        aria-label={t('apps_move_down')}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeDefaultApp(index)}
                        className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-destructive"
                        title={t('apps_remove')}
                        aria-label={t('apps_remove')}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
            </>)}
          </SettingsSection>

          <LockedSettingsSection policy={policy} onChange={changePolicy} />

          <PolicyDefaultsSection policy={policy} onChange={changePolicy} />

          <SettingsSection
            id="simulation"
            title={nav.section('policy', 'simulation')}
            description={t('simulation_description')}
          >
            <PolicyHistory current={savedPolicy} dirty={dirty} onRestore={snapshot => changePolicy(() => snapshot)} />
            <PolicySimulator current={savedPolicy} proposed={policy} featureLabels={featureNames} />
          </SettingsSection>
        </div>
      )}

      <AdminSaveBar
        dirty={dirty}
        saving={saving}
        onSave={handleSave}
        onDiscard={discard}
        saveLabel={t('save')}
        note={tOrg('save_note')}
      />
    </div>
  );
}
