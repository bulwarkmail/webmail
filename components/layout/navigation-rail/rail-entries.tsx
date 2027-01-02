"use client";

import { cn } from "@/lib/cn";
import { PenSquare, Search, Puzzle, Plus, MoreVertical } from "@/components/icons";
import { NamedIcon } from "@/components/icons/use-named-icon";
import { Link } from "@/i18n/navigation";
import { isPluginPageActive, pluginPageHref } from "@/hooks/use-plugin-pages";
import { SidebarAppIcon } from "@/components/layout/sidebar-app-icon";
import { SidebarAppBadge, type SidebarAppBadgeView } from "@/components/layout/sidebar-app-badge";
import { type RailItemId, type NavItem, type MoreEntry } from "@/components/layout/navigation-rail/rail-items";
import { type UseContextMenuReturn } from "@/hooks/use-context-menu";
import { type ResolvedSidebarApp } from "@/lib/sidebar-apps";
import { type RegisteredPage } from "@/lib/plugin-sandbox/pages";
import { type useTranslations } from "next-intl";
import { type UnreadCountStyle } from "@/lib/accessibility-settings";

export interface RailEntriesProps {
  activeAppId: string | null | undefined;
  appBadge: (app: { id: string; name: string; }) => SidebarAppBadgeView;
  badgeShown: (item: NavItem) => boolean;
  collapsed: boolean;
  composeOnRail: boolean;
  /** The right-click menu of an entry, by its rail key (useRailMenu). */
  entryMenu: (key: string) => React.HTMLAttributes<HTMLElement> | undefined;
  getIsActive: (href: string, itemId: string) => boolean;
  handleNavClick: (itemId: RailItemId) => (e: React.MouseEvent<Element, MouseEvent>) => void;
  handleRailCompose: () => void;
  itemName: (item: NavItem) => string;
  moreCurrent: boolean;
  moreEntries: MoreEntry[];
  moreMarked: boolean;
  moreMenu: UseContextMenuReturn<null>;
  moreMenuOpen: boolean;
  onCloseInlineApp: (() => void) | undefined;
  onManageApps: (() => void) | undefined;
  onOpenPage: ((page: RegisteredPage) => void) | undefined;
  onOpenSearch: (() => void) | undefined;
  onRail: (key: string) => boolean;
  openSidebarApp: (app: ResolvedSidebarApp) => void;
  pageBadgeShown: (page: RegisteredPage) => boolean;
  pageName: (page: RegisteredPage) => string | undefined;
  pathname: string;
  pluginPages: RegisteredPage[];
  prefetchLinks: false | undefined;
  sidebarAppsEnabled: boolean;
  t: ReturnType<typeof useTranslations<"sidebar">>;
  tGlobalSearch: ReturnType<typeof useTranslations<"global_search">>;
  unreadCountStyle: UnreadCountStyle;
  visibleItems: NavItem[];
  visibleSidebarApps: ResolvedSidebarApp[];
}

/**
 * The rail's upper part: Compose and Search, the apps, plugin pages and
 * sidebar apps in their fixed order, and More for what does not fit its height
 * (#1932).
 */
