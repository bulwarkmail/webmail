'use client';

import { useEffect, useRef, useState } from 'react';
import { Upload, Loader2, SwatchBook, Lock, Store, Power } from '@/components/icons';
import { usePolicyDraft } from './use-policy-draft';
import { useInstalledExtensions } from './use-installed-extensions';
import type { ColorMode, SettingsPolicy, ThemePolicy } from '@/lib/admin/types';
import { DEFAULT_THEME_POLICY } from '@/lib/admin/types';
import { apiFetch } from '@/lib/browser-navigation';
import { adminPath } from '@/lib/admin/admin-nav';
import { useAdminUnsavedChanges } from '@/stores/admin-unsaved-store';
import { BUILTIN_THEMES } from '@/lib/builtin-themes';
import { movedThemeName } from '@/lib/moved-themes';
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
import { inputClass } from '@/components/admin/config-items';
import { cn } from '@/lib/cn';
import { ExtensionIcon } from '@/components/admin/extension-icon';
import { useExtensionIcons } from './use-extension-icons';
import { grantsQuestion } from './marketplace';
import { anyGrants, readGrants } from '@/lib/admin/extension-grants';
import { useExtensionAsk } from './use-extension-ask';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { useTranslations } from 'next-intl';

// Derive from the single source of truth so newly added built-in themes show
// up here automatically (was previously a hardcoded subset — see #496).
const BUILTIN_THEME_OPTIONS = BUILTIN_THEMES.map(t => ({ id: t.id, name: t.name }));


/** Policy as the page edits it: the theme policy is always fully merged. */
function withThemeDefaults(data: SettingsPolicy): SettingsPolicy {
  return {
    ...data,
    themePolicy: { ...DEFAULT_THEME_POLICY, ...(data.themePolicy || {}) },
  };
}

