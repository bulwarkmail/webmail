'use client';

import { useEffect, useState, useCallback, useMemo, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import {
  Search, Download, Check, Loader2, Store, Puzzle, SwatchBook, Star, AlertTriangle,
  ArrowUpCircle, ExternalLink, Ban, Info, Upload,
} from '@/components/icons';
import { apiFetch } from '@/lib/browser-navigation';
import { compareVersions } from '@/lib/version-compare';
import type { MarketplaceListing } from '@/lib/admin/marketplace-directory';
import { adminPath } from '@/lib/admin/admin-nav';
import { adminUrl } from '@/hooks/use-admin-navigation';
import { cn } from '@/lib/cn';
import { SettingsSection } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { AdminPageHeader } from '@/components/admin/page-header';
import { AdminLink } from '@/components/admin/admin-link';
import { AdminButtonLink } from '@/components/admin/button-link';
import { AdminList, AdminListRow } from '@/components/admin/list';
import { Badge } from '@/components/admin/badge';
import { EmptyState } from '@/components/admin/empty-state';
import { useAdminFeedback } from '@/components/admin/feedback';
import { ConfigNote, inputClass } from '@/components/admin/config-items';
import { DirectorySigningNotice, type DirectorySigning } from './directory-signing-notice';
import { Dialog } from '@/components/ui/dialog';
import type { AskInPlace } from '@/components/ui/ask-in-place';
import { useExtensionAsk, type AskExtension, type ExtensionQuestion } from './use-extension-ask';
import { ChangelogBadges, ChangelogEntries, anyFlag, type ChangelogEntry, type ChangelogFlags } from '@/components/admin/changelog';
import { PluginPermissionList } from '@/components/plugins/plugin-permission-list';
import {
  anyGrants,
  compactGrants,
  describeReach,
  grantsAdded,
  grantsOf,
  notAccepted,
  readGrants,
  type Translate,
  type Grants,
} from '@/lib/admin/extension-grants';
import { offerToTurnOnPlugins, pluginsOffForUsers, turnOnNote, type TurnOnOutcome } from './turn-on-plugins';
import { pluginTypeLabel } from './plugin-type-label';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { useLatestRequest } from '@/hooks/use-latest-request';

const CURRENT_APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION || '0.0.0';

interface SearchResult {
  data: MarketplaceListing[];
  meta: { page: number; perPage: number; total: number };
  channel: 'stable' | 'beta';
  directoryUrl: string;
  signing?: DirectorySigning;
}

interface InstalledEntry {
  id: string;
  kind: 'plugin' | 'theme';
  name: string;
  version: string;
  enabled: boolean;
  source: { kind: 'marketplace'; slug: string; directoryUrl: string } | { kind: 'upload' } | null;
}

interface UpdatesResult {
  installed: InstalledEntry[];
  updates: Array<{
    addedPermissions?: string[];
    slug: string; currentVersion: string; version: string; channel: 'stable' | 'beta'; publishedAt: string | null;
    changelog: string | null; notes?: ChangelogFlags; changelogs?: ChangelogEntry[];
  }>;
  yanked: Array<{ slug: string; version: string; reason: string | null; at: string }>;
  deprecated: Array<{ slug: string; message: string | null; replacement: string | null }>;
  suspended: string[];
  advisories: Array<{ id: string; extension: string; severity: string; summary: string; fixedIn: string | null; installedVersion?: string }>;
  error: string | null;
}

type TypeFilter = 'all' | 'plugin' | 'theme';
type Sort = 'created' | 'downloads' | 'updated' | 'name';
type View = 'browse' | 'installed';

/** What a link to the marketplace asks to see, such as `?type=theme` from the theme gallery. */
function askedType(): TypeFilter {
  const type = typeof window === 'undefined' ? null : adminUrl().searchParams.get('type');
  return type === 'plugin' || type === 'theme' ? type : 'all';
}

const SORTS: readonly Sort[] = ['created', 'downloads', 'updated', 'name'];
const PER_PAGE = 12;

export const detailHref = (slug: string, version?: string | null) =>
  `${adminPath('marketplace', slug)}${version ? `?version=${encodeURIComponent(version)}` : ''}`;

/**
 * The notes an update brings: every version between the installed one and
 * the offered one, or, from a directory older than 2026-10-30, the offered
 * version's alone.
 */
function updateNotes(u: UpdatesResult['updates'][number]): ChangelogEntry[] {
  if (u.changelogs?.length) return u.changelogs;
  return [{ version: u.version, publishedAt: u.publishedAt ?? null, changelog: u.changelog, notes: u.notes }];
}

/** The segmented Browse / Installed and All / Plugins / Themes switches. */
const pillGroupClass = 'flex items-center gap-0.5 rounded-md bg-muted p-0.5 self-start';
const pillClass = (active: boolean) => cn(
  'h-8 rounded px-3 text-sm font-medium transition-colors',
  active ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
);

/** The question for a 409 that lists what a version adds (lib/admin/extension-grants.ts). */
export function grantsQuestion(
  name: string,
  added: Grants,
  compared: 'listing' | 'installed' | 'rollback',
  tExtension: Translate,
): ExtensionQuestion {
  const permissions = added.permissions.join(', ');
  const reach = describeReach(added, compared === 'listing', tExtension);
  if (added.skin && !anyGrants({ ...added, skin: false })) {
    if (compared === 'listing') return { title: tExtension('grants_skin_listing_title'), message: `${tExtension('grants_skin_listing', { name })} ${tExtension('skin_note')}`, confirmText: tExtension('install') };
    if (compared === 'rollback') return { title: tExtension('grants_skin_rollback_title'), message: `${tExtension('grants_skin_rollback', { name })} ${tExtension('skin_note')}`, confirmText: tExtension('roll_back') };
    return { title: tExtension('grants_skin_update_title'), message: `${tExtension('grants_skin_update', { name })} ${tExtension('skin_note')}`, confirmText: tExtension('update') };
  }
  if (compared === 'listing') {
    const head = permissions ? tExtension('grants_listing_permissions', { name, permissions }) : tExtension('grants_listing_more', { name });
    return { listsGrants: true, title: tExtension('grants_listing_title'), message: [head, ...reach].join(' '), confirmText: tExtension('install') };
  }
  if (compared === 'rollback') {
    const head = permissions ? tExtension('grants_rollback_permissions', { name, permissions }) : tExtension('grants_more_than_installed', { name });
    return { listsGrants: true, title: tExtension('grants_rollback_title'), message: [head, ...reach].join(' '), confirmText: tExtension('roll_back') };
  }
  const head = permissions ? tExtension('grants_update_permissions', { name, permissions }) : tExtension('grants_more_than_installed', { name });
  return {
    listsGrants: true,
    title: permissions ? tExtension('grants_update_permissions_title') : tExtension('grants_update_title'),
    message: [head, ...reach].join(' '),
    confirmText: tExtension('update'),
  };
}

/**
 * What the rollback confirm says about whether the directory had withdrawn
 * the kept version when it was installed (lib/admin/extension-history.ts).
 */
export function withdrawnNote(version: string, withdrawn: { reason: string | null } | 'unknown' | undefined, tExtension: Translate): string {
  if (withdrawn === 'unknown') return ` ${tExtension('withdrawn_unknown', { version })}`;
  if (withdrawn) {
    return ` ${withdrawn.reason ? tExtension('withdrawn_reason', { version, reason: withdrawn.reason }) : tExtension('withdrawn', { version })}`;
  }
  return '';
}

/**
 * Rolls an extension back to a version kept on this server. A kept version
 * that may do more than the installed one comes back as 409; the admin is
 * asked what it brings back, and the rollback is repeated with that accepted.
 * The caller asks first whether to roll back at all.
 */
export async function rollbackVersion(
  body: { kind: 'plugin' | 'theme'; id: string; name: string; version: string },
  confirm: AskExtension,
  tExtension: Translate,
): Promise<{ ok: true } | { ok: false; error: string }> {
  let accepted: Grants | undefined;
  const send = () => apiFetch(`/api/admin/extensions/${body.kind}/${encodeURIComponent(body.id)}/rollback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      version: body.version,
      ...(accepted ? { acceptPermissions: accepted.permissions, acceptGrants: compactGrants(accepted) } : {}),
    }),
  });
  try {
    let res = await send();
    let data = await res.json().catch(() => ({}));
    const added = res.status === 409 ? reportedGrants(data) : null;
    if (added) {
      const question = grantsQuestion(tExtension('rollback_label', { name: body.name, version: body.version }), added, 'rollback', tExtension);
      if (!(await confirm({ ...question }))) return { ok: false, error: tExtension('rollback_cancelled') };
      accepted = added;
      res = await send();
      data = await res.json().catch(() => ({}));
    }
    if (!res.ok) return { ok: false, error: data.error || tExtension('rollback_failed') };
    return { ok: true };
  } catch {
    return { ok: false, error: tExtension('rollback_network_error') };
  }
}

/** What a 409 says a version adds: `grantsAdded`, else `permissionsAdded` alone. */
export function reportedGrants(data: { grantsAdded?: unknown; permissionsAdded?: unknown }): Grants | null {
  if (data.grantsAdded && typeof data.grantsAdded === 'object') return readGrants(data.grantsAdded);
  if (Array.isArray(data.permissionsAdded)) return grantsAdded({}, { permissions: data.permissionsAdded });
  return null;
}

/**
 * Installs one version of an extension. A version the publisher withdrew,
 * or one older than the installed version, comes back as 409; the admin is
 * asked (see useExtensionAsk), and the install is repeated with
 * `force` if they insist. A version that asks for more than the admin saw
 * (more permissions, hosts, POST paths, frame origins, credential servers or
 * the privileged tier than the installed version, or on a first install than
 * the directory's listing) comes back the same way, and is repeated with
 * what the admin was then shown. `shown`: what the calling page already
 * showed for a first install, sent as accepted from the start. "Update all"
 * goes through here too, so it asks about each.
 */
export async function installVersion(
  body: { slug: string; version: string; type: 'plugin' | 'theme' },
  confirm: AskExtension,
  tExtension: Translate,
  opts: { shown?: { permissions: readonly string[]; frameOrigins?: readonly string[] } } = {},
): Promise<{ ok: true; warnings: string[]; signature: string | null; updated: boolean } | { ok: false; error: string }> {
  // Installing an older version, or a withdrawn one: `force` stands for
  // either, and the withdrawal is named apart since a version can be both.
  let older = false;
  let withdrawn = false;
  let accepted: Grants | undefined = opts.shown ? grantsOf(opts.shown) : undefined;
  let askedGrants = false;
  const send = () => apiFetch('/api/admin/marketplace', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...body,
      ...(older || withdrawn ? { force: true } : {}),
      ...(withdrawn ? { acceptWithdrawn: true } : {}),
      ...(accepted ? { acceptPermissions: accepted.permissions, acceptGrants: compactGrants(accepted) } : {}),
    }),
  });
  try {
    let res = await send();
    // At most one of each question: older, withdrawn, what it adds.
    for (let asked = 0; res.status === 409 && asked < 3; asked += 1) {
      const data = await res.json().catch(() => ({}));
      const added = reportedGrants(data);
      if (added && !askedGrants) {
        askedGrants = true;
        // What the calling page already showed is not asked about again.
        const fresh = accepted ? notAccepted(added, accepted) : added;
        const compared = data.compared === 'listing' ? 'listing' : 'installed';
        const question = grantsQuestion(`${body.slug} ${body.version}`, anyGrants(fresh) ? fresh : added, compared, tExtension);
        if (!(await confirm({ ...question }))) {
          return { ok: false, error: tExtension('install_cancelled') };
        }
        // The answer names exactly what the question listed, nothing more.
        accepted = added;
      } else if (data.yanked && !withdrawn) {
        if (!(await confirm({ title: tExtension('install_withdrawn_title'), message: data.error, confirmText: tExtension('install') }))) {
          return { ok: false, error: tExtension('install_cancelled') };
        }
        withdrawn = true;
      } else if (data.downgrade && !older) {
        if (!(await confirm({ title: tExtension('install_older_title'), message: data.error, confirmText: tExtension('install') }))) {
          return { ok: false, error: tExtension('install_cancelled') };
        }
        older = true;
      } else {
        return { ok: false, error: data.error || tExtension('install_failed') };
      }
      res = await send();
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data.error || tExtension('install_failed') };
    return { ok: true, warnings: data.warnings ?? [], signature: data.signature ?? null, updated: !!data.updated };
  } catch {
    return { ok: false, error: tExtension('install_network_error') };
  }
}

export function MarketplacePage() {
  const nav = useAdminNavText();
  const t = useTranslations('admin.marketplace');
  const tExtension = useTranslations('admin.extension');
  const tCommon = useTranslations('common');
  const tOrg = useTranslations('admin.org');
  const tCalendar = useTranslations('calendar');
  const { askAt, place, dialogs } = useExtensionAsk();
  const [extensions, setExtensions] = useState<MarketplaceListing[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>(askedType);
  const [sort, setSort] = useState<Sort>('created');
  const [view, setView] = useState<View>('browse');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [directoryUrl, setDirectoryUrl] = useState<string | null>(null);
  const [channel, setChannel] = useState<'stable' | 'beta'>('stable');
  const [signing, setSigning] = useState<DirectorySigning | null>(null);
  const [installing, setInstalling] = useState<Set<string>>(new Set());
  const setMessage = useAdminFeedback();
  // The server's own words, or which failure to put in words when shown.
  const [error, setError] = useState<{ text: string } | 'refused' | 'unreachable' | null>(null);
  const [updates, setUpdates] = useState<UpdatesResult | null>(null);
  const [updatesLoading, setUpdatesLoading] = useState(true);
  // A plugin's quick install asks first, with what it may do (themes don't).
  const [quickInstall, setQuickInstall] = useState<MarketplaceListing | null>(null);
  // Whether plugins are off for users, so the one quick-install dialog can offer to
  // turn them on too instead of asking again after installing. null: not known yet.
  const [quickPluginsOff, setQuickPluginsOff] = useState<boolean | null>(null);
  useEffect(() => {
    if (!quickInstall) return;
    let current = true;
    setQuickPluginsOff(null);
    void pluginsOffForUsers().then((off) => { if (current) setQuickPluginsOff(off); });
    return () => { current = false; };
  }, [quickInstall]);

  // Only the list of the search, filter, sort and page on screen is shown,
  // whichever request started last.
  const beginFetch = useLatestRequest(JSON.stringify([query, typeFilter, page, sort]));
  const fetchExtensions = useCallback(async () => {
    const current = beginFetch(JSON.stringify([query, typeFilter, page, sort]));
    // Asked from a screen that is gone (an action's follow-up): nothing to show.
    if (!current()) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (query) params.set('q', query);
      if (typeFilter !== 'all') params.set('type', typeFilter);
      params.set('page', String(page));
      params.set('perPage', String(PER_PAGE));
      params.set('sort', sort);
      params.set('order', sort === 'name' ? 'asc' : 'desc');

      const res = await apiFetch(`/api/admin/marketplace?${params}`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (!current()) return;
        setError(data.error ? { text: data.error } : 'refused');
        setExtensions([]);
        return;
      }

      const data: SearchResult = await res.json();
      if (!current()) return;
      setExtensions(data.data || []);
      setTotal(data.meta?.total || 0);
      setDirectoryUrl(data.directoryUrl ?? null);
      setChannel(data.channel ?? 'stable');
      setSigning(data.signing ?? null);
    } catch {
      if (!current()) return;
      setError('unreachable');
      setExtensions([]);
    } finally {
      if (current()) setLoading(false);
    }
  }, [query, typeFilter, page, sort, beginFetch]);

  const fetchUpdates = useCallback(async () => {
    setUpdatesLoading(true);
    try {
      const res = await apiFetch('/api/admin/marketplace/updates');
      if (res.ok) setUpdates(await res.json());
    } catch { /* the strip just stays empty */ } finally {
      setUpdatesLoading(false);
    }
  }, []);

  useEffect(() => { fetchExtensions(); }, [fetchExtensions]);
  useEffect(() => { fetchUpdates(); }, [fetchUpdates]);

  const [searchInput, setSearchInput] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(searchInput);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const markInstalling = (slug: string, on: boolean) => setInstalling((prev) => {
    const next = new Set(prev);
    if (on) next.add(slug); else next.delete(slug);
    return next;
  });

  /** `at`: where its questions are asked. `turnOn`: the admin already said whether to turn plugins on for users; otherwise they're asked after installing. */
  async function install(ext: { slug: string; name: string; type: 'plugin' | 'theme' }, version: string, isUpdate: boolean, at: string, turnOn?: boolean) {
    const ask = askAt(at);
    markInstalling(ext.slug, true);
    const result = await installVersion({ slug: ext.slug, version, type: ext.type }, ask, tExtension);
    markInstalling(ext.slug, false);
    if (!result.ok) {
      setMessage({ type: 'error', text: result.error });
      return false;
    }
    const warnings = result.warnings.length;
    const signed = result.signature === 'verified' ? 'yes' : 'no';
    const outcome: TurnOnOutcome = !isUpdate && ext.type === 'plugin'
      ? await offerToTurnOnPlugins(turnOn === undefined ? ask : () => turnOn, tExtension)
      : 'already-on';
    setMessage({
      type: 'success',
      text: isUpdate
        ? t('update_done', { name: ext.name, version, signed, warnings })
        : t('install_done', { name: ext.name, version, signed, warnings }) + turnOnNote(outcome, tExtension),
    });
    setExtensions((prev) => prev.map((e) => (e.slug === ext.slug
      ? { ...e, installed: true, installedVersion: version, installedSource: { kind: 'marketplace', slug: ext.slug, directoryUrl: directoryUrl ?? '' } }
      : e)));
    fetchUpdates();
    return true;
  }

  async function updateAll() {
    if (!updates) return;
    const byId = new Map(updates.installed.map((e) => [e.id, e]));
    let failed = 0;
    for (const u of updates.updates) {
      const entry = byId.get(u.slug);
      if (!entry) continue;
      const ok = await install({ slug: u.slug, name: entry.name, type: entry.kind }, u.version, true, `update:${u.slug}`);
      if (!ok) failed++;
    }
    setMessage(failed
      ? { type: 'error', text: t('updates_failed', { count: failed }) }
      : { type: 'success', text: t('updates_installed', { count: updates.updates.length }) });
  }

  const totalPages = Math.ceil(total / PER_PAGE);
  const installedCount = updates?.installed.length ?? 0;
  const noticeCount = updates
    ? updates.updates.length + updates.yanked.length + updates.advisories.length + updates.deprecated.length + updates.suspended.length
    : 0;
  const errorText = error === 'refused'
    ? t('connect_failed')
    : error === 'unreachable' ? t('connect_failed_running') : error?.text ?? null;

  return (
    <div>
      <AdminPageHeader
        title={nav.page('marketplace')}
       
        actions={(
          <>
            {channel === 'beta' && (
              <Badge tone="info" title={t('beta_channel_title', { key: 'extensionDirectoryChannel' })}>{t('beta_channel')}</Badge>
            )}
            {directoryUrl && (
              <AdminButtonLink external href={directoryUrl} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="h-4 w-4" />
                {t('open_directory')}
              </AdminButtonLink>
            )}
          </>
        )}
      />

      {dialogs}
      <Dialog
        isOpen={quickInstall !== null}
        onClose={() => setQuickInstall(null)}
        role="alertdialog"
        showClose={false}
        title={t('quick_title', { name: quickInstall?.name ?? '' })}
        description={[
          ...(quickInstall?.author ? [t('quick_by', { author: quickInstall.author.displayName })] : []),
          quickPluginsOff ? t('quick_off') : t('quick_on'),
          t('quick_permissions'),
        ].join(' ')}
        footer={(
          <>
            <Button variant="outline" onClick={() => setQuickInstall(null)}>{tCommon('cancel')}</Button>
            {quickPluginsOff && (
              <Button
                variant="outline"
                onClick={() => {
                  const ext = quickInstall;
                  setQuickInstall(null);
                  if (ext?.latestVersion) void install(ext, ext.latestVersion, false, `card:${ext.slug}`, false);
                }}
              >
                {t('install_only')}
              </Button>
            )}
            <Button
              disabled={quickPluginsOff === null}
              onClick={() => {
                const ext = quickInstall;
                const turnOn = quickPluginsOff ?? false;
                setQuickInstall(null);
                if (ext?.latestVersion) void install(ext, ext.latestVersion, false, `card:${ext.slug}`, turnOn);
              }}
            >
              {quickPluginsOff ? t('install_and_turn_on') : tExtension('install')}
            </Button>
          </>
        )}
      >
        {quickInstall && (
          <div className="mt-3 max-h-64 overflow-y-auto" data-testid="quick-install-permissions">
            <PluginPermissionList permissions={quickInstall.permissions ?? []} compact />
          </div>
        )}
      </Dialog>

      <div className="space-y-8">
        <DirectorySigningNotice signing={signing} onChanged={fetchExtensions} />

        {updates && noticeCount > 0 && (
          <UpdatesSection
            updates={updates}
            installing={installing}
            onUpdate={(u) => {
              const entry = updates.installed.find((e) => e.id === u.slug);
              if (entry) install({ slug: u.slug, name: entry.name, type: entry.kind }, u.version, true, `update:${u.slug}`);
            }}
            onUpdateAll={updateAll}
            place={place}
          />
        )}

        <div className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <div className={pillGroupClass}>
              {([['browse', t('browse')], ['installed', installedCount ? t('installed_tab_count', { count: installedCount }) : t('installed')]] as const).map(([v, label]) => (
                <button key={v} type="button" onClick={() => setView(v)} aria-pressed={view === v} className={pillClass(view === v)}>
                  {label}
                </button>
              ))}
            </div>
            <div className="relative min-w-0 flex-1 sm:min-w-56">
              <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                placeholder={view === 'browse' ? t('search_placeholder') : t('filter_placeholder')}
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                aria-label={view === 'browse' ? t('search_label') : t('filter_label')}
                className={cn(inputClass, 'w-full ps-9')}
              />
            </div>
            {view === 'browse' && (
              <>
                <div className={cn(pillGroupClass, 'sm:self-auto')}>
                  {(['all', 'plugin', 'theme'] as const).map((type) => (
                    <button
                      key={type}
                      type="button"
                      onClick={() => { setTypeFilter(type); setPage(1); }}
                      aria-pressed={typeFilter === type}
                      className={pillClass(typeFilter === type)}
                    >
                      {type === 'all' ? t('filter_all') : type === 'plugin' ? t('filter_plugins') : t('filter_themes')}
                    </button>
                  ))}
                </div>
                <select
                  value={sort}
                  onChange={(e) => { setSort(e.target.value as Sort); setPage(1); }}
                  aria-label={t('sort_label')}
                  className={cn(inputClass, 'cursor-pointer self-start pe-8 sm:self-auto')}
                >
                  {SORTS.map((s) => (
                    <option key={s} value={s}>
                      {s === 'created' ? t('sort_created') : s === 'downloads' ? t('sort_downloads') : s === 'updated' ? t('sort_updated') : t('sort_name')}
                    </option>
                  ))}
                </select>
              </>
            )}
          </div>

          {view === 'installed' ? (
            <InstalledView
              updates={updates}
              loading={updatesLoading}
              filter={query}
              installing={installing}
              onUpdate={(entry, version) => install({ slug: entry.id, name: entry.name, type: entry.kind }, version, true, `installed:${entry.id}`)}
              place={place}
            />
          ) : (
            <>
              {errorText && (
                <EmptyState
                  icon={Store}
                  title={errorText}
                  hint={t('needs_v2', { host: 'extensions.bulwarkmail.org' })}
                  action={<Button size="sm" onClick={fetchExtensions}>{t('retry')}</Button>}
                />
              )}

              {loading && !error && (
                <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
                  <Loader2 className="me-2 h-4 w-4 animate-spin" /> {tOrg('loading')}
                </div>
              )}

              {!loading && !error && extensions.length === 0 && (
                <EmptyState
                  icon={Store}
                  title={t('none_found')}
                  hint={query ? t('none_found_hint') : undefined}
                />
              )}

              {!loading && !error && extensions.length > 0 && (
                <>
                  <div className="text-xs text-muted-foreground">
                    {t('found', { count: total })}
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {extensions.map((ext) => (
                      <ExtensionCard
                        key={ext.slug}
                        extension={ext}
                        installing={installing.has(ext.slug)}
                        place={place}
                        onInstall={() => {
                          if (!ext.latestVersion) return;
                          if (ext.type === 'plugin' && !ext.installed) setQuickInstall(ext);
                          else void install(ext, ext.latestVersion, ext.installed, `card:${ext.slug}`);
                        }}
                      />
                    ))}
                  </div>

                  {totalPages > 1 && (
                    <div className="flex items-center justify-center gap-2 pt-2">
                      <Button variant="outline" size="sm" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1}>
                        {tCalendar('nav_prev')}
                      </Button>
                      <span className="text-sm text-muted-foreground">
                        {t('page_of', { page, pages: totalPages })}
                      </span>
                      <Button variant="outline" size="sm" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page >= totalPages}>
                        {tCalendar('nav_next')}
                      </Button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Updates and warnings for what is installed, from one directory request. */
function UpdatesSection({
  updates,
  installing,
  onUpdate,
  onUpdateAll,
  place,
}: {
  updates: UpdatesResult;
  installing: Set<string>;
  onUpdate: (u: UpdatesResult['updates'][number]) => void;
  onUpdateAll: () => void;
  place: AskInPlace['place'];
}) {
  const t = useTranslations('admin.marketplace');
  const tExtension = useTranslations('admin.extension');
  const names = new Map(updates.installed.map((e) => [e.id, e.name]));
  const name = (slug: string) => names.get(slug) ?? slug;
  /** A t.rich tag: the words it wraps, linking to the extension's page. */
  const linkTo = (slug: string, className = 'font-medium hover:underline') => (chunks: ReactNode) => (
    <AdminLink href={detailHref(slug)} className={className}>{chunks}</AdminLink>
  );
  const busy = installing.size > 0;
  const hasNotices = updates.advisories.length > 0 || updates.yanked.length > 0 || updates.suspended.length > 0 || updates.deprecated.length > 0;
  const title = updates.updates.length > 0
    ? t('updates_available', { count: updates.updates.length })
    : t('notices');

  return (
    <SettingsSection id="updates" title={title}>
      {updates.updates.length > 0 && (
        <div className="space-y-3">
          {updates.updates.length > 1 && (
            <div className="flex justify-end">
              <Button size="sm" className="gap-1.5" onClick={onUpdateAll} disabled={busy}>
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowUpCircle className="h-3.5 w-3.5" />}
                {t('update_all')}
              </Button>
            </div>
          )}
          <ul className="divide-y divide-border rounded-lg border border-border">
            {updates.updates.map((u) => {
              const entries = updateNotes(u);
              const withNotes = entries.filter((e) => e.changelog);
              return (
                <li key={u.slug}>{place(`update:${u.slug}`, <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1 text-sm">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <AdminLink href={detailHref(u.slug, u.version)} className="font-medium text-foreground hover:underline">{name(u.slug)}</AdminLink>
                      <span className="text-muted-foreground">v{u.currentVersion} → v{u.version}</span>
                      {u.channel === 'beta' && <Badge tone="info">{t('beta')}</Badge>}
                      <ChangelogBadges flags={{ security: anyFlag(entries, 'security'), breaking: anyFlag(entries, 'breaking') }} />
                    </div>
                    {(u.addedPermissions?.length ?? 0) > 0 && (
                      <p className="mt-1 text-xs text-amber-800 dark:text-amber-300" data-testid={`update-permissions-${u.slug}`}>
                        {t.rich('new_permissions', { list: u.addedPermissions!.join(', '), mono: (chunks) => <span className="font-mono">{chunks}</span> })}
                      </p>
                    )}
                    {withNotes.length > 0 ? (
                      <details className="mt-1" data-testid={`update-notes-${u.slug}`}>
                        <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
                          {entries.length > 1 ? t('whats_new_versions', { count: entries.length }) : t('whats_new')}
                        </summary>
                        <div className="mt-2 max-h-80 overflow-y-auto pe-2">
                          <ChangelogEntries entries={entries} />
                        </div>
                      </details>
                    ) : (
                      <p className="mt-0.5 text-xs text-muted-foreground">{t('no_changelog')}</p>
                    )}
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 shrink-0 gap-1.5 self-start text-xs"
                    onClick={() => onUpdate(u)}
                    disabled={installing.has(u.slug)}
                  >
                    {installing.has(u.slug) ? <Loader2 className="h-3 w-3 animate-spin" /> : <ArrowUpCircle className="h-3 w-3" />}
                    {tExtension('update')}
                  </Button>
                </div>, 'rounded-lg px-4 py-3')}</li>
              );
            })}
          </ul>
        </div>
      )}

      {hasNotices && (
        <ul className="space-y-2 text-sm">
          {updates.advisories.map((a) => (
            <li key={a.id} className="flex items-start gap-2 text-destructive">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {t.rich('advisory_line', { name: name(a.extension), severity: a.severity, summary: a.summary, link: linkTo(a.extension) })}
                {' '}{a.fixedIn ? t('fixed_in', { version: a.fixedIn }) : t('no_fix_yet')}
              </span>
            </li>
          ))}
          {updates.suspended.map((slug) => (
            <li key={slug} className="flex items-start gap-2 text-destructive">
              <Ban className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {t.rich('suspended_line', { name: name(slug), link: linkTo(slug) })}
              </span>
            </li>
          ))}
          {updates.yanked.map((y) => (
            <li key={`${y.slug}@${y.version}`} className="flex items-start gap-2 text-amber-800 dark:text-amber-300">
              <Ban className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {y.reason
                  ? t.rich('yanked_line_reason', { version: y.version, name: name(y.slug), reason: y.reason, link: linkTo(y.slug) })
                  : t.rich('yanked_line', { version: y.version, name: name(y.slug), link: linkTo(y.slug) })}
              </span>
            </li>
          ))}
          {updates.deprecated.map((d) => (
            <li key={d.slug} className="flex items-start gap-2 text-muted-foreground">
              <Info className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {d.message
                  ? t.rich('deprecated_line_message', { name: name(d.slug), message: d.message, link: linkTo(d.slug, 'font-medium text-foreground hover:underline') })
                  : t.rich('deprecated_line', { name: name(d.slug), link: linkTo(d.slug, 'font-medium text-foreground hover:underline') })}
                {d.replacement && <>{' '}{t.rich('use_instead', { name: d.replacement, link: linkTo(d.replacement, 'underline') })}</>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}

/** Everything installed here, with where it came from and whether it can be updated. */
function InstalledView({
  updates,
  loading,
  filter,
  installing,
  onUpdate,
  place,
}: {
  updates: UpdatesResult | null;
  loading: boolean;
  filter: string;
  installing: Set<string>;
  onUpdate: (entry: InstalledEntry, version: string) => void;
  place: AskInPlace['place'];
}) {
  const t = useTranslations('admin.marketplace');
  const tExtension = useTranslations('admin.extension');
  const tAdminCommon = useTranslations('admin.common');
  const tOrg = useTranslations('admin.org');
  const rows = useMemo(() => {
    if (!updates) return [];
    const q = filter.trim().toLowerCase();
    const newer = new Map(updates.updates.map((u) => [u.slug, u.version]));
    const yanked = new Set(updates.yanked.map((y) => y.slug));
    const advisories = new Set(updates.advisories.map((a) => a.extension));
    return updates.installed
      .filter((e) => !q || e.name.toLowerCase().includes(q) || e.id.toLowerCase().includes(q))
      .map((e) => ({ entry: e, newer: newer.get(e.id) ?? null, yanked: yanked.has(e.id), advisory: advisories.has(e.id) }));
  }, [updates, filter]);

  if (loading && !updates) {
    return (
      <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
        <Loader2 className="me-2 h-4 w-4 animate-spin" /> {tOrg('loading')}
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <EmptyState icon={Store} title={filter ? t('installed_none_match') : t('installed_none')} />
    );
  }

  return (
    <div className="space-y-3">
      {updates?.error && (
        <ConfigNote tone="warning">{t('updates_check_failed', { error: updates.error })}</ConfigNote>
      )}
      <AdminList>
        {rows.map(({ entry, newer, yanked, advisory }) => {
          const fromMarketplace = entry.source?.kind === 'marketplace' || entry.source === null;
          const manageHref = entry.kind === 'plugin' ? adminPath('plugins', entry.id) : adminPath('themes', entry.id);
          return (
            <div key={`${entry.kind}:${entry.id}`}>{place(`installed:${entry.id}`, <AdminListRow
              href={fromMarketplace ? detailHref(entry.id) : undefined}
              icon={entry.kind === 'plugin' ? <Puzzle /> : <SwatchBook />}
              title={entry.name}
              wideControl
              titleExtra={(
                <>
                  <span className="text-xs text-muted-foreground">v{entry.version}</span>
                  {!entry.enabled && <Badge>{tAdminCommon('off')}</Badge>}
                  {entry.source?.kind === 'upload'
                    ? <Badge icon={<Upload className="h-3 w-3" />}>{t('uploaded')}</Badge>
                    : <Badge icon={<Store className="h-3 w-3" />}>{tExtension('from_marketplace')}</Badge>}
                  {advisory && <Badge tone="danger" icon={<AlertTriangle className="h-3 w-3" />}>{t('advisory')}</Badge>}
                  {yanked && <Badge tone="warning" icon={<Ban className="h-3 w-3" />}>{t('withdrawn')}</Badge>}
                </>
              )}
              control={(
                <>
                  {newer && (
                    <Button
                      size="sm"
                      className="h-8 gap-1.5 text-xs"
                      onClick={() => onUpdate(entry, newer)}
                      disabled={installing.has(entry.id)}
                    >
                      {installing.has(entry.id) ? <Loader2 className="h-3 w-3 animate-spin" /> : <ArrowUpCircle className="h-3 w-3" />}
                      {t('update_to_version', { version: newer })}
                    </Button>
                  )}
                  <AdminButtonLink href={manageHref} className="h-8 text-xs">{t('manage')}</AdminButtonLink>
                </>
              )}
            />, 'rounded-lg px-4 py-3')}</div>
          );
        })}
      </AdminList>
    </div>
  );
}

function Rating({ rating }: { rating: { average: number; count: number } }) {
  const t = useTranslations('admin.marketplace');
  if (!rating.count) return null;
  return (
    <span className="inline-flex items-center gap-1" title={t('rating', { average: rating.average, count: rating.count })}>
      <Star className="w-3 h-3 fill-current" />
      {rating.average.toFixed(1)}
      <span className="opacity-70">({rating.count})</span>
    </span>
  );
}

function ExtensionCard({
  extension,
  installing,
  onInstall,
  place,
}: {
  extension: MarketplaceListing;
  installing: boolean;
  onInstall: () => void;
  place: AskInPlace['place'];
}) {
  const t = useTranslations('admin.marketplace');
  const tExtension = useTranslations('admin.extension');
  const isPlugin = extension.type === 'plugin';
  const previewHref = detailHref(extension.slug);
  const offered = extension.latest;
  const updateAvailable = extension.installed
    && !!extension.installedVersion
    && !!offered
    && compareVersions(offered.version, extension.installedVersion) > 0;

  return (
    <div className="group relative border border-border rounded-lg overflow-hidden hover:border-ring/30 transition-colors">
      {extension.bannerUrl && (
        <AdminLink href={previewHref} className="block focus:outline-none">
          <img
            src={extension.bannerUrl}
            alt=""
            className="block h-24 w-full object-cover border-b border-border"
            loading="lazy"
          />
        </AdminLink>
      )}
      <AdminLink href={previewHref} className="block p-4 focus:outline-hidden rounded-lg">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-md bg-muted flex items-center justify-center shrink-0 overflow-hidden">
            {extension.iconUrl ? (
              <img
                src={extension.iconUrl}
                alt=""
                className="w-10 h-10 object-cover"
                loading="lazy"
              />
            ) : isPlugin ? (
              <Puzzle className="w-5 h-5 text-muted-foreground" />
            ) : (
              <SwatchBook className="w-5 h-5 text-muted-foreground" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-medium text-foreground truncate group-hover:underline">
                {extension.name}
              </span>
              {extension.featured && (
                <Star className="w-3.5 h-3.5 text-warning shrink-0 fill-warning" />
              )}
            </div>
            <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
              <Badge tone={isPlugin ? 'info' : 'accent'}>
                {isPlugin ? pluginTypeLabel(extension.pluginType, tExtension) : tExtension('type_theme')}
              </Badge>
              {offered?.channel === 'beta' && <Badge tone="info">{t('beta')}</Badge>}
              {extension.deprecated && <Badge>{t('deprecated_tag')}</Badge>}
              {extension.author && (
                <span className="text-xs text-muted-foreground truncate">
                  {tExtension('by_author', { author: extension.author.displayName })}
                </span>
              )}
            </div>
          </div>
        </div>

        <p className="text-xs text-muted-foreground mt-3 line-clamp-2">
          {extension.description}
        </p>

        {extension.tags && extension.tags.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-3">
            {extension.tags.slice(0, 3).map(tag => (
              <Badge key={tag}>{tag}</Badge>
            ))}
          </div>
        )}

        <div className="flex items-center justify-between mt-4 pt-3 border-t border-border">
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-1">
              <Download className="w-3 h-3" />
              {extension.totalDownloads.toLocaleString()}
            </span>
            <Rating rating={extension.rating} />
            {extension.permissions && extension.permissions.length > 0 && (
              <span title={extension.permissions.join(', ')}>
                {tExtension('permission_count', { count: extension.permissions.length })}
              </span>
            )}
          </div>
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground group-hover:text-foreground">
            <Info className="w-3 h-3" />
            {t('details')}
          </span>
        </div>
      </AdminLink>

      {place(`card:${extension.slug}`, <div className="px-4 pb-4 -mt-1 flex items-center gap-2 flex-wrap">
        {extension.installed && updateAvailable && offered ? (
          <Button
            size="sm"
            className="h-8 gap-1.5 text-xs"
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); onInstall(); }}
            disabled={installing}
            title={t('update_from_to', { from: extension.installedVersion ?? '', to: offered.version })}
          >
            {installing ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <ArrowUpCircle className="w-3 h-3" />
            )}
            {t('update_to_version', { version: offered.version })}
          </Button>
        ) : extension.installed ? (
          <Badge
            tone="success"
            icon={<Check className="w-3 h-3" />}
            title={extension.installedVersion ? t('installed_title', { version: extension.installedVersion }) : undefined}
          >
            {extension.installedVersion ? t('installed_version', { version: extension.installedVersion }) : t('installed')}
          </Badge>
        ) : !offered ? (
          <Badge
            tone="warning"
            icon={<AlertTriangle className="w-3 h-3" />}
            title={t('no_version_runs_title', { version: CURRENT_APP_VERSION })}
          >
            {t('not_for_version', { version: CURRENT_APP_VERSION })}
          </Badge>
        ) : (
          <Button
            size="sm"
            className="h-8 gap-1.5 text-xs"
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); onInstall(); }}
            disabled={installing}
            title={t('install_version', { version: offered.version })}
          >
            {installing ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Download className="w-3 h-3" />
            )}
            {t('quick_install')}
          </Button>
        )}
      </div>, 'px-4 py-3')}
    </div>
  );
}
