'use client';

import { Fragment, useEffect, useRef, useState, useCallback } from 'react';
import { useTranslations } from 'next-intl';
import {
  ArrowUpCircle,
  Download,
  Loader2,
  Puzzle,
  SwatchBook,
  Star,
  Trash2,
  Check,
  Settings as SettingsIcon,
  ExternalLink,
  Shield,
  AlertTriangle,
  FileCode,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Ban,
  Info,
  Eye, RosetteDiscountCheck,
} from '@/components/icons';
import { apiFetch } from '@/lib/browser-navigation';
import { compareVersions, isVersionSatisfied } from '@/lib/version-compare';
import type { MarketplaceListing } from '@/lib/admin/marketplace-directory';
import { adminPath } from '@/lib/admin/admin-nav';
import { declaredPermissions, HIGH_RISK_PERMISSIONS } from '@/lib/plugin-sandbox/permission-text';
import { cn } from '@/lib/cn';
import { SettingsSection } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { AdminPageHeader } from '@/components/admin/page-header';
import { AdminLink } from '@/components/admin/admin-link';
import { AdminButtonLink } from '@/components/admin/button-link';
import { Badge } from '@/components/admin/badge';
import { ScreenshotGallery } from '@/components/admin/screenshot-gallery';
import { useAdminFeedback } from '@/components/admin/feedback';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { installVersion, rollbackVersion, withdrawnNote } from './marketplace';
import { offerToTurnOnPlugins, turnOnNote, type TurnOnOutcome } from './turn-on-plugins';
import { pluginTypeLabel } from './plugin-type-label';
import { connectedAccountsNote, type ExtensionEntry } from './extension-detail';
import { useExtensionAsk } from './use-extension-ask';
import { useRowAsk } from '@/components/ui/ask-in-place';
import { useLatestRequest } from '@/hooks/use-latest-request';
import { scrollBehavior } from '@/lib/reduced-motion';
import { ChangelogBadges, ChangelogEntries, ChangelogNotes, type ChangelogFlags } from '@/components/admin/changelog';
import { versionsBetween } from '@/lib/admin/changelog-range';

const CURRENT_APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION || '0.0.0';

interface VersionRow {
  version: string;
  channel: 'stable' | 'beta';
  publishedAt: string | null;
  minAppVersion: string | null;
  maxAppVersion: string | null;
  permissions: string[];
  size: number;
  sha256: string;
  yanked: { at: string; reason: string | null } | null;
  changelog: string | null;
  notes: ChangelogFlags | null;
  downloads: number;
  signed: boolean;
  commit: string | null;
}

interface Advisory {
  id: string;
  affected: string;
  fixedIn: string | null;
  severity: string;
  summary: string;
  details: string | null;
  withdrawn: boolean;
}

interface HistoryEntry {
  version: string;
  savedAt: string;
  contentHash: string;
  /** Whether the directory had withdrawn it when it was installed (lib/admin/extension-history.ts). */
  withdrawn?: { reason: string | null } | 'unknown';
}

interface PreviewData {
  extension: MarketplaceListing & {
    longDescription: string | null;
    newestVersion: string | null;
    newestMinAppVersion: string | null;
    versions: VersionRow[];
    screenshots: Array<{ url: string; altText: string | null }>;
    themePreviews: Array<{ variant: 'light' | 'dark'; url: string | null; colors: Record<string, string> | null }>;
    advisories: Advisory[];
    permissionDetails: Array<{ id: string; title: string; body: string; highRisk: boolean }>;
    source: { host: string; repo: string | null; subpath: string | null };
    createdAt: string | null;
    updatedAt: string | null;
  };
  preview: { version: string; channel: 'stable' | 'beta'; yanked: VersionRow['yanked']; minAppVersion: string | null; maxAppVersion: string | null } | null;
  requestedVersionMissing: string | null;
  bundle: {
    manifest: Record<string, unknown> | null;
    /** What this version asks for that the installed one doesn't. */
    addedPermissions?: string[];
    source: { name: string; content: string; truncated: boolean } | null;
    size: number;
    error: string | null;
    signature: { status: 'verified' | 'unsigned' | 'invalid'; keyId?: string; reason?: string } | null;
  };
  installed: boolean;
  installedVersion: string | null;
  installedSource: { kind: 'marketplace' | 'upload' } | null;
  history: HistoryEntry[];
  channel: 'stable' | 'beta';
  appVersion: string | null;
  directoryUrl: string;
}

/** Whether this Bulwark can run a version, given what the directory says it needs. */
function fits(v: { minAppVersion: string | null; maxAppVersion: string | null }): boolean {
  if (!isVersionSatisfied(CURRENT_APP_VERSION, v.minAppVersion)) return false;
  if (v.maxAppVersion && compareVersions(CURRENT_APP_VERSION, v.maxAppVersion) > 0) return false;
  return true;
}

