"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Grid3x3,
  Keyboard,
  Mail,
  Menu,
  Search,
  Puzzle,
  Settings,
  Shield,
  Calendar, ListCheck, Users, Filter, Folder,
} from "@/components/icons";
import { NamedIcon } from "@/components/icons/use-named-icon";
import type { AppIcon as AppIconType } from "@/components/icons";
import { useOutsidePress } from "@/hooks/use-dismiss";
import { useTranslations } from "next-intl";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { useAuthStore } from "@/stores/auth-store";
import { useAccountStore } from "@/stores/account-store";
import { toUnicodeEmail } from "@/lib/idn";
import { useConfig } from "@/hooks/use-config";
import { usePolicyStore } from "@/stores/policy-store";
import { useResolvedSidebarApps } from "@/hooks/use-resolved-sidebar-apps";
import { useThemeStore } from "@/stores/theme-store";
import { useUIStore } from "@/stores/ui-store";
import { useMenuNavigation } from "@/hooks/use-menu-navigation";
import { onAdminLinkClick } from "@/lib/admin/open-console";
import { getPathPrefix, withBasePath } from "@/lib/browser-navigation";
import { useStalwartAdmin } from "@/hooks/use-stalwart-admin";
import { useUpdateStore, selectHasUpdate } from "@/stores/update-store";
import { cn } from "@/lib/cn";
import { readRailHints } from "@/lib/boot-skeleton/hints";
import { openKeyboardShortcuts } from "@/lib/app-commands";
import { useSettingsStore } from "@/stores/settings-store";
import { AppMenu } from "@/components/layout/app-menu";
import { MenuShortcut } from "@/components/ui/context-menu";
import { setMenuBarSlot } from "@/lib/desktop/menu-bar-slot";
import { AccountSwitcher } from "@/components/layout/account-switcher";
import { useAllAccountsReachable, useMailCommand } from "@/hooks/use-all-accounts";
import { SidebarAppIcon } from "@/components/layout/sidebar-app-icon";
import { SidebarAppBadge, useSidebarAppBadges } from "@/components/layout/sidebar-app-badge";
import { SearchBox, type ContactSearchField } from "@/components/search/search-box";
import { PluginActions } from "@/components/plugins/plugin-actions";
import { usePluginPages, pluginPageHref, isPluginPageActive } from "@/hooks/use-plugin-pages";
import { NotificationBell } from "@/components/notifications/notification-center";
import type { ContactSuggestion } from "@/lib/search-suggestions";
import { useConnectionState } from "@/hooks/use-connection-state";
import { canOpenSettingsOffline } from "@/lib/offline/shell";
import { toast } from "@/stores/toast-store";

/** The top bar is not about any one item: plugin clicks carry no context. */
const TOP_BAR_CONTEXT: Record<string, unknown> = {};

/** Mail search, which only the mail surface puts into the bar. */
interface MvTopBarSearch {
  query: string;
  onQueryChange: (value: string) => void;
  onSubmit: (query: string) => void;
  onClear: () => void;
  onSelectContact: (contact: ContactSuggestion, field: ContactSearchField) => void;
  /** Opens the advanced-filter panel that lives under the message list. */
  onToggleFilters: () => void;
  filtersOpen: boolean;
  activeFilterCount: number;
  disabled?: boolean;
  /**
   * Receives the node under the search field that the advanced-filter panel is
   * portalled into, so the panel drops from the field itself; without this
   * the panel would stay behind in the message-list column, two bars away from
   * the button that opens it.
   */
  onFilterAnchorChange?: (node: HTMLDivElement | null) => void;
}

