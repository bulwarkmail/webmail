/**
 * The app frame every signed-in page shares, as a skeleton: the page root, the
 * Mountain View top bar, the vertical rail and the phone bottom bar. Class
 * lists mirror the real ones (components/layout/navigation-rail.tsx,
 * components/layout/mv-top-bar.tsx and the roots of mail-app, calendar-app,
 * contacts-app, files-app, settings-app), so the frame doesn't move when the
 * page takes over.
 */
import type { ReactNode } from "react";
import {
  Accessibility,
  Bell,
  Grid3x3,
  Keyboard,
  Mail,
  Menu,
  PenSquare,
  Plus,
  Search,
  Settings, Calendar, ListCheck, Users, Shield, Folder,
} from "@/components/icons";
import { cn } from "@/lib/cn";
import { Bar, Block, Circle, repeat, SkeletonRegion } from "./kit";
import { LoginSkeleton } from "./login-skeleton";
import { ProFrameSkeleton } from "./pro-frame-skeleton";
import { PRO_SURFACES, type BootSurface } from "@/lib/boot-skeleton/surfaces";
import { ServerMarkup } from "./server-markup";

export type RailApp = "mail" | "calendar" | "tasks" | "contacts" | "files" | "settings";

/** A rail item drawn as current: an app, or the admin panel (NavigationRail adminActive). */
export type RailActive = RailApp | "admin";

/** Translated rail labels for the phone bottom bar; bars are drawn where one is missing. */
export type RailLabels = Partial<Record<RailApp | "admin" | "compose", string>>;

/** What the skeletons of the signed-in pages take. */
export interface PageSkeletonProps {
  /** common.loading */
  label?: string;
  /** Rail labels for the phone bottom bar (sidebar.*). */
  labels?: RailLabels;
}

/** Mountain View's content card on a desktop: the data-mv-card row of a page, inset 16px from the canvas. */
export const MV_CARD_ROW = "desk:mv:mb-4 desk:mv:mx-4 desk:mv:rounded-[var(--mv-card-radius)] desk:mv:bg-background";

export function railLabels(t: (key: string) => string): RailLabels {
  return { mail: t("mail"), calendar: t("calendar"), contacts: t("contacts"), files: t("files"), settings: t("settings") };
}

const RAIL_BORDER = { borderRight: "1px solid rgba(128, 128, 128, 0.3)" } as const;
const DIVIDER = { borderColor: "rgba(128, 128, 128, 0.3)" } as const;

/**
 * Hidden when the last session's rail didn't show the app (bulwark-boot-hints).
 * Tasks are an app of their own only when the user chose that, so they show
 * only when the last rail had them.
 */
const APP_HIDE: Record<"calendar" | "tasks" | "contacts" | "files", string> = {
  calendar: "boot-no-calendar:hidden",
  tasks: "hidden boot-rail-tasks:flex",
  contacts: "boot-no-contacts:hidden",
  files: "boot-no-files:hidden",
};

/**
 * Plugin page entries (api.ui.setPages) the skeleton can draw: as many as the
 * last rail listed show (bulwark-boot-hints pluginPages, data-boot-rail-plugins,
 * app/boot-skeleton.css), where the plugins' own entries arrive.
 */
const RAIL_PLUGIN_PAGES = 12;

const APPS = [
  { id: "mail", icon: Mail },
  { id: "calendar", icon: Calendar },
  { id: "tasks", icon: ListCheck },
  { id: "contacts", icon: Users },
  { id: "files", icon: Folder },
] as const;

/**
 * The 56px vertical rail (NavigationRail collapsed). `className` decides at
 * which widths it shows. `pro`: the Pro shell's, which starts with the global
 * search unless the bar above the tabs has it, and carries the hooks themes
 * size the rail by. Items carry `data-sk-rail` so the Pro frame can
 * mark the focused tab's app from CSS.
 */
