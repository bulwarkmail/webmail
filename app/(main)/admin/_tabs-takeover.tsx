'use client';

import { useEffect, useState } from 'react';
import { useRouter } from '@/i18n/navigation';
import { useIsDesktop } from '@/hooks/use-media-query';
import { adminUrl } from '@/hooks/use-admin-navigation';
import { toRouterPath } from '@/lib/browser-navigation';
import { selectHasUnsaved, useAdminUnsavedStore } from '@/stores/admin-unsaved-store';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useProTabStore } from '@/stores/pro-tab-store';
import { useSettingsStore } from '@/stores/settings-store';

/** How long the console's page waits for the webmail to sign in before it shows itself. */
const WEBMAIL_WAIT_MS = 6000;

/**
 * With Tabs on, an address of the console opens it as a tab, as the other
 * apps do (components/pro/pro-interface-redirect.tsx). True while that is
 * under way: the page draws the Pro frame then.
 *
 * Only once the console may open (`allowed`) and the webmail is signed in,
 * checked and not assumed: the console is where a mail server that can't be
 * reached is put right, so without a session it stays a page of its own.
 */
export function useTakenOverByTabs(enabled: boolean, allowed: boolean): boolean {
  const router = useRouter();
  const isDesktop = useIsDesktop();
  const proInterface = useSettingsStore((s) => s.proInterface);
  const hasAccount = useAccountStore((s) => s.accounts.some((account) => !account.awaitingSignIn));
  const signedIn = useAuthStore((s) => s.isAuthenticated && !!s.client);
  // Decided for its own page; asked again only when the window becomes wide once more.
  const [stays, setStays] = useState(false);

  const wanted = enabled && proInterface && isDesktop && hasAccount;
  // A window that got wide over a page with unsaved edits: they would go with it.
  const hasUnsaved = useAdminUnsavedStore(selectHasUnsaved);
  if (wanted && hasUnsaved && !stays) setStays(true);
  if (!isDesktop && stays) setStays(false);
  const takingOver = wanted && !stays && !hasUnsaved;

  useEffect(() => {
    if (!takingOver || signedIn) return;
    let cancelled = false;
    const stay = () => { if (!cancelled) setStays(true); };
    const timer = setTimeout(stay, WEBMAIL_WAIT_MS);
    const auth = useAuthStore.getState();
    if (!auth.isLoading) {
      void auth.checkAuth().catch(() => {}).then(() => {
        const now = useAuthStore.getState();
        if (!now.isAuthenticated || !now.client) stay();
      });
    }
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [takingOver, signedIn]);

  useEffect(() => {
    if (!takingOver || !signedIn || !allowed) return;
    const { pathname, search, hash } = adminUrl();
    const { openTab, showAdminPage } = useProTabStore.getState();
    openTab('admin');
    // The bare address is the console as it was left.
    const path = toRouterPath(pathname);
    if (path !== '/admin' || search || hash) showAdminPage(`${path}${search}${hash}`);
    router.replace('/pro');
  }, [takingOver, signedIn, allowed, router]);

  return takingOver;
}
