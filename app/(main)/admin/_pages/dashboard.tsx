'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle } from '@/components/icons';
import { SettingsSection, SettingItem } from '@/components/settings/settings-section';
import { AdminPageHeader } from '@/components/admin/page-header';
import { AdminLink } from '@/components/admin/admin-link';
import { AdminList, AdminListRow } from '@/components/admin/list';
import { Badge } from '@/components/admin/badge';
import type { AuditEntry } from '@/lib/admin/types';
import { formatAuditDetail } from '@/lib/admin/audit-format';
import { adminPath } from '@/lib/admin/admin-nav';
import { apiFetch } from '@/lib/browser-navigation';
import type { UpdateStatus } from '@/lib/version-check/types';
import { EXPIRY_NOTICE_DAYS, type LicenseAdminStatus } from '@/lib/license/types';
import { cn } from '@/lib/utils';
import { useAdminNavText } from '@/components/admin/admin-nav-text';

interface AdminStatus {
  enabled: boolean;
  authenticated: boolean;
  lastLogin: string | null;
  passwordChangedAt: string | null;
}

interface ConfigData {
  appName?: string;
  jmapServerUrl?: string;
  settingsSyncEnabled?: boolean;
  stalwartFeaturesEnabled?: boolean;
  oauthEnabled?: boolean;
  devMode?: boolean;
}

interface VersionData {
  current: string;
  status: UpdateStatus | null;
}

interface InstancesData {
  mode: 'local' | 'redis';
  location: string;
  instances: number | null;
}

/** admin.dashboard in the catalog. */
type Translate = (key: string, values?: Record<string, string | number>) => string;

/** The storage line: which store, and how many instances share it (#1066). */
export function storageSummary(data: InstancesData | null, t: Translate): { value: string; description?: string } {
  if (!data) return { value: '-' };
  if (data.mode === 'local') return { value: t('storage_local') };
  const value = data.instances === null ? t('storage_unreachable') : t('storage_shared', { count: data.instances });
  return { value, description: data.location };
}

/**
 * The line under the version number. Only the server's updateAvailable means
 * there is something to install: latest can be older than what runs here, right
 * after a release or on a beta. A version the server doesn't know gets no line.
 */
export function versionSummary(version: VersionData | null, t: Translate): { text?: string; tone: StatTone } {
  if (!version || version.status?.severity === 'unknown') return { tone: 'muted' };
  const { updateAvailable, latest, severity } = version.status ?? {};
  if (!updateAvailable || !latest) return { text: t('up_to_date'), tone: 'muted' };
  return { text: t('update_available', { version: latest }), tone: severity === 'security' || severity === 'deprecated' ? 'danger' : 'warning' };
}

/** A line at the top of the overview, with the admin page that deals with it. */
interface OverviewWarning {
  text: string;
  link?: { href: string; label: string };
}

/**
 * What about an installed licence needs the admin: it expired or is about to
 * (and no renewal is on its way),
 * more users signed in than it covers, or the last sync failed. Null without
 * a licence and when all is well. A licence never switches a feature off, and
 * the line says so.
 */
export function licenceAttention(data: Pick<LicenseAdminStatus, 'license' | 'users' | 'sync'> | null, t: Translate): string | null {
  const license = data?.license;
  if (!data || !license) return null;
  const parts: string[] = [];
  if (license.validity === 'expired') {
    parts.push(t('licence_expired'));
  } else if (license.validity === 'active' && license.daysLeft <= EXPIRY_NOTICE_DAYS && !license.renews) {
    parts.push(t('licence_ends_in', { count: license.daysLeft }));
  }
  if (data.users.over > 0) parts.push(t('licence_over', { count: data.users.over }));
  // A failure from before the sync was switched off is no longer news.
  if (data.sync.enabled && data.sync.lastSyncOk === false) parts.push(t('licence_sync_failed'));
  if (parts.length === 0) return null;
  return t('licence_attention', { parts: parts.join(', ') });
}