interface MvTopBarProps {
  /**
   * The mail search field. Other surfaces leave it out and keep their own
   * search where it was; the bar then carries the brand, the app grid and the
   * account avatar only.
   */
  search?: MvTopBarSearch;
  /**
   * In the Pro shell (setting `topBar`): the bar above the rail and the tabs, with the
   * search over everything in its middle and the app menu at its end. The rail beside the
   * tabs has the apps, the accounts and the rest, so this one has them only while that is
   * folded away. `corner`: how wide the rail below is.
   */
  pro?: { onSearch: () => void; railFolded: boolean; corner?: number; start?: React.ReactNode; end?: React.ReactNode };
  /** The hamburger folds the mail navigation, so only mail shows it. */
  showMenuButton?: boolean;
  onShowShortcuts?: () => void;
  onManageApps?: () => void;
  onInlineApp?: (appId: string, url: string, name: string) => void;
  onCloseInlineApp?: () => void;
  activeAppId?: string | null;
  /** The admin panel's own top bar: highlights Admin even for password admins. */
  adminActive?: boolean;
  /** Hide the account switcher when no webmail account is signed in (password-only admin). */
  showAccountSwitcher?: boolean;
  /**
   * Opens the merged across-accounts inbox from the account popover. Outside
   * mail the bar opens mail on that inbox itself, when it can be built.
   */
  onSelectAllInboxes?: () => void;
  allInboxesSelected?: boolean;
  /**
   * The list merges mail from more than one account, as the all-accounts
   * folders do, so no single address names it and the bar keeps the brand.
   */
  spansAccounts?: boolean;
  /**
   * Label of the shared/group mailbox currently being browsed, when outside the
   * user's own folders: a string shows that shared mailbox's address/name, and
   * `null` keeps the app name so the user's personal login address never labels
   * another account's shared mailbox (#2182).
   */
  browsedAccountLabel?: string | null;
}

/**
 * Mountain View's global header: one 64px row that owns the hamburger, the
 * brand, the search field and the account cluster. It only renders on
 * desktop under `interfaceLayout === 'mountain-view'` (see
 * useMountainViewShell), on every surface, in place of the left rail; the
 * default layout keeps search inside the list column and navigation in the
 * left rail, and neither of those is touched here.
 */
