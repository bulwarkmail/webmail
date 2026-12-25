'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { apiFetch } from '@/lib/browser-navigation';

import { useAdminUnsavedChanges } from '@/stores/admin-unsaved-store';
import { SettingsSection, SettingItem, SectionNav } from '@/components/settings/settings-section';
import { AdminPageHeader } from '@/components/admin/page-header';
import { AdminBodySkeleton } from '@/components/boot-skeleton/admin-skeleton';
import { AdminSaveBar } from '@/components/admin/save-bar';
import { withEdit } from '@/lib/admin/edits';
import { useAdminFeedback } from '@/components/admin/feedback';
import { ConfigTextItem, ConfigNote } from '@/components/admin/config-items';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { docsLinkClass } from '@/components/admin/docs-link';

interface ConfigEntry {
  value?: unknown;
  source: 'admin' | 'env' | 'default';
}

interface ErrorEntry {
  fingerprint: string;
  name: string;
  code?: string;
  version: string;
  runtime: 'browser' | 'server';
  count: number;
  frames: Array<{ path: string; line?: number; column?: number }>;
}

interface MonitoringState {
  collecting: boolean;
  day: string;
  errorsToday: { total: number; top: ErrorEntry[] };
  metrics?: { enabled: boolean };
  tracing?: { configured: boolean; active: boolean; endpointHost: string | null };
}

interface InstancesData {
  mode: 'local' | 'redis';
  location: string;
  instances: number | null;
}

/** The words of the storage line: admin.monitoring in the catalog. */
export type Translate = (key: string, values?: { count: number }) => string;

/** The storage line: which store, and how many instances share it (#1066). */
export function storageSummary(data: InstancesData | null, t: Translate): { value: string; description?: string } {
  if (!data) return { value: '-' };
  if (data.mode === 'local') return { value: t('storage_local') };
  const value = data.instances === null
    ? t('storage_unreachable')
    : t('storage_instances', { count: data.instances });
  return { value, description: data.location };
}

const code = (chunks: ReactNode) => <code className="font-mono">{chunks}</code>;

const KEYS = ['errorReportingDsn', 'errorReportingSampleRate', 'errorReportingEnvironment'] as const;
const DOCS = 'https://bulwarkmail.org/docs/deployment/monitoring';

