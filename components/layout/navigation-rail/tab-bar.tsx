"use client";

import { cn } from "@/lib/cn";
import { MoreVertical, Puzzle, Shield, Settings } from "@/components/icons";
import { NamedIcon } from "@/components/icons/use-named-icon";
import { ContextMenu, ContextMenuItem } from "@/components/ui/context-menu";
import type { UseContextMenuReturn } from "@/hooks/use-context-menu";
import { Link } from "@/i18n/navigation";
import { isPluginPageActive, pluginPageHref } from "@/hooks/use-plugin-pages";
import { interceptLeave } from "@/lib/leave-guard";
import { SidebarAppIcon } from "@/components/layout/sidebar-app-icon";
import { SidebarAppBadge, type SidebarAppBadgeView } from "@/components/layout/sidebar-app-badge";
import { getPathPrefix } from "@/lib/browser-navigation";
import { type RailItemId, type NavItem, type MoreEntry } from "@/components/layout/navigation-rail/rail-items";
import { type RegisteredPage } from "@/lib/plugin-sandbox/pages";
import { type useTranslations } from "next-intl";
import { type UnreadCountStyle } from "@/lib/accessibility-settings";
import { type ResolvedSidebarApp } from "@/lib/sidebar-apps";

/** The narrowest a tab bar entry gets: an icon and a short word, a thumb's width. */
export const TAB_MIN_WIDTH = 52;

/**
 * Which of the tab bar's entries stand on it, for a bar `barWidth` px wide
 * with Settings at its end. null when all of them fit. Otherwise the entries
 * for which `foldable` says no (the built-in apps, Admin) stay, then the
 * others in order as far as they fit next to More, which lists the rest. The
 * open entry (`activeKey`) is always on the bar: it takes the place of the
 * last foldable entry shown.
 */
export function tabBarFit(keys: string[], barWidth: number, activeKey: string | null, foldable: (key: string) => boolean): Set<string> | null {
  if (!barWidth) return null;
  // Settings takes one place.
  const places = Math.max(1, Math.floor(barWidth / TAB_MIN_WIDTH) - 1);
  if (keys.length <= places) return null;
  const shown = new Set(keys.filter((key) => !foldable(key)));
  // One place for More.
  let free = places - 1 - shown.size;
  for (const key of keys) {
    if (free <= 0) break;
    if (shown.has(key)) continue;
    shown.add(key);
    free -= 1;
  }
  if (activeKey && keys.includes(activeKey) && !shown.has(activeKey)) {
    const last = [...keys].reverse().find((key) => foldable(key) && shown.has(key));
    if (last) shown.delete(last);
    shown.add(activeKey);
  }
  return shown;
}

/** A tab bar entry: all of them share the bar equally, none narrower than a thumb. */
const TAB_ENTRY = "flex flex-col items-center justify-center gap-1 py-2 px-0.5 min-h-[44px] min-w-0 grow shrink basis-0";

export interface PhoneTabBarProps {
  activeAppId: string | null | undefined;
  adminActive: boolean;
  appBadge: (app: { id: string; name: string; }) => SidebarAppBadgeView;
  badgeShown: (item: NavItem) => boolean;
  className: string | undefined;
  getIsActive: (href: string, itemId: string) => boolean;
  handleNavClick: (itemId: RailItemId) => (e: React.MouseEvent<Element, MouseEvent>) => void;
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
  /** Whether an entry (`app:<id>`, `page:<plugin>/<id>`, `sidebar-app:<id>`, `admin`) stands on the bar; the rest are in More. */
  onBar: (key: string) => boolean;
  /** What More lists, with its menu; no More while every entry fits. */
  more: { entries: MoreEntry[]; marked: boolean; current: boolean; menu: UseContextMenuReturn<null> };
  unreadCountStyle: UnreadCountStyle;
  updateImportant: boolean;
  updateLabel: string | null;
  visibleItems: NavItem[];
  visibleSidebarApps: ResolvedSidebarApp[];
}

/**
 * The phone's tab bar: the apps and plugin pages, as many as fit at a thumb's
 * width, then More for the rest, and Settings at the end. The open page is
 * always on the bar.
 */
