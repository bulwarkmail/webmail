'use client';

import { useTranslations } from 'next-intl';
import { AlertTriangle } from '@/components/icons';
import { getPathPrefix } from '@/lib/browser-navigation';
import { SETUP_STEPS } from '@/lib/setup/steps';
import { CenteredCard } from './_wizard-ui';


export function Header() {
  const t = useTranslations('setup');
  return <h1 className="text-2xl font-semibold">{t('title')}</h1>;
}

/** The steps as bars with their names; the current one is named in bold. */
export function ProgressBar({ stepIndex, withSignIn = true }: { stepIndex: number; withSignIn?: boolean }) {
  const t = useTranslations('setup');
  return (
    <ol className={`mt-5 grid gap-1.5 text-xs ${withSignIn ? 'grid-cols-3' : 'grid-cols-2'}`}>
      {SETUP_STEPS.map((step, i) => (withSignIn || step.id !== 'auth') && (
        <li key={step.id} className="min-w-0" aria-current={i === stepIndex ? 'step' : undefined}>
          <div className={'h-1 rounded-full ' + (i < stepIndex ? 'bg-primary' : i === stepIndex ? 'bg-primary/60' : 'bg-muted')} />
          <div className={'mt-1.5 truncate ' + (i === stepIndex ? 'font-medium text-foreground' : 'text-muted-foreground')}>
            {t(`steps.${step.id}`)}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function CompletedScreen({ adminSignedIn }: { adminSignedIn: boolean }) {
  const t = useTranslations('setup');
  return (
    <CenteredCard>
      <h1 className="text-xl font-semibold">{t('done.title')}</h1>
      <p className="text-sm text-muted-foreground mt-2">
        {t('done.body', { appName: 'Bulwark Webmail' })}
      </p>
      <div className="mt-6 space-y-2">
        <a
          href={`${getPathPrefix()}/`}
          className="block w-full rounded-md bg-primary text-primary-foreground text-center px-4 py-2.5 text-sm font-medium hover:bg-primary/90"
        >
          {t('done.webmail_login')}
        </a>
        {/* The finish signed the admin in: the dashboard opens without the password. */}
        <a
          href={`${getPathPrefix()}${adminSignedIn ? '/admin' : '/admin/login'}`}
          className="block w-full rounded-md border border-border text-center px-4 py-2.5 text-sm font-medium hover:bg-muted"
        >
          {t(adminSignedIn ? 'done.open_admin' : 'done.admin_sign_in')}
        </a>
      </div>
    </CenteredCard>
  );
}

export function InsecureContextScreen({ onContinue }: { onContinue: () => void }) {
  const t = useTranslations('setup');
  return (
    <CenteredCard>
      <h1 className="flex items-start gap-2 text-xl font-semibold">
        <AlertTriangle className="mt-1 h-5 w-5 shrink-0 text-warning" aria-hidden="true" />
        {t('insecure.title')}
      </h1>
      <p className="text-sm text-muted-foreground mt-2 leading-relaxed">
        {t('insecure.body')}
      </p>
      <div className="mt-6 space-y-2">
        <a
          href={`https://${window.location.host}${window.location.pathname}${window.location.search}`}
          className="block w-full rounded-md bg-primary text-primary-foreground text-center px-4 py-2.5 text-sm font-medium hover:bg-primary/90"
        >
          {t('insecure.try_https')}
        </a>
        <button
          type="button"
          onClick={onContinue}
          className="block w-full rounded-md border border-border text-center px-4 py-2.5 text-sm font-medium hover:bg-muted"
        >
          {t('insecure.continue_http')}
        </button>
      </div>
    </CenteredCard>
  );
}

export function AlreadyConfiguredScreen() {
  const t = useTranslations('setup');
  return (
    <CenteredCard>
      <h1 className="text-xl font-semibold">{t('already.title')}</h1>
      <p className="text-sm text-muted-foreground mt-2">
        {t('already.body', { appName: 'Bulwark Webmail' })}
      </p>
      <div className="mt-6 space-y-2">
        <a
          href={`${getPathPrefix()}/`}
          className="block w-full rounded-md bg-primary text-primary-foreground text-center px-4 py-2.5 text-sm font-medium hover:bg-primary/90"
        >
          {t('done.webmail_login')}
        </a>
        <a
          href={`${getPathPrefix()}/admin/login`}
          className="block w-full rounded-md border border-border text-center px-4 py-2.5 text-sm font-medium hover:bg-muted"
        >
          {t('done.admin_sign_in')}
        </a>
      </div>
    </CenteredCard>
  );
}