export function DashboardPage() {
  const nav = useAdminNavText();
  const t = useTranslations('admin.dashboard');
  const [status, setStatus] = useState<AdminStatus | null>(null);
  const [recentActivity, setRecentActivity] = useState<AuditEntry[]>([]);
  const [config, setConfig] = useState<ConfigData | null>(null);
  const [, setConfigSources] = useState<Record<string, { value?: unknown; source: string; hasValue?: boolean }> | null>(null);
  const [warnings, setWarnings] = useState<OverviewWarning[]>([]);
  const [pluginCount, setPluginCount] = useState(0);
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [themeCount, setThemeCount] = useState(0);
  const [accountCounts, setAccountCounts] = useState<{ total: number; active7d: number } | null>(null);
  const [version, setVersion] = useState<VersionData | null>(null);
  const [instances, setInstances] = useState<InstancesData | null>(null);

  useEffect(() => {
    fetchDashboardData();
  }, []);

  async function fetchDashboardData() {
    const [statusRes, auditRes, configRes, adminConfigRes, pluginRes, approvalsRes, themeRes, telemetryRes, versionRes, instancesRes, licenseRes] = await Promise.all([
      apiFetch('/api/admin/auth'),
      apiFetch('/api/admin/audit?limit=10'),
      apiFetch('/api/config'),
      apiFetch('/api/admin/config'),
      apiFetch('/api/admin/plugins').catch(() => null),
      apiFetch('/api/admin/plugin-approvals').catch(() => null),
      apiFetch('/api/admin/themes').catch(() => null),
      apiFetch('/api/admin/telemetry').catch(() => null),
      apiFetch('/api/admin/version').catch(() => null),
      apiFetch('/api/admin/instances').catch(() => null),
      apiFetch('/api/admin/license').catch(() => null),
    ]);

    if (statusRes.ok) setStatus(await statusRes.json());
    if (auditRes.ok) {
      const data = await auditRes.json();
      setRecentActivity(data.entries || []);
    }
    let configData: ConfigData | null = null;
    if (configRes.ok) {
      configData = await configRes.json();
      setConfig(configData);
    }

    if (pluginRes?.ok) {
      const plugins = await pluginRes.json();
      setPluginCount(Array.isArray(plugins) ? plugins.length : 0);
    }
    if (approvalsRes?.ok) {
      const data = await approvalsRes.json();
      const entries: { status?: string }[] = Array.isArray(data?.entries) ? data.entries : [];
      setPendingApprovals(entries.filter((e) => e.status === 'pending').length);
    }
    if (themeRes?.ok) {
      const themes = await themeRes.json();
      setThemeCount(Array.isArray(themes) ? themes.length : 0);
    }
    if (telemetryRes?.ok) {
      const telemetry = await telemetryRes.json();
      if (telemetry.accountCounts && typeof telemetry.accountCounts.total === 'number') {
        setAccountCounts(telemetry.accountCounts);
      }
    }
    if (versionRes?.ok) {
      const data = await versionRes.json();
      if (typeof data?.current === 'string') setVersion({ current: data.current, status: data.status ?? null });
    }
    if (instancesRes?.ok) {
      const data = await instancesRes.json();
      if (data?.mode === 'local' || data?.mode === 'redis') setInstances(data);
    }

    const w: OverviewWarning[] = [];
    if (adminConfigRes.ok) {
      const sources = await adminConfigRes.json();
      setConfigSources(sources);
      const sessionSecret = sources?.sessionSecret;
      // Server redacts the raw value for sensitive keys; rely on hasValue,
      // which is false when unset or matching a known placeholder default.
      if (!sessionSecret?.hasValue) {
        w.push({ text: t('warning_session_secret') });
      }
      const adminPassword = sources?.adminPassword;
      if (adminPassword?.value && adminPassword.source === 'env') {
        w.push({ text: t('warning_admin_password') });
      }
    }
    if (licenseRes?.ok) {
      const licence = licenceAttention(await licenseRes.json().catch(() => null), t);
      if (licence) w.push({ text: licence, link: { href: adminPath('license'), label: t('open_licence') } });
    }
    setWarnings(w);
  }

  const storage = storageSummary(instances, t);
  const jmapUrl = config?.jmapServerUrl || '-';
  const jmapHostname = jmapUrl !== '-' ? (() => { try { return new URL(jmapUrl).hostname; } catch { return jmapUrl; } })() : '-';

  const versionSub = versionSummary(version, t);

  return (
    <div>
      <AdminPageHeader title={nav.page('dashboard')} description={nav.description('dashboard')} />

      <div className="space-y-10">
        {warnings.length > 0 && (
          <div className="space-y-3">
            {warnings.map((warning, i) => (
              <div key={i} data-testid="overview-warning" className="flex items-start gap-3 rounded-lg border border-warning/20 bg-warning/10 p-4">
                <AlertTriangle className="w-5 h-5 text-warning mt-0.5 shrink-0" />
                <p className="text-sm text-warning">
                  {warning.text}
                  {warning.link && (
                    <>
                      {' '}
                      <AdminLink href={warning.link.href} className="font-medium underline">{warning.link.label}</AdminLink>
                    </>
                  )}
                </p>
              </div>
            ))}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatTile
            label={t('accounts')}
            value={accountCounts?.total ?? '-'}
            sub={accountCounts ? t('active_this_week', { count: accountCounts.active7d }) : undefined}
          />
          <StatTile
            label={t('plugins')}
            value={pluginCount}
            href={adminPath('plugins')}
            sub={pendingApprovals > 0 ? t('awaiting_approval', { count: pendingApprovals }) : undefined}
            subTone="warning"
          />
          <StatTile label={t('themes')} value={themeCount} href={adminPath('themes')} />
          <StatTile
            label={t('version')}
            value={version?.current ?? '-'}
            href={adminPath('version')}
            sub={versionSub.text}
            subTone={versionSub.tone}
          />
        </div>

        <SettingsSection id="server" title={t('server')}>
          <SettingItem label={t('application')}>
            <span className="text-sm text-foreground">{config?.appName || '-'}</span>
          </SettingItem>
          <SettingItem label={t('storage')} description={storage.description}>
            <span className="text-sm text-foreground">{storage.value}</span>
          </SettingItem>
          <SettingItem label={t('jmap_server')} description={jmapUrl !== '-' ? jmapUrl : undefined}>
            <span className="text-sm text-foreground">{jmapHostname}</span>
          </SettingItem>
          <SettingItem label={t('last_login')}>
            <span className="text-sm text-foreground">
              {status?.lastLogin ? new Date(status.lastLogin).toLocaleString() : t('never')}
            </span>
          </SettingItem>
          <SettingItem label={t('settings_sync')} description={t('settings_sync_description')}>
            <OnOff on={!!config?.settingsSyncEnabled} />
          </SettingItem>
          <SettingItem label={t('oauth')} description={t('oauth_description')}>
            <OnOff on={!!config?.oauthEnabled} />
          </SettingItem>
          <SettingItem label={t('stalwart')} description={t('stalwart_description')}>
            <OnOff on={config?.stalwartFeaturesEnabled !== false} />
          </SettingItem>
        </SettingsSection>

        <SettingsSection id="activity" title={t('recent_activity')}>
          {recentActivity.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">{t('no_activity')}</p>
          ) : (
            <AdminList>
              {recentActivity.map((entry, i) => (
                <AdminListRow
                  key={i}
                  title={<code className="font-mono text-xs">{entry.action}</code>}
                  description={formatAuditDetail(entry.detail) || undefined}
                  meta={<>{entry.ip} &middot; {new Date(entry.ts).toLocaleString()}</>}
                />
              ))}
            </AdminList>
          )}
          <AdminLink href={adminPath('logs')} className="inline-block text-sm font-medium text-primary hover:underline">
            {t('all_entries')}
          </AdminLink>
        </SettingsSection>
      </div>
    </div>
  );
}

type StatTone = 'muted' | 'warning' | 'danger';

interface StatTileProps {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  subTone?: StatTone;
  /** Makes the tile a link to that admin page. */
  href?: string;
}

const SUB_TONE: Record<StatTone, string> = {
  muted: 'text-muted-foreground',
  warning: 'text-amber-600 dark:text-amber-400',
  danger: 'text-destructive',
};

function StatTile({ label, value, sub, subTone = 'muted', href }: StatTileProps) {
  const body = (
    <>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 truncate text-2xl font-semibold text-foreground">{value}</div>
      {sub && <div className={cn('mt-1 text-xs', SUB_TONE[subTone])}>{sub}</div>}
    </>
  );
  const className = 'block min-w-0 rounded-lg border border-border p-4';
  if (href) {
    return (
      <AdminLink href={href} className={cn(className, 'transition-colors hover:bg-muted/40')}>
        {body}
      </AdminLink>
    );
  }
  return <div className={className}>{body}</div>;
}

function OnOff({ on }: { on: boolean }) {
  const t = useTranslations('admin.common');
  return <Badge tone={on ? 'success' : 'muted'}>{t(on ? 'on' : 'off')}</Badge>;
}
