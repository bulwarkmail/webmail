'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { defaultLocale, locales } from '@/i18n/routing';
import { oauthCallbackUri } from '@/lib/oauth/callback-uri';
import type { WizardConfig } from '@/lib/setup/wizard-config';
import { StepHeader, Field, Input, Toggle, Footer, PrimaryButton, SecondaryButton } from '../_wizard-ui';
import { CopyLine } from '../_copy-line';
import type { StepProps } from './step-content';


export function AuthStep({ config, setConfig, onNext, onBack }: Pick<StepProps, 'config' | 'setConfig' | 'onNext' | 'onBack'>) {
  const t = useTranslations('setup');
  const [submitting, setSubmitting] = useState(false);

  async function handle(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const values: Partial<WizardConfig> = { oauthEnabled: config.oauthEnabled };
      if (config.oauthEnabled) {
        values.oauthOnly = config.oauthOnly;
        values.oauthClientId = config.oauthClientId;
        values.oauthIssuerUrl = config.oauthIssuerUrl;
        if (config.oauthClientSecret) {
          values.oauthClientSecret = config.oauthClientSecret;
        }
      }
      await onNext('auth', values);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handle} className="space-y-4">
      <StepHeader title={t('steps.auth')} subtitle={t('auth.subtitle')} />
      <Toggle
        checked={config.oauthEnabled}
        onChange={(v) => setConfig({ ...config, oauthEnabled: v })}
        label={t('auth.oauth')}
      />
      {config.oauthEnabled && (
        <>
          <Toggle
            checked={config.oauthOnly}
            onChange={(v) => setConfig({ ...config, oauthOnly: v })}
            label={t('auth.oauth_only')}
          />
          <RedirectUris />
          <Field label={t('auth.client_id')}>
            <Input value={config.oauthClientId} onChange={(v) => setConfig({ ...config, oauthClientId: v })} required />
          </Field>
          <Field label={t('auth.client_secret')} hint={t('auth.client_secret_hint')}>
            <Input
              value={config.oauthClientSecret}
              onChange={(v) => setConfig({ ...config, oauthClientSecret: v })}
              type="password"
              placeholder={t('auth.client_secret_placeholder')}
            />
          </Field>
          <Field label={t('auth.issuer')} hint={t('auth.issuer_hint')}>
            <Input value={config.oauthIssuerUrl} onChange={(v) => setConfig({ ...config, oauthIssuerUrl: v })} type="url" />
          </Field>
        </>
      )}
      <Footer>
        <SecondaryButton onClick={onBack}>{t('back')}</SecondaryButton>
        <PrimaryButton type="submit" disabled={submitting}>
          {submitting ? t('saving') : t('next')}
        </PrimaryButton>
      </Footer>
    </form>
  );
}

/**
 * The redirect URIs to register at the identity provider, for this origin.
 * The sign-in puts the user's language in the path, so there is one per
 * locale: the default one and the wizard's own show, the rest on request.
 */
function RedirectUris() {
  const t = useTranslations('setup');
  const locale = useLocale();
  const [origin, setOrigin] = useState('');
  const [showAll, setShowAll] = useState(false);
  useEffect(() => setOrigin(window.location.origin), []);
  if (!origin) return null;
  const first = [...new Set([defaultLocale, locale])].filter((l) => (locales as readonly string[]).includes(l));
  const shown = showAll ? [...first, ...locales.filter((l) => !first.includes(l))] : first;
  return (
    <div>
      <p className="text-sm font-medium mb-1">{t('auth.redirect_uris')}</p>
      <ul className="space-y-0.5">
        {shown.map((l) => <li key={l}><CopyLine text={oauthCallbackUri(origin, l)} /></li>)}
      </ul>
      <p className="text-xs text-muted-foreground mt-1">
        {t('auth.redirect_uris_hint')}
        {!showAll && (
          <>
            {' '}
            <button type="button" onClick={() => setShowAll(true)} className="underline hover:text-foreground">
              {t('auth.redirect_uris_show_all', { count: locales.length })}
            </button>
          </>
        )}
      </p>
    </div>
  );
}
