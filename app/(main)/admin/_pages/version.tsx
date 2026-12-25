'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  Loader2,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  ExternalLink, ArrowUpCircle,
} from '@/components/icons';
import { SettingsSection, SettingItem } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { AdminPageHeader } from '@/components/admin/page-header';
import { EmptyState } from '@/components/admin/empty-state';
import { AdminBodySkeleton } from '@/components/boot-skeleton/admin-skeleton';
import { Badge, type BadgeTone } from '@/components/admin/badge';
import { useAdminFeedback } from '@/components/admin/feedback';

import { apiFetch } from '@/lib/browser-navigation';
import type { UpdateStatus, UpdateSeverity } from '@/lib/version-check/types';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { nextRun, timeAgo } from './time-text';
import { UpdateNowButton, UpdaterMissingRow, UpdaterNowRow, UpdaterSettingsSection, UpdaterStatusRows, useUpdater } from './version-updater';

interface VersionAdminStatus {
  current: string;
  build: string;
  endpoint: string;
  defaultEndpoint: string;
  disabledByEnv: boolean;
  disabledByNoThirdPartyTraffic?: boolean;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  nextScheduledAt: string | null;
  status: UpdateStatus | null;
}

type Translate = (key: string) => string;

function severityChip(severity: UpdateSeverity, t: Translate): { label: string; tone: BadgeTone; Icon: typeof CheckCircle2 } {
  switch (severity) {
    case 'security':
      return { label: t('severity_security'), tone: 'danger', Icon: AlertTriangle };
    case 'deprecated':
      return { label: t('severity_deprecated'), tone: 'danger', Icon: AlertTriangle };
    case 'normal':
      return { label: t('severity_normal'), tone: 'warning', Icon: ArrowUpCircle };
    case 'unknown':
      return { label: t('severity_unknown'), tone: 'muted', Icon: AlertTriangle };
    case 'none':
    default:
      return { label: t('severity_none'), tone: 'success', Icon: CheckCircle2 };
  }
}

