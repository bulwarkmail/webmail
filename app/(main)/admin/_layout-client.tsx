'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { getAccountSlotsActiveFirst } from '@/lib/auth/active-account-slot';
import { onAccountSignedOut } from '@/lib/auth/account-signed-out';
import { apiFetch } from '@/lib/browser-navigation';
import { cn } from '@/lib/cn';
import { isEmbedded } from '@/lib/iframe-bridge';
import { useAdminUnsavedStore } from '@/stores/admin-unsaved-store';
import { AdminShell } from '@/components/admin/admin-shell';
import { AdminContentSkeleton } from '@/components/boot-skeleton/admin-skeleton';
import { adminUrl, setAdminRouter, useAdminPathname } from '@/hooks/use-admin-navigation';
import { UnsavedChangesGuard } from './_unsaved-changes-guard';
import { useTakenOverByTabs } from './_tabs-takeover';
import { AdminLoginForm } from './login/_login-form';
import { ProSkeleton } from '@/components/boot-skeleton/pro-skeleton';
import { useSkeletonLabels } from '@/components/boot-skeleton/use-skeleton-labels';
import { ToastContainer } from '@/components/ui/toast';
import { ADMIN_SSO_ATTEMPT_KEY } from '@/lib/admin/sso-attempt';
import { takeNotice } from '@/lib/stored-record';
import { endAdminSession, signInAsStalwartAdmin } from '@/lib/admin/stalwart-sign-in';
import { useAccountStore } from '@/stores/account-store';
import { toast, useToastStore } from '@/stores/toast-store';
import dynamic from 'next/dynamic';

const DelegatedConsole = dynamic(() => import('./_pages/delegated-console').then(m => m.DelegatedConsole));

const noChange = () => () => {};

const accountInSlot = (slot: number | null | undefined) => useAccountStore.getState().accounts.find((account) => account.cookieSlot === slot)?.id ?? null;

/** The app's toasts, which the admin reports its results in (R9). */
function AdminToasts() {
  const toasts = useToastStore((s) => s.toasts);
  const removeToast = useToastStore((s) => s.removeToast);
  return <ToastContainer toasts={toasts} onClose={removeToast} />;
}

/**
 * Whether the browser is back from "Sign in with SSO" on the admin sign-in
 * page, and forgets it: the attempt ends here either way.
 */
function takeSsoAttempt(): boolean {
  return takeNotice(ADMIN_SSO_ATTEMPT_KEY);
}

/**
 * Gates the admin panel behind the admin session and draws its shell. The
 * pages themselves are one route (./[[...segments]]) and switch through
 * history.pushState, so this layout stays mounted across them.
 *
 * `onClose`: the console is a tab of the Pro shell (./_tab.tsx). It has its
 * sign-in form there, and closes where the page goes elsewhere: without the
 * right to it, and after signing out of it.
 */