export function RailSkeleton({
  active,
  pro = false,
  className,
}: {
  active?: RailActive;
  pro?: boolean;
  className?: string;
}) {
  const item = (on: boolean) =>
    cn(
      "relative flex items-center justify-center w-10 h-10 rounded-md tap:min-h-[44px]",
      on ? "bg-primary/10 text-primary" : "text-muted-foreground",
    );
  const footerItem = "flex items-center justify-center w-10 h-10 rounded-md";
  const hook = (name: string, value = "") => (pro ? { [`data-rail-${name}`]: value } : {});
  return (
    <div aria-hidden="true" data-pro-rail={pro ? "" : undefined} className={cn("w-14 bg-secondary flex-col flex-shrink-0", className)} style={RAIL_BORDER}>
      <div className="flex flex-col h-full items-center">
        {/* The logo above the entries, where the last rail had one: its own
            picture, from the address it was loaded from (bulwark-boot-hints). */}
        <div className="hidden boot-rail-logo:flex items-center justify-center py-3 px-1">
          <span className="sk-rail-logo block w-8 h-8" />
        </div>
        <div {...hook("list", "top")} className="flex flex-col flex-1 min-h-0 items-center gap-1 pt-2 pb-3 px-1">
          {/* Compose heads the rail; not on the Pro shell's rail, and only with rail hints on the admin panel's. */}
          {pro ? null : (
            <span className={cn(
              "items-center justify-center w-10 h-10 mb-2 rounded-lg bg-primary text-primary-foreground",
              active === "admin" ? "hidden boot-has-rail:flex" : "flex",
            )}>
              <PenSquare className="w-[18px] h-[18px] flex-shrink-0" />
            </span>
          )}
          {pro ? (
            <span {...hook("fixed")} className={cn(item(false), "boot-top-bar:hidden")}>
              <Search className="w-[18px] h-[18px] flex-shrink-0" />
            </span>
          ) : null}
          {APPS.map(({ id, icon: Icon }) => (
            <span key={id} data-sk-rail={id} {...hook("entry", `app:${id}`)} className={cn(item(active === id), id !== "mail" && !(id === "tasks" && active === id) && APP_HIDE[id])}>
              <Icon className={cn("w-[18px] h-[18px] flex-shrink-0", active === id && "text-primary")} />
            </span>
          ))}
          {/* The plugins' pages, after the apps; the admin panel lists none. */}
          {active === "admin" ? null : (
            <span className="contents">
              {repeat(RAIL_PLUGIN_PAGES, () => (
                <span data-sk-rail-plugin="" {...hook("entry", "page")} className={cn(item(false), "hidden")}>
                  <Block className="w-[18px] h-[18px] rounded" />
                </span>
              ))}
            </span>
          )}
          <span {...hook("entry", "add-app")} className={cn(item(false), "hidden boot-rail-add-app:flex")}>
            <Plus className="w-[18px] h-[18px] flex-shrink-0" />
          </span>
        </div>
        <div {...hook("list", "foot")} className="mt-auto flex flex-col items-center gap-2 pb-3 px-1 text-muted-foreground">
          <span {...hook("button")} className={cn(footerItem, active === "admin" ? "bg-primary/10 text-primary" : "hidden boot-rail-admin:flex")}>
            <Shield className="w-[18px] h-[18px]" />
          </span>
          <span {...hook("button")} className={footerItem}>
            <Bell className="w-[18px] h-[18px]" />
          </span>
          <span {...hook("button")} className={cn(footerItem, "hidden boot-rail-a11y:flex")}>
            <Accessibility className="w-[18px] h-[18px]" />
          </span>
          <span data-sk-rail="settings" {...hook("button")} className={cn(footerItem, active === "settings" && "bg-primary/10 text-primary")}>
            <Settings className="w-[18px] h-[18px]" />
          </span>
          <div {...hook("line")} className="w-8 border-t" style={DIVIDER} />
          <span {...hook("button")} data-tour={pro ? "nav-shortcuts" : undefined} className={footerItem}>
            <Keyboard className="w-[18px] h-[18px]" />
          </span>
          {/* On the admin panel, show quota/account placeholders only when rail hints exist (signed-in webmail user). */}
          <Circle className={cn("hidden boot-rail-quota:block w-8 h-8", pro && "boot-status-bar:hidden")} />
          <span data-account-button={pro ? "rail" : undefined} className={cn(
            "items-center justify-center w-10 h-10 pointer-coarse:w-11 pointer-coarse:h-11",
            active === "admin" ? "hidden boot-has-rail:flex" : "flex",
          )}>
            <span data-avatar={pro ? "" : undefined} className="contents"><Circle className="w-8 h-8" /></span>
          </span>
          {/* The button that folds the rail is there only under a theme that lays out the window; its stylesheet shows this place for it. */}
          {pro ? <span {...hook("fold")} className="hidden" /> : null}
        </div>
      </div>
    </div>
  );
}

