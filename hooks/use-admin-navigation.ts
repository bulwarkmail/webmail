'use client';

import { useMemo } from 'react';
import { usePathname } from 'next/navigation';
import { getPathPrefix, toRouterPath, withBasePath } from '@/lib/browser-navigation';
import { isAdminPanelPath, parseAdminPath, type AdminLocation } from '@/lib/admin/admin-nav';

interface AdminRouter {
  push(href: string): void;
  replace(href: string): void;
}

let adminRouter: AdminRouter | null = null;

/** Next's router, handed over by the admin layout while it is mounted. */
export function setAdminRouter(router: AdminRouter | null): void {
  adminRouter = router;
}

/**
 * Moves the admin panel to another of its pages without a route transition.
 *
 * The admin tree is one Next route, so a page switch is a history entry and
 * nothing else: Next patches `history.pushState`, copies its own bookkeeping
 * into the entry when the state passed is null, and updates `usePathname()`.
 * Passing the current `history.state` instead would skip that sync, so the
 * state here is always null. The back button lands on the previous entry
 * the same way (Next's popstate handler restores the URL from the entry).
 * The login and password pages are routes of their own: going to or from
 * one of them takes Next's router, or the panel's route would stay on
 * screen under the new address (#1963).
 */
export function navigateAdmin(path: string, options: { replace?: boolean } = {}): void {
  if (typeof window === 'undefined') return;
  const url = withBasePath(path);
  if (`${window.location.pathname}${window.location.search}` === url && !options.replace) return;
  const prefix = getPathPrefix();
  const here = prefix && window.location.pathname.startsWith(prefix)
    ? window.location.pathname.slice(prefix.length)
    : window.location.pathname;
  if (adminRouter && (!isAdminPanelPath(here) || !isAdminPanelPath(path))) {
    if (options.replace) adminRouter.replace(toRouterPath(url));
    else adminRouter.push(toRouterPath(url));
    return;
  }
  if (options.replace) window.history.replaceState(null, '', url);
  else window.history.pushState(null, '', url);
}

const INDEX: AdminLocation = { page: null, detail: null };

/** The page (and detail) the address bar names right now. */
export function useAdminLocation(): AdminLocation {
  const pathname = usePathname();
  return useMemo(() => parseAdminPath(pathname ?? '') ?? INDEX, [pathname]);
}
