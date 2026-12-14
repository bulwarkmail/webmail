"use client";

import { cn } from "@/lib/cn";
import { PenSquare, iconForName, Puzzle, Shield, Settings } from "@/components/icons";
import { Link } from "@/i18n/navigation";
import { isPluginPageActive, pluginPageHref } from "@/hooks/use-plugin-pages";
import { interceptLeave } from "@/lib/leave-guard";
import { SidebarAppIcon } from "@/components/layout/sidebar-app-icon";
import { SidebarAppBadge, type SidebarAppBadgeView } from "@/components/layout/sidebar-app-badge";
import { getPathPrefix } from "@/lib/browser-navigation";
import { type RailItemId, type NavItem } from "@/components/layout/navigation-rail/rail-items";
import { type RegisteredPage } from "@/lib/plugin-sandbox/pages";
import { type useTranslations } from "next-intl";
import { type UnreadCountStyle } from "@/lib/accessibility-settings";
import { type ResolvedSidebarApp } from "@/lib/sidebar-apps";

/**
 * How wide a phone tab bar entry should be, or null when all of them fit at
 * the normal width. A bar that doesn't fit shows whole entries and half of
 * the next: half an entry says there is more to scroll to, a few cut-off
 * pixels only look broken.
 */
export function tabBarItemWidth(barWidth: number, count: number, minWidth = 52): number | null {
  if (!barWidth || count * minWidth <= barWidth) return null;
  const whole = Math.max(1, Math.floor(barWidth / minWidth - 0.5));
  return barWidth / (whole + 0.5);
}

export interface PhoneTabBarProps {
  activeAppId: string | null | undefined;
  adminActive: boolean;
  appBadge: (app: { id: string; name: string; }) => SidebarAppBadgeView;
  badgeShown: (item: NavItem) => boolean;
  className: string | undefined;
  composeOnRail: boolean;
  getIsActive: (href: string, itemId: string) => boolean;
  handleNavClick: (itemId: RailItemId) => (e: React.MouseEvent<Element, MouseEvent>) => void;
  handleRailCompose: () => void;
  hasUpdate: boolean;
  isSettingsActive: boolean;
  isStalwartAdmin: boolean;
  itemName: (item: NavItem) => string;
  mountainView: boolean;
  onCloseInlineApp: (() => void) | undefined;
  onInlineApp: ((appId: string, url: string, name: string) => void) | undefined;
  pageBadgeShown: (page: RegisteredPage) => boolean;
  pageName: (page: RegisteredPage) => string | undefined;
  pathname: string;
  pluginPages: RegisteredPage[];
  prefetchLinks: false | undefined;
  t: ReturnType<typeof useTranslations<"sidebar">>;
  tabBarRef: (el: HTMLElement | null) => void;
  tabBarScrollRef: React.RefObject<HTMLDivElement | null>;
  tabBarWidth: number;
  unreadCountStyle: UnreadCountStyle;
  updateImportant: boolean;
  updateLabel: string | null;
  visibleItems: NavItem[];
  visibleSidebarApps: ResolvedSidebarApp[];
}

/**
 * The phone's tab bar: the apps and plugin pages in a row that scrolls, with
 * Settings kept at its end.
 */