const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : '');
const fmtSize = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`);

const thClass = 'px-4 py-2 text-start text-xs font-medium text-muted-foreground';
const tdClass = 'px-4 py-2 align-top';
const smallButtonClass = 'h-8 gap-1 text-xs';

export function MarketplaceDetailPage({ slug }: { slug: string }) {
  const nav = useAdminNavText();
  const t = useTranslations('admin.marketplace');
  const tExtension = useTranslations('admin.extension');
  const tOrg = useTranslations('admin.org');
  const back = { href: adminPath('marketplace'), label: nav.page('marketplace') };
  const { askAt, place, askingAt, dialogs } = useExtensionAsk();
  const pageRef = useRef<HTMLDivElement>(null);
  useRowAsk({ place, askingAt }, (at) => pageRef.current?.querySelector<HTMLElement>(`[data-version-row="${CSS.escape(at)}"] button:not(:disabled)`));

  const [data, setData] = useState<PreviewData | null>(null);
  const [loading, setLoading] = useState(true);
  // The server's own words, or which failure to put in words when shown.
  const [error, setError] = useState<{ text: string } | 'preview' | 'connect' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [uninstalling, setUninstalling] = useState(false);
  const setMessage = useAdminFeedback();
  const [showSource, setShowSource] = useState(false);
  const [showManifest, setShowManifest] = useState(false);
  // The version being previewed, from the install link (?version=) or a row
  // the admin picked. Read from the address bar, like the connector does.
  const [selected, setSelected] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    setSelected(new URLSearchParams(window.location.search).get('version'));
  }, []);

  // Only the preview of the version picked is shown, whichever answer comes
  // first, also an uninstall's reload for a version picked before.
  const beginPreview = useLatestRequest<string | null>(selected ?? null);
  const fetchPreview = useCallback(async (version: string | null) => {
    const current = beginPreview(version);
    // Asked from a screen that is gone (an action's follow-up): nothing to show.
    if (!current()) return;
    setLoading(true);
    setError(null);
    try {
      const query = version ? `?version=${encodeURIComponent(version)}` : '';
      const res = await apiFetch(`/api/admin/marketplace/${encodeURIComponent(slug)}${query}`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        if (current()) setError(body.error ? { text: body.error } : 'preview');
        return;
      }
      const preview = await res.json();
      if (current()) setData(preview);
    } catch {
      if (current()) setError('connect');
    } finally {
      if (current()) setLoading(false);
    }
  }, [slug, beginPreview]);

  useEffect(() => {
    if (selected === undefined) return;
    fetchPreview(selected);
  }, [fetchPreview, selected]);

  function pick(version: string | null) {
    const url = new URL(window.location.href);
    if (version) url.searchParams.set('version', version);
    else url.searchParams.delete('version');
    window.history.replaceState(null, '', url.toString());
    setSelected(version);
    // What a pick changes is at the top: the notices and the install button.
    // From a row of the versions table it would all happen out of sight.
    pageRef.current?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
  }

  /** Where the questions of a version's row are asked; the header's are under the header. */
  const versionPlace = (version: string) => `${slug}:v${version}`;
  const headerPlace = `${slug}:header`;

  async function handleInstall(version: string, at: string) {
    const ask = askAt(at);
    if (!data) return;
    const isUpdate = data.installed;
    setBusy(`install:${version}`);
    // A first install from here was shown the bundle's own permission list and
    // frame origins, so that much is not asked about again. An update still
    // asks what it adds.
    const manifest = data.bundle.manifest;
    const shown = !isUpdate && manifest && data.preview?.version === version
      ? {
          permissions: declaredPermissions(manifest),
          frameOrigins: Array.isArray(manifest.frameOrigins) ? manifest.frameOrigins.filter((o): o is string => typeof o === 'string') : [],
        }
      : undefined;
    const result = await installVersion({ slug: data.extension.slug, version, type: data.extension.type }, ask, tExtension, { shown });
    setBusy(null);
    if (!result.ok) {
      setMessage({ type: 'error', text: result.error });
      return;
    }
    const warnings = result.warnings.length;
    const signed = result.signature === 'verified' ? 'yes' : 'no';
    const outcome: TurnOnOutcome = !isUpdate && data.extension.type === 'plugin' ? await offerToTurnOnPlugins(ask, tExtension) : 'already-on';
    setMessage({
      type: 'success',
      text: isUpdate
        ? t('update_done_now', { name: data.extension.name, version, signed, warnings })
        : t('install_done', { name: data.extension.name, version, signed, warnings }) + turnOnNote(outcome, tExtension),
    });
    fetchPreview(selected ?? null);
  }

  async function handleRollback(version: string) {
    if (!data) return;
    const withdrawn = data.history.find((h) => h.version === version)?.withdrawn;
    const ask = askAt(versionPlace(version));
    const ok = await ask({
      title: tExtension('rollback_title', { version }),
      message: t('rollback_message', { name: data.extension.name, version, installed: data.installedVersion ?? '' })
        + withdrawnNote(version, withdrawn, tExtension),
      confirmText: tExtension('roll_back'),
    });
    if (!ok) return;
    setBusy(`rollback:${version}`);
    try {
      const result = await rollbackVersion({ kind: data.extension.type, id: data.extension.slug, name: data.extension.name, version }, ask, tExtension);
      if (result.ok) {
        setMessage({ type: 'success', text: tExtension('rolled_back', { name: data.extension.name, version }) });
        fetchPreview(selected ?? null);
      } else {
        setMessage({ type: 'error', text: result.error });
      }
    } finally {
      setBusy(null);
    }
  }

  /** The accounts the installed plugin connects; the version on show may declare others. */
  async function installedCredentials(): Promise<unknown> {
    try {
      const res = await apiFetch('/api/admin/plugins');
      const installed = res.ok ? ((await res.json()) as ExtensionEntry[]).find((e) => e.id === slug) : undefined;
      if (installed) return installed.credentials;
    } catch {
      // Below: what the version on show declares.
    }
    return data?.bundle.manifest?.credentials;
  }

  async function handleUninstall() {
    if (!data) return;
    const ok = await askAt(headerPlace)({
      title: tExtension('remove_title', { name: data.extension.name }),
      // A plugin's settings, keys and connected accounts go with it; a theme has none.
      message: data.extension.type === 'theme'
        ? t('uninstall_message')
        : tExtension('remove_plugin_message') + connectedAccountsNote({ credentials: await installedCredentials() }, tExtension),
      confirmText: tExtension('remove'),
      variant: 'destructive',
    });
    if (!ok) return;

    setUninstalling(true);
    try {
      const endpoint = data.extension.type === 'theme'
        ? '/api/admin/themes'
        : '/api/admin/plugins';
      const res = await apiFetch(endpoint, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: data.extension.slug }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        setMessage({ type: 'success', text: t('removed', { name: data.extension.name }) });
        fetchPreview(selected ?? null);
      } else {
        setMessage({ type: 'error', text: body.error || t('uninstall_failed') });
      }
    } catch {
      setMessage({ type: 'error', text: t('uninstall_network_error') });
    } finally {
      setUninstalling(false);
    }
  }

  if (loading && !data) {
    return (
      <div>
        <AdminPageHeader back={back} title={<span className="text-muted-foreground">{tOrg('loading')}</span>} />
        <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
          <Loader2 className="me-2 h-4 w-4 animate-spin" /> {tOrg('loading')}
        </div>
      </div>
    );
  }

  if (error || !data) {
    const errorText = error === 'preview'
      ? t('preview_failed')
      : error === 'connect' ? t('connect_failed') : error?.text;
    return (
      <div>
        <AdminPageHeader
          back={back}
          title={error ? t('load_failed') : t('not_found')}
          description={errorText ?? t.rich('not_found_description', { slug, code: (chunks) => <code className="font-mono text-xs">{chunks}</code> })}
        />
      </div>
    );
  }

  const ext = data.extension;
  const bundle = data.bundle;
  const preview = data.preview;
  const isPlugin = ext.type === 'plugin';
  // Optional permissions are granted like the others, so they count here too.
  const manifestPerms = bundle.manifest ? declaredPermissions(bundle.manifest) : (preview && ext.versions.find((v) => v.version === preview.version)?.permissions) || ext.permissions || [];
  const permissionText = new Map(ext.permissionDetails.map((p) => [p.id, p]));
  const addedPermissions = new Set(bundle.addedPermissions ?? []);
  const frameOrigins = (bundle.manifest?.frameOrigins as string[] | undefined) || [];
  const settingsSchema = bundle.manifest?.settingsSchema as Record<string, { type: string; label: string; description?: string; default?: unknown }> | undefined;

  const previewFits = preview ? fits(preview) : false;
  const previewIsInstalled = !!preview && data.installed && data.installedVersion === preview.version;
  const previewDirection = preview && data.installed && data.installedVersion
    ? compareVersions(preview.version, data.installedVersion)
    : 0;
  const installedRow = data.installedVersion ? ext.versions.find((v) => v.version === data.installedVersion) ?? null : null;
  // The notes for the previewed version: everything an update to it brings,
  // or everything going back to it undoes, or just its own.
  const comparing = !!preview && data.installed && !!data.installedVersion && !previewIsInstalled;
  const changeRows = !preview ? []
    : comparing ? versionsBetween(ext.versions, data.installedVersion!, preview.version, data.channel)
      : ext.versions.filter((v) => v.version === preview.version);
  const changesTitle = !comparing ? t('changes_of', { version: preview?.version ?? '' })
    : previewDirection > 0 ? t('changes_since', { version: data.installedVersion ?? '' })
      : t('changes_undone', { version: preview!.version });
  const suspended = ext.status === 'suspended';
  const historyVersions = new Set(data.history.map((h) => h.version));
  const canInstallPreview = !!preview && !bundle.error && previewFits && !suspended && bundle.signature?.status !== 'invalid';

  // Versions no longer in the directory's list but still kept here.
  const extraHistory = data.history.filter((h) => !ext.versions.some((v) => v.version === h.version));

  const installLabel = !preview
    ? tExtension('install')
    : previewIsInstalled
      ? t('reinstall_version', { version: preview.version })
      : !data.installed
        ? t('install_version', { version: preview.version })
        : previewDirection > 0
          ? t('update_to_version', { version: preview.version })
          : t('install_older_version', { version: preview.version });

  const updateAvailable = data.installed && !!ext.latest && !!data.installedVersion && compareVersions(ext.latest.version, data.installedVersion) > 0;

  /** The question about a version, instead of its row. As wide as the box, not as the table, which scrolls sideways on a phone. */
  const questionRow = (version: string) => askingAt === versionPlace(version) && (
    <tr>
      <td colSpan={6} className="p-0">{place(versionPlace(version), null, 'sticky start-0 w-[100cqw] px-4')}</td>
    </tr>
  );

  return (
    <div ref={pageRef}>
      <AdminPageHeader
        back={back}
        leading={(
          <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground">
            {ext.iconUrl ? (
              <img src={ext.iconUrl} alt="" className="h-11 w-11 object-cover" loading="lazy" />
            ) : isPlugin ? (
              <Puzzle className="h-5 w-5" />
            ) : (
              <SwatchBook className="h-5 w-5" />
            )}
          </div>
        )}
        title={(
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 break-words">{ext.name}</span>
            {ext.featured && <Star className="h-4 w-4 shrink-0 fill-warning text-warning" />}
            {data.installed && (
              <Badge tone="success" icon={<Check className="h-3 w-3" />}>{t('installed_version', { version: data.installedVersion ?? '' })}</Badge>
            )}
            {updateAvailable && (
              <button type="button" onClick={() => pick(ext.latest!.version)} title={t('preview_version', { version: ext.latest!.version })} className="rounded hover:underline">
                <Badge tone="info" icon={<ArrowUpCircle className="h-3 w-3" />}>{t('version_available', { version: ext.latest!.version })}</Badge>
              </button>
            )}
            {ext.deprecated && <Badge>{t('deprecated')}</Badge>}
            {suspended && <Badge tone="danger" icon={<Ban className="h-3 w-3" />}>{t('suspended')}</Badge>}
          </span>
        )}
        description={(
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Badge tone={isPlugin ? 'info' : 'accent'}>{isPlugin ? pluginTypeLabel(ext.pluginType, tExtension) : tExtension('type_theme')}</Badge>
            {ext.author && (
              <span className="inline-flex items-center gap-1">
                {tExtension('by_author', { author: ext.author.displayName })}
                {ext.author.verified && <RosetteDiscountCheck className="h-3.5 w-3.5" aria-label={t('verified_author')} />}
              </span>
            )}
            {ext.license && <span>{ext.license}</span>}
            <span className="inline-flex items-center gap-1">
              <Download className="h-3 w-3" />
              {ext.totalDownloads.toLocaleString()}
            </span>
            {ext.rating.count > 0 && (
              <span className="inline-flex items-center gap-1" title={t('rating', { average: ext.rating.average, count: ext.rating.count })}>
                <Star className="h-3 w-3 fill-current" />
                {ext.rating.average.toFixed(1)} ({ext.rating.count})
              </span>
            )}
          </span>
        )}
        actions={(
          <>
            {preview && (
              <Button
                size="sm"
                variant={previewIsInstalled ? 'outline' : 'default'}
                className={cn('gap-1.5', previewDirection > 0 && !previewIsInstalled && 'bg-blue-600 text-white hover:bg-blue-700')}
                onClick={() => handleInstall(preview.version, headerPlace)}
                disabled={!!busy || !canInstallPreview}
                title={!previewFits
                  ? [
                    t('needs_button', { version: preview.version, min: preview.minAppVersion ?? 'none', max: preview.maxAppVersion ?? 'none' }),
                    t('running', { version: CURRENT_APP_VERSION }),
                  ].join(' ')
                  : preview.yanked ? t('withdrawn_confirm_title') : undefined}
              >
                {busy === `install:${preview.version}` ? <Loader2 className="h-4 w-4 animate-spin" /> : previewDirection > 0 ? <ArrowUpCircle className="h-4 w-4" /> : <Download className="h-4 w-4" />}
                {installLabel}
              </Button>
            )}
            {data.installed && (
              <>
                <AdminButtonLink href={isPlugin ? adminPath('plugins', ext.slug) : adminPath('themes', ext.slug)}>
                  <SettingsIcon className="h-4 w-4" />
                  {t('manage')}
                </AdminButtonLink>
                <Button variant="outline" size="sm" className="gap-1.5 text-destructive hover:text-destructive" onClick={handleUninstall} disabled={uninstalling}>
                  {uninstalling ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  {t('uninstall')}
                </Button>
              </>
            )}
            <AdminButtonLink external href={ext.directoryUrl} target="_blank" rel="noopener noreferrer" title={t('open_in_directory_title')}>
              <ExternalLink className="h-4 w-4" />
              {t('directory')}
            </AdminButtonLink>
          </>
        )}
      />

      {place(headerPlace, null, 'mb-6')}

      {ext.bannerUrl && (
        <div className="mb-6 overflow-hidden rounded-lg border border-border bg-muted">
          <img
            src={ext.bannerUrl}
            alt=""
            className="block w-full max-h-64 object-cover"
            loading="lazy"
          />
        </div>
      )}

      {dialogs}

      <div className="mb-6 space-y-3 empty:hidden">
        {data.requestedVersionMissing && (
          <Notice tone="warning" title={t('requested_missing', { version: data.requestedVersionMissing })}>
            {t('showing_instead', { version: preview?.version ?? '' })}
          </Notice>
        )}
        {suspended && (
          <Notice tone="danger" title={t('suspended_title')}>
            {t('suspended_body')}{data.installed ? ` ${t('consider_removing')}` : ''}
          </Notice>
        )}
        {ext.deprecated && (
          <Notice tone="info" title={t('deprecated_title')}>
            {ext.deprecated.message || t('deprecated_no_message')}
            {ext.deprecated.replacement && (
              <>
                {' '}
                {t.rich('use_instead', {
                  name: ext.deprecated.replacement,
                  link: (chunks) => <AdminLink href={adminPath('marketplace', ext.deprecated!.replacement!)} className="underline">{chunks}</AdminLink>,
                })}
              </>
            )}
          </Notice>
        )}
        {ext.advisories.filter((a) => !a.withdrawn).map((a) => (
          <Notice key={a.id} tone="danger" title={t('advisory_title', { id: a.id, severity: a.severity })}>
            {a.summary} {t('advisory_affects', { affected: a.affected, fixed: a.fixedIn || 'none' })}
            {installedRow && data.installedVersion && a.fixedIn && compareVersions(data.installedVersion, a.fixedIn) < 0 && (
              <> <b>{t('advisory_installed_affected', { version: data.installedVersion })}</b></>
            )}
          </Notice>
        ))}
        {installedRow?.yanked && (
          <Notice tone="warning" title={t('installed_withdrawn_title', { version: installedRow.version })}>
            {installedRow.yanked.reason || t('no_reason')} {t('pick_another')}
          </Notice>
        )}
        {preview?.yanked && !previewIsInstalled && (
          <Notice tone="warning" title={t('preview_withdrawn_title', { version: preview.version })}>
            {preview.yanked.reason || t('no_reason')} {t('withdrawn_can_install')}
          </Notice>
        )}
        {preview && !previewFits && (
          <Notice tone="warning" title={preview.maxAppVersion && compareVersions(CURRENT_APP_VERSION, preview.maxAppVersion) > 0 ? t('for_older_bulwark') : t('update_bulwark')}>
            {t('needs_notice', { version: preview.version, min: preview.minAppVersion ?? 'none', max: preview.maxAppVersion ?? 'none' })}
            {' '}{t('running', { version: CURRENT_APP_VERSION })}
            {!preview.yanked && ext.latest && ext.latest.version !== preview.version && (
              <>
                {' '}
                {t.rich('runs_here', {
                  version: ext.latest.version,
                  button: (chunks) => <button type="button" className="underline" onClick={() => pick(ext.latest!.version)}>{chunks}</button>,
                })}
              </>
            )}
          </Notice>
        )}
        {!ext.latest && !preview && (
          <Notice tone="warning" title={t('no_version_title')}>
            {ext.newestVersion
              ? t('newest_needs', { version: ext.newestVersion, min: ext.newestMinAppVersion ?? 'none' })
              : t('nothing_published')}
          </Notice>
        )}
        {bundle.error && (
          <Notice tone="warning" title={t('bundle_error_title')}>{bundle.error}</Notice>
        )}
        {bundle.signature?.status === 'invalid' && (
          <Notice tone="danger" title={t('signature_invalid_title')}>
            {t('signature_invalid_body', { reason: bundle.signature.reason ?? '' })}
          </Notice>
        )}
      </div>

      <div className="space-y-10">
        <SettingsSection id="about" title={t('about')}>
          <div className="space-y-3">
            <p className="text-sm text-foreground">{ext.description}</p>
            {ext.longDescription && ext.longDescription !== ext.description && (
              <p className="whitespace-pre-wrap text-sm text-muted-foreground">{ext.longDescription}</p>
            )}
            {ext.tags.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {ext.tags.map(tag => <Badge key={tag}>{tag}</Badge>)}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3 text-xs text-muted-foreground">
              {preview && <span>{t('previewing', { version: preview.version, beta: preview.channel === 'beta' ? 'yes' : 'no' })}</span>}
              {bundle.size > 0 && <span>{t('bundle_size', { size: fmtSize(bundle.size) })}</span>}
              {bundle.signature?.status === 'verified' && (
                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400" title={t('signed_key_title', { key: bundle.signature.keyId ?? '' })}>
                  <RosetteDiscountCheck className="h-3 w-3" /> {t('signed')}
                </span>
              )}
              {bundle.signature?.status === 'unsigned' && (
                <span className="inline-flex items-center gap-1" title={t('unsigned_title')}>
                  <Info className="h-3 w-3" /> {t('unsigned')}
                </span>
              )}
              {ext.source.repo && (
                <a
                  href={`https://${ext.source.host}/${ext.source.repo}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 hover:text-foreground"
                >
                  <ExternalLink className="h-3 w-3" />
                  {ext.source.host === 'github.com' ? '' : `${ext.source.host}/`}{ext.source.repo}
                </a>
              )}
            </div>
          </div>
        </SettingsSection>

        {ext.screenshots.length > 0 && (
          <SettingsSection id="screenshots" title={t('screenshots')}>
            <ScreenshotGallery images={ext.screenshots} name={ext.name} />
          </SettingsSection>
        )}

        {changeRows.some((r) => r.changelog) && (
          <SettingsSection id="changes" title={changesTitle}>
            <ChangelogEntries entries={changeRows.map((r) => ({ version: r.version, publishedAt: r.publishedAt, changelog: r.changelog, notes: r.notes ?? undefined }))} />
          </SettingsSection>
        )}

        <SettingsSection
          id="versions"
          title={tExtension('versions')}
          description={t('versions_description')}
        >
          {/* relative: the header's sr-only text is absolute, and only a positioned scroller clips it. Left free, it widens a phone's layout viewport and every dialog goes with it. */}
          <div className="@container relative overflow-x-auto rounded-lg border border-border">
            <table className="w-full min-w-[40rem] text-sm">
              <thead>
                <tr className="border-b border-border">
                  <th className={thClass}>{t('col_version')}</th>
                  <th className={thClass}>{t('col_released')}</th>
                  <th className={thClass}>{t('col_needs')}</th>
                  <th className={thClass}>{t('col_size')}</th>
                  <th className={thClass}>{t('col_status')}</th>
                  <th className={cn(thClass, 'text-end')}><span className="sr-only">{t('col_actions')}</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {ext.versions.map((v) => {
                  const isInstalled = data.installed && data.installedVersion === v.version;
                  const isPreview = preview?.version === v.version;
                  const kept = historyVersions.has(v.version);
                  const runs = fits(v);
                  const key = `install:${v.version}`;
                  return (
                    <Fragment key={v.version}>
                    <tr data-version-row={versionPlace(v.version)} className={cn(isPreview && 'bg-muted/40', askingAt === versionPlace(v.version) && 'hidden')}>
                      <td className={tdClass}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <code className="font-mono text-xs text-foreground">v{v.version}</code>
                          {v.channel === 'beta' && <Badge tone="info">{t('beta')}</Badge>}
                          {v.signed && <RosetteDiscountCheck className="h-3 w-3 text-muted-foreground" aria-label={t('signed_aria')} />}
                          <ChangelogBadges flags={v.notes ?? undefined} />
                        </div>
                        {v.changelog && (
                          <details className="mt-1 max-w-md">
                            <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">{tExtension('changelog')}</summary>
                            <ChangelogNotes markdown={v.changelog} className="mt-1.5" />
                          </details>
                        )}
                      </td>
                      <td className={cn(tdClass, 'whitespace-nowrap text-xs text-muted-foreground')}>{fmtDate(v.publishedAt)}</td>
                      <td className={cn(tdClass, 'whitespace-nowrap text-xs text-muted-foreground')}>
                        {v.maxAppVersion
                          ? t('needs_range', { min: v.minAppVersion ?? 'none', max: v.maxAppVersion })
                          : v.minAppVersion ? t('needs_min', { min: v.minAppVersion }) : t('needs_any')}
                      </td>
                      <td className={cn(tdClass, 'whitespace-nowrap text-xs text-muted-foreground')}>{fmtSize(v.size)}</td>
                      <td className={cn(tdClass, 'text-xs')}>
                        <div className="flex flex-col items-start gap-1">
                          {isInstalled && <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400"><Check className="h-3 w-3" /> {t('installed')}</span>}
                          {v.yanked && <span className="inline-flex items-center gap-1 text-amber-800 dark:text-amber-300" title={v.yanked.reason ?? undefined}><Ban className="h-3 w-3" /> {t('withdrawn')}</span>}
                          {!runs && <span className="text-muted-foreground">{t('not_for_version', { version: CURRENT_APP_VERSION })}</span>}
                          {kept && !isInstalled && <span className="inline-flex items-center gap-1 text-muted-foreground"><RotateCcw className="h-3 w-3" /> {t('kept_here')}</span>}
                        </div>
                      </td>
                      <td className={tdClass}>
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {!isPreview && (
                            <Button variant="ghost" size="sm" className={cn(smallButtonClass, 'text-muted-foreground hover:text-foreground')} onClick={() => pick(v.version)} title={t('preview_this')}>
                              <Eye className="h-3 w-3" /> {t('preview')}
                            </Button>
                          )}
                          {kept && !isInstalled && data.installed && (
                            <Button variant="outline" size="sm" className={smallButtonClass} onClick={() => handleRollback(v.version)} disabled={!!busy}>
                              {busy === `rollback:${v.version}` ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
                              {tExtension('roll_back')}
                            </Button>
                          )}
                          {!isInstalled && !kept && runs && !suspended && (
                            <Button
                              variant="outline"
                              size="sm"
                              className={smallButtonClass}
                              onClick={() => handleInstall(v.version, versionPlace(v.version))}
                              disabled={!!busy}
                              title={v.yanked ? t('withdrawn_confirm') : undefined}
                            >
                              {busy === key ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
                              {v.yanked ? t('install_anyway') : tExtension('install')}
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {questionRow(v.version)}
                    </Fragment>
                  );
                })}
                {extraHistory.map((h) => (
                  <Fragment key={`kept-${h.version}`}>
                  <tr data-version-row={versionPlace(h.version)} className={askingAt === versionPlace(h.version) ? 'hidden' : undefined}>
                    <td className={tdClass}>
                      <code className="font-mono text-xs text-foreground">v{h.version}</code>
                      <p className="mt-0.5 text-xs text-muted-foreground">{t('no_longer_listed')}</p>
                    </td>
                    <td className={cn(tdClass, 'whitespace-nowrap text-xs text-muted-foreground')}>{t('replaced_on', { date: fmtDate(h.savedAt) })}</td>
                    <td className={cn(tdClass, 'text-xs text-muted-foreground')}>–</td>
                    <td className={cn(tdClass, 'text-xs text-muted-foreground')}>–</td>
                    <td className={cn(tdClass, 'text-xs')}>
                      <span className="inline-flex items-center gap-1 text-muted-foreground"><RotateCcw className="h-3 w-3" /> {t('kept_here')}</span>
                    </td>
                    <td className={tdClass}>
                      <div className="flex justify-end">
                        {data.installed && (
                          <Button variant="outline" size="sm" className={smallButtonClass} onClick={() => handleRollback(h.version)} disabled={!!busy}>
                            {busy === `rollback:${h.version}` ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
                            {tExtension('roll_back')}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                  {questionRow(h.version)}
                  </Fragment>
                ))}
                {ext.versions.length === 0 && extraHistory.length === 0 && (
                  <tr><td colSpan={6} className="px-4 py-6 text-center text-sm text-muted-foreground">{t('no_versions')}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </SettingsSection>

        {!isPlugin && ext.themePreviews.length > 0 && (
          <SettingsSection id="theme-preview" title={t('theme_preview')}>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {ext.themePreviews.map(preview => (
                preview.url
                  ? (
                    <figure key={preview.variant} className="overflow-hidden rounded-md border border-border">
                      <img src={preview.url} alt={t('theme_preview_alt', { name: ext.name, variant: preview.variant })} className="block w-full bg-muted" loading="lazy" />
                      <figcaption className="border-t border-border bg-muted/30 px-3 py-2 text-xs font-medium capitalize text-muted-foreground">{t('variant', { variant: preview.variant })}</figcaption>
                    </figure>
                  )
                  : <ThemeColorSwatch key={preview.variant} preview={preview} />
              ))}
            </div>
          </SettingsSection>
        )}

        {isPlugin && (
          <SettingsSection
            id="permissions"
            title={tExtension('permissions')}
            description={manifestPerms.length === 0
              ? t('permissions_none')
              : preview
                ? t('permissions_description_version', { name: ext.name, version: preview.version })
                : t('permissions_description', { name: ext.name })}
          >
            {manifestPerms.length > 0 && (
              <ul className="space-y-1.5">
                {manifestPerms.map(perm => {
                  const text = permissionText.get(perm);
                  const risky = text?.highRisk || HIGH_RISK_PERMISSIONS.has(perm);
                  return (
                    <li
                      key={perm}
                      className={cn(
                        'flex items-start gap-2 rounded-md px-2 py-1.5 text-sm',
                        risky
                          ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300'
                          : 'bg-muted/50 text-foreground',
                      )}
                    >
                      {risky ? <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-50" />}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          {text && <span className="font-medium">{text.title}</span>}
                          <code className="font-mono text-xs opacity-80">{perm}</code>
                          {addedPermissions.has(perm) && <Badge tone="warning">{t('new_in_version')}</Badge>}
                        </div>
                        {text?.body && <p className="mt-0.5 text-xs opacity-90">{text.body}</p>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {frameOrigins.length > 0 && (
              <div className="border-t border-border pt-3">
                <h4 className="text-xs font-medium text-foreground">{t('iframe_origins')}</h4>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t('iframe_origins_description')}
                </p>
                <ul className="mt-2 space-y-1">
                  {frameOrigins.map(origin => (
                    <li key={origin} className="rounded bg-muted/50 px-2 py-1 font-mono text-xs text-foreground">
                      {origin}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </SettingsSection>
        )}

        {isPlugin && settingsSchema && Object.keys(settingsSchema).length > 0 && (
          <SettingsSection id="user-settings" title={t('user_settings')} description={t('user_settings_description')}>
            <ul className="divide-y divide-border">
              {Object.entries(settingsSchema).map(([key, field]) => (
                <li key={key} className="py-2">
                  <div className="flex items-center gap-2">
                    <code className="font-mono text-xs text-foreground">{key}</code>
                    <Badge>{field.type}</Badge>
                  </div>
                  <div className="mt-0.5 text-sm text-foreground">{field.label}</div>
                  {field.description && (
                    <div className="mt-0.5 text-xs text-muted-foreground">{field.description}</div>
                  )}
                </li>
              ))}
            </ul>
          </SettingsSection>
        )}

        {bundle.manifest && (
          <SettingsSection id="manifest" title={t('manifest')}>
            <div className="rounded-lg border border-border">
              <button
                type="button"
                onClick={() => setShowManifest(v => !v)}
                aria-expanded={showManifest}
                className="flex w-full items-center justify-between gap-2 px-4 py-3 text-start transition-colors hover:bg-muted/30"
              >
                <span className="flex items-center gap-2">
                  <FileCode className="h-4 w-4 text-muted-foreground" />
                  <span className="text-sm font-medium text-foreground">manifest.json</span>
                </span>
                {showManifest ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
              </button>
              {showManifest && (
                <pre className="overflow-x-auto whitespace-pre px-4 pb-4 font-mono text-xs text-foreground">
                  {JSON.stringify(bundle.manifest, null, 2)}
                </pre>
              )}
            </div>
          </SettingsSection>
        )}

        {bundle.source && (
          <SettingsSection id="source" title={t('source_code')}>
            <div className="rounded-lg border border-border">
              <button
                type="button"
                onClick={() => setShowSource(v => !v)}
                aria-expanded={showSource}
                className="flex w-full items-center justify-between gap-2 px-4 py-3 text-start transition-colors hover:bg-muted/30"
              >
                <span className="flex items-center gap-2">
                  <FileCode className="h-4 w-4 text-muted-foreground" />
                  <span className="text-sm font-medium text-foreground">{bundle.source.name}</span>
                  {bundle.source.truncated && <Badge tone="warning">{t('truncated')}</Badge>}
                </span>
                {showSource ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
              </button>
              {showSource && (
                <pre className="max-h-[600px] overflow-x-auto overflow-y-auto whitespace-pre px-4 pb-4 font-mono text-xs text-foreground">
                  {bundle.source.content}
                </pre>
              )}
            </div>
          </SettingsSection>
        )}
      </div>
    </div>
  );
}

const NOTICE_TONES = {
  danger: 'border-destructive/30 bg-destructive/10 text-destructive',
  warning: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300',
  info: 'border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-300',
} as const;

function Notice({ tone, title, children }: { tone: 'info' | 'warning' | 'danger'; title: string; children?: React.ReactNode }) {
  const Icon = tone === 'danger' ? AlertTriangle : tone === 'warning' ? AlertTriangle : Info;
  return (
    <div className={cn('flex items-start gap-2.5 rounded-md border px-3 py-2.5 text-sm', NOTICE_TONES[tone])}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0">
        <p className="font-medium">{title}</p>
        {children && <p className="mt-0.5 text-xs opacity-90">{children}</p>}
      </div>
    </div>
  );
}

function ThemeColorSwatch({ preview }: { preview: { variant: 'light' | 'dark'; colors: Record<string, string> | null } }) {
  const t = useTranslations('admin.marketplace');
  const colors = preview.colors || {};
  const bg = colors.background || (preview.variant === 'dark' ? '#0f0f10' : '#ffffff');
  const fg = colors.foreground || (preview.variant === 'dark' ? '#fafafa' : '#0a0a0a');
  const accent = colors.primary || colors.accent || '#7c5cff';
  const muted = colors.muted || (preview.variant === 'dark' ? '#1a1a1c' : '#f5f5f5');
  const border = colors.border || (preview.variant === 'dark' ? '#27272a' : '#e5e5e5');

  return (
    <div className="rounded-md border border-border overflow-hidden">
      <div className="px-3 py-2 text-xs font-medium text-muted-foreground bg-muted/30 border-b border-border capitalize">
        {t('variant', { variant: preview.variant })}
      </div>
      <div className="p-3 space-y-2" style={{ background: bg, color: fg }}>
        <div className="flex items-center gap-2">
          <span className="inline-block w-6 h-6 rounded" style={{ background: accent }} />
          <span className="text-sm font-medium" style={{ color: fg }}>{t('sample_text')}</span>
        </div>
        <div className="rounded p-2 text-xs" style={{ background: muted, border: `1px solid ${border}` }}>
          <span style={{ color: fg }}>{t('card_surface')}</span>
        </div>
        <div className="flex flex-wrap gap-1">
          {Object.entries(colors).slice(0, 6).map(([key, value]) => (
            <span
              key={key}
              title={`${key}: ${value}`}
              className="inline-block w-4 h-4 rounded border"
              style={{ background: value, borderColor: border }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