export function MvTopBar({
  search,
  pro,
  showMenuButton = true,
  onShowShortcuts,
  onManageApps,
  onInlineApp,
  onCloseInlineApp,
  activeAppId,
  adminActive = false,
  showAccountSwitcher = true,
  onSelectAllInboxes,
  allInboxesSelected = false,
  spansAccounts = false,
  browsedAccountLabel,
}: MvTopBarProps) {
  const t = useTranslations("sidebar");
  const tSearch = useTranslations("advanced_search");
  const tShell = useTranslations("shell");
  const tGlobalSearch = useTranslations("global_search");
  const tP2Desk = useTranslations("mail_p2_desk");
  const { offline } = useConnectionState();
  const pathname = usePathname();
  const router = useRouter();
  const handleSettingsClick = (e: React.MouseEvent, closeMenu?: () => void) => {
    if (!offline) {
      if (activeAppId) onCloseInlineApp?.();
      closeMenu?.();
      return;
    }
    e.preventDefault();
    closeMenu?.();
    void canOpenSettingsOffline().then((ready) => {
      if (ready) {
        if (activeAppId) onCloseInlineApp?.();
        router.push("/settings");
      } else {
        toast.info(tP2Desk("action_offline"));
      }
    });
  };
  const allInboxesReachable = useAllAccountsReachable();
  const runMailCommand = useMailCommand();
  // Every app gets the same cluster: shortcuts and "All inboxes" work from
  // Calendar, Contacts, Files and Settings too, not only from mail.
  const showShortcuts = onShowShortcuts ?? openKeyboardShortcuts;
  const selectAllInboxes = onSelectAllInboxes ?? (allInboxesReachable ? () => runMailCommand("all-inboxes") : undefined);
  const { appName, appLogoLightUrl, appLogoDarkUrl } = useConfig();
  const resolvedTheme = useThemeStore((s) => s.resolvedTheme);
  const toggleSidebarCollapsed = useUIStore((s) => s.toggleSidebarCollapsed);

  const client = useAuthStore((s) => s.client);
  // With more than one account the brand gives way to the active account's
  // address: the default layout shows it above the folders, and Mountain View
  // has no such line, so the avatar's initials were the only hint. Users know
  // which app they are in; which account they are in is what they look for.
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const accounts = useAccountStore((s) => s.accounts);
  const activeAccount = accounts.length > 1 && !spansAccounts && browsedAccountLabel === undefined
    ? accounts.find((a) => a.id === activeAccountId)
    : undefined;
  const accountAddress = accounts.length > 1 && !spansAccounts
    ? (browsedAccountLabel !== undefined
      ? (browsedAccountLabel ? toUnicodeEmail(browsedAccountLabel) : "")
      : (activeAccount ? toUnicodeEmail(activeAccount.email || activeAccount.username) : ""))
    : "";
  const railHints = adminActive && !client && showAccountSwitcher ? readRailHints() : null;
  const supportsCalendar = client ? (client.supportsCalendars?.() ?? false) : (railHints?.includes("calendar") ?? false);
  const supportsContacts = client ? client.supportsContacts() : (railHints?.includes("contacts") ?? false);
  const supportsFiles = client ? client.supportsFiles() : (railHints?.includes("files") ?? false);
  const calendarEnabled = usePolicyStore((s) => s.isFeatureEnabled("calendarEnabled"));
  // Tasks as their own app (#1698), as the rail has them.
  const tasksAppChosen = useSettingsStore((s) => s.enableCalendarTasks && s.showTasksApp);
  const tasksPolicyEnabled = usePolicyStore((s) => s.isFeatureEnabled("calendarTasksEnabled"));
  const tasksAppShown = tasksAppChosen && tasksPolicyEnabled;
  const contactsEnabled = usePolicyStore((s) => s.isFeatureEnabled("contactsEnabled"));
  const filesEnabled = usePolicyStore((s) => s.isFeatureEnabled("filesEnabled"));
  // The same gate the navigation rail puts on its "add app" button.
  const sidebarAppsEnabled = usePolicyStore((s) => s.isFeatureEnabled("sidebarAppsEnabled"));
  const sidebarApps = useResolvedSidebarApps();
  const appBadge = useSidebarAppBadges();
  const pluginPages = usePluginPages();
  const isStalwartAdmin = useStalwartAdmin();
  const hasUpdate = useUpdateStore(selectHasUpdate);
  // The navigation rail starts the update check, and this bar replaces it on
  // desktop; without this the admin shield's update dot never lights up.
  const startUpdatePolling = useUpdateStore((s) => s.startPolling);
  useEffect(() => { startUpdatePolling(); }, [startUpdatePolling]);
  const updateSeverity = useUpdateStore((s) => s.status?.severity);
  const updateImportant = updateSeverity === "security" || updateSeverity === "deprecated";

  const [appsOpen, setAppsOpen] = useState(false);
  const appsButtonRef = useRef<HTMLButtonElement>(null);
  const closeApps = useCallback(() => setAppsOpen(false), []);
  const { menuRef: appsMenuRef, onKeyDown: onAppsKeyDown } = useMenuNavigation<HTMLDivElement>({
    open: appsOpen,
    onClose: closeApps,
    triggerRef: appsButtonRef,
  });

  useOutsidePress(appsOpen, [appsButtonRef, appsMenuRef], () => setAppsOpen(false));

  const apps: Array<{ id: string; icon: AppIconType; label: string; href: string }> = [
    { id: "mail", icon: Mail, label: t("mail"), href: "/" },
    ...(supportsCalendar && calendarEnabled
      ? [{ id: "calendar", icon: Calendar, label: t("calendar"), href: "/calendar" }]
      : []),
    ...(supportsCalendar && calendarEnabled && tasksAppShown
      ? [{ id: "tasks", icon: ListCheck, label: t("tasks"), href: "/tasks" }]
      : []),
    ...(supportsContacts && contactsEnabled
      ? [{ id: "contacts", icon: Users, label: t("contacts"), href: "/contacts" }]
      : []),
    ...(supportsFiles && filesEnabled
      ? [{ id: "files", icon: Folder, label: t("files"), href: "/files" }]
      : []),
    { id: "settings", icon: Settings, label: t("settings"), href: "/settings" },
  ];

  const isAdminCurrent = adminActive && !activeAppId;
  const isActive = (href: string) =>
    !activeAppId && (href === "/" ? pathname === "/" || pathname === "" : pathname.startsWith(href));

  const logoUrl = withBasePath(
    resolvedTheme === "dark" ? appLogoDarkUrl || appLogoLightUrl : appLogoLightUrl || appLogoDarkUrl
  );

  if (pro) {
    const cluster = "h-9 w-9 rounded-md";
    return (
      <header
        data-top-bar=""
        data-window-top-row=""
        data-plugin-list-avoid=""
        // Over the tabs: the desktop app's menus open out of it.
        className="relative z-30 flex h-11 min-h-11 shrink-0 items-center gap-2 border-b border-border bg-secondary pe-2"
        // Free as far as the rail below it goes. A style: themes set the padding.
        style={{ paddingInlineStart: pro.corner ?? 0 }}
      >
        <div data-top-bar-part="start" className="flex min-w-max ps-2 flex-1 basis-0 items-center gap-1">
          {pro.start}
          <div ref={setMenuBarSlot} data-top-bar-part="menu-bar" className="empty:hidden" />
        </div>
        <button
          type="button"
          data-top-bar-search=""
          onClick={pro.onSearch}
          aria-haspopup="dialog"
          className="flex h-8 min-w-24 flex-[0_1_36rem] items-center gap-2 rounded-md bg-background px-3 text-start text-sm text-muted-foreground hover:text-foreground"
        >
          <Search className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{tGlobalSearch("title")}</span>
          <MenuShortcut keys="Mod+K" />
        </button>
        <div data-top-bar-part="end" className="flex flex-1 basis-0 items-center justify-end gap-1">
          <PluginActions surface="top-bar-actions" context={TOP_BAR_CONTEXT} compact fold foldMenu buttonClassName={cn(cluster, "px-0")} iconClassName="w-5 h-5" />
          {pro.railFolded && (
            <>
              <NotificationBell placement="below" className={cluster} />
              <AccountSwitcher variant="header" />
            </>
          )}
          {pro.end}
          <AppMenu />
        </div>
      </header>
    );
  }

  return (
    <header
      className="mv-topbar flex items-center h-16 gap-2 ps-1 pe-4 shrink-0 bg-[var(--mv-canvas)]"
      data-mv-topbar=""
      data-plugin-list-avoid=""
    >
      {/* Brand block: occupies the sidebar's own column width */}
      <div className={cn("flex items-center gap-1 shrink-0", !showMenuButton && "ps-3")}>
        {showMenuButton && (
          <button
            type="button"
            onClick={toggleSidebarCollapsed}
            className="grid place-items-center w-12 h-12 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            aria-label={t("mobile.toggle_menu")}
          >
            <Menu className="w-5 h-5" />
          </button>
        )}
        <Link
          href="/"
          className="flex items-center gap-2 pe-4 min-w-0"
          aria-label={accountAddress ? undefined : appName}
        >
          {logoUrl ? <img src={logoUrl} alt="" className="w-8 h-8 object-contain" /> : null}
          {accountAddress ? (
            <span data-testid="mv-topbar-account" className="max-w-[14rem] text-base leading-none text-foreground truncate" dir="ltr" title={accountAddress}>{accountAddress}</span>
          ) : (
            <span className="text-[1.375rem] leading-none text-foreground truncate">{appName}</span>
          )}
        </Link>
      </div>

      {/* Search: left-anchored and capped, not centred. It takes the free width
          before the spacer gets any; shared equally, it stayed half as wide as
          it could be, which at large text left no room for its own icons. */}
      {search && (
        <div className="mv-topbar-search relative flex items-center gap-1 flex-1 grow-[9999] min-w-0 max-w-[720px]">
          <SearchBox
            value={search.query}
            onChange={search.onQueryChange}
            onSubmit={search.onSubmit}
            onClear={search.onClear}
            onSelectContact={search.onSelectContact}
            onEscape={() => {
              if (!search.filtersOpen) return false;
              search.onToggleFilters();
              return true;
            }}
            disabled={search.disabled}
          />
          <button
            type="button"
            onClick={search.onToggleFilters}
            disabled={search.disabled}
            // Inside the field's trailing end, next to the typed query.
            className={cn(
              "absolute end-1 top-1/2 -translate-y-1/2 z-10 grid place-items-center w-10 h-10 rounded-full transition-colors",
              search.disabled && "opacity-50 cursor-not-allowed",
              search.filtersOpen || search.activeFilterCount > 0
                ? "bg-primary/10 text-primary"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
            title={tSearch("toggle_filters")}
            aria-label={tSearch("toggle_filters")}
          >
            <Filter className="w-5 h-5" />
            {!search.filtersOpen && search.activeFilterCount > 0 && (
              <span className="absolute top-1.5 end-1.5 grid place-items-center w-4 h-4 text-3xs font-bold rounded-full bg-primary text-primary-foreground">
                {search.activeFilterCount}
              </span>
            )}
          </button>

          {/* Anchor for the advanced-filter panel: the search field's own box,
              filter button included, so the panel shares the field's edges. It
              only marks the spot; the panel itself is drawn at the end of <body>. */}
          <div
            ref={search.onFilterAnchorChange}
            aria-hidden
            data-mv-filter-anchor=""
            className="pointer-events-none absolute start-0 end-0 top-full h-0"
          />
        </div>
      )}

      {/* Plugin buttons (top-bar-actions), next to the search field, in the
          room it leaves; the bar has no More of its own, so those that
          don't fit go behind a ⋮ after them. */}
      <PluginActions
        surface="top-bar-actions"
        context={TOP_BAR_CONTEXT}
        compact
        fold
        foldMenu
        buttonClassName="w-12 h-12 px-0 rounded-full"
        iconClassName="w-5 h-5"
      />

      {/* Spacer keeps the right cluster pinned while search stays left */}
      <div className="flex-1 min-w-0" />

      <div className="flex items-center gap-1 shrink-0">
        <NotificationBell placement="below" className="w-12 h-12 rounded-full" />
        <button
          type="button"
          onClick={showShortcuts}
          className="grid place-items-center w-12 h-12 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          title={t("keyboard_shortcuts")}
          aria-label={t("keyboard_shortcuts")}
        >
          <Keyboard className="w-5 h-5" />
        </button>
        {/* Admin (Stalwart admins), as in the navigation rail this bar replaces.
            A hard navigation because /admin lives outside the [locale] tree. */}
        {(isStalwartAdmin || adminActive) && (
          <a
            href={`${getPathPrefix()}/admin`}
            onClick={(e) => {
              if (adminActive && activeAppId) {
                e.preventDefault();
                onCloseInlineApp?.();
              } else onAdminLinkClick()(e);
            }}
            className={cn(
              "relative grid place-items-center w-12 h-12 rounded-full transition-colors",
              isAdminCurrent ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
            title={t("admin")}
            aria-label={hasUpdate ? `${t("admin")}, ${tShell(updateImportant ? "update_important" : "update_available")}` : t("admin")}
            aria-current={isAdminCurrent ? "page" : undefined}
          >
            <Shield className="w-5 h-5" />
            {hasUpdate && (
              <span
                className={cn(
                  "absolute top-3 end-3 w-2 h-2 rounded-full ring-2 ring-background",
                  updateImportant ? "bg-red-500" : "bg-amber-500",
                )}
                aria-hidden="true"
              />
            )}
          </a>
        )}
        <Link
          href="/settings"
          onClick={(e) => handleSettingsClick(e)}
          className="grid place-items-center w-12 h-12 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          title={t("settings")}
          aria-label={t("settings")}
        >
          <Settings className="w-5 h-5" />
        </Link>

        <div className="relative">
          <button
            ref={appsButtonRef}
            type="button"
            onClick={() => setAppsOpen((v) => !v)}
            className={cn(
              "grid place-items-center w-12 h-12 rounded-full transition-colors",
              appsOpen
                ? "bg-muted text-foreground"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
            title={t("add_app")}
            aria-label={t("add_app")}
            aria-haspopup="menu"
            aria-expanded={appsOpen}
          >
            <Grid3x3 className="w-5 h-5" />
          </button>
          {appsOpen && (
            <div
              ref={appsMenuRef}
              onKeyDown={onAppsKeyDown}
              role="menu"
              aria-label={t("nav_label")}
              className="absolute end-0 top-full mt-1 z-50 w-72 max-h-[70vh] overflow-y-auto rounded-2xl border border-border bg-popover p-3 shadow-xl"
            >
              <div className="grid grid-cols-3 gap-1">
                {apps.map((app) => {
                  const Icon = app.icon;
                  return (
                    <Link
                      key={app.id}
                      href={app.href}
                      role="menuitem"
                      onClick={(e) => {
                        if (app.id === "settings") {
                          handleSettingsClick(e, () => setAppsOpen(false));
                          return;
                        }
                        if (activeAppId) onCloseInlineApp?.();
                        setAppsOpen(false);
                      }}
                      className={cn(
                        "flex flex-col items-center gap-1.5 rounded-lg py-3 px-1 text-center transition-colors hover:bg-muted",
                        isActive(app.href) && "bg-muted"
                      )}
                    >
                      <Icon className="w-6 h-6 text-muted-foreground" />
                      <span className="text-xs truncate max-w-full">{app.label}</span>
                    </Link>
                  );
                })}
                {pluginPages.map((page) => {
                  return (
                    <Link
                      key={`plugin-page:${page.pluginId}:${page.id}`}
                      href={pluginPageHref(page)}
                      role="menuitem"
                      title={page.pluginName}
                      data-plugin-page-link={`${page.pluginId}/${page.id}`}
                      onClick={(e) => {
                        if (activeAppId) onCloseInlineApp?.();
                        setAppsOpen(false);
                      }}
                      className={cn(
                        "flex flex-col items-center gap-1.5 rounded-lg py-3 px-1 text-center transition-colors hover:bg-muted",
                        !activeAppId && isPluginPageActive(pathname, page) && "bg-muted"
                      )}
                    >
                      <NamedIcon name={page.icon} fallback={Puzzle} className="w-6 h-6 text-muted-foreground" />
                      <span className="text-xs truncate max-w-full">{page.title}</span>
                    </Link>
                  );
                })}
                {sidebarApps.map((app) => {
                  return (
                    <button
                      key={app.id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAppsOpen(false);
                        if (activeAppId === app.id) {
                          onCloseInlineApp?.();
                        } else if (app.openMode === "tab") {
                          window.open(app.url, "_blank", "noopener,noreferrer");
                        } else {
                          onInlineApp?.(app.id, app.url, app.name);
                        }
                      }}
                      className={cn(
                        "flex flex-col items-center gap-1.5 rounded-lg py-3 px-1 text-center transition-colors hover:bg-muted",
                        activeAppId === app.id && "bg-muted"
                      )}
                      aria-label={appBadge(app).label}
                      title={appBadge(app).stateText}
                    >
                      <span className="relative">
                        <SidebarAppIcon app={app} className="w-6 h-6 text-muted-foreground" />
                        <SidebarAppBadge mark={appBadge(app).mark} placement="icon" />
                      </span>
                      <span className="text-xs truncate max-w-full">{app.name}</span>
                    </button>
                  );
                })}
              </div>
              {sidebarAppsEnabled && onManageApps && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAppsOpen(false);
                    onManageApps();
                  }}
                  className="mt-2 w-full rounded-lg py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                >
                  {t("add_app")}
                </button>
              )}
            </div>
          )}
        </div>

        {showAccountSwitcher && (
          <AccountSwitcher
            variant="header"
            className="ms-1"
            onSelectAllInboxes={selectAllInboxes}
            allInboxesSelected={allInboxesSelected}
          />
        )}
      </div>
    </header>
  );
}
