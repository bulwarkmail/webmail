'use client';

import { useEffect, useId, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Check, ChevronDown } from '@/components/icons';
import { apiFetch } from '@/lib/browser-navigation';
import { type WizardConfig, EMPTY_CONFIG, MIN_SESSION_SECRET_LENGTH, hasAnyBranding, generateSessionSecret, brandingValues } from '@/lib/setup/wizard-config';
import { type SetupT, friendlyError, humanError, code, StepHeader, Field, Notice, Input, Select, Toggle, Footer, PrimaryButton, SecondaryButton, MoreSection } from '../_wizard-ui';
import type { StepProps } from './step-content';
import { BrandingSettings } from './branding';

/** The line under "More settings": what the folded settings are set to. */
function moreSettingsSummary(config: WizardConfig, ownSecret: boolean, lockConfig: boolean, t: SetupT): string {
  const parts = [
    ownSecret ? t('more.secret_own') : t('security.generated'),
    t('more.logs', { format: config.logFormat, level: config.logLevel }),
    hasAnyBranding(config) || config.appName.trim() !== EMPTY_CONFIG.appName ? t('more.branding_custom') : t('more.branding_default'),
  ];
  if (!config.settingsSyncEnabled) parts.push(t('more.sync_off'));
  if (config.telemetryEnabled) parts.push(t('more.telemetry_on'));
  if (lockConfig) parts.push(t('more.locked'));
  return parts.join(', ');
}

