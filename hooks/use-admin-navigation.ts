'use client';

import { createContext, useContext, useMemo } from 'react';
import { usePathname } from 'next/navigation';
import { getPathPrefix, toRouterPath, withBasePath } from '@/lib/browser-navigation';
import { ADMIN_ROOT, isAdminPanelPath, parseAdminPath, type AdminLocation } from '@/lib/admin/admin-nav';

interface AdminRouter {
  push(href: string): void;
  replace(href: string): void;
}

let adminRouter: AdminRouter | null = null;

/** Next's router, handed over by the admin layout while it is mounted. */
export function setAdminRouter(router: AdminRouter | null): void {
  adminRouter = router;
}

/** The console as a tab of the Pro shell: the tab says where it is, not the address bar. */
export interface AdminTabPlace {
  path(): string;
  go(path: string): void;
}

let adminTab: AdminTabPlace | null = null;

export function setAdminTabPlace(place: AdminTabPlace | null): void {
  adminTab = place;
}

/** The path (query and hash included) of the tab the console is in. Null on its own page. */
export const AdminTabPathContext = createContext<string | null>(null);

/**
 * Moves the admin panel to another of its pages without a route transition.
 *
 * In a tab of the Pro shell the tab takes the path, and nothing else moves.
 * Everywhere else:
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
  if (adminTab) {
    adminTab.go(path);
    return;
  }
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

/** Where the console is right now, for handlers and effects: the tab's path, else the address bar. */
export function adminUrl(): URL {
  return new URL(adminTab ? withBasePath(adminTab.path()) : window.location.href, window.location.origin);
}

/** Changes the query of the open page, and nothing else. */
export function replaceAdminQuery(change: (params: URLSearchParams) => void): void {
  const url = adminUrl();
  change(url.searchParams);
  if (adminTab) adminTab.go(`${adminTab.path().split(/[?#]/, 1)[0]}${url.search}${url.hash}`);
  else window.history.replaceState(null, '', url.toString());
}

const INDEX: AdminLocation = { page: null, detail: null };

/** The path of the open page, without query and hash. */
export function useAdminPathname(): string {
  const routed = usePathname();
  const tabPath = useContext(AdminTabPathContext);
  return tabPath === null ? routed ?? '' : tabPath.split(/[?#]/, 1)[0] || ADMIN_ROOT;
}

/** The section the address names after its #, as the console opens. */
export function useAdminHash(): string {
  const tabPath = useContext(AdminTabPathContext);
  if (tabPath !== null) return tabPath.split('#')[1] ?? '';
  return typeof window === 'undefined' ? '' : window.location.hash.slice(1);
}

/** The page (and detail) the console shows right now. */
export function useAdminLocation(): AdminLocation {
  const pathname = useAdminPathname();
  return useMemo(() => parseAdminPath(pathname) ?? INDEX, [pathname]);
}
