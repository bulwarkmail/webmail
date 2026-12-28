'use client';

import { SECRET_MASK } from '@/lib/plugin-secrets/sealed';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Puzzle, SwatchBook, Loader2, Lock, RotateCcw, Trash2, Shield, Store, Upload, AlertTriangle } from '@/components/icons';
import { apiFetch } from '@/lib/browser-navigation';
import { adminPath } from '@/lib/admin/admin-nav';
import { HIGH_RISK_PERMISSIONS } from '@/lib/plugin-sandbox/permission-text';
import { useAdminUnsavedChanges } from '@/stores/admin-unsaved-store';
import { adminUrl, navigateAdmin } from '@/hooks/use-admin-navigation';
import { usePluginSlotOffers } from '@/hooks/use-plugin-slot-offers';
import { PluginIframeSlot } from '@/components/plugins/plugin-iframe-slot';
import { SettingsSection, SettingItem, ToggleSwitch, Select } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { AdminPageHeader } from '@/components/admin/page-header';
import { AdminLink } from '@/components/admin/admin-link';
import { EmptyState } from '@/components/admin/empty-state';
import { AdminSaveBar } from '@/components/admin/save-bar';
import { Badge } from '@/components/admin/badge';
import { useAdminFeedback } from '@/components/admin/feedback';
import { ExtensionIcon } from '@/components/admin/extension-icon';
import { cn } from '@/lib/cn';
import { useExtensionIcons } from './use-extension-icons';
import { pluginTypeLabel } from './plugin-type-label';
import { useLocale, useTranslations } from 'next-intl';
import { lookup } from '@/lib/plugin-sandbox/plugin-i18n';
import type { PluginField } from '@/lib/plugin-setting-fields';
import { pluginFieldGroups, pluginFieldProblems } from '@/components/settings/plugin-fields';
import { permissionKey } from '@/lib/plugin-sandbox/permission-text';
import { useExtensionAsk } from './use-extension-ask';
import { useLatestRequest } from '@/hooks/use-latest-request';
import { ChangelogNotes } from '@/components/admin/changelog';
import { rollbackVersion, withdrawnNote } from './marketplace';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import type { Translate } from '@/lib/admin/extension-grants';

/** A plugin or theme as /api/admin/plugins and /api/admin/themes list it. */
export interface ExtensionEntry {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  /** Plugins: hook, ui-extension, ... */
  type?: string;
  /** Themes: the colour modes it ships. */
  variants?: string[];
  enabled: boolean;
  forceEnabled?: boolean;
  /** Plugins: users get it off until they turn it on. */
  defaultOff?: boolean;
  permissions?: string[];
  installedAt: string;
  updatedAt: string;
  source?: { kind: 'marketplace'; slug: string; directoryUrl: string } | { kind: 'upload' };
  /** Versions kept on this server for a rollback, most recently replaced first. */
  previousVersions?: string[];
  /** The installed version's changelog, kept from a marketplace install. */
  changelog?: string;
  /** The changelogs of the kept versions that have one, by version. */
  previousChangelogs?: Record<string, string>;
  /** Kept versions the directory had withdrawn when they were installed, or may have ('unknown'). */
  previousWithdrawn?: Record<string, { reason: string | null } | 'unknown'>;
  /** Plugins: it reaches outside hosts while no third-party traffic is on, so no user has it, turned on or not. */
  heldBack?: boolean;
  /** Loaded from the dev plugins directory rather than installed. */
  dev?: boolean;
  configSchema?: Record<string, PluginField>;
  /** The plugin's own translations, for the labels of its settings. */
  locales?: Record<string, Record<string, string>>;
  /** Plugins: the accounts it lets users connect (manifest credentials). */
  credentials?: Record<string, { scope?: string; label?: string; revoke?: unknown; originKey?: string; usernameKey?: string }>;
}

type Kind = 'plugin' | 'theme';