/**
 * The phone bottom bar (NavigationRail horizontal). `className` decides
 * at which widths it shows.
 */
export function BottomBarSkeleton({
  active,
  labels,
  className,
}: {
  active?: RailActive;
  labels?: RailLabels;
  className?: string;
}) {
  // The admin panel's own bar has its entry before Settings.
  const items: { id: RailActive; icon: typeof Mail }[] = [
    ...APPS,
    ...(active === "admin" ? [{ id: "admin" as const, icon: Shield }] : []),
  ];
  // The real bar's entries (navigation-rail/tab-bar.tsx): 52px or wider, sharing the width.
  const entry = "flex-col items-center justify-center gap-1 py-2 px-0.5 min-h-[44px] grow shrink-0 basis-[52px]";
  const tab = (id: RailActive, Icon: typeof Mail) => (
    <span
      key={id}
      className={cn(
        "flex", entry,
        active === id ? "text-primary" : "text-muted-foreground",
        (id === "calendar" || id === "contacts" || id === "files" || (id === "tasks" && active !== id)) && APP_HIDE[id],
      )}
    >
      <span className={cn("relative", active === id && "mv:min-w-14 mv:rounded-full mv:bg-primary/15 mv:px-4 mv:py-[3px]")}>
        <Icon className="w-5 h-5" />
        {active === id ? (
          <span className="mv:hidden absolute -bottom-1 left-1/2 -translate-x-1/2 w-4 h-0.5 rounded-full bg-primary" />
        ) : null}
      </span>
      {labels?.[id] ? (
        <span className="text-3xs font-medium leading-tight truncate max-w-full">{labels[id]}</span>
      ) : (
        <Bar className="h-2 my-px" w="2rem" />
      )}
    </span>
  );
  return (
    <div
      aria-hidden="true"
      className={cn(
        "items-center bg-background border-t border-border shrink-0 overflow-hidden pb-[calc(env(safe-area-inset-bottom)/2)]",
        "mv:min-h-16 mv:border-t-0 mv:bg-secondary mv:shadow-[0_-1px_3px_rgb(0_0_0/0.08)]",
        className,
      )}
    >
      {/* As the real bar: the apps and the plugins' pages share a part that may
          overflow (it takes the free width once a hint says there are plugin
          pages, app/boot-skeleton.css); Settings stays outside it. */}
      <div data-sk-tab-scroll="" className="flex items-center min-w-0 overflow-hidden" style={{ flex: "4 1 208px" }}>
        {items.map(({ id, icon }) => tab(id, icon))}
        {/* The plugins' pages, after the apps (the rail's order). */}
        {active !== "admin" ? (
          <span className="contents">
            {repeat(RAIL_PLUGIN_PAGES, () => (
              <span data-sk-rail-plugin="" className={cn("hidden text-muted-foreground", entry)}>
                <Block className="w-5 h-5 rounded" />
                <Bar className="h-2 my-px" w="2rem" />
              </span>
            ))}
          </span>
        ) : null}
      </div>
      {tab("settings", Settings)}
    </div>
  );
}

