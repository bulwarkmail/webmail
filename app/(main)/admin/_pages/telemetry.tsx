'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Send, ExternalLink } from '@/components/icons';
import { SettingsSection, SettingItem, ToggleSwitch } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { AdminPageHeader } from '@/components/admin/page-header';
import { EmptyState } from '@/components/admin/empty-state';
import { AdminBodySkeleton } from '@/components/boot-skeleton/admin-skeleton';
import { AdminSaveBar } from '@/components/admin/save-bar';
import { useAdminFeedback } from '@/components/admin/feedback';
import { ConfigNote, inputClass } from '@/components/admin/config-items';

import { apiFetch } from '@/lib/browser-navigation';
import { useAdminUnsavedChanges } from '@/stores/admin-unsaved-store';
import { cn } from '@/lib/cn';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { docsLinkClass } from '@/components/admin/docs-link';
import { nextRun, timeAgo } from './time-text';

interface TelemetryStatus {
  consent: 'pending' | 'on' | 'off';
  consentSource: 'no-third-party' | 'env' | 'file';
  /** 'on' sends them daily; 'instant' also sends today's as they change. */
  errorsConsent?: ErrorsMode;
  errorsConsentSource?: 'telemetry' | 'no-third-party' | 'env' | 'file';
  endpoint: string;
  defaultEndpoint: string;
  consentedAt: string | null;
  lastSentAt: string | null;
  nextScheduledAt: string | null;
  payloadPreview: Record<string, unknown>;
  errorsPreview?: unknown[];
  instantErrorsPreview?: unknown[];
  accountCounts: { total: number; active7d: number };
}

type ErrorsMode = 'on' | 'off' | 'instant';

const strong = (chunks: ReactNode) => <strong>{chunks}</strong>;