export function AdminLayoutClient({ children, onClose }: { children: React.ReactNode; onClose?: () => void }) {
  const inTab = !!onClose;
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  const router = useRouter();
  const pathname = useAdminPathname();
  const t = useTranslations('admin.shell');
  const tLogin = useTranslations('admin.login');
  const tWindow = useTranslations('pwaWindows');
  const requestLeave = useAdminUnsavedStore((s) => s.requestLeave);
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [serverTime, setServerTime] = useState<number>();
  const [expires, setExpires] = useState<number>();
  const [permissions, setPermissions] = useState<string[]>();
  // The mail account the session came with; null for one opened with the admin password.
  const [owner, setOwner] = useState<string | null>(null);
  // Why admin access could not be checked: the server's or the browser's own
  // message, else the HTTP status of a failed automatic sign-in.
  const [authError, setAuthError] = useState<{ message?: string; status?: number } | null>(null);
  const [isStalwartAutoLogin, setIsStalwartAutoLogin] = useState(false);
  const [configReadOnly, setConfigReadOnly] = useState(false);
  // In a tab: what the sign-in form there offers.
  const [signIn, setSignIn] = useState<{ passwordLogin: boolean; sso: boolean } | null>(null);
  const { label: skeletonLabel } = useSkeletonLabels();
  // A page of another site has the webmail in it: the console only opens in a window of its own.
  const embedded = useSyncExternalStore(noChange, isEmbedded, () => false);
  const takenOver = useTakenOverByTabs(!inTab && !embedded && pathname !== '/admin/login', authenticated === true);

  useEffect(() => {
    if (inTab) return;
    setAdminRouter(router);
    return () => setAdminRouter(null);
  }, [router, inTab]);

  /** In a tab: asks again who may open the console, as a new visit does. */
  const checkAgain = useCallback(() => {
    setSignIn(null);
    setPermissions(undefined);
    setAuthError(null);
    setOwner(null);
    setAuthenticated(null);
  }, []);

  // The tab goes with that account, whichever window signs it out. Before the
  // page shows: signed out right then, the tab would stay.
  useLayoutEffect(() => {
    if (!inTab || !owner) return;
    return onAccountSignedOut(owner, () => close.current?.());
  }, [inTab, owner]);

  useEffect(() => {
    if (pathname === '/admin/login') {
      setAuthenticated(null);
      setPermissions(undefined);
      setExpires(undefined);
      setServerTime(undefined);
      setAuthError(null);
      return;
    }
    // One check per visit, not one per page: the pages switch without a
    // route change, and the session does not change with them.
    if (authenticated === true || signIn || isEmbedded()) return;
    let cancelled = false;

    async function checkAuth() {
      try {
        // The sidebar shows the console when any login is a Stalwart admin,
        // so ask each login, the open one first, until one may sign in here
        // (#1532). The admin session itself belongs to no login.
        const slots = getAccountSlotsActiveFirst();
        let jmapHeaders: Record<string, string> = {};
        let adminSlot: number | null = null;
        let stalwartAdmin = false;
        let data: { enabled?: boolean; authenticated?: boolean; stalwartAdmin?: boolean; stalwartAutoLogin?: boolean; passwordLogin?: boolean; sso?: boolean; permissions?: string[]; expires?: number; serverTime?: number; signedInSlot?: number } = {};
        for (const slot of slots.length > 0 ? slots : [null]) {
          adminSlot = slot;
          jmapHeaders = slot === null ? {} : { 'X-JMAP-Cookie-Slot': String(slot) };
          const res = await apiFetch('/api/admin/auth', { headers: jmapHeaders });
          data = await res.json();
          if (cancelled) return;
          stalwartAdmin ||= data.stalwartAdmin === true;
          if (data.authenticated || data.stalwartAutoLogin === true) break;
        }

        // `stalwartAutoLogin` is only true in "auto" mode; in "password" mode
        // a Stalwart admin still lands on the password form (#870).
        const stalwartAutoLogin = data.stalwartAutoLogin === true;
        setIsStalwartAutoLogin(stalwartAutoLogin);

        // Nothing can sign in here: no admin password to enter, no provider
        // to sign in through, and no admin among the open logins.
        if (!data.passwordLogin && !data.sso && !stalwartAutoLogin && !data.authenticated) {
          if (inTab) close.current?.();
          else router.replace('/');
          return;
        }

        if (data.authenticated) {
          setPermissions(data.permissions);
          setExpires(data.expires);
          setServerTime(data.serverTime);
          setOwner(accountInSlot(data.signedInSlot));
          takeSsoAttempt();
          setAuthenticated(true);
          return;
        }

        // If Stalwart admin (auto mode) but not yet authenticated, auto-login
        if (stalwartAutoLogin) {
          // Shared with the rail's own sign-in for this login, so one
          // session is opened and one line written to the audit log.
          const login = await signInAsStalwartAdmin(adminSlot);
          if (cancelled) return;
          if (login.ok) {
            setPermissions(login.permissions);
            setExpires(login.expires);
            setServerTime(login.serverTime);
            setOwner(accountInSlot(adminSlot));
            takeSsoAttempt();
            setAuthenticated(true);
            return;
          }
          setAuthError(login.error ? { message: login.error } : { status: login.status });
          setAuthenticated(false);
          return;
        }

        // In a tab the form is in the tab, for an admin account whose console
        // asks for the password; everybody else has no business here.
        if (inTab) {
          if (stalwartAdmin) {
            setSignIn({ passwordLogin: data.passwordLogin === true, sso: data.sso === true });
            setAuthenticated(false);
          } else close.current?.();
          return;
        }

        // Carry the page that was asked for through the login, so a connector
        // link to a panel (/connector/admin_extension?slug=x) does not dump
        // the admin on the overview after signing in.
        // Back from the provider with an account that is no admin here: the
        // sign-in page says so.
        const next = encodeURIComponent(`${pathname}${adminUrl().search}`);
        router.replace(`/admin/login?next=${next}${takeSsoAttempt() ? '&denied=1' : ''}`);
      } catch (err) {
        if (cancelled) return;
        setAuthError(err instanceof Error ? { message: err.message } : {});
        setAuthenticated(false);
      }
    }

    checkAuth();
    return () => { cancelled = true; };
  }, [pathname, router, authenticated, inTab, signIn]);

  // With ADMIN_CONFIG_READONLY the panel still shows every setting, but
  // nothing can be saved; say so up front instead of after a failed save (#1249).
  useEffect(() => {
    if (!authenticated) return;
    let cancelled = false;
    // Not /api/setup/status: once setup is done the proxy answers 404 there.
    apiFetch('/api/admin/auth')
      .then(res => (res.ok ? res.json() : null))
      .then(data => { if (!cancelled) setConfigReadOnly(data?.readOnly === true); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [authenticated]);

  function handleLogout() {
    const unsaved = useAdminUnsavedStore.getState().dirty;
    requestLeave(async () => {
      let problem: string | null;
      try {
        const res = await endAdminSession();
        const body: { error?: unknown } | null = res.ok ? null : await res.json().catch(() => null);
        problem = res.ok ? null : typeof body?.error === 'string' ? body.error : tLogin('network_error');
      } catch {
        problem = tLogin('network_error');
      }
      if (!problem) {
        if (inTab) close.current?.();
        else router.replace('/admin/login');
        return;
      }
      toast.error(problem);
      // The page stays, and so do its edits: leaving it asks again.
      useAdminUnsavedStore.setState((s) => ({ dirty: { ...unsaved, ...s.dirty } }));
    });
  }

  if (embedded) {
    const { pathname: path, search, hash } = adminUrl();
    return (
      <div className={cn('grid place-items-center p-6', inTab ? 'h-full' : 'min-h-dvh')}>
        <a href={`${path}${search}${hash}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center rounded-sm border border-border px-4 text-sm hover:bg-muted">
          {tWindow('open_in_window')}
        </a>
      </div>
    );
  }

  // Don't gate the login page
  if (pathname === '/admin/login' && !inTab) {
    return <>{children}<AdminToasts /></>;
  }

  // The Pro shell opens it in a tab.
  if (takenOver) return <ProSkeleton label={skeletonLabel} />;

  if (signIn) return <AdminLoginForm {...signIn} onSignedIn={checkAgain} />;

  if (authenticated && permissions) {
    return <>{!inTab && <AdminToasts />}<DelegatedConsole permissions={permissions} expires={expires} serverTime={serverTime} onLogout={handleLogout} onSignInAgain={inTab ? checkAgain : undefined} /></>;
  }

  return (
    <>
      <UnsavedChangesGuard inTab={inTab} owner={owner} />
      {/* The shell around a tab has them. */}
      {!inTab && <AdminToasts />}
      <AdminShell
        authenticated={authenticated === true}
        isStalwartAutoLogin={isStalwartAutoLogin}
        configReadOnly={configReadOnly}
        onLogout={handleLogout}
      >
        {authError ? (
          <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
            <p className="font-medium">{t('auth_failed')}</p>
            <p className="mt-1 text-destructive/80">
              {authError.message ?? (authError.status === undefined ? tLogin('check_failed') : tLogin('auto_failed', { status: authError.status }))}
            </p>
          </div>
        ) : authenticated === null ? (
          // The section placeholders, where the boot skeleton drew them.
          <AdminContentSkeleton status={t('loading_panel')} />
        ) : authenticated ? children : null}
      </AdminShell>
    </>
  );
}
