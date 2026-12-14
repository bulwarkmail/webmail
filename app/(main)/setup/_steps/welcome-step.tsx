'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Field, Input, Footer, PrimaryButton } from '../_wizard-ui';


export function WelcomeStep({ tokenFromUrl, onSubmit }: { tokenFromUrl: string; onSubmit: (t: string) => Promise<void> }) {
  const t = useTranslations('setup');
  const [token, setToken] = useState(tokenFromUrl);
  const [submitting, setSubmitting] = useState(false);

  // Auto-submit if token came in via URL.
  useEffect(() => {
    if (tokenFromUrl && !submitting) {
      setToken(tokenFromUrl);
      setSubmitting(true);
      onSubmit(tokenFromUrl).finally(() => setSubmitting(false));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokenFromUrl]);

  async function handle(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await onSubmit(token.trim());
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handle} className="space-y-4">
      <h2 className="text-lg font-semibold">{t('welcome.title')}</h2>
      <p className="text-sm text-muted-foreground">
        {t('welcome.body')}
      </p>
      <Field label={t('welcome.token_label')}>
        <Input value={token} onChange={(v) => setToken(v)} autoFocus required placeholder={t('welcome.token_placeholder')} />
      </Field>
      <Footer>
        <PrimaryButton type="submit" disabled={submitting || !token.trim()}>
          {submitting ? t('welcome.verifying') : t('welcome.continue')}
        </PrimaryButton>
      </Footer>
    </form>
  );
}