export function TelemetryPage() {
  const nav = useAdminNavText();
  const t = useTranslations('admin.telemetry');
  const tAdminCommon = useTranslations('admin.common');
  const tOrg = useTranslations('admin.org');
  const tCommon = useTranslations('common');
  const tTime = useTranslations('admin.time');
  const tLogin = useTranslations('login.error');
  const [status, setStatus] = useState<TelemetryStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [endpointDraft, setEndpointDraft] = useState('');
  const setMessage = useAdminFeedback();
  // The heartbeat switch waits for Save like the endpoint (one page, one
  // save bar).
  const [consentDraft, setConsentDraft] = useState<'on' | 'off' | null>(null);
  const [errorsDraft, setErrorsDraft] = useState<ErrorsMode | null>(null);

  const endpointDirty = status !== null && endpointDraft !== status.endpoint;
  const consentDirty = status !== null && consentDraft !== null && consentDraft !== status.consent;
  const errorsDirty = status !== null && errorsDraft !== null && errorsDraft !== (status.errorsConsent ?? 'off');
  const dirty = endpointDirty || consentDirty || errorsDirty;
  useAdminUnsavedChanges('telemetry', dirty);

  /** Loads the status; `keepEndpoint` leaves an address that isn't saved yet in its field. */
  async function refresh(keepEndpoint = false): Promise<void> {
    setLoading(true);
    try {
      const r = await apiFetch('/api/admin/telemetry');
      if (!r.ok) throw new Error('failed to load');
      const data = (await r.json()) as TelemetryStatus;
      setStatus(data);
      if (!keepEndpoint) setEndpointDraft(data.endpoint);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void refresh(); }, []);

  /** Sends one change; returns the error text, or null. */
  async function post(body: Record<string, unknown>): Promise<string | null> {
    try {
      const r = await apiFetch('/api/admin/telemetry', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (r.ok) return null;
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      return j.error ?? t('error_failed');
    } catch {
      return t('error_failed');
    }
  }

  async function save(): Promise<void> {
    setBusy('save');
    setMessage(null);
    try {
      const errors: string[] = [];
      let endpointFailed = false;
      if (consentDirty && consentDraft) {
        const error = await post({ action: 'set-consent', consent: consentDraft });
        if (error) errors.push(t('error_heartbeats', { error }));
        else setConsentDraft(null);
      }
      // After the heartbeat switch: error counts need it on.
      if (errorsDirty && errorsDraft) {
        const error = await post({ action: 'set-errors-consent', consent: errorsDraft });
        if (error) errors.push(t('error_errors', { error }));
        else setErrorsDraft(null);
      }
      if (endpointDirty) {
        const error = await post({ action: 'set-endpoint', endpoint: endpointDraft });
        endpointFailed = error !== null;
        if (error) errors.push(t('error_endpoint', { error }));
      }
      // What was refused stays as chosen, to be saved again.
      setMessage(errors.length > 0
        ? { type: 'error', text: t('save_failed', { errors: errors.join('; ') }) }
        : { type: 'success', text: t('saved') });
      await refresh(endpointFailed);
    } finally { setBusy(null); }
  }

  async function sendNow(): Promise<void> {
    setBusy('send');
    setMessage(null);
    try {
      const r = await apiFetch('/api/admin/telemetry', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'send-now' }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; status?: number; error?: string };
      setMessage(j.ok
        ? { type: 'success', text: t('sent', { status: String(j.status ?? '?') }) }
        : { type: 'error', text: j.error ? t('send_failed', { error: j.error }) : t('send_failed_unknown') });
      await refresh();
    } catch {
      setMessage({ type: 'error', text: tLogin('connection_failed') });
    } finally { setBusy(null); }
  }

  const header = <AdminPageHeader title={nav.page('telemetry')} description={nav.description('telemetry')} />;

  if (!loading && !status) {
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

  // A refresh after a save keeps the page, and with it the scroll position.
  if (!status) {
    return (
      <div>
        {header}
        <AdminBodySkeleton status={tOrg('loading')} />
      </div>
    );
  }

  const noThirdParty = status.consentSource === 'no-third-party';
  const envOverridden = status.consentSource === 'env' || noThirdParty;
  const isOn = status.consent === 'on';
  const shownOn = (consentDraft ?? status.consent) === 'on';

  // Error counts follow the heartbeat switch as it is about to be saved.
  const errorsLocked = noThirdParty || status.errorsConsentSource === 'env' || !shownOn;
  const errorsMode: ErrorsMode = shownOn ? (errorsDraft ?? status.errorsConsent ?? 'off') : 'off';
  const errorsShownOn = errorsMode !== 'off';
  const errorsDescription = [
    t('errors_description'),
    !shownOn && t('needs_heartbeat'),
    status.errorsConsentSource === 'env' && t('locked_env', { variable: 'BULWARK_TELEMETRY_ERRORS' }),
  ].filter(Boolean).join(' ');
  const instantDescription = [
    t('instant_description'),
    !errorsShownOn && t('needs_errors'),
  ].filter(Boolean).join(' ');

  // The payload as it will be once the switches are saved.
  const previewPayload = errorsShownOn
    ? { ...status.payloadPreview, schema: '2', errors: status.errorsPreview ?? [] }
    : (({ errors: _omit, ...v1 }) => ({ ...v1, schema: '1' }))(status.payloadPreview as Record<string, unknown> & { errors?: unknown });

  const consentDescription = [
    status.consent === 'pending' && t('consent_pending'),
    status.consent === 'on' && status.endpoint && t('consent_on'),
    status.consent === 'on' && !status.endpoint && t('consent_on_no_endpoint'),
    status.consent === 'off' && t('consent_off'),
    noThirdParty && t('locked_no_third_party'),
    envOverridden && !noThirdParty && t('locked_env', { variable: 'BULWARK_TELEMETRY' }),
  ].filter(Boolean).join(' ');

  return (
    <div>
      {header}


      <div className="space-y-10">
        <ConfigNote>
          {t.rich('intro', { strong })}{' '}
          <a
            href="https://bulwarkmail.org/docs/legal/privacy/telemetry"
            target="_blank"
            rel="noreferrer"
            className={`inline-flex items-center gap-1 ${docsLinkClass}`}
          >
            {t('intro_link')} <ExternalLink className="h-3 w-3" />
          </a>
        </ConfigNote>

        <SettingsSection id="status" title={nav.section('telemetry', 'status')}>
          <SettingItem label={t('heartbeats')} description={consentDescription}>
            <ToggleSwitch
              checked={shownOn}
              disabled={busy === 'save' || envOverridden}
              onChange={(checked) => {
                setConsentDraft(checked ? 'on' : 'off');
                if (!checked) setErrorsDraft('off');
                setMessage(null);
              }}
            />
          </SettingItem>
          <SettingItem label={t('error_counts')} description={errorsDescription}>
            <ToggleSwitch
              checked={errorsShownOn}
              disabled={busy === 'save' || errorsLocked}
              onChange={(checked) => { setErrorsDraft(checked ? 'on' : 'off'); setMessage(null); }}
            />
          </SettingItem>
          <SettingItem label={t('instant')} description={instantDescription}>
            <ToggleSwitch
              checked={errorsMode === 'instant'}
              disabled={busy === 'save' || errorsLocked || !errorsShownOn}
              onChange={(checked) => { setErrorsDraft(checked ? 'instant' : 'on'); setMessage(null); }}
            />
          </SettingItem>
          <SettingItem label={t('last_sent')}>
            <div className="flex items-center gap-3">
              <span className="text-sm text-foreground">{timeAgo(status.lastSentAt, tTime)}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-2"
                disabled={busy === 'send' || !isOn}
                onClick={() => void sendNow()}
              >
                {busy === 'send' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                {t('send_now')}
              </Button>
            </div>
          </SettingItem>
          {/* Only a running schedule has a next send and a consent date; with
              heartbeats off they were stale ("Next scheduled: 7 hours ago"). */}
          {isOn && (
            <>
              <SettingItem label={t('next_scheduled')}>
                <span className="text-sm text-foreground">{nextRun(status.nextScheduledAt, tTime)}</span>
              </SettingItem>
              <SettingItem label={t('consented_at')}>
                <span className="text-sm text-foreground">{status.consentedAt ? new Date(status.consentedAt).toLocaleString() : '-'}</span>
              </SettingItem>
            </>
          )}
        </SettingsSection>

        <SettingsSection
          id="accounts"
          title={nav.section('telemetry', 'accounts')}
          description={t('accounts_description')}
        >
          <SettingItem label={t('total_90')}>
            <span className="text-sm font-mono text-foreground">{status.accountCounts?.total ?? 0}</span>
          </SettingItem>
          <SettingItem label={t('active_7')}>
            <span className="text-sm font-mono text-foreground">{status.accountCounts?.active7d ?? 0}</span>
          </SettingItem>
        </SettingsSection>

        <SettingsSection
          id="endpoint"
          title={nav.section('telemetry', 'endpoint')}
          description={t('endpoint_description', { url: status.defaultEndpoint, repository: 'bulwarkmail/dashboard' })}
        >
          <SettingItem label={t('collector_url')}>
            <input
              type="url"
              value={endpointDraft}
              onChange={(e) => { setEndpointDraft(e.target.value); setMessage(null); }}
              placeholder={t('collector_placeholder')}
              aria-label={t('collector_url')}
              autoComplete="off"
              spellCheck={false}
              className={cn(inputClass, 'w-full sm:w-80')}
            />
          </SettingItem>
        </SettingsSection>

        <SettingsSection
          id="payload"
          title={nav.section('telemetry', 'payload')}
          description={t('payload_description')}
        >
          {/* One click away instead of a page-long block of JSON. Send now
              sits with Last sent above. */}
          <details className="group">
            <summary className="cursor-pointer text-sm font-medium text-primary hover:underline">
              <span className="group-open:hidden">{t('show_payload')}</span>
              <span className="hidden group-open:inline">{t('hide_payload')}</span>
            </summary>
            <pre data-testid="telemetry-payload-preview" className="mt-2 text-xs bg-muted/50 rounded-md p-3 overflow-x-auto max-h-96">
              {JSON.stringify(previewPayload, null, 2)}
            </pre>
          </details>
          {errorsMode === 'instant' && (
            <>
              <p className="text-sm text-muted-foreground">{t('instant_preview')}</p>
              <pre className="text-xs bg-muted/50 rounded-md p-3 overflow-x-auto max-h-96">
                {JSON.stringify({
                  schema: '1',
                  instance_id: status.payloadPreview.instance_id,
                  day: new Date().toISOString().slice(0, 10),
                  errors: status.instantErrorsPreview ?? [],
                }, null, 2)}
              </pre>
            </>
          )}
        </SettingsSection>
      </div>

      <AdminSaveBar
        dirty={dirty}
        saving={busy === 'save'}
        onSave={() => void save()}
        onDiscard={() => { setEndpointDraft(status.endpoint); setConsentDraft(null); setErrorsDraft(null); }}
        saveLabel={tCommon('save')}
      />
    </div>
  );
}