export function renderRailEntries({
  activeAppId, appBadge, badgeShown, collapsed, composeOnRail, entryMenu, getIsActive, handleNavClick, handleRailCompose,
  itemName, moreCurrent, moreEntries, moreMarked, moreMenu, moreMenuOpen, onCloseInlineApp, onManageApps,
  onOpenPage, onOpenSearch, onRail, openSidebarApp, pageBadgeShown, pageName, pathname, pluginPages, prefetchLinks,
  sidebarAppsEnabled, t, tGlobalSearch, unreadCountStyle, visibleItems, visibleSidebarApps,
}: RailEntriesProps) {
  return (
    <>
      {composeOnRail && (
        <button
          type="button"
          onClick={handleRailCompose}
          data-rail-compose=""
          data-rail-caption={collapsed ? t("compose") : undefined}
          data-rail-fixed=""
          data-tour="compose-button"
          className={cn(
            "flex items-center gap-2.5 shrink-0 mb-2 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors duration-150",
            collapsed ? "justify-center w-10 h-10" : "px-2.5 h-10 text-sm font-medium",
            "tap:min-h-[44px]",
          )}
          aria-label={t("compose")}
          title={t("compose_hint")}
        >
          <PenSquare className="w-[18px] h-[18px] flex-shrink-0" />
          {!collapsed && <span className="truncate">{t("compose")}</span>}
        </button>
      )}
      {onOpenSearch && (
        <button
          type="button"
          onClick={onOpenSearch}
          data-tour="nav-search"
          data-rail-caption={collapsed ? tGlobalSearch("title") : undefined}
          data-rail-fixed=""
          className={cn(
            "relative flex shrink-0 items-center gap-2.5 rounded-md transition-colors duration-150 cursor-pointer",
            collapsed ? "justify-center w-10 h-10" : "px-2.5 text-sm",
            "tap:min-h-[44px]",
            "text-muted-foreground hover:bg-pane-hover hover:text-foreground"
          )}
          title={collapsed ? tGlobalSearch("title") : undefined}
          style={collapsed ? undefined : { paddingBlock: 'var(--density-sidebar-py)' }}
        >
          <Search className="w-[18px] h-[18px] flex-shrink-0" />
          {!collapsed && <span className="truncate">{tGlobalSearch("title")}</span>}
        </button>
      )}
      {visibleItems.filter((item) => onRail(`app:${item.id}`)).map((item) => {
        const isActive = getIsActive(item.href, item.id);
        const Icon = item.icon;
        return (
          <Link
            prefetch={prefetchLinks}
            key={item.id}
            href={item.href}
            onClick={handleNavClick(item.id as RailItemId)}
            data-tour={`nav-${item.id}`}
            data-rail-entry={`app:${item.id}`}
            data-rail-caption={collapsed ? t(item.labelKey) : undefined}
            {...entryMenu(`app:${item.id}`)}
            className={cn(
              "relative flex shrink-0 items-center gap-2.5 rounded-md transition-colors duration-150",
              collapsed
                ? "justify-center w-10 h-10"
                : "px-2.5 text-sm",
              "tap:min-h-[44px]",
              isActive
                ? "bg-primary/10 text-primary font-medium"
                : "text-muted-foreground hover:bg-pane-hover hover:text-foreground"
            )}
            aria-current={isActive ? "page" : undefined}
            aria-label={itemName(item)}
            title={collapsed ? t(item.labelKey) : undefined}
            style={collapsed ? undefined : { paddingBlock: 'var(--density-sidebar-py)' }}
          >
            <Icon className={cn("w-[18px] h-[18px] flex-shrink-0", isActive && "text-primary")} />
            {!collapsed && <span className="truncate">{t(item.labelKey)}</span>}
            {badgeShown(item) && (unreadCountStyle === 'dot' ? (
              <span aria-hidden="true" data-testid="rail-unread-dot" className={cn(
                "absolute w-2.5 h-2.5 rounded-full bg-red-500",
                collapsed ? "top-1 end-1" : "end-2.5"
              )} />
            ) : (
              <span aria-hidden="true" data-rail-badge="" className={cn(
                "absolute flex items-center justify-center min-w-[16px] h-4 text-3xs font-bold rounded-full bg-red-600 text-white px-1",
                // A theme's skin colours the counts by their data-rail-badge.
                item.urgent && "bg-red-600! text-white!",
                collapsed ? "-top-0.5 -end-0.5" : "end-1.5"
              )}>
                {item.badge! > 99 ? "99+" : item.badge}
              </span>
            ))}
          </Link>
        );
      })}

      {/* Plugin pages, after the built-in apps */}
      {pluginPages.filter((page) => onRail(`page:${page.pluginId}/${page.id}`)).map((page) => {
        const isActive = !activeAppId && isPluginPageActive(pathname, page);
        return (
          <Link
            prefetch={prefetchLinks}
            key={`plugin-page:${page.pluginId}:${page.id}`}
            href={pluginPageHref(page)}
            onClick={(e) => {
              if (onOpenPage && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
                e.preventDefault();
                onOpenPage(page);
                return;
              }
              if (activeAppId) onCloseInlineApp?.();
            }}
            data-plugin-page-link={`${page.pluginId}/${page.id}`}
            data-rail-entry={`page:${page.pluginId}/${page.id}`}
            data-rail-caption={collapsed ? page.title : undefined}
            {...entryMenu(`page:${page.pluginId}/${page.id}`)}
            className={cn(
              "relative flex shrink-0 items-center gap-2.5 rounded-md transition-colors duration-150",
              collapsed
                ? "justify-center w-10 h-10"
                : "px-2.5 text-sm",
              "tap:min-h-[44px]",
              isActive
                ? "bg-primary/10 text-primary font-medium"
                : "text-muted-foreground hover:bg-pane-hover hover:text-foreground"
            )}
            aria-current={isActive ? "page" : undefined}
            aria-label={pageName(page) ?? (collapsed ? page.title : undefined)}
            title={collapsed ? `${page.title} (${page.pluginName})` : page.pluginName}
            style={collapsed ? undefined : { paddingBlock: 'var(--density-sidebar-py)' }}
          >
            <NamedIcon name={page.icon} fallback={Puzzle} className={cn("w-[18px] h-[18px] flex-shrink-0", isActive && "text-primary")} />
            {!collapsed && <span className="truncate">{page.title}</span>}
            {pageBadgeShown(page) && (unreadCountStyle === 'dot' ? (
              <span aria-hidden="true" data-testid="rail-page-dot" className={cn(
                "absolute w-2.5 h-2.5 rounded-full bg-red-500",
                collapsed ? "top-1 end-1" : "end-2.5"
              )} />
            ) : (
              <span aria-hidden="true" data-testid="rail-page-count" data-rail-badge="" className={cn(
                "absolute flex items-center justify-center min-w-[16px] h-4 text-3xs font-bold rounded-full bg-red-600 text-white px-1",
                collapsed ? "-top-0.5 -end-0.5" : "end-1.5"
              )}>
                {page.badge! > 99 ? "99+" : page.badge}
              </span>
            ))}
          </Link>
        );
      })}

      {/* Custom sidebar apps */}
      {/* Not as the last entry before More */}
      {visibleSidebarApps.length > 0 && onRail(`sidebar-app:${visibleSidebarApps[0].id}`) && (
        <div
          data-rail-entry="separator"
          className={cn(
            "border-t shrink-0",
            collapsed ? "w-8 mx-auto my-1 pt-1" : "mx-2 my-0.5 pt-0.5"
          )}
          style={{ borderColor: 'rgba(128, 128, 128, 0.3)' }}
        />
      )}
      {visibleSidebarApps.filter((app) => onRail(`sidebar-app:${app.id}`)).map((app) => {
        const isActive = activeAppId === app.id;
        return (
          <button
            key={app.id}
            onClick={() => openSidebarApp(app)}
            data-rail-entry={`sidebar-app:${app.id}`}
            data-rail-caption={collapsed ? app.name : undefined}
            {...entryMenu(`sidebar-app:${app.id}`)}
            className={cn(
              "relative flex shrink-0 items-center gap-2.5 rounded-md transition-colors duration-150",
              collapsed
                ? "justify-center w-10 h-10"
                : "px-2.5 text-sm",
              "tap:min-h-[44px]",
              isActive
                ? "bg-primary/10 text-primary font-medium"
                : "text-muted-foreground hover:bg-pane-hover hover:text-foreground"
            )}
            title={appBadge(app).stateText ?? (collapsed ? app.name : undefined)}
            aria-label={appBadge(app).label}
            style={collapsed ? undefined : { paddingBlock: 'var(--density-sidebar-py)' }}
          >
            <SidebarAppIcon app={app} className={cn("w-[18px] h-[18px] flex-shrink-0", isActive && "text-primary")} />
            {!collapsed && <span className="truncate">{app.name}</span>}
            <SidebarAppBadge mark={appBadge(app).mark} placement={collapsed ? "rail-collapsed" : "rail-expanded"} />
          </button>
        );
      })}

      {/* Manage apps button */}
      {sidebarAppsEnabled && onManageApps && onRail("add-app") && (
        <button
          onClick={onManageApps}
          data-rail-entry="add-app"
          data-rail-caption={collapsed ? t("add_app") : undefined}
          className={cn(
            "relative flex shrink-0 items-center gap-2.5 rounded-md transition-colors duration-150",
            collapsed
              ? "justify-center w-10 h-10"
              : "px-2.5 text-sm",
            "tap:min-h-[44px]",
            "text-muted-foreground hover:bg-pane-hover hover:text-foreground"
          )}
          title={collapsed ? t("add_app") : undefined}
          style={collapsed ? undefined : { paddingBlock: 'var(--density-sidebar-py)' }}
        >
          <Plus className="w-[18px] h-[18px] flex-shrink-0" />
          {!collapsed && <span className="truncate">{t("add_app")}</span>}
        </button>
      )}

      {/* What does not fit the rail's height (#1932) */}
      {moreEntries.length > 0 && (
        <button
          type="button"
          data-rail-more=""
          data-tour="nav-more"
          onClick={(ev) => (moreMenuOpen ? moreMenu.closeContextMenu() : moreMenu.openContextMenuFrom(ev.currentTarget, null, "beside"))}
          className={cn(
            "relative flex shrink-0 items-center gap-2.5 rounded-md transition-colors duration-150",
            collapsed
              ? "justify-center w-10 h-10"
              : "px-2.5 text-sm",
            "tap:min-h-[44px]",
            moreCurrent
              ? "bg-primary/10 text-primary font-medium"
              : "text-muted-foreground hover:bg-pane-hover hover:text-foreground"
          )}
          aria-haspopup="menu"
          aria-expanded={moreMenuOpen}
          aria-current={moreCurrent ? "page" : undefined}
          aria-label={moreMarked ? t("more_apps_marked") : t("more_apps")}
          title={collapsed ? t("more_apps") : undefined}
          style={collapsed ? undefined : { paddingBlock: 'var(--density-sidebar-py)' }}
        >
          <MoreVertical className={cn("w-[18px] h-[18px] flex-shrink-0", moreCurrent && "text-primary")} />
          {!collapsed && <span className="truncate">{t("more_apps")}</span>}
          {moreMarked && (
            <span aria-hidden="true" data-testid="rail-more-dot" className={cn(
              "absolute w-2.5 h-2.5 rounded-full bg-red-500",
              collapsed ? "top-1 end-1" : "end-2.5"
            )} />
          )}
        </button>
      )}
    </>
  );
}
