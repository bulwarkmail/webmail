"use client";

import { useFolderHeaderShown } from "@/hooks/use-folder-header-shown";
import { useState, useRef, useEffect, useCallback } from "react";
import { Mail, Calendar, ListCheck, Users, Folder, Settings } from "@/components/icons";
import { useConfig } from "@/hooks/use-config";
import { useThemeStore } from "@/stores/theme-store";
import { usePathname, useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { useSettingsStore } from "@/stores/settings-store";
import { usePolicyStore } from "@/stores/policy-store";
import { useResolvedSidebarApps } from "@/hooks/use-resolved-sidebar-apps";
import { useBuiltInAppsShown } from "@/hooks/use-built-in-apps-shown";
import { useAuthStore } from "@/stores/auth-store";
import { useAccountStore } from "@/stores/account-store";
import { useUpdateStore, selectHasUpdate } from "@/stores/update-store";
import { cn } from "@/lib/cn";
import { type StorageQuota } from "@/lib/quota";
import { useContextMenu } from "@/hooks/use-context-menu";
import { ContextMenu, ContextMenuItem } from "@/components/ui/context-menu";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { useStalwartAdmin } from "@/hooks/use-stalwart-admin";
import { withBasePath } from "@/lib/browser-navigation";
import { pluginPageHref, usePluginPages } from "@/hooks/use-plugin-pages";
import type { RegisteredPage } from "@/lib/plugin-sandbox/pages";
import { useBottomControls } from "@/hooks/use-bottom-controls";
import { useAllInboxesUnread } from "@/hooks/use-all-inboxes-unread";
import { useOverdueTaskCount } from "@/hooks/use-overdue-task-count";
import { readLogoHint, readRailHints, writeLogoHint, writePluginPageHints, writeRailHints, type RailHint } from "@/lib/boot-skeleton/hints";
import { useStalwartAdminSettled } from "@/lib/admin/stalwart-admin-settled";
import { usePrefetchAfterStart } from "@/hooks/use-prefetch-after-start";
import { savePendingMailto } from "@/lib/protocol-handlers/session";
import { useSidebarAppBadges } from "@/components/layout/sidebar-app-badge";
import { useRailOverflow } from "@/hooks/use-rail-overflow";
import { type NavItem, type RailItemId } from "@/components/layout/navigation-rail/rail-items";
import { renderRailFooter } from "@/components/layout/navigation-rail/rail-footer";
import { renderRailEntries } from "@/components/layout/navigation-rail/rail-entries";
import { renderPhoneTabBar, tabBarFit } from "@/components/layout/navigation-rail/tab-bar";
import { isPluginPageActive } from "@/hooks/use-plugin-pages";
import { useRailMenu } from "@/components/layout/navigation-rail/rail-menu";
import { useProTabStore, type ProAppTabKind } from "@/stores/pro-tab-store";
import { moreMenuEntries } from "@/components/layout/navigation-rail/more-entries";
import { useOpenSettings } from "@/hooks/use-open-settings";

/** How long the rail keeps a place for an answer from the server that has not come. */
const RAIL_ANSWER_WAIT_MS = 8000;

interface NavigationRailProps {
  orientation?: "vertical" | "horizontal";
  collapsed?: boolean;
  className?: string;
  quota?: StorageQuota | null;
  onLogout?: () => void;
  onShowShortcuts?: () => void;
  onManageApps?: () => void;
  onInlineApp?: (appId: string, url: string, name: string) => void;
  onCloseInlineApp?: () => void;
  activeAppId?: string | null;
  /**
   * If provided, intercepts the rail's built-in route navigation. Return
   * `true` to prevent the underlying `<Link>` from navigating - used by the
   * Pro interface to open the route as a tab instead. The visual rail is
   * unchanged.
   */
  onNavigate?: (itemId: RailItemId) => boolean | void;
  /**
   * When `onNavigate` is in use, this controls which nav item the rail
   * highlights as active (since the URL alone no longer reflects the
   * active app).
   */
  activeItemId?: RailItemId | null;
  /** With `onNavigate`: opens a plugin's page, and the address of the one in front. */
  onOpenPage?: (page: RegisteredPage) => void;
  activePagePath?: string | null;
  /**
   * The admin panel's own rail: shows the Admin entry as the current one,
   * for password admins too, who are not Stalwart admins.
   */
  adminActive?: boolean;
  /**
   * Pro shell only: renders a Search entry that opens the global search
   * palette (#641) instead of navigating anywhere.
   */
  onOpenSearch?: () => void;
  /**
   * Opens the composer from the rail's Compose button. The mail page passes
   * it; other pages leave it out, and the button goes to the mail page and
   * opens it there.
   */
  onCompose?: () => void;
  /** Pro shell only: the rail can be folded away (setting `railFolded`). */
  foldable?: boolean;
}

export function NavigationRail({
  orientation = "vertical",
  collapsed = false,
  className,
  quota,
  onLogout,
  onShowShortcuts,
  onManageApps,
  onInlineApp,
  onCloseInlineApp,
  activeAppId,
  onNavigate,
  activeItemId,
  onOpenPage,
  activePagePath,
  onOpenSearch,
  onCompose,
  adminActive = false,
  foldable,
}: NavigationRailProps) {
  const t = useTranslations("sidebar");
  const tGlobalSearch = useTranslations("global_search");
  // The phone tab bar: toasts sit above it.
  const tabBarRef = useBottomControls(orientation === "horizontal");
  const routePath = usePathname();
  // In the Pro shell the route is always /pro: the tab in front says which page is shown.
  const pathname = onNavigate ? activePagePath ?? "" : routePath;
  // Not while the page starts on "/" (see the hook).
  const prefetchLinks = usePrefetchAfterStart(routePath) ? undefined : false;
  const tabBarScrollRef = useRef<HTMLDivElement>(null);
  const [tabBarWidth, setTabBarWidth] = useState(0);
  useEffect(() => {
    const bar = tabBarScrollRef.current;
    if (!bar || typeof ResizeObserver === "undefined") return;
    // The whole bar, Settings included: what fits decides what goes into More.
    const nav = bar.parentElement ?? bar;
    const observer = new ResizeObserver(() => setTabBarWidth(nav.clientWidth));
    observer.observe(nav);
    return () => observer.disconnect();
  }, [orientation]);
  const router = useRouter();
  const openSettings = useOpenSettings();
  const { appLogoLightUrl, appLogoDarkUrl, isLoading: configLoading } = useConfig();
  const resolvedTheme = useThemeStore((s) => s.resolvedTheme);
  const client = useAuthStore((s) => s.client);
  const railHints = adminActive && !client && (!!onLogout || !!onCompose) ? readRailHints() : null;
  const supportsFiles = client ? client.supportsFiles() : (railHints?.includes('files') ?? false);
  const showRailAccountList = useSettingsStore((s) => s.showRailAccountList);
  const railSettingsWithApps = useSettingsStore((s) => s.railSettingsWithApps);
  const showAccessibilityButton = useSettingsStore((s) => s.showAccessibilityButton);
  const simpleMode = useSettingsStore((s) => s.simpleMode);
  const statusBar = useSettingsStore((s) => s.statusBar);
  const mountainView = useSettingsStore((s) => s.interfaceLayout === 'mountain-view');
  // Compose heads the desktop rail as the first action of every page. Not on
  // the phone's tab bar, which keeps its width for the apps (the mail page
  // floats Compose over the list), under Mountain View, whose folder column
  // has its own, on the Pro shell's rail, whose panes have their own button,
  // or on the admin panel's rail when no webmail account is signed in.
  // Nor beside the mail's folder pane while that has New message in its bar.
  const folderHeaderShown = useFolderHeaderShown();
  const composeOnRail = !mountainView && !onNavigate && (!adminActive || !!onLogout || !!onCompose) && !(folderHeaderShown && !!onCompose && !adminActive);
  const handleRailCompose = useCallback(() => {
    if (onCompose) {
      onCompose();
      return;
    }
    // The mail page opens a pending in-app draft when it mounts.
    savePendingMailto({ to: [], cc: [], bcc: [], subject: "", body: "", inApp: true });
    router.push("/");
  }, [onCompose, router]);
  const sidebarAppsEnabled = usePolicyStore((s) => s.isFeatureEnabled('sidebarAppsEnabled'));
  const filesEnabled = usePolicyStore((s) => s.isFeatureEnabled('filesEnabled'));
  // Tasks as their own app (#1698): an entry of their own after the calendar.
  const appsShown = useBuiltInAppsShown(railHints);
  // Operator-provided apps (#931) plus the user's own; the gate above only
  // removes the user's, so a pinned set still shows when custom apps are off.
  const visibleSidebarApps = useResolvedSidebarApps();
  // Pages plugins added (api.ui.setPages); listed after the built-in apps.
  const pluginPages = usePluginPages();
  // Every signed-in account's inbox, as the favicon and the tab title count
  // it (mail-6), unless Notifications says to count the open one only.
  const inboxUnread = useAllInboxesUnread();
  // Drawn like the mail's count, under the same style.
  const overdueTasks = useOverdueTaskCount(appsShown.tasks);
  const isStalwartAdmin = useStalwartAdmin();
  // In the Pro shell the console's tab keeps its entry here, for a password admin too.
  const adminTabOpen = useProTabStore((s) => !!onNavigate && s.tabs.some((tab) => tab.kind === 'admin'));
  // What the last session's rail showed of the things this one learns late
  // (lib/boot-skeleton/hints.ts): the logo comes with the configuration, the
  // admin entry and the storage ring with answers from the server. Their
  // places are kept from the first render, as the page skeleton drew them,
  // until the answer is in, so the rail's entries don't move when it is.
  const [lastRail] = useState(() => (adminActive ? null : readRailHints()));
  const [lastLogo] = useState(() => (adminActive ? "" : readLogoHint()));
  const adminSettled = useStalwartAdminSettled();
  // An answer that never comes (a server without quotas, a request that
  // failed) stops holding a place after a while. The wait runs only while a
  // place is held, so a rail with nothing to wait for is not drawn again.
  const [answersLate, setAnswersLate] = useState(false);
  const adminAnswered = isStalwartAdmin || adminSettled;
  const quotaAnswered = quota != null;
  const waiting = !!client && !answersLate
    && ((!adminAnswered && (lastRail?.includes('admin') ?? false)) || (!quotaAnswered && (lastRail?.includes('quota') ?? false)));
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setAnswersLate(true), RAIL_ANSWER_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  const adminKnown = adminAnswered || answersLate;
  const quotaKnown = quotaAnswered || answersLate;
  const adminHeld = !adminKnown && (lastRail?.includes('admin') ?? false);
  const quotaHeld = !quotaKnown && (lastRail?.includes('quota') ?? false);
  const hasUpdate = useUpdateStore(selectHasUpdate);
  const updateSeverity = useUpdateStore((s) => s.status?.severity);
  const startUpdatePolling = useUpdateStore((s) => s.startPolling);
  useEffect(() => { startUpdatePolling(); }, [startUpdatePolling]);
  const updateImportant = updateSeverity === 'security' || updateSeverity === 'deprecated';
  const tShell = useTranslations("shell");
  // Settings > Accessibility: the unread count as a number, as a dot, or not
  // at all. A dot keeps the count in the link's name; hidden drops it too.
  const unreadCountStyle = useSettingsStore((s) => s.unreadCountStyle);
  const badgeShown = (item: NavItem) => item.badge != null && item.badge > 0 && unreadCountStyle !== 'hidden';
  // Counts that inline apps report from their frame (bulwark:app-badge), or
  // a mark that their count cannot be trusted ("!" signed out, "?").
  const appBadge = useSidebarAppBadges();
  // "Mail, 3 unread": the badge itself is hidden from screen readers. Tasks
  // count what is overdue, not what is unread.
  const itemName = (item: NavItem) => {
    if (!badgeShown(item)) return t(item.labelKey);
    const key = item.id === "tasks" ? "name_overdue" : "name_unread";
    return tShell(key, { name: t(item.labelKey), count: item.badge ?? 0 });
  };
  // A plugin page's count (api.ui.setPages / setPageBadge), drawn and named
  // like the mail's, under the same style; its name "Calls, 2".
  const pageBadgeShown = (page: RegisteredPage) => page.badge != null && page.badge > 0 && unreadCountStyle !== 'hidden';
  const pageName = (page: RegisteredPage) =>
    pageBadgeShown(page) ? tShell("name_count", { name: page.title, count: page.badge ?? 0 }) : undefined;
  // Said with the admin entry; its dot alone is not announced.
  const updateLabel = hasUpdate ? tShell(updateImportant ? "update_important" : "update_available") : null;

  // Account list for rail
  const accounts = useAccountStore((s) => s.accounts);
  // Read activeAccountId from authStore so the rail's account row matches the actually-loaded
  // session - accountStore has its own persisted copy that can drift out of sync.
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const switchAccount = useAuthStore((s) => s.switchAccount);
  const logout = useAuthStore((s) => s.logout);
  const logoutAll = useAuthStore((s) => s.logoutAll);
  // Sign out: the app's own menu, as every ⋮ and right-click has it.
  const logoutMenu = useContextMenu<null>();
  const logoutMenuOpen = logoutMenu.contextMenu.isOpen;
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);



  const settingsInApps = orientation === "vertical" && railSettingsWithApps;
  const navItems: NavItem[] = [
    { id: "mail", icon: Mail, labelKey: "mail", href: "/", badge: inboxUnread },
    { id: "calendar", icon: Calendar, labelKey: "calendar", href: "/calendar", hidden: !appsShown.calendar },
    { id: "tasks", icon: ListCheck, labelKey: "tasks", href: "/tasks", hidden: !appsShown.tasks, badge: overdueTasks, urgent: true },
    { id: "contacts", icon: Users, labelKey: "contacts", href: "/contacts", hidden: !appsShown.contacts },
    { id: "files", icon: Folder, labelKey: "files", href: "/files", hidden: !supportsFiles || !filesEnabled },
    { id: "settings", icon: Settings, labelKey: "settings", href: "/settings", hidden: !settingsInApps },
  ];

  // When the host (e.g. the Pro shell) takes over navigation via `onNavigate`,
  // it tells us which item is active; otherwise we infer it from the URL.
  const isSettingsActive = onNavigate
    ? activeItemId === 'settings'
    : !activeAppId && pathname.startsWith("/settings");

  const visibleItems = navItems.filter((item) => !item.hidden);

  // The vertical rail's upper part, in its fixed order: what does not fit its
  // height goes into More, at its end (#1932).
  const railKeys = [
    ...visibleItems.map((item) => `app:${item.id}`),
    ...pluginPages.map((page) => `page:${page.pluginId}/${page.id}`),
    ...(visibleSidebarApps.length > 0 ? ["separator"] : []),
    ...visibleSidebarApps.map((app) => `sidebar-app:${app.id}`),
    ...(sidebarAppsEnabled && onManageApps ? ["add-app"] : []),
  ];
  const { navRef: railNavRef, shown: railShown } = useRailOverflow(railKeys, orientation === "vertical", collapsed);
  // The open plugin page or app is always on the rail: past what fits, it
  // takes the place of the last one that does.
  const activeEntryKey = activeAppId
    ? `sidebar-app:${activeAppId}`
    : (() => {
      const page = pluginPages.find((p) => isPluginPageActive(pathname, p));
      return page ? `page:${page.pluginId}/${page.id}` : null;
    })();
  const railOn = railShown === null ? null : new Set(railKeys.slice(0, railShown));
  if (railOn && activeEntryKey && railKeys.includes(activeEntryKey) && !railOn.has(activeEntryKey)) {
    const last = railKeys.slice(0, railShown!).reverse().find((key) => key.startsWith("page:") || key.startsWith("sidebar-app:"));
    if (last) {
      railOn.delete(last);
      railOn.add(activeEntryKey);
    }
  }
  const onRail = (key: string) => railOn === null || railOn.has(key);
  const moreMenu = useContextMenu<null>();
  const railMenu = useRailMenu(onManageApps);
  // The phone tab bar's More, for the plugin pages and apps that don't fit it.
  const tabMoreMenu = useContextMenu<null>();
  const moreMenuOpen = moreMenu.contextMenu.isOpen;
  // More gone (the rail grew): its menu goes with it, not to come back later.
  const moreShown = railShown !== null;
  const closeMoreMenu = moreMenu.closeContextMenu;
  useEffect(() => {
    if (!moreShown) closeMoreMenu();
  }, [moreShown, closeMoreMenu]);

  // Each app draws its own tab bar, so its scroll position starts over: bring
  // the current entry back into view when it lies past the edge of a full bar.
  // Not only when the address changes: on a page opened from a link or a
  // reload the plugin pages (and the apps the session offers) arrive after
  // the bar is drawn, and the entries take their width once the bar is
  // measured, so the current entry, a plugin page's above all, is not there
  // yet or moves along. A page's badge changing is no reason to scroll back a
  // bar the user scrolled: only which entries there are, in which order.
  const tabBarEntries = [
    ...visibleItems.map((item) => item.id),
    ...pluginPages.map((page) => `${page.pluginId}/${page.id}`),
    ...visibleSidebarApps.filter((app) => app.showOnMobile).map((app) => `app:${app.id}`),
  ].join("|");
  useEffect(() => {
    if (orientation !== "horizontal") return;
    tabBarScrollRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [orientation, pathname, activeAppId, tabBarEntries, tabBarWidth]);

  // Leave the next page load's skeleton a note of what this rail shows
  // (lib/boot-skeleton/hints.ts). Only once a session is up: before that the
  // rail is still missing the apps the server offers.
  const quotaShown = !!quota && quota.total > 0;
  useEffect(() => {
    if (!client || adminActive) return;
    const items: RailHint[] = [];
    for (const item of navItems) if (item.id !== 'mail' && item.id !== 'settings' && !item.hidden) items.push(item.id as RailHint);
    if (sidebarAppsEnabled && onManageApps) items.push('add-app');
    // Not yet answered: what the last session saw stands.
    if (adminKnown ? isStalwartAdmin : adminHeld) items.push('admin');
    if (showAccessibilityButton) items.push('a11y');
    if (quotaKnown ? quotaShown : quotaHeld) items.push('quota');
    writeRailHints(items);
    // navItems is rebuilt every render; its inputs are listed instead.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, adminActive, appsShown.calendar, appsShown.tasks, appsShown.contacts, supportsFiles, filesEnabled, sidebarAppsEnabled, !!onManageApps, isStalwartAdmin, showAccessibilityButton, quotaShown, adminKnown, quotaKnown, adminHeld, quotaHeld]);

  // And how many plugin pages it lists: the skeleton draws as many entries
  // where theirs arrive, so they don't push the rest down when they do.
  const pluginPageCount = pluginPages.length;
  useEffect(() => {
    if (!client || adminActive) return;
    writePluginPageHints(pluginPageCount);
  }, [client, adminActive, pluginPageCount]);

  // The logo, from the configuration; until that is in, the one the last
  // session drew, which the page skeleton shows too.
  const configuredLogo = withBasePath(resolvedTheme === 'dark' ? (appLogoDarkUrl || appLogoLightUrl) : (appLogoLightUrl || appLogoDarkUrl));
  const logoUrl = configLoading ? (configuredLogo || lastLogo) : configuredLogo;
  useEffect(() => {
    if (!client || adminActive || configLoading) return;
    writeLogoHint(configuredLogo || "");
  }, [client, adminActive, configLoading, configuredLogo]);

  const getIsActive = (href: string, itemId: string) => {
    if (activeAppId) return false;
    if (onNavigate) {
      return activeItemId === itemId;
    }
    if (href === "/") {
      // "/" becomes the folder's address, and a reload or a link starts there: `/mail/folder/inbox`.
      return pathname === "/" || pathname === "" || pathname === "/mail" || pathname.startsWith("/mail/");
    }
    return pathname.startsWith(href);
  };

  const handleNavClick = (itemId: RailItemId) =>
    (e: React.MouseEvent) => {
      if (onNavigate) {
        const intercepted = onNavigate(itemId);
        if (intercepted !== false) {
          e.preventDefault();
        }
        return;
      }
      const closeInlineApp = () => { if (activeAppId) onCloseInlineApp?.(); };
      if (itemId === 'settings') openSettings({ event: e, onOpen: closeInlineApp });
      else closeInlineApp();
    };

  if (orientation === "horizontal") {
    // The tab bar: the apps and Admin stay, plugin pages and the user's
    // apps past what fits go into More, the open one always on the bar.
    const mobileApps = visibleSidebarApps.filter((app) => app.showOnMobile);
    const tabKeys = [
      ...visibleItems.map((item) => `app:${item.id}`),
      ...pluginPages.map((page) => `page:${page.pluginId}/${page.id}`),
      ...mobileApps.map((app) => `sidebar-app:${app.id}`),
      ...(isStalwartAdmin || adminActive ? ["admin"] : []),
    ];
    const tabOn = tabBarFit(tabKeys, tabBarWidth, activeEntryKey, (key) => key.startsWith("page:") || key.startsWith("sidebar-app:"));
    const onBar = (key: string) => tabOn === null || tabOn.has(key);
    const tabMore = moreMenuEntries({
      activeAppId, appBadge, badgeShown, getIsActive, onCloseInlineApp, onInlineApp, onManageApps: undefined, onNavigate, onOpenPage,
      onRail: onBar, pageBadgeShown, pathname, pluginPages, router, sidebarAppsEnabled, t, unreadCountStyle,
      visibleItems, visibleSidebarApps: mobileApps,
    });
    return renderPhoneTabBar({
      activeAppId, adminActive, appBadge, badgeShown, className, getIsActive, handleNavClick,
      hasUpdate, isSettingsActive, isStalwartAdmin, itemName, mountainView, onCloseInlineApp,
      onInlineApp, onBar, pageBadgeShown, pageName, pathname, pluginPages, prefetchLinks, t, tabBarRef, tabBarScrollRef,
      more: { entries: tabMore.moreEntries, marked: tabMore.moreMarked, current: tabMore.moreCurrent, menu: tabMoreMenu },
      unreadCountStyle, updateImportant, updateLabel, visibleItems, visibleSidebarApps,
    });
  }

  // The Pro shell's status bar has the storage already.
  const quotaInStatusBar = !!foldable && statusBar;
  const quotaUsagePercent = quota && quota.total > 0 ? Math.min((quota.used / quota.total) * 100, 100) : 0;

  const { openSidebarApp, moreEntries, moreMarked, moreCurrent } = moreMenuEntries({
    activeAppId, appBadge, badgeShown, getIsActive, onCloseInlineApp, onInlineApp, onManageApps, onNavigate, onOpenPage,
    onRail, pageBadgeShown, pathname, pluginPages, router, sidebarAppsEnabled, t, unreadCountStyle,
    visibleItems, visibleSidebarApps,
  });

  // What an entry's menu opens: the entry itself, by the way a click on it takes.
  const everyEntry = moreMenuEntries({
    activeAppId, appBadge, badgeShown, getIsActive, onCloseInlineApp, onInlineApp, onManageApps, onNavigate, onOpenPage,
    onRail: () => false, pageBadgeShown, pathname, pluginPages, router, sidebarAppsEnabled, t, unreadCountStyle,
    visibleItems, visibleSidebarApps,
  }).moreEntries;
  const entryMenu = (key: string) => {
    const open = everyEntry.find((entry) => entry.key === key)?.open;
    if (!open) return undefined;
    const item = visibleItems.find(({ id }) => key === `app:${id}`);
    const page = pluginPages.find((p) => key === `page:${p.pluginId}/${p.id}`);
    const app = visibleSidebarApps.find(({ id }) => key === `sidebar-app:${id}`);
    const tabs = useProTabStore.getState();
    return railMenu.entry({
      app: item?.id,
      open,
      href: item?.href ?? (page ? pluginPageHref(page) : app?.url),
      openTab: item ? () => tabs.openTab(item.id as ProAppTabKind)
        : page ? () => tabs.openPluginPageTab({ pluginId: page.pluginId, pageId: page.id }, page.title)
          : app && app.openMode !== 'tab' ? () => tabs.openSidebarAppTab(app.id, app.name) : undefined,
    });
  };

  return (
    <div
      // The whole column, logo included: on macOS it makes room for the traffic
      // lights at its top (app/globals.css).
      data-window-rail=""
      className={cn(
        // On a short window (a phone on its side) the whole rail scrolls: the
        // pinned group at the bottom left the apps room for two icons.
        "flex flex-col h-full scroll-hidden [@media(max-height:32rem)]:overflow-y-auto",
        collapsed ? "items-center" : "",
        className
      )}
    >
      {logoUrl ? (
        <div className="flex items-center justify-center py-3 px-1">
          <img
            src={logoUrl}
            alt=""
            className="w-8 h-8 object-contain"
          />
        </div>
      ) : null}

      <nav
        ref={railNavRef}
        data-rail-list="top"
        className={cn(
          "flex flex-col flex-1 min-h-0 overflow-y-auto scroll-hidden [@media(max-height:32rem)]:flex-none [@media(max-height:32rem)]:overflow-visible",
          // Its first button is level with what stands in the h-14 row beside it.
          collapsed ? "items-center gap-1 pt-2 pb-3 px-1" : "gap-0.5 py-2 px-2",
        )}
        role="navigation"
        aria-label={t("nav_label")}
      >
        {renderRailEntries({
          activeAppId, appBadge, badgeShown, collapsed, composeOnRail, entryMenu, getIsActive, handleNavClick,
          handleRailCompose, itemName, moreCurrent, moreEntries, moreMarked, moreMenu, moreMenuOpen,
          onCloseInlineApp, onManageApps, onOpenPage, onOpenSearch, onRail, openSidebarApp, pageBadgeShown, pageName,
          pathname, pluginPages, prefetchLinks, sidebarAppsEnabled, t, tGlobalSearch, unreadCountStyle,
          visibleItems, visibleSidebarApps,
        })}
      </nav>
      <ContextMenu
        ref={moreMenu.menuRef}
        isOpen={moreMenuOpen}
        position={moreMenu.contextMenu.position}
        onClose={moreMenu.closeContextMenu}
        label={t("more_apps")}
      >
        {moreEntries.map((entry) => (
          <ContextMenuItem
            key={entry.key}
            icon={entry.icon}
            label={entry.label}
            badge={entry.badge}
            current={entry.current}
            onClick={() => { moreMenu.closeContextMenu(); entry.open(); }}
          />
        ))}
      </ContextMenu>

      {railMenu.menu}

      <PluginSlot name="navigation-rail-bottom" />

      {/* Footer: Admin + Settings + Help + Storage Quota + Sign Out + Push Status */}
      {renderRailFooter({
        accounts, activeAccountId, activeAppId, adminActive: adminActive || (!!onNavigate && activeItemId === 'admin'), foldable, handleNavClick, hasUpdate, hideSettings: settingsInApps, isSettingsActive,
        isStalwartAdmin: isStalwartAdmin || adminHeld || adminTabOpen, quotaHeld: quotaHeld && !quotaInStatusBar,
        logout, logoutAll, logoutMenu, logoutMenuOpen, onCloseInlineApp, onLogout, onShowShortcuts, prefetchLinks, quota: quotaInStatusBar ? null : quota,
        quotaUsagePercent, router, setShowShortcutsModal, showAccessibilityButton, showRailAccountList,
        showShortcutsModal, simpleMode, switchAccount, t, updateImportant, updateLabel,
      })}
    </div>
  );
}
