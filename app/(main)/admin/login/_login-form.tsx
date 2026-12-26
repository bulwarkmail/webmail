'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { AlertCircle, UserShield } from '@/components/icons';
import { useConfig } from '@/hooks/use-config';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { getAccountSlotsActiveFirst } from '@/lib/auth/active-account-slot';
import { parkRedirectAfterLogin } from '@/lib/auth/parked-sign-in';
import { ADMIN_SSO_ATTEMPT_KEY } from '@/lib/admin/sso-attempt';
import { apiFetch, getPathPrefix, toRouterPath, withBasePath } from '@/lib/browser-navigation';
import { flushComposers } from '@/lib/compose-flush-registry';
import { adminUrl } from '@/hooks/use-admin-navigation';
import { safeAdminNext } from '@/lib/connector/admin-next';
import { cn } from '@/lib/cn';

interface Props {
  /** The admin password opens the dashboard. */
  passwordLogin: boolean;
  /** A mail account signed in through the identity provider can open it. */
  sso: boolean;
  /** The account that just signed in through the provider is no admin here. */
  denied?: boolean;
  /** In a tab of the Pro shell: the console takes over there once the password was right. */
  onSignedIn?: () => void;
}

/** How long leaving for the provider waits for the open composers to save. */
const LEAVE_FLUSH_MS = 5000;

const buttonClass = 'w-full h-10 rounded-md font-medium text-sm disabled:opacity-50 disabled:pointer-events-none transition-all duration-200';
const primaryButton = 'bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm';
const secondaryButton = 'border border-input bg-background text-foreground hover:bg-accent';

/** Where signing in leads: the admin page that was asked for, else the overview. In a tab that is the tab's page. */
function nextAdminPath(inTab: boolean): string {
  if (!inTab) return safeAdminNext(new URLSearchParams(window.location.search).get('next')) ?? '/admin';
  const url = adminUrl();
  return safeAdminNext(toRouterPath(`${url.pathname}${url.search}`)) ?? '/admin';
}

export function AdminLoginForm({ passwordLogin, sso, denied = false, onSignedIn }: Props) {
  const router = useRouter();
  const locale = useLocale();
  const t = useTranslations('admin.login');
  // The webmail's own sign-in words where they are the same.
  const tLogin = useTranslations('login');
  const tLimits = useTranslations('session_limits');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(denied ? t('denied') : '');
  const [loading, setLoading] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const { loginLogoLightUrl, loginLogoDarkUrl } = useConfig();
  // Both logos, picked by CSS: the server can't know the theme, and a logo
  // chosen from the theme store swaps after the first paint.
  const logoLight = withBasePath(loginLogoLightUrl || loginLogoDarkUrl);
  const logoDark = withBasePath(loginLogoDarkUrl || loginLogoLightUrl);

  useDocumentTitle(t('document_title'), { showAccount: false });

  // An attempt that never came back (the provider page was left) is over.
  useEffect(() => {
    try { sessionStorage.removeItem(ADMIN_SSO_ATTEMPT_KEY); } catch { /* sessionStorage unavailable */ }
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const res = await apiFetch('/api/admin/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.error || t('failed'));
        return;
      }

      // A connector link to an admin page parks its destination in ?next=
      // so logging in lands on the page that was clicked, not the overview.
      // safeAdminNext() is the gate: it is the only path here that comes out
      // of a URL rather than out of a fixed template. A version pick (an
      // install link to one version of an extension) rides in its query.
      if (onSignedIn) onSignedIn();
      else router.push(nextAdminPath(false));
    } catch {
      setError(t('network_error'));
    } finally {
      setLoading(false);
    }
  }

  /**
   * Signs in to the webmail through the identity provider and comes back:
   * the dashboard then opens for that account, as it does for an admin who
   * was signed in already. The login page starts the provider sign-in for
   * ?sso=1, and returns to the path parked for it.
   */
  async function handleSso() {
    setLeaving(true);
    // The tabs beside this one go with the page: what is being written is saved first.
    if (onSignedIn) {
      const saved = await flushComposers(LEAVE_FLUSH_MS);
      if (saved.failed > 0 || saved.timedOut) {
        setError(tLimits('drafts_not_saved'));
        setLeaving(false);
        return;
      }
    }
    const prefix = getPathPrefix();
    try {
      parkRedirectAfterLogin(`${prefix}${nextAdminPath(!!onSignedIn)}`);
      sessionStorage.setItem(ADMIN_SSO_ATTEMPT_KEY, '1');
    } catch { /* sessionStorage unavailable: the sign-in lands in the mailbox */ }
    // Next to an account that is signed in already, this one is added.
    const addAccount = getAccountSlotsActiveFirst().length > 0 ? '&mode=add-account' : '';
    window.location.assign(`${prefix}/${locale}/login?sso=1${addAccount}`);
  }

  return (
    <div className={cn('flex items-center justify-center bg-background px-4', onSignedIn ? 'h-full overflow-y-auto' : 'min-h-screen')}>
      <div className="w-full max-w-sm">
        <div className="flex flex-col items-center mb-8">
          {logoLight ? (
            <>
              <img src={logoLight} alt="" className="h-12 object-contain mb-4 dark:hidden" />
              <img src={logoDark} alt="" className="h-12 object-contain mb-4 hidden dark:block" />
            </>
          ) : (
            <div className="w-12 h-12 rounded-xl bg-primary/10 flex items-center justify-center mb-4">
              <UserShield className="w-6 h-6 text-primary" />
            </div>
          )}
          <h1 className="text-xl font-semibold text-foreground">{t('title')}</h1>
          <p className="text-sm text-muted-foreground mt-1 text-center">
            {passwordLogin && !sso
              ? t('subtitle_password')
              : sso
                ? t('subtitle_sso')
                : t('subtitle_webmail')}
          </p>
        </div>

        <div className="space-y-4">
          {error && (
            <div role="alert" className="flex items-start gap-2 text-sm text-destructive bg-destructive/10 rounded-md px-3 py-2">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
              <span id="admin-login-error">{error}</span>
            </div>
          )}

          {sso && (
            <button type="button" onClick={() => void handleSso()} disabled={leaving} className={cn(buttonClass, primaryButton)}>
              {tLogin('sign_in_sso')}
            </button>
          )}

          {passwordLogin && (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label htmlFor="password" className="block text-sm font-medium text-foreground mb-1.5">
                  {sso ? t('admin_password') : tLogin('password_label')}
                </label>
                <input
                  id="password"
                  type="password"
                  dir="ltr"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground transition-all duration-200 placeholder:text-muted-foreground hover:border-muted-foreground focus-visible:outline-hidden focus-visible:border-ring rtl:text-right"
                  placeholder={t('password_placeholder')}
                  required
                  autoFocus={!sso}
                  autoComplete="current-password"
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? 'admin-login-error' : undefined}
                />
              </div>

              <button
                type="submit"
                disabled={loading || !password}
                className={cn(buttonClass, sso ? secondaryButton : primaryButton)}
              >
                {loading ? tLogin('signing_in') : sso ? t('sign_in_password') : tLogin('sign_in')}
              </button>
            </form>
          )}

          {!sso && !passwordLogin && (
            <a href={withBasePath('/')} className={cn(buttonClass, primaryButton, 'flex items-center justify-center')}>
              {t('open_webmail')}
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
