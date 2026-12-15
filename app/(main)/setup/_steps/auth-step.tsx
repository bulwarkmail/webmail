'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Check, Copy } from '@/components/icons';
import { defaultLocale, locales } from '@/i18n/routing';
import { oauthCallbackUri } from '@/lib/oauth/callback-uri';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import type { WizardConfig } from '@/lib/setup/wizard-config';
import { StepHeader, Field, Input, Toggle, Footer, PrimaryButton, SecondaryButton } from '../_wizard-ui';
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
        {shown.map((l) => <RedirectUriLine key={l} uri={oauthCallbackUri(origin, l)} />)}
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

function RedirectUriLine({ uri }: { uri: string }) {
  const t = useTranslations('setup');
  const textRef = useRef<HTMLElement>(null);
  const { copied, copy: copyText } = useCopyToClipboard();
  const [failed, setFailed] = useState(false);
  const status = copied ? 'copied' : failed ? 'failed' : null;
  async function copy() {
    if (await copyText(uri)) {
      setFailed(false);
      return;
    }
    // No clipboard over plain HTTP: select the line so Ctrl+C copies it.
    const node = textRef.current;
    const selection = window.getSelection();
    if (node && selection) {
      const range = document.createRange();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    setFailed(true);
  }
  const Icon = status === 'copied' ? Check : Copy;
  return (
    <li>
      <div className="flex items-center gap-2">
        <code ref={textRef} dir="ltr" className="min-w-0 flex-1 break-all font-mono text-xs text-foreground">{uri}</code>
        <button
          type="button"
          onClick={() => void copy()}
          aria-label={t('auth.copy_uri', { uri })}
          title={t('auth.copy')}
          className="-mr-2 shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Icon className={'h-4 w-4 ' + (status === 'copied' ? 'text-success' : '')} aria-hidden="true" />
        </button>
      </div>
      <span role="status" className={status === 'failed' ? 'block text-xs text-destructive' : 'sr-only'}>
        {status === 'copied' ? t('auth.copied') : status === 'failed' ? t('auth.copy_failed') : ''}
      </span>
    </li>
  );
}