export function PasswordStep({
  config,
  setConfig,
  saveStep,
  onSessionExpired,
  onBack,
  onFinish,
}: Pick<StepProps, 'config' | 'setConfig' | 'saveStep' | 'onSessionExpired' | 'onBack' | 'onFinish'>) {
  const t = useTranslations('setup');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirm, setAdminConfirm] = useState('');
  const [lockConfig, setLockConfig] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // Pasted or typed by the admin, rather than generated here.
  const [ownSecret, setOwnSecret] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const moreId = useId();

  // The recommended path needs no click: a secret is there from the start.
  useEffect(() => {
    if (!config.sessionSecret) {
      setConfig((prev) => ({ ...prev, sessionSecret: generateSessionSecret() }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handle(e: FormEvent) {
    e.preventDefault();
    setLocalError(null);
    if (adminPassword.length < 8) {
      setLocalError(t('review.too_short'));
      return;
    }
    if (adminPassword !== adminConfirm) {
      setLocalError(t('review.mismatch'));
      return;
    }
    if (config.sessionSecret.length < MIN_SESSION_SECRET_LENGTH) {
      setMoreOpen(true);
      setLocalError(t('more.secret_too_short', { count: MIN_SESSION_SECRET_LENGTH }));
      return;
    }
    setSubmitting(true);
    try {
      // The folded settings, each saved as the step it used to be. The
      // telemetry consent goes to the telemetry state, not the config.
      const sections: { title: string; step: string; values: Record<string, unknown> }[] = [
        {
          title: t('security.title'),
          step: 'security',
          values: {
            sessionSecret: config.sessionSecret,
            settingsSyncEnabled: config.settingsSyncEnabled,
            telemetryConsent: config.telemetryEnabled ? 'on' : 'off',
          },
        },
        { title: t('logging.title'), step: 'logging', values: { logFormat: config.logFormat, logLevel: config.logLevel } },
        { title: t('branding.title'), step: 'branding', values: brandingValues(config) },
        { title: t('branding.title'), step: 'server', values: { appName: config.appName.trim() || EMPTY_CONFIG.appName } },
      ];
      for (const section of sections) {
        try {
          await saveStep(section.step, section.values);
        } catch (err) {
          const message = humanError(err, t);
          setMoreOpen(true);
          setLocalError(t('more.save_failed', { section: section.title, reason: friendlyError(message, t) }));
          onSessionExpired(message);
          return;
        }
      }
      const res = await apiFetch('/api/setup/finish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adminPassword, lockConfig }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const message = data.error ?? t('errors.finish_failed', { status: res.status });
        setLocalError(friendlyError(message, t));
        onSessionExpired(message);
        return;
      }
      const data = await res.json().catch(() => ({}));
      onFinish(data?.signedIn === true);
    } catch (err) {
      setLocalError(humanError(err, t));
    } finally {
      setSubmitting(false);
    }
  }

  const passwordsMatch = adminConfirm.length > 0 && adminPassword === adminConfirm;
  const passwordTooShort = adminPassword.length > 0 && adminPassword.length < 8;
  const canSubmit = !submitting && adminPassword.length >= 8 && passwordsMatch;

  return (
    <form onSubmit={handle} className="space-y-4">
      <StepHeader title={t('review.password_title')} subtitle={t.rich('review.password_hint', { path: '/admin', code })} />
      <Field label={t('review.new_password')} after={passwordTooShort ? <Notice tone="warning" title={t('review.too_short')} /> : null}>
        <Input value={adminPassword} onChange={setAdminPassword} type="password" required autoFocus />
      </Field>
      <Field
        label={t('review.confirm')}
        after={
          adminConfirm.length > 0 && !passwordsMatch ? (
            <Notice tone="error" title={t('review.mismatch')} />
          ) : passwordsMatch && adminPassword.length >= 8 ? (
            <Notice tone="success" title={t('review.looks_good')} />
          ) : null
        }
      >
        <Input value={adminConfirm} onChange={setAdminConfirm} type="password" required />
      </Field>

      {/* Everything nearly everyone leaves at its default, with the defaults spelled out. */}
      <div className="mt-8 border-y border-border">
        <button
          type="button"
          onClick={() => setMoreOpen((v) => !v)}
          aria-expanded={moreOpen}
          aria-controls={moreId}
          className="flex w-full items-center justify-between gap-4 py-3.5 text-start"
        >
          <span className="min-w-0">
            <span className="block text-sm font-medium">{t('more.title')}</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">{moreSettingsSummary(config, ownSecret, lockConfig, t)}</span>
          </span>
          <ChevronDown className={'h-4 w-4 shrink-0 text-muted-foreground ' + (moreOpen ? 'rotate-180' : '')} aria-hidden="true" />
        </button>
        {moreOpen && (
          <div id={moreId} className="space-y-8 pb-6 pt-2">
            <SessionSettings config={config} setConfig={setConfig} ownSecret={ownSecret} onOwnSecret={setOwnSecret} />
            <MoreSection title={t('logging.title')} subtitle={t('logging.subtitle')}>
              <Field label={t('logging.format')}>
                <Select
                  value={config.logFormat}
                  onChange={(v) => setConfig({ ...config, logFormat: v as WizardConfig['logFormat'] })}
                  options={[
                    { value: 'text', label: t('logging.format_text') },
                    { value: 'json', label: t('logging.format_json') },
                  ]}
                />
              </Field>
              <Field label={t('logging.level')}>
                <Select
                  value={config.logLevel}
                  onChange={(v) => setConfig({ ...config, logLevel: v as WizardConfig['logLevel'] })}
                  options={[
                    { value: 'error', label: 'error' },
                    { value: 'warn', label: 'warn' },
                    { value: 'info', label: t('logging.level_info') },
                    { value: 'debug', label: 'debug' },
                  ]}
                />
              </Field>
            </MoreSection>
            <BrandingSettings config={config} setConfig={setConfig} />
            <MoreSection title={t('review.advanced')}>
              <Toggle checked={lockConfig} onChange={setLockConfig} label={t('review.lock')} hint={t('review.lock_hint')} />
            </MoreSection>
          </div>
        )}
      </div>

      {localError && <Notice tone="error" title={localError} />}

      <Footer>
        <SecondaryButton onClick={onBack} disabled={submitting}>{t('back')}</SecondaryButton>
        <PrimaryButton type="submit" disabled={!canSubmit}>
          {submitting ? t('review.applying') : t('review.finish')}
        </PrimaryButton>
      </Footer>
    </form>
  );
}

/** The session secret, settings sync and the usage stats. */
function SessionSettings({
  config,
  setConfig,
  ownSecret,
  onOwnSecret,
}: Pick<StepProps, 'config' | 'setConfig'> & { ownSecret: boolean; onOwnSecret: (own: boolean) => void }) {
  const t = useTranslations('setup');
  const [reveal, setReveal] = useState(false);
  const [customize, setCustomize] = useState(false);
  return (
    <MoreSection title={t('security.title')} subtitle={t('security.subtitle')}>
      {/* A row like the toggles below it, with a check where they have a box. */}
      <div className="flex items-start gap-3">
        <Check className="mt-1 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium">{ownSecret ? t('more.secret_own') : t('security.generated')}</div>
          {!ownSecret && <div className="text-xs text-muted-foreground mt-0.5">{t('security.generated_hint')}</div>}
        </div>
        <button
          type="button"
          onClick={() => setCustomize((v) => !v)}
          aria-expanded={customize}
          className="text-xs underline text-muted-foreground hover:text-foreground shrink-0 mt-0.5"
        >
          {customize ? t('hide') : t('security.customize')}
        </button>
      </div>

      {customize && (
        <Field label={t('security.secret_label')} hint={t('security.secret_hint')}>
          <div className="flex gap-2">
            <Input
              value={config.sessionSecret}
              onChange={(v) => {
                setConfig({ ...config, sessionSecret: v });
                onOwnSecret(true);
              }}
              type={reveal ? 'text' : 'password'}
            />
            <button
              type="button"
              onClick={() => setReveal((v) => !v)}
              className="px-3 py-2 text-sm border border-border rounded-md hover:bg-muted"
            >
              {reveal ? t('hide') : t('show')}
            </button>
            <button
              type="button"
              onClick={() => {
                setConfig({ ...config, sessionSecret: generateSessionSecret() });
                onOwnSecret(false);
              }}
              className="px-3 py-2 text-sm border border-border rounded-md hover:bg-muted"
            >
              {t('security.regenerate')}
            </button>
          </div>
        </Field>
      )}

      <Toggle
        checked={config.settingsSyncEnabled}
        onChange={(v) => setConfig({ ...config, settingsSyncEnabled: v })}
        label={t('security.sync')}
        hint={t('security.sync_hint')}
        disabled={!config.sessionSecret}
      />
      <Toggle
        checked={config.telemetryEnabled}
        onChange={(v) => setConfig({ ...config, telemetryEnabled: v })}
        label={t('security.telemetry')}
        hint={t('security.telemetry_hint')}
      />
    </MoreSection>
  );
}