export function VersionPage() {
  const nav = useAdminNavText();
  const t = useTranslations('admin.version');
  const tAdminCommon = useTranslations('admin.common');
  const tOrg = useTranslations('admin.org');
  const tCommon = useTranslations('common');
  const tTime = useTranslations('admin.time');
  const tLogin = useTranslations('login.error');
  const [data, setData] = useState<VersionAdminStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const setMessage = useAdminFeedback();
  const updater = useUpdater();
  const agent = updater.status;

  async function refresh(): Promise<void> {
    setLoading(true);
    try {
      const r = await apiFetch('/api/admin/version');
      if (!r.ok) throw new Error('failed to load');
      setData((await r.json()) as VersionAdminStatus);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void refresh(); }, []);

  async function checkNow(): Promise<void> {
    setChecking(true);
    setMessage(null);
    try {
      // The host's updater asks the version server too, for what it installs.
      if (agent) void updater.send('check');
      const r = await apiFetch('/api/admin/version', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'check-now' }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      setMessage(j.ok
        ? { type: 'success', text: t('check_done') }
        : { type: 'error', text: j.error ? t('check_failed', { error: j.error }) : t('check_failed_unknown') });
      await refresh();
    } catch {
      setMessage({ type: 'error', text: tLogin('connection_failed') });
    } finally {
      setChecking(false);
    }
  }

  const header = (
    <AdminPageHeader
      title={nav.page('version')}
      description={nav.description('version')}
      actions={(
        <div className="flex flex-wrap gap-2">
          <UpdateNowButton updater={updater} onConfirm={() => void updater.send('update')} />
          <Button
            type="button"
            size="sm"
            variant={agent?.available && !agent.available.held ? 'outline' : 'default'}
            className="gap-2"
            disabled={checking || loading || updater.busy}
            onClick={() => void checkNow()}
          >
            {checking || agent?.state === 'checking' ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
            {t('check_now')}
          </Button>
        </div>
      )}
    />
  );

  if (!loading && !data) {
    return (
      <div>
        {header}
        <EmptyState
          title={t('load_failed')}
          action={<Button type="button" size="sm" onClick={() => void refresh()}>{tAdminCommon('retry')}</Button>}
        />
      </div>
    );
  }

  // A refresh after a check keeps the page, and with it the scroll position.
  if (!data) {
    return (
      <div>
        {header}
        <AdminBodySkeleton status={tOrg('loading')} />
      </div>
    );
  }

  const status = data.status;
  const chip = severityChip(status?.severity ?? 'none', t);
  const ChipIcon = chip.Icon;
  const releaseUrl = status?.url ?? null;
  const newer = status?.latest && status.latest !== data.current ? status.latest : null;

  return (
    <div>
      {header}


      <div className="space-y-10">
        <SettingsSection id="status" title={nav.section('version', 'status')}>
          {/* With the host's updater, its rows say what is available and what it does. */}
          <UpdaterNowRow updater={updater} />
          {!agent && (
            <SettingItem label={t('severity')}>
              <Badge tone={chip.tone} icon={<ChipIcon className="h-3 w-3" />}>{chip.label}</Badge>
            </SettingItem>
          )}
          <SettingItem label={t('running')} description={data.build !== 'unknown' ? t('build', { build: data.build }) : undefined}>
            <span className="text-sm font-mono text-foreground">{data.current}</span>
          </SettingItem>
          {newer && !agent && (
            <SettingItem label={t('latest')}>
              {releaseUrl ? (
                <a
                  href={releaseUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-sm font-mono text-foreground hover:underline"
                >
                  {newer} <ExternalLink className="w-3 h-3" />
                </a>
              ) : (
                <span className="text-sm font-mono text-foreground">{newer}</span>
              )}
            </SettingItem>
          )}
          {status?.advisory && !agent && (
            <SettingItem label={t('advisory')}>
              <span className="text-sm font-mono text-red-600 dark:text-red-400">{status.advisory}</span>
            </SettingItem>
          )}
          {agent && <UpdaterStatusRows updater={updater} />}
          {updater.overview && !agent && (
            <UpdaterMissingRow configured={updater.overview.configured} running={updater.overview.present} />
          )}
        </SettingsSection>

        {agent && <UpdaterSettingsSection updater={updater} />}

        <SettingsSection id="schedule" title={nav.section('version', 'schedule')}>
          <SettingItem label={t('last_checked')}>
            <span className="text-sm text-foreground">{timeAgo(data.lastCheckedAt, tTime)}</span>
          </SettingItem>
          <SettingItem label={t('last_success')}>
            <span className="text-sm text-foreground">{timeAgo(data.lastSuccessAt, tTime)}</span>
          </SettingItem>
          <SettingItem label={t('next_scheduled')}>
            <span className="text-sm text-foreground">{nextRun(data.nextScheduledAt, tTime)}</span>
          </SettingItem>
          {status?.checkedAt && (
            <SettingItem label={t('server_timestamp')} description={t('server_timestamp_description')}>
              <span className="text-sm text-foreground">{new Date(status.checkedAt).toLocaleString()}</span>
            </SettingItem>
          )}
        </SettingsSection>

        <SettingsSection
          id="source"
          title={nav.section('version', 'source')}
          description={t('source_description', { setting: 'BULWARK_UPDATE_CHECK=off' })}
        >
          <SettingItem
            label={t('endpoint')}
            description={data.endpoint === data.defaultEndpoint ? t('endpoint_default') : t('endpoint_default_is', { url: data.defaultEndpoint })}
          >
            <a
              href={data.endpoint}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm text-foreground hover:underline break-all"
            >
              {data.endpoint} <ExternalLink className="w-3 h-3 shrink-0" />
            </a>
          </SettingItem>
          <SettingItem label={t('disabled_by_env')} description={t('disabled_by_env_description', { setting: 'BULWARK_UPDATE_CHECK=off' })}>
            <span className={`text-sm font-medium ${data.disabledByEnv ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground'}`}>
              {data.disabledByEnv ? tCommon('yes') : tCommon('no')}
            </span>
          </SettingItem>
          {data.disabledByNoThirdPartyTraffic && (
            <SettingItem label={t('no_third_party')} description={t('no_third_party_description', { variable: 'NO_THIRD_PARTY_TRAFFIC' })}>
              <span className="text-sm font-medium text-amber-600 dark:text-amber-400">{tCommon('yes')}</span>
            </SettingItem>
          )}
        </SettingsSection>
      </div>
    </div>
  );
}