export function ThemesPage() {
  const nav = useAdminNavText();
  const t = useTranslations('admin.themes');
  const tExtension = useTranslations('admin.extension');
  const tAdminCommon = useTranslations('admin.common');
  const tOrg = useTranslations('admin.org');
  const tCommon = useTranslations('common');
  const tColorMode = useTranslations('settings.appearance.theme');
  const {
    entries: themes,
    loading,
    loadFailed,
    reload: fetchThemes,
    isOn,
    switched,
    enabledCount,
    saveSwitches,
    switchOne,
    switchAll,
    discardSwitches,
  } = useInstalledExtensions('themes', { loadError: t('load_failed'), changeError: tExtension('change_failed', { kind: 'theme' }) });
  const iconFor = useExtensionIcons();
  const { policy, setPolicy, savedPolicy, loadPolicy, loadFailed: policyLoadFailed, savePolicy } = usePolicyDraft(withThemeDefaults);
  const [uploading, setUploading] = useState(false);
  const setMessage = useAdminFeedback();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const { askAt, place, dialogs } = useExtensionAsk();

  useEffect(() => { fetchThemes(); void loadPolicy(); }, [fetchThemes, loadPolicy]);

  const policyDirty =
    JSON.stringify(policy.themePolicy) !== JSON.stringify(savedPolicy.themePolicy) ||
    JSON.stringify(policy.features) !== JSON.stringify(savedPolicy.features);
  const dirty = policyDirty || switched.length > 0;
  useAdminUnsavedChanges('themes', dirty);

  // policy.features.userThemesEnabled stays in saved policies untouched: users
  // have no way to upload a theme, so it has no switch here.
  function setFeature(key: 'themesEnabled', value: boolean) {
    setPolicy(prev => ({ ...prev, features: { ...prev.features, [key]: value } }));
  }

  function toggleBuiltinTheme(themeId: string) {
    setPolicy(prev => {
      const disabled = prev.themePolicy?.disabledBuiltinThemes || [];
      const isDisabled = disabled.includes(themeId);
      return {
        ...prev,
        themePolicy: {
          ...prev.themePolicy,
          disabledBuiltinThemes: isDisabled
            ? disabled.filter((id: string) => id !== themeId)
            : [...disabled, themeId],
        },
      };
    });
  }

  function toggleAdminTheme(themeId: string) {
    setPolicy(prev => {
      const disabled = prev.themePolicy?.disabledThemes || [];
      const isDisabled = disabled.includes(themeId);
      return {
        ...prev,
        themePolicy: {
          ...prev.themePolicy,
          disabledThemes: isDisabled
            ? disabled.filter((id: string) => id !== themeId)
            : [...disabled, themeId],
        },
      };
    });
  }

  function setDefaultTheme(themeId: string | null) {
    setPolicy(prev => ({
      ...prev,
      themePolicy: {
        ...prev.themePolicy,
        defaultThemeId: themeId,
      },
    }));
  }

  function setColorModePolicy(patch: Partial<Pick<ThemePolicy, 'defaultColorMode' | 'lockColorMode'>>) {
    setPolicy(prev => ({
      ...prev,
      themePolicy: {
        ...prev.themePolicy,
        ...patch,
      },
    }));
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
      return apiFetch('/api/admin/themes', { method: 'POST', body: formData });
    };
    try {
      // A skin restyles every part of the app for everyone, so it is asked about before anything is saved.
      const asked = await send(true);
      const question = await asked.json();
      if (!asked.ok) {
        setMessage({ type: 'error', text: question.error || tExtension('upload_failed') });
        return;
      }
      const review = question.review as { name: string; version: string; installedVersion?: string; added: unknown } | undefined;
      const added = review ? readGrants(review.added) : null;
      if (review && added && anyGrants(added)) {
        const grants = grantsQuestion(`${review.name} ${review.version}`, added, review.installedVersion ? 'installed' : 'listing', tExtension);
        if (!(await askAt('upload')({ ...grants }))) return;
      }
      const res = await send(false);
      const data = await res.json();
      if (res.ok) {
        const warnings: number = data.warnings?.length ?? 0;
        setMessage({ type: 'success', text: t('uploaded', { name: data.theme.name, warnings }) });
        await fetchThemes();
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

  const themesEnabled = policy.features.themesEnabled ?? true;
  const lockColorMode = policy.themePolicy?.lockColorMode === true;
  const disabledBuiltin = policy.themePolicy?.disabledBuiltinThemes || [];
  const disabledInstalled = policy.themePolicy?.disabledThemes || [];
  // The default in the policy may name a theme that isn't installed: it stays the choice until another is made.
  const defaultId = policy.themePolicy?.defaultThemeId;
  const missingDefault = defaultId && !loading && ![...BUILTIN_THEME_OPTIONS, ...themes].some((option) => option.id === defaultId) ? defaultId : null;

  return (
    <div>
      <AdminPageHeader
        title={nav.page('themes')}
       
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

      {place('upload', null, 'mb-6')}

      <div className="space-y-8">
        <SettingsSection
          id="installed"
          title={nav.section('themes', 'installed')}
          description={loading || themes.length === 0 ? undefined : t('installed_description', { on: enabledCount, count: themes.length })}
        >
          {loading ? (
            <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
              <Loader2 className="me-2 h-4 w-4 animate-spin" /> {tOrg('loading')}
            </div>
          ) : themes.length === 0 ? (
            loadFailed ? (
              <EmptyState icon={SwatchBook} title={t('load_failed')} />
            ) : (
              // One line, not a big empty box: the built-in themes below are
              // there, and the header already has Marketplace and Upload theme.
              <p className="text-sm text-muted-foreground" data-testid="themes-none-installed">
                {t('none_installed')}
              </p>
            )
          ) : (
            <>
              {themes.length > 1 && (
                <div className="flex items-center justify-end gap-1">
                  <Button variant="ghost" size="xs" className="gap-1.5 text-xs" disabled={savingPolicy || enabledCount === themes.length} onClick={() => switchAll(true)}>
                    <Power className="h-3.5 w-3.5" /> {tExtension('enable_all')}
                  </Button>
                  <Button variant="ghost" size="xs" className="gap-1.5 text-xs" disabled={savingPolicy || enabledCount === 0} onClick={() => switchAll(false)}>
                    <Power className="h-3.5 w-3.5" /> {tExtension('disable_all')}
                  </Button>
                </div>
              )}
              <AdminList>
                {themes.map(theme => (
                  <AdminListRow
                    key={theme.id}
                    data-testid={`admin-theme-${theme.id}`}
                    href={adminPath('themes', theme.id)}
                    icon={<ExtensionIcon url={iconFor(theme)} fallback={SwatchBook} />}
                    title={theme.name}
                    titleExtra={(
                      <>
                        <span className="text-xs text-muted-foreground">v{theme.version}</span>
                        {!theme.enabled && <Badge>{tAdminCommon('off')}</Badge>}
                        {theme.forceEnabled && <Badge tone="warning" icon={<Lock className="h-3 w-3" />}>{t('badge_forced_on')}</Badge>}
                      </>
                    )}
                    description={theme.description}
                    meta={(
                      <>
                        {theme.author ? tExtension('by_author', { author: theme.author }) : tExtension('by_unknown')}
                        {theme.variants && theme.variants.length > 0 && <> &middot; {theme.variants.join(', ')}</>}
                        {theme.source?.kind === 'marketplace' && <> &middot; {tExtension('from_marketplace')}</>}
                      </>
                    )}
                    control={(
                      <ToggleSwitch
                        checked={isOn(theme)}
                        disabled={savingPolicy}
                        onChange={(checked) => switchOne(theme.id, checked)}
                        ariaLabel={tExtension('switch_label', { name: theme.name })}
                      />
                    )}
                  />
                ))}
              </AdminList>
            </>
          )}
        </SettingsSection>

        <SettingsSection id="policy" title={nav.section('themes', 'policy')} description={t('policy_description')}>
          {policyLoadFailed ? <PolicyLoadFailed onRetry={() => void loadPolicy()} /> : (<>
          <SettingItem label={t('switch_themes')} description={t('switch_themes_description')}>
            <ToggleSwitch checked={themesEnabled} onChange={(v) => setFeature('themesEnabled', v)} />
          </SettingItem>
          <SettingItem label={t('default_theme')} description={t('default_theme_description')}>
            <select
              value={policy.themePolicy?.defaultThemeId || ''}
              onChange={(e) => setDefaultTheme(e.target.value || null)}
              aria-label={t('default_theme')}
              className={cn(inputClass, 'w-full pe-8 cursor-pointer sm:w-auto')}
            >
              <option value="">{t('default_theme_system')}</option>
              {missingDefault && <option value={missingDefault}>{movedThemeName(missingDefault) ?? missingDefault}</option>}
              <optgroup label={t('builtin')}>
                {BUILTIN_THEME_OPTIONS
                  .filter(option => !disabledBuiltin.includes(option.id))
                  .map(option => (
                    <option key={option.id} value={option.id}>{option.name}</option>
                  ))}
              </optgroup>
              {themes.length > 0 && (
                <optgroup label={t('installed')}>
                  {themes
                    .filter(option => !disabledInstalled.includes(option.id))
                    .map(option => (
                      <option key={option.id} value={option.id}>{option.name}</option>
                    ))}
                </optgroup>
              )}
            </select>
          </SettingItem>
          <SettingItem label={t('color_mode')} description={t('color_mode_description')}>
            <select
              value={policy.themePolicy?.defaultColorMode || 'system'}
              onChange={(e) => setColorModePolicy({ defaultColorMode: e.target.value === 'system' ? null : e.target.value as ColorMode })}
              aria-label={t('color_mode')}
              className={cn(inputClass, 'w-full pe-8 cursor-pointer sm:w-auto')}
            >
              <option value="system">{tColorMode('system')}</option>
              <option value="light">{tColorMode('light')}</option>
              <option value="dark">{tColorMode('dark')}</option>
            </select>
          </SettingItem>
          <SettingItem label={t('lock_color_mode')} description={t('lock_color_mode_description')}>
            <ToggleSwitch checked={lockColorMode} onChange={(v) => setColorModePolicy({ lockColorMode: v })} />
          </SettingItem>
          </>)}
        </SettingsSection>

        {!policyLoadFailed && <SettingsSection id="offered" title={nav.section('themes', 'offered')} description={t('offered_description')}>
          {BUILTIN_THEME_OPTIONS.map(theme => (
            <SettingItem key={theme.id} label={theme.name}>
              <ToggleSwitch checked={!disabledBuiltin.includes(theme.id)} onChange={() => toggleBuiltinTheme(theme.id)} />
            </SettingItem>
          ))}
          {themes.length > 0 && (
            <>
              <p className="mt-2 text-xs font-semibold text-muted-foreground">{t('installed')}</p>
              {themes.map(theme => (
                <SettingItem key={theme.id} label={theme.name}>
                  <ToggleSwitch checked={!disabledInstalled.includes(theme.id)} onChange={() => toggleAdminTheme(theme.id)} />
                </SettingItem>
              ))}
            </>
          )}
        </SettingsSection>}
      </div>

      <AdminSaveBar
        dirty={dirty}
        saving={savingPolicy}
        onSave={() => void save()}
        onDiscard={() => { setPolicy(savedPolicy); discardSwitches(); }}
        saveLabel={tCommon('save')}
        note={tExtension('save_note')}
      />
      {dialogs}
    </div>
  );
}