export function renderPhoneTabBar({
  activeAppId, adminActive, appBadge, badgeShown, className, composeOnRail, getIsActive, handleNavClick,
  handleRailCompose, hasUpdate, isSettingsActive, isStalwartAdmin, itemName, mountainView, onCloseInlineApp,
  onInlineApp, pageBadgeShown, pageName, pathname, pluginPages, prefetchLinks, t, tabBarRef, tabBarScrollRef,
  tabBarWidth, unreadCountStyle, updateImportant, updateLabel, visibleItems, visibleSidebarApps,
}: PhoneTabBarProps) {
  // Settings stays outside the part that scrolls: plugin pages and apps fill
  // the bar, and the last entry must not end up off screen with nothing to
  // say there is more. Sized by item count so all entries are equally wide.
  const scrollingCount = visibleItems.length + pluginPages.length
    + visibleSidebarApps.filter((app) => app.showOnMobile).length
    + (isStalwartAdmin || adminActive ? 1 : 0);
  const itemWidth = tabBarItemWidth(tabBarWidth, scrollingCount);
  return (
    <nav
      ref={tabBarRef}
      data-mobile-navigation=""
      className={cn(
        "flex items-center bg-background border-t border-border shrink-0 pb-[calc(env(safe-area-inset-bottom)/2)]",
        mountainView && "min-h-16 border-t-0 bg-secondary shadow-[0_-1px_3px_rgb(0_0_0/0.08)]",
        className
      )}
      role="navigation"
      aria-label={t("nav_label")}
    >
      {/* Compose first, outside the part that scrolls: the page's primary
          action, filled like the rail's. */}
      {composeOnRail && (
        <button
          type="button"
          onClick={handleRailCompose}
          data-rail-compose=""
          data-tour="compose-button"
          className="flex flex-col items-center justify-center gap-1 py-2 px-0.5 min-h-[44px] shrink-0 w-16 text-primary"
          aria-label={t("compose")}
        >
          <span className="flex items-center justify-center w-12 h-7 -my-1 rounded-full bg-primary text-primary-foreground">
            <PenSquare className="w-5 h-5" />
          </span>
          <span className="text-[0.625rem] font-medium leading-tight truncate max-w-full">{t("compose")}</span>
        </button>
      )}
      <div
        ref={tabBarScrollRef}
        data-mobile-navigation-scroll=""
        className="flex items-center min-w-0 overflow-x-auto mobile-scroll-hidden"
        style={{
          flex: `${scrollingCount} 1 ${scrollingCount * 52}px`,
          ...(itemWidth ? { "--tab-item-width": `${itemWidth}px` } as React.CSSProperties : {}),
        }}
      >
      {visibleItems.map((item) => {
        const isActive = getIsActive(item.href, item.id);
        const Icon = item.icon;
        return (
          <Link
            prefetch={prefetchLinks}
            key={item.id}
            href={item.href}
            onClick={handleNavClick(item.id as RailItemId)}
            data-tour={`nav-${item.id}`}
            className={cn(
              "flex flex-col items-center justify-center gap-1 py-2 px-0.5 min-h-[44px] grow shrink-0 basis-[var(--tab-item-width,52px)]",
              "transition-colors duration-150",
              isActive
                ? "text-primary"
                : "text-muted-foreground hover:text-foreground"
            )}
            aria-current={isActive ? "page" : undefined}
            aria-label={itemName(item)}
          >
            <div className={cn(
              "relative",
              mountainView && isActive && "min-w-14 rounded-full bg-primary/15 px-4 py-[3px]"
            )}>
              <Icon className="w-5 h-5" />
              {badgeShown(item) && (unreadCountStyle === 'dot' ? (
                <span aria-hidden="true" data-testid="rail-unread-dot" className="absolute -top-0.5 -end-1 w-2.5 h-2.5 rounded-full bg-red-500" />
              ) : (
                <span aria-hidden="true" className="absolute -top-1.5 -end-2.5 flex items-center justify-center min-w-[16px] h-4 text-[0.625rem] font-bold rounded-full bg-red-600 text-white px-1">
                  {item.badge! > 99 ? "99+" : item.badge}
                </span>
              ))}
              {isActive && !mountainView && (
                <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-4 h-0.5 rounded-full bg-primary" />
              )}
            </div>
            <span className="text-[0.625rem] font-medium leading-tight truncate max-w-full">{t(item.labelKey)}</span>
          </Link>
        );
      })}

      {/* Plugin pages, after the built-in apps */}
      {pluginPages.map((page) => {
        const isActive = !activeAppId && isPluginPageActive(pathname, page);
        const PageIcon = iconForName(page.icon) ?? Puzzle;
        return (
          <Link
            prefetch={prefetchLinks}
            key={`plugin-page:${page.pluginId}:${page.id}`}
            href={pluginPageHref(page)}
            onClick={(e) => { if (interceptLeave(e)) return; if (activeAppId) onCloseInlineApp?.(); }}
            data-plugin-page-link={`${page.pluginId}/${page.id}`}
            title={page.pluginName}
            className={cn(
              "flex flex-col items-center justify-center gap-1 py-2 px-0.5 min-h-[44px] grow shrink-0 basis-[var(--tab-item-width,52px)]",
              "transition-colors duration-150",
              isActive
                ? "text-primary"
                : "text-muted-foreground hover:text-foreground"
            )}
            aria-current={isActive ? "page" : undefined}
            aria-label={pageName(page)}
          >
            <div className={cn(
              "relative",
              mountainView && isActive && "min-w-14 rounded-full bg-primary/15 px-4 py-[3px]"
            )}>
              <PageIcon className="w-5 h-5" />
              {pageBadgeShown(page) && (unreadCountStyle === 'dot' ? (
                <span aria-hidden="true" data-testid="rail-page-dot" className="absolute -top-0.5 -end-1 w-2.5 h-2.5 rounded-full bg-red-500" />
              ) : (
                <span aria-hidden="true" data-testid="rail-page-count" className="absolute -top-1.5 -end-2.5 flex items-center justify-center min-w-[16px] h-4 text-[0.625rem] font-bold rounded-full bg-red-600 text-white px-1">
                  {page.badge! > 99 ? "99+" : page.badge}
                </span>
              ))}
              {isActive && !mountainView && (
                <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-4 h-0.5 rounded-full bg-primary" />
              )}
            </div>
            <span className="text-[0.625rem] font-medium leading-tight truncate max-w-full">{page.title}</span>
          </Link>
        );
      })}

      {/* Custom sidebar apps (per-app mobile visibility) */}
      {visibleSidebarApps.filter((app) => app.showOnMobile).map((app) => {
        const isActive = activeAppId === app.id;
        return (
          <button
            key={app.id}
            onClick={() => {
              if (isActive) {
                onCloseInlineApp?.();
              } else if (app.openMode === 'tab') {
                window.open(app.url, '_blank', 'noopener,noreferrer');
              } else {
                onInlineApp?.(app.id, app.url, app.name);
              }
            }}
            className={cn(
              "flex flex-col items-center justify-center gap-1 py-2 px-0.5 min-h-[44px] grow shrink-0 basis-[var(--tab-item-width,52px)]",
              "transition-colors duration-150",
              isActive
                ? "text-primary"
                : "text-muted-foreground hover:text-foreground"
            )}
            aria-label={appBadge(app).label}
            title={appBadge(app).stateText}
          >
            <div className="relative">
              <SidebarAppIcon app={app} className="w-5 h-5" />
              <SidebarAppBadge mark={appBadge(app).mark} placement="icon" />
              {isActive && (
                <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-4 h-0.5 rounded-full bg-primary" />
              )}
            </div>
            <span className="text-[0.625rem] font-medium leading-tight truncate max-w-full">{app.name}</span>
          </button>
        );
      })}

      {/* Admin (Stalwart admins) - hard nav because /admin lives outside the [locale] tree */}
      {(isStalwartAdmin || adminActive) && (
        <a
          href={`${getPathPrefix()}/admin`}
          className={cn(
            "flex flex-col items-center justify-center gap-1 py-2 px-0.5 min-h-[44px] grow shrink-0 basis-[var(--tab-item-width,52px)]",
            "transition-colors duration-150",
            adminActive ? "text-primary" : "text-muted-foreground hover:text-foreground"
          )}
          aria-current={adminActive ? "page" : undefined}
        >
          <span className="relative">
            <Shield className="w-5 h-5" />
            {adminActive && !mountainView && (
              <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-4 h-0.5 rounded-full bg-primary" />
            )}
            {hasUpdate && (
              <span
                className={cn(
                  "absolute -top-0.5 -end-0.5 w-2 h-2 rounded-full ring-2 ring-background",
                  updateImportant ? "bg-red-500" : "bg-amber-500",
                )}
                aria-hidden="true"
              />
            )}
          </span>
          <span className="text-[0.625rem] font-medium leading-tight truncate max-w-full">{t("admin") || "Admin"}</span>
          {updateLabel && <span className="sr-only">{`, ${updateLabel}`}</span>}
        </a>
      )}

      </div>

      {/* Settings */}
      <Link
        prefetch={prefetchLinks}
        href="/settings"
        onClick={handleNavClick('settings')}
        data-tour="nav-settings"
        className={cn(
          "flex flex-col items-center justify-center gap-1 py-2 px-0.5 min-h-[44px] grow shrink-0 basis-[52px]",
          "transition-colors duration-150",
          isSettingsActive
            ? "text-primary"
            : "text-muted-foreground hover:text-foreground"
        )}
        aria-current={isSettingsActive ? "page" : undefined}
      >
        <div className="relative">
          <Settings className="w-5 h-5" />
          {isSettingsActive && (
            <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-4 h-0.5 rounded-full bg-primary" />
          )}
        </div>
        <span className="text-[0.625rem] font-medium leading-tight truncate max-w-full">{t("settings")}</span>
      </Link>
    </nav>
  );
}