export function renderPhoneTabBar({
  activeAppId, adminActive, appBadge, badgeShown, className, getIsActive, handleNavClick,
  hasUpdate, isSettingsActive, isStalwartAdmin, itemName, mountainView, onCloseInlineApp,
  onInlineApp, onBar, more, pageBadgeShown, pageName, pathname, pluginPages, prefetchLinks, t, tabBarRef, tabBarScrollRef,
  unreadCountStyle, updateImportant, updateLabel, visibleItems, visibleSidebarApps,
}: PhoneTabBarProps) {
  const moreOpen = more.menu.contextMenu.isOpen;
  const isAdminCurrent = adminActive && !activeAppId;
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
      <div
        ref={tabBarScrollRef}
        data-mobile-navigation-scroll=""
        // No box of its own: its entries share the bar with Settings, all equally wide.
        className="contents"
      >
      {visibleItems.filter((item) => onBar(`app:${item.id}`)).map((item) => {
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
              TAB_ENTRY,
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
      {pluginPages.filter((page) => onBar(`page:${page.pluginId}/${page.id}`)).map((page) => {
        const isActive = !activeAppId && isPluginPageActive(pathname, page);
        return (
          <Link
            prefetch={prefetchLinks}
            key={`plugin-page:${page.pluginId}:${page.id}`}
            href={pluginPageHref(page)}
            onClick={(e) => { if (interceptLeave(e)) return; if (activeAppId) onCloseInlineApp?.(); }}
            data-plugin-page-link={`${page.pluginId}/${page.id}`}
            title={page.pluginName}
            className={cn(
              TAB_ENTRY,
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
              <NamedIcon name={page.icon} fallback={Puzzle} className="w-5 h-5" />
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
      {visibleSidebarApps.filter((app) => app.showOnMobile && onBar(`sidebar-app:${app.id}`)).map((app) => {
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
              TAB_ENTRY,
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

      {/* What doesn't fit, as the rail's More (#1932) */}
      {more.entries.length > 0 && (
        <button
          type="button"
          data-tab-more=""
          onClick={(ev) => (moreOpen ? more.menu.closeContextMenu() : more.menu.openContextMenuFrom(ev.currentTarget, null, "end"))}
          className={cn(
            TAB_ENTRY,
            "transition-colors duration-150",
            more.current ? "text-primary" : "text-muted-foreground hover:text-foreground"
          )}
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          aria-current={more.current ? "page" : undefined}
          aria-label={more.marked ? t("more_apps_marked") : t("more_apps")}
        >
          <span className="relative">
            <MoreVertical className="w-5 h-5" />
            {more.marked && <span aria-hidden="true" data-testid="tab-more-dot" className="absolute -top-0.5 -end-1 w-2.5 h-2.5 rounded-full bg-red-500" />}
          </span>
          <span aria-hidden="true" className="text-[0.625rem] font-medium leading-tight truncate max-w-full">{t("more_apps")}</span>
        </button>
      )}
      {more.entries.length > 0 && <ContextMenu ref={more.menu.menuRef} isOpen={moreOpen} position={more.menu.contextMenu.position} onClose={more.menu.closeContextMenu} label={t("more_apps")}>
        {more.entries.map((entry) => (
          <ContextMenuItem
            key={entry.key}
            icon={entry.icon}
            label={entry.label}
            badge={entry.badge}
            current={entry.current}
            onClick={() => { more.menu.closeContextMenu(); entry.open(); }}
          />
        ))}
      </ContextMenu>}

      {/* Admin (Stalwart admins) - hard nav because /admin lives outside the [locale] tree */}
      {(isStalwartAdmin || adminActive) && (
        <a
          href={`${getPathPrefix()}/admin`}
          onClick={(e) => {
            if (adminActive && activeAppId) {
              e.preventDefault();
              onCloseInlineApp?.();
              return;
            }
            interceptLeave(e);
          }}
          className={cn(
            TAB_ENTRY,
            "transition-colors duration-150",
            isAdminCurrent ? "text-primary" : "text-muted-foreground hover:text-foreground"
          )}
          aria-current={isAdminCurrent ? "page" : undefined}
        >
          <span className="relative">
            <Shield className="w-5 h-5" />
            {isAdminCurrent && !mountainView && (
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
          TAB_ENTRY,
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
