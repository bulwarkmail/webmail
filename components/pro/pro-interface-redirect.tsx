"use client";

import { useEffect, useLayoutEffect } from "react";
import { useSelectedLayoutSegment } from "next/navigation";
import { usePathname, useRouter } from "@/i18n/navigation";
import { useAuthStore } from "@/stores/auth-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useIsDesktop } from "@/hooks/use-media-query";
import { historyEntryTab, rememberReaderForRedirect } from "@/hooks/use-browser-navigation";
import { pluginPageOf } from "@/hooks/use-plugin-pages";
import { takeTabLeft, TITLE_UNTIL_LOADED, useProTabStore, type ProAppTabKind } from "@/stores/pro-tab-store";
import { matchSurface, type AppSurface } from "@/lib/deep-links";
import { setPendingDeepLink } from "@/lib/deep-link-handoff";
import { ProSkeleton } from "@/components/boot-skeleton/pro-skeleton";
import { useSkeletonLabels } from "@/components/boot-skeleton/use-skeleton-labels";

const SURFACE_TO_TAB: Record<AppSurface, ProAppTabKind> = {
  mail: 'mail',
  calendar: 'calendar',
  tasks: 'tasks',
  contacts: 'contacts',
  files: 'files',
  settings: 'settings',
};

const KIND_TO_SURFACE = Object.fromEntries(Object.entries(SURFACE_TO_TAB).map(([surface, kind]) => [kind, surface]));

/**
 * Whether the Pro shell is currently taking over the standard routes. Surfaces
 * use this to keep off the address bar: under Pro the only route is /pro, so a
 * surface rewriting the URL to its own permalink would fight the redirect.
 */
export function useProInterfaceActive(): boolean {
  const proInterface = useSettingsStore((s) => s.proInterface);
  const isDesktop = useIsDesktop();
  return proInterface && isDesktop;
}

/**
 * When the Pro interface is enabled, the standard mail/calendar/contacts/
 * files/settings routes are taken over by the Pro shell - the user shouldn't
 * have to click "Open" in settings to land there. Mobile/tablet keeps the
 * standard layout because Pro is desktop-only (see pro/page.tsx).
 *
 * Surfaces are matched by prefix rather than by exact path, and any deep-link
 * segments are handed to the tab that opens (#733), so `/mail/message/<id>`
 * opens that message in a Pro mail tab instead of silently landing on the
 * inbox.
 *
 * Until /pro has rendered, the Pro skeleton covers the standard page, which
 * may finish loading first (a fast session restore, a slow /pro chunk): the
 * visitor sees the Pro frame from the first paint to the loaded Pro shell,
 * never the standard page in between. The server HTML and the hydration pass
 * draw nothing here (isDesktop is false there); the page's own skeleton is
 * already the Pro frame then (components/boot-skeleton/shell.tsx).
 */
export function ProInterfaceRedirect() {
  const router = useRouter();
  const pathname = usePathname();
  const proInterface = useSettingsStore((s) => s.proInterface);
  const isDesktop = useIsDesktop();
  const { label } = useSkeletonLabels();
  // Browser Back onto a URL the shell wrote by hand: the path says Calendar
  // but the route is still /pro, with the shell mounted. Nothing to cover.
  const shellIsUp = useSelectedLayoutSegment() === 'pro';
  const takingOver = proInterface && isDesktop && !shellIsUp && (matchSurface(pathname) !== null || pluginPageOf(pathname) !== null);

  // The boot script found nobody signed in: since the sign-in the skeletons are the pages' again.
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  useLayoutEffect(() => {
    if (isAuthenticated) document.documentElement.removeAttribute("data-boot-auth");
  }, [isAuthenticated]);

  useEffect(() => {
    if (!proInterface || !isDesktop) return;
    const page = pluginPageOf(pathname);
    if (page) {
      if (shellIsUp && historyEntryTab()) return;
      useProTabStore.getState().openPluginPageTab(page, TITLE_UNTIL_LOADED);
      router.replace('/pro');
      return;
    }
    const match = matchSurface(pathname);
    if (!match) return;
    // An entry the shell wrote (hooks/use-pro-history.ts) names its tab. With the shell up,
    // Back landed on it and the shell goes there itself. After a reload the shell opens on
    // that tab: a folder's or a message's own one, which the address alone sent to Mail.
    const entry = historyEntryTab();
    if (entry) {
      if (shellIsUp) return;
      const { tabs, setActiveTab } = useProTabStore.getState();
      const tab = tabs.find((candidate) => candidate.id === entry.id);
      if (tab && !(tab.kind in KIND_TO_SURFACE)) {
        setActiveTab(tab.id);
        router.replace('/pro');
        return;
      }
    }
    // Wide again after a moment too narrow for tabs: on the tab that was in front.
    const left = match.surface === 'mail' ? takeTabLeft() : null;
    if (left) {
      useProTabStore.getState().setActiveTab(left);
      router.replace('/pro');
      return;
    }
    // Focus the tab before handing over the link: when the surface is already
    // mounted the handoff delivers live, and its handler may itself open a
    // tab (a message permalink opens an email tab) that must keep focus.
    if (match.surface === "mail" && !shellIsUp) rememberReaderForRedirect();
    useProTabStore.getState().openTab(SURFACE_TO_TAB[match.surface]);
    // The query half goes with it (`?shared=` of a shared drive's folder,
    // `?preview=`, `?account=`): /pro has none left by the time the surface
    // reads the link, and a link that is only a query - a shared folder is
    // named by id - would be lost on reload.
    const search = window.location.search;
    // Settings writes its address itself while you go from page to page (hooks/use-deep-link-url.ts).
    // The router's path is still the page it was opened on, and turning tabs on would lead back there.
    const address = match.surface === 'settings' && !shellIsUp ? matchSurface(window.location.pathname) : null;
    const segments = address?.surface === 'settings' ? address.segments : match.segments;
    if (segments.length > 0 || search) {
      setPendingDeepLink(match.surface, segments, search || undefined);
    }
    router.replace('/pro');
  }, [proInterface, isDesktop, pathname, router, shellIsUp]);

  if (!takingOver) return null;
  return (
    <div className="fixed inset-0 z-50 pt-[var(--titlebar-inset)]" data-pro-takeover="">
      <ProSkeleton label={label} />
    </div>
  );
}