/** Mountain View's 64px top bar (components/layout/mv-top-bar.tsx), desktop only. */
export function MvTopBarSkeleton({
  search = true,
  menu = true,
  active,
  className,
}: {
  search?: boolean;
  /** The sidebar toggle before the brand (MvTopBar showMenuButton). */
  menu?: boolean;
  active?: RailActive;
  className?: string;
}) {
  const round = "grid place-items-center w-12 h-12 rounded-full text-muted-foreground";
  return (
    <div aria-hidden="true" className={cn("items-center h-16 gap-2 ps-1 pe-4 shrink-0 bg-[var(--mv-canvas)]", className)}>
      <div className={cn("flex items-center gap-1 shrink-0", !menu && "ps-3")}>
        {menu ? (
          <span className={round}>
            <Menu className="w-5 h-5" />
          </span>
        ) : null}
        <span className="flex items-center gap-2 pe-4 min-w-0">
          <Bar className="h-5" w="7rem" />
        </span>
      </div>
      {search ? (
        <div className="relative flex items-center flex-1 min-w-0 max-w-[720px]">
          <span className="block w-full h-[var(--mv-search-h,48px)] rounded-[var(--mv-search-radius,8px)] bg-[var(--mv-search-bg)]" />
        </div>
      ) : null}
      <div className="flex-1 min-w-0" />
      <div className="flex items-center gap-1 shrink-0">
        <span className={round}>
          <Bell className="w-5 h-5" />
        </span>
        <span className={round}>
          <Keyboard className="w-5 h-5" />
        </span>
        <span className={cn(round, active === "admin" ? "bg-primary/10 text-primary" : "hidden boot-rail-admin:grid")}>
          <Shield className="w-5 h-5" />
        </span>
        <span className={round}>
          <Settings className="w-5 h-5" />
        </span>
        <span className={round}>
          <Grid3x3 className="w-5 h-5" />
        </span>
        {/* The account switcher (AccountSwitcher variant="header"). */}
        <span className={cn(
          "items-center justify-center w-10 h-10 pointer-coarse:w-11 pointer-coarse:h-11 ms-1",
          active === "admin" ? "hidden boot-has-rail:flex" : "flex",
        )}>
          <Circle className="w-8 h-8" />
        </span>
      </div>
    </div>
  );
}

interface AppShellSkeletonProps {
  surface: BootSurface;
  /** The page's own "Loading" string (common.loading). */
  label?: string;
  /** Rail item drawn as current. */
  active?: RailApp;
  labels?: RailLabels;
  /** Whether the Mountain View top bar holds the search field (mail does). */
  mvSearch?: boolean;
  /** Whether the Mountain View top bar starts with the sidebar toggle (MvTopBar showMenuButton). */
  mvMenu?: boolean;
  /** Extra classes for the row under the top bar (Mountain View card margins etc.). */
  rowClassName?: string;
  /** Extra classes for the phone bottom bar, e.g. to hide it while a message is open. */
  bottomBarClassName?: string;
  children: ReactNode;
}

/**
 * Page root plus frame. `children` go in the row next to the rail: the page's
 * own sidebar, list and panes.
 *
 * When nothing is stored that could sign the visitor back in, the boot script
 * marks the page `data-boot-auth="out"` and the login card is drawn instead:
 * that is where the app is about to send them.
 *
 * When the Pro interface is about to take the page over (`data-boot-pro="on"`:
 * the setting is on and the screen is a desktop), the Pro frame is drawn
 * instead, so the hop to /pro moves nothing. The login card wins over it: a
 * signed-out visitor ends up on the login page either way.
 */
export function AppShellSkeleton({
  surface,
  label,
  active,
  labels,
  mvSearch = false,
  mvMenu = true,
  rowClassName,
  bottomBarClassName,
  children,
}: AppShellSkeletonProps) {
  return (
    <ServerMarkup>
      <div className="hidden boot-out:block">
        <LoginSkeleton label={label} accessibilityButton />
      </div>
      {(PRO_SURFACES as readonly string[]).includes(surface) ? (
        <div className="hidden boot-pro-frame:block">
          <ProFrameSkeleton label={label} surface={surface} />
        </div>
      ) : null}
      <SkeletonRegion
        surface={surface}
        label={label}
        className="flex flex-col overflow-hidden pt-[var(--app-top-inset)] h-dvh bg-background desk:mv:bg-[var(--mv-canvas)] boot-out:hidden boot-pro-frame:hidden"
      >
        <MvTopBarSkeleton search={mvSearch} menu={mvMenu} className="hidden desk:mv:flex" />
        {/* The rail from the phone breakpoint up (PHONE_BELOW), the bottom bar below it. */}
        <div className={cn("flex flex-1 min-h-0 overflow-hidden", rowClassName)}>
          <RailSkeleton active={active} className="hidden desk:flex desk:mv:hidden" />
          {children}
        </div>
        <BottomBarSkeleton active={active} labels={labels} className={cn("flex desk:hidden", bottomBarClassName)} />
      </SkeletonRegion>
    </ServerMarkup>
  );
}
