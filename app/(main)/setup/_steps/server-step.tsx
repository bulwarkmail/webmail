'use client';

import { useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { apiFetch } from '@/lib/browser-navigation';
import type { JmapServerRow } from '@/lib/admin/jmap-server-rows';
import { rowsToCanonical, isInsecureHttpUrl, isPrivateOrLocalHostUrl } from '@/lib/setup/wizard-config';
import { type SetupT, humanError, code, StepHeader, Field, Notice, Input, Toggle, Footer, PrimaryButton } from '../_wizard-ui';
import type { StepProps } from './step-content';


type ProbeStatus = 'jmap_detected' | 'reachable_no_jmap' | 'unreachable' | 'invalid_url';

export function ServerStep({ config, setConfig, onNext }: Pick<StepProps, 'config' | 'setConfig' | 'onNext'>) {
  const t = useTranslations('setup');
  const [submitting, setSubmitting] = useState(false);
  const [probe, setProbe] = useState<{ status: ProbeStatus; message: string; url: string } | null>(null);
  const [probing, setProbing] = useState(false);
  // When the server is reachable but isn't a JMAP endpoint, the wizard
  // shows a "looks wrong, are you sure?" inline confirmation. The flag
  // resets every time the URL changes.
  const [confirmedNonJmap, setConfirmedNonJmap] = useState(false);

  async function testJmap(): Promise<{ status: ProbeStatus; message: string; url: string } | null> {
    setProbe(null);
    setProbing(true);
    setConfirmedNonJmap(false);
    try {
      const res = await apiFetch('/api/setup/test-jmap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: config.jmapServerUrl }),
      });
      const data = await res.json();
      let entry: { status: ProbeStatus; message: string; url: string };
      if (data.status === 'jmap_detected') {
        entry = { status: 'jmap_detected', message: t('server.probe_ok'), url: config.jmapServerUrl };
      } else if (data.status === 'reachable_no_jmap') {
        entry = { status: 'reachable_no_jmap', message: t('server.probe_not_jmap'), url: config.jmapServerUrl };
      } else if (data.status === 'invalid_url') {
        entry = { status: 'invalid_url', message: t('server.probe_invalid'), url: config.jmapServerUrl };
      } else {
        entry = { status: 'unreachable', message: unreachableMessage(data, t), url: config.jmapServerUrl };
      }
      setProbe(entry);
      return entry;
    } catch (e) {
      const entry = { status: 'unreachable' as ProbeStatus, message: humanError(e, t), url: config.jmapServerUrl };
      setProbe(entry);
      return entry;
    } finally {
      setProbing(false);
    }
  }

  const [showAdditional, setShowAdditional] = useState(config.jmapServers.length > 0);

  function updateRow(index: number, patch: Partial<JmapServerRow>) {
    setConfig({
      ...config,
      jmapServers: config.jmapServers.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    });
  }

  function addRow() {
    setConfig({
      ...config,
      jmapServers: [...config.jmapServers, { id: '', label: '', url: '', domains: '' }],
    });
    setShowAdditional(true);
  }

  function removeRow(index: number) {
    setConfig({
      ...config,
      jmapServers: config.jmapServers.filter((_, i) => i !== index),
    });
  }

  // Validate the multi-server rows: each must have a unique id matching the
  // schema, a usable URL, and no collision with the primary server.
  const rowErrors: string[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < config.jmapServers.length; i++) {
    const r = config.jmapServers[i];
    const id = r.id.trim();
    if (!id) {
      rowErrors.push(t('server.row_id_required', { index: i + 1 }));
    } else if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id)) {
      rowErrors.push(t('server.row_id_invalid', { index: i + 1 }));
    } else if (seenIds.has(id)) {
      rowErrors.push(t('server.row_id_duplicate', { index: i + 1, id }));
    } else {
      seenIds.add(id);
    }
    const url = r.url.trim();
    if (!url) {
      rowErrors.push(t('server.row_url_required', { index: i + 1 }));
    } else if (!/^https?:\/\//i.test(url)) {
      rowErrors.push(t('server.row_url_scheme', { index: i + 1 }));
    }
  }
  const hasRowErrors = rowErrors.length > 0;
  // A freshly added row is empty: its errors wait until the admin tries Next.
  const [showRowErrors, setShowRowErrors] = useState(false);

  async function handle(e: FormEvent) {
    e.preventDefault();
    if (hasRowErrors) {
      setShowRowErrors(true);
      setShowAdditional(true);
      return;
    }
    setSubmitting(true);
    try {
      // Auto-probe the URL on Next so the operator can't accidentally
      // skip past a wrong URL. If the URL changed since the last probe,
      // re-run; otherwise reuse the cached result.
      let result = probe && probe.url === config.jmapServerUrl ? probe : null;
      if (!result) {
        result = await testJmap();
      }
      if (!result) return;

      // Hard-fail on these - no "are you sure" since they can't be right.
      if (result.status === 'invalid_url' || result.status === 'unreachable') {
        return;
      }

      // Soft warning: server responded but it's not a JMAP endpoint at the
      // standard paths. Could be legitimate (reverse proxy routing) so we
      // ask for explicit confirmation rather than blocking.
      if (result.status === 'reachable_no_jmap' && !confirmedNonJmap) {
        return;
      }

      await onNext('server', {
        jmapServerUrl: config.jmapServerUrl,
        stalwartFeaturesEnabled: config.stalwartFeaturesEnabled,
        // The API route runs parseJmapServers on this; we pre-canonicalize
        // here so the round-trip is clean.
        jmapServers: rowsToCanonical(config.jmapServers),
        jmapServerAutoPickByDomain: config.jmapServerAutoPickByDomain,
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handle} className="space-y-4">
      <StepHeader title={t('steps.server')} subtitle={t('server.subtitle')} />
      <Field
        label={t('server.url_label')}
        hint={t('server.url_hint')}
        after={
          <>
            {probe && probe.url === config.jmapServerUrl && (
              probe.status === 'jmap_detected' ? (
                <Notice tone="success" title={probe.message} />
              ) : probe.status === 'reachable_no_jmap' ? (
                <Notice tone="warning" title={probe.message}>
                  <p>{t('server.not_jmap_hint')}</p>
                  <label className="mt-2 flex items-center gap-2 cursor-pointer text-foreground">
                    <input
                      type="checkbox"
                      checked={confirmedNonJmap}
                      onChange={(e) => setConfirmedNonJmap(e.target.checked)}
                      className="h-4 w-4 shrink-0"
                    />
                    <span>{t('server.not_jmap_confirm')}</span>
                  </label>
                </Notice>
              ) : (
                <Notice tone="error" title={probe.message} />
              )
            )}
            {isInsecureHttpUrl(config.jmapServerUrl) && (
              <Notice tone="warning" title={t('server.http_title')}>
                {t.rich('server.http_body', { https: 'https://', code })}
              </Notice>
            )}
            {isPrivateOrLocalHostUrl(config.jmapServerUrl) && (
              <Notice tone="warning" title={t('server.local_title')}>
                {t.rich('server.local_body', { example: 'https://mail.example.com', code })}
              </Notice>
            )}
          </>
        }
      >
        <div className="flex gap-2">
          <Input
            value={config.jmapServerUrl}
            onChange={(v) => {
              setConfig({ ...config, jmapServerUrl: v });
              // Any URL change invalidates the previous probe result.
              if (probe && probe.url !== v) {
                setProbe(null);
                setConfirmedNonJmap(false);
              }
            }}
            required
            placeholder="https://"
            type="url"
          />
          <button
            type="button"
            onClick={() => { void testJmap(); }}
            disabled={!config.jmapServerUrl || probing}
            className="px-3 py-2 text-sm border border-border rounded-md hover:bg-muted disabled:opacity-50"
          >
            {probing ? t('server.testing') : t('server.test')}
          </button>
        </div>
      </Field>

      {/* Additional servers (optional) */}
      <div className="border-y border-border py-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-sm font-medium">{t('server.additional_title')}</div>
            <p className="text-xs text-muted-foreground mt-0.5">
              {t('server.additional_hint')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowAdditional((v) => !v)}
            className="text-xs underline text-muted-foreground hover:text-foreground shrink-0"
          >
            {showAdditional ? t('hide') : config.jmapServers.length > 0 ? t('server.additional_show', { count: config.jmapServers.length }) : t('server.add')}
          </button>
        </div>

        {showAdditional && (
          <div className="mt-3 space-y-3">
            {config.jmapServers.map((row, i) => (
              <div key={i} className="space-y-2 border-t border-border pt-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-muted-foreground">{t('server.row_title', { index: i + 1 })}</span>
                  <button
                    type="button"
                    onClick={() => removeRow(i)}
                    className="text-xs text-destructive hover:underline"
                  >
                    {t('remove')}
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Field label={t('server.id_label')} hint={t('server.id_hint')}>
                    <Input value={row.id} onChange={(v) => updateRow(i, { id: v })} placeholder="eu-1" required />
                  </Field>
                  <Field label={t('server.label_label')} hint={t('server.label_hint')}>
                    <Input value={row.label} onChange={(v) => updateRow(i, { label: v })} placeholder="Europe (primary)" />
                  </Field>
                </div>
                <Field label={t('server.row_url')}>
                  <Input value={row.url} onChange={(v) => updateRow(i, { url: v })} placeholder="https://" type="url" required />
                </Field>
                <Field label={t('server.domains_label')} hint={t('server.domains_hint')}>
                  <Input value={row.domains} onChange={(v) => updateRow(i, { domains: v })} placeholder="example.com, mail.example.com" />
                </Field>
              </div>
            ))}

            <button
              type="button"
              onClick={addRow}
              className="w-full px-3 py-2 text-sm border border-dashed border-border rounded-md hover:bg-muted text-muted-foreground hover:text-foreground"
            >
              + {t('server.add_server')}
            </button>

            {config.jmapServers.length > 0 && (
              <Toggle
                checked={config.jmapServerAutoPickByDomain}
                onChange={(v) => setConfig({ ...config, jmapServerAutoPickByDomain: v })}
                label={t('server.auto_pick')}
                hint={t('server.auto_pick_hint')}
              />
            )}

            {showRowErrors && hasRowErrors && (
              <ul className="text-xs text-destructive list-disc ps-5 space-y-0.5">
                {rowErrors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <Toggle
        checked={config.stalwartFeaturesEnabled}
        onChange={(v) => setConfig({ ...config, stalwartFeaturesEnabled: v })}
        label={t('server.stalwart')}
        hint={t('server.stalwart_hint')}
      />

      <Footer>
        <PrimaryButton
          type="submit"
          disabled={
            submitting ||
            !config.jmapServerUrl ||
            (showRowErrors && hasRowErrors) ||
            // Once probed, gate the button on the result so the user gets a
            // visual signal rather than a silent no-op when clicking Next.
            (probe?.url === config.jmapServerUrl &&
              ((probe.status === 'reachable_no_jmap' && !confirmedNonJmap) ||
                probe.status === 'invalid_url' ||
                probe.status === 'unreachable'))
          }
        >
          {submitting ? t('saving') : probing ? t('server.testing') : t('next')}
        </PrimaryButton>
      </Footer>
    </form>
  );
}

const PROBE_FAILURES = ['dns', 'refused', 'refused_local', 'timeout', 'tls', 'port', 'redirect'] as const;

/** Why the connection test failed and what to fix, from the probe's reason. */
function unreachableMessage(data: { reason?: unknown; host?: unknown }, t: SetupT): string {
  const reason = PROBE_FAILURES.find((r) => r === data.reason);
  if (!reason || typeof data.host !== 'string') return t('server.probe_unreachable');
  return t(`server.unreachable_${reason}`, { host: data.host });
}