export function MonitoringPage() {
  const nav = useAdminNavText();
  const t = useTranslations('admin.monitoring');
  const tAdminCommon = useTranslations('admin.common');
  const tOrg = useTranslations('admin.org');
  const loadFailed = tAdminCommon('load_failed');
  const [config, setConfig] = useState<Record<string, ConfigEntry>>({});
  const [state, setState] = useState<MonitoringState | null>(null);
  const [instances, setInstances] = useState<InstancesData | null>(null);
  const [edits, setEdits] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const setMessage = useAdminFeedback();

  const load = useCallback(async () => {
    try {
      const [configRes, stateRes, instancesRes] = await Promise.all([
        apiFetch('/api/admin/config'),
        apiFetch('/api/admin/monitoring'),
        apiFetch('/api/admin/instances').catch(() => null),
      ]);
      if (configRes.ok) setConfig(await configRes.json());
      if (stateRes.ok) setState(await stateRes.json());
      if (instancesRes?.ok) {
        const data = await instancesRes.json().catch(() => null);
        if (data?.mode === 'local' || data?.mode === 'redis') setInstances(data);
      }
      if (!configRes.ok || !stateRes.ok) throw new Error();
    } catch {
      setMessage({ type: 'error', text: loadFailed });
    }
    setLoading(false);
  }, [setMessage, loadFailed]);

  useEffect(() => { void load(); }, [load]);

  function handleChange(key: string, value: unknown) {
    setEdits((prev) => withEdit(prev, key, value, config[key]?.value));
    setMessage(null);
  }

  function currentValue(key: string): string {
    const value = key in edits ? edits[key] : config[key]?.value;
    return typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
  }

  async function handleSave() {
    if (Object.keys(edits).length === 0) return;
    setSaving(true);
    setMessage(null);
    try {
      const res = await apiFetch('/api/admin/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(edits),
      });
      if (res.ok) {
        setMessage({ type: 'success', text: t('saved') });
        setEdits({});
        await load();
      } else {
        const data = await res.json().catch(() => ({}));
        setMessage({ type: 'error', text: data.error || tAdminCommon('save_failed') });
      }
    } catch {
      setMessage({ type: 'error', text: tAdminCommon('save_failed') });
    } finally {
      setSaving(false);
    }
  }

  async function handleRevert(key: string) {
    try {
      const res = await apiFetch('/api/admin/config', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key }),
      });
      if (res.ok) {
        setEdits((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
        await load();
      } else {
        const data = await res.json().catch(() => ({}));
        setMessage({ type: 'error', text: data.error || tAdminCommon('save_failed') });
      }
    } catch {
      setMessage({ type: 'error', text: tAdminCommon('save_failed') });
    }
  }

  const hasEdits = KEYS.some((key) => key in edits);
  useAdminUnsavedChanges('monitoring', hasEdits);

  if (loading) {
    return (
      <div>
        <AdminPageHeader title={nav.page('monitoring')} description={nav.description('monitoring')} />
        <AdminBodySkeleton status={tOrg('loading')} />
      </div>
    );
  }

  const today = state?.errorsToday;
  const storage = storageSummary(instances, t);

  return (
    <div>
      <AdminPageHeader title={nav.page('monitoring')} description={nav.description('monitoring')} />
      <div className="space-y-10">
        <SectionNav />

        <SettingsSection id="errors" title={nav.section('monitoring', 'errors')}>
          <ConfigNote>
            {t('errors_note')} <a className={docsLinkClass} href={DOCS} target="_blank" rel="noreferrer">{t('errors_note_link')}</a>
          </ConfigNote>
          <ConfigTextItem label={t('dsn')} configKey="errorReportingDsn" value={currentValue('errorReportingDsn')} source={config.errorReportingDsn?.source} onChange={handleChange} onRevert={handleRevert} placeholder="https://<key>@errors.example.com/1" />
          <ConfigTextItem label={t('sample_rate')} configKey="errorReportingSampleRate" value={currentValue('errorReportingSampleRate')} source={config.errorReportingSampleRate?.source} onChange={handleChange} onRevert={handleRevert} placeholder="1" />
          <ConfigTextItem label={t('environment')} configKey="errorReportingEnvironment" value={currentValue('errorReportingEnvironment')} source={config.errorReportingEnvironment?.source} onChange={handleChange} onRevert={handleRevert} placeholder="production" />
        </SettingsSection>

        <SettingsSection id="errors-today" title={nav.section('monitoring', 'errors-today')}>
          {!state?.collecting ? (
            <ConfigNote>{t('not_counting')}</ConfigNote>
          ) : !today || today.total === 0 ? (
            <p className="text-sm text-muted-foreground">{t('no_errors')}</p>
          ) : (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">{t('errors_today', { count: today.total })}</p>
              <ul className="divide-y divide-border rounded-md border border-border text-sm">
                {today.top.map((entry) => (
                  <li key={entry.fingerprint} className="flex items-start justify-between gap-4 px-3 py-2">
                    <div className="min-w-0">
                      <div className="font-medium">{entry.name}{entry.code ? `: ${entry.code}` : ''}</div>
                      <div className="truncate font-mono text-xs text-muted-foreground">
                        {entry.frames[0] ? `${entry.frames[0].path}:${entry.frames[0].line ?? ''}:${entry.frames[0].column ?? ''}` : t('no_stack')}
                        {' · '}{entry.runtime}{' · '}{entry.version}
                      </div>
                    </div>
                    <span className="shrink-0 tabular-nums">{entry.count}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </SettingsSection>

        <SettingsSection id="metrics" title={nav.section('monitoring', 'metrics')}>
          <p className="text-sm">
            {state?.metrics?.enabled
              ? t.rich('metrics_on', { path: '/api/metrics', code })
              : t.rich('metrics_off', { token: 'METRICS_TOKEN', tokenFile: 'METRICS_TOKEN_FILE', path: '/api/metrics', code })}
          </p>
          <ConfigNote>
            {t('metrics_note')} <a className={docsLinkClass} href={`${DOCS}#metrics`} target="_blank" rel="noreferrer">{t('metrics_note_link')}</a>
          </ConfigNote>
        </SettingsSection>

        <SettingsSection id="health" title={nav.section('monitoring', 'health')}>
          <SettingItem label={t('storage')} description={storage.description}>
            <span className="text-sm text-foreground">{storage.value}</span>
          </SettingItem>
          <ul className="space-y-1 text-sm">
            <li>{t.rich('health_live', { path: '/api/health/live', code })}</li>
            <li>{t.rich('health_ready', { path: '/api/health/ready', code })}</li>
          </ul>
        </SettingsSection>

        <SettingsSection id="tracing" title={nav.section('monitoring', 'tracing')}>
          <p className="text-sm">
            {state?.tracing?.active
              ? (state.tracing.endpointHost
                ? t.rich('tracing_on', { host: state.tracing.endpointHost, code })
                : t.rich('tracing_on_default', { code }))
              : state?.tracing?.configured
                ? t.rich('tracing_configured', { variables: 'OTEL_*', code })
                : t.rich('tracing_off', { endpoint: 'OTEL_EXPORTER_OTLP_ENDPOINT', variables: 'OTEL_*', code })}
          </p>
          <ConfigNote>
            {t('tracing_note')}{' '}
            <a className={docsLinkClass} href={`${DOCS}#tracing`} target="_blank" rel="noreferrer">{t('tracing_note_link')}</a>
          </ConfigNote>
        </SettingsSection>
      </div>

      <AdminSaveBar
        dirty={hasEdits}
        saving={saving}
        onSave={handleSave}
        onDiscard={() => setEdits({})}
        note={t('save_note')}
      />
    </div>
  );
}