/**
 * A permission in the words users see when they're asked (the consent
 * dialog's catalogue), with its id small beside it for those who know it.
 */
function PermissionText({ perm }: { perm: string }) {
  const tPermissions = useTranslations('plugins.permissions');
  return (
    <span className="min-w-0 flex-1">
      <span className="text-sm text-foreground">{tPermissions(`${permissionKey(perm)}.title`)}</span>{' '}
      <code className="font-mono text-2xs text-muted-foreground">{perm}</code>
    </span>
  );
}

/** What users get from an installed plugin, as one choice (PATCH: forceEnabled + defaultOff). */
export type PluginUserMode = 'default-on' | 'always' | 'default-off';

export const PLUGIN_USER_MODES: readonly PluginUserMode[] = ['default-on', 'always', 'default-off'];

/** A user mode in words: the choice and what it means. */
function userModeText(mode: PluginUserMode, t: Translate): { label: string; description: string } {
  switch (mode) {
    case 'default-on': return { label: t('mode_default_on'), description: t('mode_default_on_description') };
    case 'always': return { label: t('mode_always'), description: t('mode_always_description') };
    case 'default-off': return { label: t('mode_default_off'), description: t('mode_default_off_description') };
  }
}

export function pluginUserMode(entry: { forceEnabled?: boolean; defaultOff?: boolean }): PluginUserMode {
  if (entry.forceEnabled) return 'always';
  return entry.defaultOff ? 'default-off' : 'default-on';
}

const KIND_ENDPOINT: Record<Kind, string> = {
  plugin: '/api/admin/plugins',
  theme: '/api/admin/themes',
};

interface Props {
  kind: Kind;
  id: string;
}

/**
 * One installed plugin or theme: its settings first, then whether users
 * can turn it off, what it may do, and the versions kept for a rollback.
 */
