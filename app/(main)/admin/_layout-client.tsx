'use client';

import { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { getAccountSlotsActiveFirst } from '@/lib/auth/active-account-slot';
import { apiFetch } from '@/lib/browser-navigation';
import { useAdminUnsavedStore } from '@/stores/admin-unsaved-store';
import { AdminShell } from '@/components/admin/admin-shell';
import { AdminContentSkeleton } from '@/components/boot-skeleton/admin-skeleton';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { setAdminRouter, useAdminLocation } from '@/hooks/use-admin-navigation';
import { UnsavedChangesGuard } from './_unsaved-changes-guard';
import { ToastContainer } from '@/components/ui/toast';
import { ADMIN_SSO_ATTEMPT_KEY } from '@/lib/admin/sso-attempt';
import { takeNotice } from '@/lib/stored-record';
import { endAdminSession, signInAsStalwartAdmin } from '@/lib/admin/stalwart-sign-in';
import { toast, useToastStore } from '@/stores/toast-store';
import dynamic from 'next/dynamic';

const DelegatedConsole = dynamic(() => import('./_pages/delegated-console').then(m => m.DelegatedConsole));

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
 */
export function AdminLayoutClient({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const location = useAdminLocation();
  const t = useTranslations('admin.shell');
  const tLogin = useTranslations('admin.login');
  const nav = useAdminNavText();
  const requestLeave = useAdminUnsavedStore((s) => s.requestLeave);
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [serverTime, setServerTime] = useState<number>();
  const [expires, setExpires] = useState<number>();
  const [permissions, setPermissions] = useState<string[]>();
  // Why admin access could not be checked: the server's or the browser's own
  // message, else the HTTP status of a failed automatic sign-in.
  const [authError, setAuthError] = useState<{ message?: string; status?: number } | null>(null);
  const [isStalwartAutoLogin, setIsStalwartAutoLogin] = useState(false);
  const [configReadOnly, setConfigReadOnly] = useState(false);

  useEffect(() => {
    setAdminRouter(router);
    return () => setAdminRouter(null);
  }, [router]);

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
    if (authenticated === true) return;
    let cancelled = false;

    async function checkAuth() {
      try {
        // The sidebar shows the console when any login is a Stalwart admin,
        // so ask each login, the open one first, until one may sign in here
        // (#1532). The admin session itself belongs to no login.
        const slots = getAccountSlotsActiveFirst();
        let jmapHeaders: Record<string, string> = {};
        let adminSlot: number | null = null;
        let data: { enabled?: boolean; authenticated?: boolean; stalwartAutoLogin?: boolean; passwordLogin?: boolean; sso?: boolean; permissions?: string[]; expires?: number; serverTime?: number } = {};
        for (const slot of slots.length > 0 ? slots : [null]) {
          adminSlot = slot;
          jmapHeaders = slot === null ? {} : { 'X-JMAP-Cookie-Slot': String(slot) };
          const res = await apiFetch('/api/admin/auth', { headers: jmapHeaders });
          data = await res.json();
          if (cancelled) return;
          if (data.authenticated || data.stalwartAutoLogin === true) break;
        }

        // `stalwartAutoLogin` is only true in "auto" mode; in "password" mode
        // a Stalwart admin still lands on the password form (#870).
        const stalwartAutoLogin = data.stalwartAutoLogin === true;
        setIsStalwartAutoLogin(stalwartAutoLogin);

        // Nothing can sign in here: no admin password to enter, no provider
        // to sign in through, and no admin among the open logins.
        if (!data.passwordLogin && !data.sso && !stalwartAutoLogin && !data.authenticated) {
          router.replace('/');
          return;
        }

        if (data.authenticated) {
          setPermissions(data.permissions);
          setExpires(data.expires);
          setServerTime(data.serverTime);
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
            takeSsoAttempt();
            setAuthenticated(true);
            return;
          }
          setAuthError(login.error ? { message: login.error } : { status: login.status });
          setAuthenticated(false);
          return;
        }

        // Carry the page that was asked for through the login, so a connector
        // link to a panel (/connector/admin_extension?slug=x) does not dump
        // the admin on the overview after signing in.
        // Back from the provider with an account that is no admin here: the
        // sign-in page says so.
        const next = encodeURIComponent(`${pathname}${window.location.search}`);
        router.replace(`/admin/login?next=${next}${takeSsoAttempt() ? '&denied=1' : ''}`);
      } catch (err) {
        if (cancelled) return;
        setAuthError(err instanceof Error ? { message: err.message } : {});
        setAuthenticated(false);
      }
    }

    checkAuth();
    return () => { cancelled = true; };
  }, [pathname, router, authenticated]);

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
        router.replace('/admin/login');
        return;
      }
      toast.error(problem);
      // The page stays, and so do its edits: leaving it asks again.
      useAdminUnsavedStore.setState((s) => ({ dirty: { ...unsaved, ...s.dirty } }));
    });
  }

  // Don't gate the login page
  if (pathname === '/admin/login') {
    return <>{children}<AdminToasts /></>;
  }

  if (authenticated && permissions) {
    return <><AdminToasts /><DelegatedConsole permissions={permissions} expires={expires} serverTime={serverTime} onLogout={handleLogout} /></>;
  }

  return (
    <>
      <UnsavedChangesGuard />
      <AdminToasts />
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
          // The page's header and section placeholders, where the boot
          // skeleton drew them.
          <AdminContentSkeleton page={location.page} status={t('loading_panel')} names={nav} />
        ) : authenticated ? children : null}
      </AdminShell>
    </>
  );
}
