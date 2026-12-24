"use client";

import { type SidebarAppBadgeView } from "@/components/layout/sidebar-app-badge";
import { type MoreEntry, type RailItemId, type NavItem } from "@/components/layout/navigation-rail/rail-items";
import { leaveWhenAllowed } from "@/lib/leave-guard";
import { Puzzle, Plus } from "@/components/icons";
import { NamedIcon } from "@/components/icons/use-named-icon";
import { isPluginPageActive, pluginPageHref } from "@/hooks/use-plugin-pages";
import { SidebarAppIcon } from "@/components/layout/sidebar-app-icon";
import { type RegisteredPage } from "@/lib/plugin-sandbox/pages";
import { type useRouter } from "@/i18n/navigation";
import { type useTranslations } from "next-intl";
import { type UnreadCountStyle } from "@/lib/accessibility-settings";
import { type ResolvedSidebarApp } from "@/lib/sidebar-apps";

export interface moreMenuEntriesInput {
  activeAppId: string | null | undefined;
  appBadge: (app: { id: string; name: string; }) => SidebarAppBadgeView;
  badgeShown: (item: NavItem) => boolean;
  getIsActive: (href: string, itemId: string) => boolean;
  onCloseInlineApp: (() => void) | undefined;
  onInlineApp: ((appId: string, url: string, name: string) => void) | undefined;
  onManageApps: (() => void) | undefined;
  onNavigate: ((itemId: RailItemId) => boolean | void) | undefined;
  onOpenPage: ((page: RegisteredPage) => void) | undefined;
  onRail: (key: string) => boolean;
  pageBadgeShown: (page: RegisteredPage) => boolean;
  pathname: string;
  pluginPages: RegisteredPage[];
  router: ReturnType<typeof useRouter>;
  sidebarAppsEnabled: boolean;
  t: ReturnType<typeof useTranslations<"sidebar">>;
  unreadCountStyle: UnreadCountStyle;
  visibleItems: NavItem[];
  visibleSidebarApps: ResolvedSidebarApp[];
}

/**
 * What the More menu lists: the rail entries that do not fit its height, with
 * their counts, and whether More is marked or holds the open page (#1932).
 */
export function moreMenuEntries({
  activeAppId, appBadge, badgeShown, getIsActive, onCloseInlineApp, onInlineApp, onManageApps, onNavigate, onOpenPage,
  onRail, pageBadgeShown, pathname, pluginPages, router, sidebarAppsEnabled, t, unreadCountStyle, visibleItems,
  visibleSidebarApps,
}: moreMenuEntriesInput) {
  // The entries that do not fit, as More's menu lists them: their counts and
  // marks under the same style, each going where its entry goes.
  const countText = (count: number) => (count > 99 ? "99+" : String(count));
  const menuCount = (count: number) => (unreadCountStyle === 'dot' ? "•" : countText(count));
  const menuMark = (mark: SidebarAppBadgeView["mark"]) => {
    if (!mark) return undefined;
    if ('state' in mark) return `${mark.last !== null ? countText(mark.last) : ""}${mark.symbol}`;
    return 'dot' in mark ? "•" : countText(mark.number);
  };
  const openSidebarApp = (app: (typeof visibleSidebarApps)[number]) => {
    if (activeAppId === app.id) {
      onCloseInlineApp?.();
    } else if (app.openMode === 'tab') {
      window.open(app.url, '_blank', 'noopener,noreferrer');
    } else {
      onInlineApp?.(app.id, app.url, app.name);
    }
  };
  const moreEntries: MoreEntry[] = [];
  for (const item of visibleItems) {
    if (onRail(`app:${item.id}`)) continue;
    moreEntries.push({
      key: `app:${item.id}`,
      icon: item.icon,
      label: t(item.labelKey),
      badge: badgeShown(item) ? menuCount(item.badge!) : undefined,
      counted: badgeShown(item),
      current: getIsActive(item.href, item.id),
      // As the entry's link: a host that does not take it lets it navigate.
      open: () => leaveWhenAllowed(() => {
        if (onNavigate) {
          if (onNavigate(item.id as RailItemId) === false) router.push(item.href);
          return;
        }
        if (activeAppId) onCloseInlineApp?.();
        router.push(item.href);
      }),
    });
  }
  for (const page of pluginPages) {
    if (onRail(`page:${page.pluginId}/${page.id}`)) continue;
    moreEntries.push({
      key: `page:${page.pluginId}/${page.id}`,
      icon: ({ className }) => <NamedIcon name={page.icon} fallback={Puzzle} className={className} />,
      label: page.title,
      badge: pageBadgeShown(page) ? menuCount(page.badge!) : undefined,
      counted: pageBadgeShown(page),
      current: !activeAppId && isPluginPageActive(pathname, page),
      open: () => leaveWhenAllowed(() => {
        if (onOpenPage) {
          onOpenPage(page);
          return;
        }
        if (activeAppId) onCloseInlineApp?.();
        router.push(pluginPageHref(page));
      }),
    });
  }
  for (const app of visibleSidebarApps) {
    if (onRail(`sidebar-app:${app.id}`)) continue;
    moreEntries.push({
      key: `sidebar-app:${app.id}`,
      icon: ({ className }) => <SidebarAppIcon app={app} className={className} />,
      label: app.name,
      badge: menuMark(appBadge(app).mark),
      counted: (() => { const mark = appBadge(app).mark; return !!mark && !('state' in mark); })(),
      current: activeAppId === app.id,
      open: () => openSidebarApp(app),
    });
  }
  if (sidebarAppsEnabled && onManageApps && !onRail("add-app")) {
    moreEntries.push({ key: "add-app", icon: Plus, label: t("add_app"), current: false, counted: false, open: onManageApps });
  }
  // A dot on More while an entry in it shows a count; More drawn as the
  // current entry while the open page's entry is in it.
  const moreMarked = moreEntries.some((entry) => entry.counted);
  const moreCurrent = moreEntries.some((entry) => entry.current);
  return { openSidebarApp, moreEntries, moreMarked, moreCurrent };
}