export function ExtensionDetailPage({ kind, id }: Props) {
  const t = useTranslations('admin.extension');
  const tAdminCommon = useTranslations('admin.common');
  const tOrg = useTranslations('admin.org');
  const tMarketplace = useTranslations('admin.marketplace');
  const tCommon = useTranslations('common');
  const nav = useAdminNavText();
  const { askAt, place, dialogs } = useExtensionAsk();
  const listEndpoint = KIND_ENDPOINT[kind];
  const listHref = adminPath(kind === 'plugin' ? 'plugins' : 'themes');
  const [entry, setEntry] = useState<ExtensionEntry | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [config, setConfig] = useState<Record<string, unknown>>({});
  const [formValues, setFormValues] = useState<Record<string, unknown>>({});
  // After a Save with a problem, every field shows its own.
  const [showErrors, setShowErrors] = useState(false);
  const locale = useLocale();
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const setMessage = useAdminFeedback();
  const iconFor = useExtensionIcons();

  // The page stays mounted from one extension to the next: only a load for
  // the extension on screen fills it, also when an action's reload for the
  // one before (a rollback) finishes after the switch.
  const beginLoad = useLatestRequest(`${kind}:${id}`);
  const load = useCallback(async () => {
    const current = beginLoad(`${kind}:${id}`);
    // Asked from a screen that is gone (an action's follow-up): nothing to show.
    if (!current()) return;
    try {
      const [listRes, configRes] = await Promise.all([
        apiFetch(listEndpoint),
        kind === 'plugin' ? apiFetch(`/api/admin/plugins/${encodeURIComponent(id)}/config`) : Promise.resolve(null),
      ]);
      if (!listRes.ok) throw new Error(`HTTP ${listRes.status}`);
      const found = ((await listRes.json()) as ExtensionEntry[]).find((e) => e.id === id) ?? null;
      // An entry that isn't installed has no settings to miss.
      if (found && configRes && !configRes.ok) throw new Error(`HTTP ${configRes.status}`);
      const loaded = found && configRes ? await configRes.json() : null;
      if (!current()) return;
      setEntry(found);
      if (loaded) setConfig(loaded);
      setLoadFailed(false);
    } catch {
      if (!current()) return;
      setEntry(null);
      setLoadFailed(true);
    }
  }, [id, kind, listEndpoint, beginLoad]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    load().finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [load]);

  // A link to one section (/admin/plugins/<id>#settings, as a plugin's
  // api.admin.openConfigPage makes): the sections are only there once the
  // plugin has loaded, long after the browser looked for the address's anchor.
  const loadedId = entry?.id;
  useEffect(() => {
    if (!loadedId) return;
    const section = adminUrl().hash.slice(1);
    if (!/^[a-z][a-z0-9-]*$/.test(section)) return;
    (document.querySelector('[data-admin-console]') ?? document).querySelector(`[data-settings-section="${section}"]`)?.scrollIntoView?.({ block: 'start' });
  }, [loadedId]);

  const schema = entry?.configSchema;
  const hasSchema = !!schema && Object.keys(schema).length > 0;

  const savedValues = useMemo(() => {
    const initial: Record<string, unknown> = {};
    if (!schema) return initial;
    for (const [key, field] of Object.entries(schema)) {
      const stored = config[key];
      if (field.type === 'secret') initial[key] = '';
      else if (stored !== undefined && stored !== null) initial[key] = stored;
      else if (field.default !== undefined) initial[key] = field.default;
      else initial[key] = field.type === 'list' ? [] : field.type === 'boolean' ? false : '';
    }
    return initial;
  }, [schema, config]);
  const storedSecrets = useMemo(() => new Set(Object.entries(schema ?? {})
    .filter(([key, field]) => field.type === 'secret' && config[key] !== undefined && config[key] !== null && config[key] !== '')
    .map(([key]) => key)), [schema, config]);

  useEffect(() => {
    if (!schema) return;
    setFormValues(savedValues);
  }, [schema, savedValues]);

  const dirty = Object.keys(savedValues).some((key) => JSON.stringify(formValues[key] ?? '') !== JSON.stringify(savedValues[key]));
  // On/off and what users get wait for Save like the settings below.
  const [availabilityDraft, setAvailabilityDraft] = useState<{ enabled?: boolean; forceEnabled?: boolean; defaultOff?: boolean }>({});
  const shownForced = availabilityDraft.forceEnabled ?? !!entry?.forceEnabled;
  const shownDefaultOff = availabilityDraft.defaultOff ?? !!entry?.defaultOff;
  const shownMode = pluginUserMode({ forceEnabled: shownForced, defaultOff: shownDefaultOff });
  const shownEnabled = shownForced || (availabilityDraft.enabled ?? !!entry?.enabled);
  const availabilityDirty = !!entry && (
    shownEnabled !== entry.enabled
    || shownForced !== !!entry.forceEnabled
    || (kind === 'plugin' && shownDefaultOff !== !!entry.defaultOff)
  );
  useAdminUnsavedChanges(`${kind}-config`, dirty || availabilityDirty);

  // The plugin's settings, drawn like a user's plugin settings; changes wait for Save.
  const translate = (text: string) => (entry?.locales ? lookup(entry.locales, locale, text) ?? text : text);
  const configGroups = kind === 'plugin' && schema
    ? pluginFieldGroups({
        schema,
        values: formValues,
        onChange: (key, value) => setFormValues((prev) => ({ ...prev, [key]: value })),
        translate,
        commit: 'change',
        storedSecrets,
        showErrors,
        idPrefix: 'plugin-config',
      })
    : [];

  async function saveConfig() {
    if (!schema) return;
    const problems = Object.keys(pluginFieldProblems(schema, formValues, storedSecrets));
    if (problems.length > 0) {
      setShowErrors(true);
      const first = schema[problems[0]];
      setMessage({ type: 'error', text: t('check_field', { field: translate(first.label), more: problems.length - 1 }) });
      document.getElementById(`plugin-config-${problems[0]}`)?.focus();
      return;
    }
    setShowErrors(false);
    setSaving(true);
    try {
      let firstError: string | null = null;
      let failed = false;
      const noteError = async (res: Response) => {
        failed = true;
        if (firstError) return;
        const data = await res.json().catch(() => null);
        if (typeof data?.error === 'string') firstError = data.error;
      };
      const endpoint = `/api/admin/plugins/${encodeURIComponent(id)}/config`;
      const credentialSettings = new Set(Object.values(entry?.credentials ?? {}).flatMap((c) => [c?.originKey, c?.usernameKey]));
      for (const [key, field] of Object.entries(schema)) {
        const typed = formValues[key] ?? '';
        // The server and user name a stored key goes with are read from the
        // stored settings only, so their default is stored with the first save.
        const bound = credentialSettings.has(key);
        const newVal = bound && typed === '' && field.default !== undefined ? field.default : typed;
        const unstored = bound && newVal !== '' && (config[key] === undefined || config[key] === null);
        if (!unstored && JSON.stringify(newVal) === JSON.stringify(savedValues[key])) continue;
        if (field.type === 'secret' && !newVal) continue;

        // Empty text or number: the setting goes back to unset (its default).
        if (newVal === '' && !field.required) {
          const res = await apiFetch(endpoint, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key }),
          });
          if (res.ok) setConfig((prev) => { const next = { ...prev }; delete next[key]; return next; });
          else await noteError(res);
          continue;
        }

        const value: unknown = typeof newVal === 'string' && field.type !== 'secret' && !field.multiline ? newVal.trim() : newVal;
        const res = await apiFetch(endpoint, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key, value }),
        });
        if (res.ok) setConfig((prev) => ({ ...prev, [key]: field.type === 'secret' ? SECRET_MASK : value }));
        else await noteError(res);
      }
      // A cleared field shows its default again.
      if (!failed) setConfig((prev) => ({ ...prev }));
      setMessage(failed
        ? { type: 'error', text: firstError ?? t('settings_partial') }
        : { type: 'success', text: t('settings_saved') });
    } catch {
      setMessage({ type: 'error', text: t('settings_failed') });
    } finally {
      setSaving(false);
    }
  }

  async function patch(body: Record<string, unknown>, what: string): Promise<boolean> {
    setBusy(what);
    try {
      const res = await apiFetch(listEndpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, ...body }),
      });
      if (res.ok) return true;
      const data = await res.json().catch(() => ({}));
      setMessage({ type: 'error', text: data.error || t('change_failed', { kind }) });
      return false;
    } catch {
      setMessage({ type: 'error', text: t('change_failed', { kind }) });
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function saveAvailability(): Promise<boolean> {
    if (!entry) return true;
    const body: Record<string, unknown> = {};
    if (shownForced !== !!entry.forceEnabled) body.forceEnabled = shownForced;
    if (kind === 'plugin' && shownDefaultOff !== !!entry.defaultOff) body.defaultOff = shownDefaultOff;
    if (shownEnabled !== entry.enabled) body.enabled = shownEnabled;
    const ok = await patch(body, 'availability');
    if (!ok) return false;
    setEntry((prev) => (prev ? { ...prev, enabled: shownEnabled, forceEnabled: shownForced, ...(kind === 'plugin' ? { defaultOff: shownDefaultOff } : {}) } : prev));
    setAvailabilityDraft({});
    return true;
  }

  async function save() {
    if (availabilityDirty && !(await saveAvailability())) return;
    if (dirty) await saveConfig();
    else setMessage({ type: 'success', text: t('saved') });
  }

  async function rollback(version: string) {
    if (!entry) return;
    const ask = askAt(`${id}:rollback:${version}`);
    const ok = await ask({
      title: t('rollback_title', { version }),
      message: t('rollback_message', { name: entry.name, version, installed: entry.version })
        + (entry.changelog ? ` ${t('rollback_undoes', { installed: entry.version })}` : '')
        + withdrawnNote(version, entry.previousWithdrawn?.[version], t),
      confirmText: t('roll_back'),
    });
    if (!ok) return;
    setBusy(`rollback:${version}`);
    try {
      const result = await rollbackVersion({ kind, id, name: entry.name, version }, ask, t);
      if (result.ok) {
        setMessage({ type: 'success', text: t('rolled_back', { name: entry.name, version }) });
        await load();
      } else {
        setMessage({ type: 'error', text: result.error });
      }
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!entry) return;
    const ok = await askAt(`${id}:remove`)({
      title: t('remove_title', { name: entry.name }),
      // A plugin's settings and stored keys go with it; a theme has neither.
      message: kind === 'plugin'
        ? t('remove_plugin_message') + connectedAccountsNote(entry, t)
        : t('remove_theme_message'),
      confirmText: t('remove'),
      variant: 'destructive',
    });
    if (!ok) return;
    setBusy('remove');
    try {
      const res = await apiFetch(listEndpoint, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      if (res.ok) {
        navigateAdmin(listHref);
        return;
      }
      const data = await res.json().catch(() => ({}));
      setMessage({ type: 'error', text: data.error || t('remove_failed') });
    } catch {
      setMessage({ type: 'error', text: t('remove_failed') });
    }
    setBusy(null);
  }

  const back = { href: listHref, label: nav.page(kind === 'plugin' ? 'plugins' : 'themes') };
  const Icon = kind === 'plugin' ? Puzzle : SwatchBook;

  if (loading && !entry) {
    return (
      <div>
        <AdminPageHeader back={back} title={<span className="text-muted-foreground">{tOrg('loading')}</span>} />
        <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
          <Loader2 className="me-2 h-4 w-4 animate-spin" /> {tOrg('loading')}
        </div>
      </div>
    );
  }

  if (!entry && loadFailed) {
    return (
      <div>
        <AdminPageHeader back={back} title={id} />
        <EmptyState
          title={tMarketplace('load_failed')}
          action={(
            <Button type="button" size="sm" onClick={() => { setLoading(true); void load().finally(() => setLoading(false)); }}>
              {tAdminCommon('retry')}
            </Button>
          )}
        />
      </div>
    );
  }

  if (!entry) {
    return (
      <div>
        <AdminPageHeader
          back={back}
          title={t('not_found', { kind })}
          description={t.rich('not_found_description', { id, code: (chunks) => <code className="font-mono text-xs">{chunks}</code> })}
        />
      </div>
    );
  }

  const perms = [...new Set(entry.permissions ?? [])]
    .sort((a, b) => Number(HIGH_RISK_PERMISSIONS.has(b)) - Number(HIGH_RISK_PERMISSIONS.has(a)));
  const previous = entry.previousVersions ?? [];

  return (
    <div>
      <AdminPageHeader
        back={back}
        leading={(
          <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground">
            <ExtensionIcon url={iconFor(entry)} fallback={Icon} className={iconFor(entry) ? 'h-full w-full object-cover' : 'h-5 w-5'} />
          </div>
        )}
        title={(
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {entry.name}
            <span className="text-sm font-normal text-muted-foreground">v{entry.version}</span>
            {entry.forceEnabled && <Badge tone="warning" icon={<Lock className="h-3 w-3" />}>{t('always_on')}</Badge>}
            {entry.dev && <Badge tone="info" title={t('dev_title')}>{t('dev')}</Badge>}
          </span>
        )}
        description={(
          <>
            {entry.author ? t('by_author', { author: entry.author }) : t('by_unknown')}
            {entry.type && <> &middot; {kind === 'plugin' ? pluginTypeLabel(entry.type, t) : entry.type}</>}
            {entry.variants && entry.variants.length > 0 && <> &middot; {entry.variants.join(', ')}</>}
            {entry.installedAt && <> &middot; {t('installed_on', { date: new Date(entry.installedAt).toLocaleDateString() })}</>}
          </>
        )}
        actions={(
          <>
            <label className="flex h-9 items-center gap-2.5 rounded-md border border-input bg-background px-3 text-sm">
              <span className={cn('font-medium', shownEnabled ? 'text-foreground' : 'text-muted-foreground')}>{!shownEnabled ? tAdminCommon('off') : entry.heldBack ? t('held_back') : tAdminCommon('on')}</span>
              <ToggleSwitch
                checked={shownEnabled}
                disabled={busy === 'availability' || shownForced}
                onChange={(v) => setAvailabilityDraft((prev) => ({ ...prev, enabled: v }))}
                ariaLabel={t('switch_label', { name: entry.name })}
              />
            </label>
            <Button variant="outline" size="sm" className="gap-2 text-destructive hover:text-destructive" disabled={busy === 'remove'} onClick={() => void remove()}>
              {busy === 'remove' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {t('remove')}
            </Button>
          </>
        )}
      />

      {place(`${id}:remove`, null, 'mb-6')}

      {entry.description && <p className="-mt-2 mb-6 text-sm text-foreground">{entry.description}</p>}

      {dialogs}

      <div className="space-y-8">
        <SettingsSection id="availability" title={t('availability')} description={t('availability_description', { kind })}>
          {kind === 'plugin' ? (
            <SettingItem
              label={t('for_users')}
              description={!shownEnabled ? t('plugin_off') : entry.heldBack ? t('held_back_description') : userModeText(shownMode, t).description}
            >
              <Select
                value={shownMode}
                disabled={busy === 'availability'}
                options={PLUGIN_USER_MODES.map((value) => ({ value, label: userModeText(value, t).label }))}
                onChange={(value) => {
                  setAvailabilityDraft((prev) => ({ ...prev, forceEnabled: value === 'always', defaultOff: value === 'default-off' }));
                }}
              />
            </SettingItem>
          ) : (
            <SettingItem
              label={t('theme_always_on')}
              description={t('theme_always_on_description')}
            >
              <ToggleSwitch
                checked={shownForced}
                disabled={busy === 'availability'}
                onChange={(v) => setAvailabilityDraft((prev) => ({ ...prev, forceEnabled: v }))}
              />
            </SettingItem>
          )}
          <SettingItem label={t('source')} description={entry.source?.kind === 'marketplace' ? t('source_marketplace') : t('source_upload')}>
            {entry.source?.kind === 'marketplace' ? (
              <AdminLink href={adminPath('marketplace', entry.source.slug)} className="inline-flex items-center gap-1.5 text-sm text-foreground hover:underline">
                <Store className="h-4 w-4 text-muted-foreground" /> {t('open_in_marketplace')}
              </AdminLink>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground"><Upload className="h-4 w-4" /> {t('upload')}</span>
            )}
          </SettingItem>
        </SettingsSection>

        {kind === 'plugin' && (
          <SettingsSection id="permissions" title={t('permissions')} description={perms.length === 0 ? t('permissions_none') : t('permissions_description')}>
            {perms.length > 0 && (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {perms.map((perm) => {
                  const risky = HIGH_RISK_PERMISSIONS.has(perm);
                  return (
                    <li key={perm} className="flex items-center gap-2.5 px-3 py-2 text-sm">
                      {risky
                        ? <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-label={t('high_risk')} />
                        : <Shield className="h-4 w-4 shrink-0 text-muted-foreground/60" />}
                      <PermissionText perm={perm} />
                      {risky && <Badge tone="warning">{t('high_risk')}</Badge>}
                    </li>
                  );
                })}
              </ul>
            )}
          </SettingsSection>
        )}

        <SettingsSection id="versions" title={t('versions')} description={previous.length === 0 ? t('versions_none') : t('versions_description')}>
          <VersionRow label={t('version_installed')} changelog={entry.changelog} notesLabel={t('whats_new_in', { version: entry.version })}>
            <span className="font-mono text-sm text-foreground">v{entry.version}</span>
          </VersionRow>
          {previous.map((version) => (
            <div key={version} className="border-b border-border last:border-0">{place(`${id}:rollback:${version}`, <VersionRow label={`v${version}`} description={t('version_kept')} changelog={entry.previousChangelogs?.[version]} notesLabel={t('changelog')}>
              <Button variant="outline" size="sm" className="gap-1.5" disabled={busy !== null} onClick={() => void rollback(version)}>
                {busy === `rollback:${version}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                {t('roll_back')}
              </Button>
            </VersionRow>)}</div>
          ))}
        </SettingsSection>

        {kind === 'plugin' && <PluginAdminSection pluginId={id} />}

        {/* The plugin's own settings come last: they are the long part. */}
        {/* Fields without a group under "Settings", each group under its own heading. */}
        {hasSchema && configGroups.map((g) => (
          g.heading === null ? (
            <SettingsSection key="" id="settings" title={tCommon('settings')} description={t('settings_description')}>
              <div>{g.rows}</div>
            </SettingsSection>
          ) : (
            <SettingsSection key={g.key} id={`settings-${g.key.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`} title={g.heading}>
              <div>{g.rows}</div>
            </SettingsSection>
          )
        ))}
      </div>

      <AdminSaveBar
        dirty={dirty || availabilityDirty}
        saving={saving || busy === 'availability'}
        onSave={() => void save()}
        onDiscard={() => { setFormValues(savedValues); setAvailabilityDraft({}); setShowErrors(false); }}
        saveLabel={tCommon('save')}
      />
    </div>
  );
}

/** A row of the Versions section: like a SettingItem, with the version's changelog under its label. */
function VersionRow({ label, description, changelog, notesLabel, children }: {
  label: string;
  description?: string;
  changelog?: string;
  notesLabel: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 border-b border-border py-3 last:border-0 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <div className="min-w-0 flex-1 sm:pe-4">
        <p className="text-sm font-medium text-foreground">{label}</p>
        {description && <p className="mt-1 text-xs text-muted-foreground">{description}</p>}
        {changelog && (
          <details className="mt-1.5">
            <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">{notesLabel}</summary>
            <ChangelogNotes markdown={changelog} className="mt-2" />
          </details>
        )}
      </div>
      <div className="flex-shrink-0">{children}</div>
    </div>
  );
}

/**
 * The plugin's own `admin-plugin-page` slot, if it offers one. Sandboxed
 * plugins ship a React component under `slots['admin-plugin-page']` and the
 * host gives it an iframe here.
 */
function PluginAdminSection({ pluginId }: { pluginId: string }) {
  const t = useTranslations('admin.extension');
  const offers = usePluginSlotOffers('admin-plugin-page');
  const offer = offers.find((o) => o.pluginId === pluginId);
  if (!offer) return null;
  return (
    <SettingsSection id="plugin-panel" title={t('plugin_panel')}>
      <PluginIframeSlot pluginId={pluginId} slot="admin-plugin-page" />
    </SettingsSection>
  );
}

/**
 * What the Remove question adds for a plugin users connect accounts of other
 * services to: a key or app password they made there for it stays valid on
 * that service unless the plugin says how to revoke it (credentials' revoke,
 * lib/plugin-secrets/revoke.ts), and then only for the servers that answer.
 */
export function connectedAccountsNote(entry: { credentials?: unknown }, t: Translate): string {
  const specs = Object.values((entry.credentials && typeof entry.credentials === 'object' ? entry.credentials : {}) as Record<string, { scope?: unknown; label?: unknown; revoke?: unknown }>)
    .filter((c) => c?.scope === 'user');
  if (specs.length === 0) return '';
  const services = [...new Set(specs.map((c) => (typeof c.label === 'string' && c.label ? c.label : t('other_service'))))].join(', ');
  const revoked = specs.every((c) => !!c.revoke);
  return ` ${revoked ? t('remove_accounts_revoked', { services }) : t('remove_accounts_kept', { services })}`;
}
