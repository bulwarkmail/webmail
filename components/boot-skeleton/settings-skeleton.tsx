import { ArrowLeft, LogOut, MoreVertical, Search } from "@/components/icons";
import { SETTINGS_NAV_GROUPS, SETTINGS_TAB_ICONS } from "@/components/settings/settings-tab-icons";
import type { SettingsSearchTab } from "@/lib/settings-search";
import { cn } from "@/lib/cn";
import { Bar, Block, Circle, Line, repeat, textWidth } from "./kit";
import { SIDEBAR_HEAD, SIDEBAR_HEADING, SIDEBAR_HEADING_FIRST, SIDEBAR_HEADING_RULED } from "@/components/layout/sidebar/sidebar-look";
import { SidebarRule } from "@/components/layout/sidebar/sidebar-parts";
import { SidebarRowSkeleton } from "./sidebar-skeleton";
import { AppShellSkeleton, MV_CARD_ROW, type PageSkeletonProps } from "./shell";

/**
 * Rows the nav may leave out, hidden when the last session's nav didn't have
 * them (`data-boot-settings-tabs`, app/boot-skeleton.css). Calendar and files
 * also follow the rail's hints. Recovery is an Enterprise feature, so it is
 * only drawn when the hints say it was there.
 */
const OPTIONAL: Partial<Record<SettingsSearchTab, string>> = {
  security: "boot-no-settings-security:hidden",
  sharing: "boot-no-settings-sharing:hidden",
  filters: "boot-no-settings-filters:hidden",
  vacation: "boot-no-settings-vacation:hidden",
  recovery: "hidden boot-settings-recovery:flex",
  calendar: "boot-no-calendar:hidden boot-no-settings-calendar:hidden",
  contacts: "boot-no-settings-contacts:hidden",
  files: "boot-no-files:hidden boot-no-settings-files:hidden",
  // Desktop app only, while the files sync runs.
  files_sync: "hidden boot-settings-files-sync:flex",
  addons: "boot-no-settings-addons:hidden",
  // Not in the static Lite build.
  offline: "boot-no-settings-offline:hidden",
  // The desktop app only, and Troubleshooting only with advanced settings on:
  // drawn when the last nav listed them.
  desktop: "hidden boot-settings-desktop:flex",
  troubleshooting: "hidden boot-settings-troubleshooting:flex",
};

/** The search field (ToolbarSearch): an h-8 input with the magnifier at its start. */
export function SearchField({ placeholder }: { placeholder?: string }) {
  return (
    <span className="relative block">
      <Search className="absolute start-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
      <span className="flex h-8 w-full items-center rounded-md border border-input bg-background ps-8 pe-3 text-sm text-muted-foreground">
        {placeholder}
      </span>
    </span>
  );
}

/** The Advanced switch row at the foot of the nav (AdvancedSettingsSwitch). */
function AdvancedRow() {
  return (
    <div className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
      <Line bar="h-3" w="7rem" />
      <Block className="h-6 w-11 rounded-full" />
    </div>
  );
}

/** The pages in their groups (components/layout/page-list.tsx); beside a page the open one is marked. */
function PageRows({ phone }: { phone?: boolean }) {
  let row = 0;
  return SETTINGS_NAV_GROUPS.map(({ group, tabs }, groupIndex) => (
    <div key={group}>
      {group === "mail" || group === "apps" ? (
        <div className={cn(SIDEBAR_HEADING, groupIndex > 0 ? SIDEBAR_HEADING_RULED : SIDEBAR_HEADING_FIRST, "ps-6 pe-2")}>
          <span className="flex min-h-5 items-center"><Bar className="h-2.5" w="3rem" /></span>
        </div>
      ) : groupIndex > 0 ? <SidebarRule /> : null}
      {tabs.map((tab) => (
        <SidebarRowSkeleton
          key={tab}
          icon={SETTINGS_TAB_ICONS[tab]}
          // The open page, from data-boot-settings-tab (app/boot-skeleton.css).
          tab={phone ? undefined : tab}
          className={cn("text-muted-foreground", !phone && "boot-settings-active:bg-primary/12 boot-settings-active:text-foreground", OPTIONAL[tab])}
        >
          <Bar className="h-3" w={textWidth(row++, 35, 35)} />
        </SidebarRowSkeleton>
      ))}
    </div>
  ));
}

/** The desktop nav (settings-app.tsx, "Desktop layout"). */
function SettingsNav({ embedded }: { embedded: boolean }) {
  return (
    <div
      aria-hidden="true"
      data-side-pane=""
      className="border-e border-border bg-secondary flex flex-col shrink-0 max-lg:max-w-52"
      style={{ width: "var(--boot-settings-nav-w, 256px)" }}
    >
      {embedded ? null : (
        // Back to mail; the Pro interface has none.
        <div data-app-bar="" className={cn(SIDEBAR_HEAD, "boot-pro:hidden")}>
          <span className="flex items-center w-full h-9 px-2 text-sm">
            <ArrowLeft className="w-4 h-4 me-2" />
            <Bar className="h-3" w="6rem" />
          </span>
        </div>
      )}
      <div className="px-2 pt-2 pb-1">
        <SearchField />
      </div>
      <div className="flex-1 min-h-0 overflow-hidden pb-2">
        <PageRows />
      </div>
      <div className="flex min-h-[calc(3.5rem+1px)] flex-col justify-center border-t border-border px-1 py-1">
        <AdvancedRow />
      </div>
    </div>
  );
}

/** The row of section names at a page's top (SectionNav); the admin console draws it too. */
export function SectionNavSkeleton({ className, secondRow }: { className?: string; secondRow?: string }) {
  return (
    <div className={cn("flex flex-wrap gap-x-5 gap-y-1 mb-6", className)}>
      {repeat(4, (i) => (
        <span className="block py-1"><Line className="text-sm" bar="h-3" w={`${3.5 + ((i * 3) % 4)}rem`} /></span>
      ))}
      {secondRow ? <span className={cn("basis-full py-1", secondRow)}><Line className="text-sm" bar="h-3" w="12rem" /></span> : null}
    </div>
  );
}

/** A settings page: the section jump row, then sections of rows (settings-section.tsx). */
function SettingsPage({ sections }: { sections: number }) {
  return (
    <>
      {/* The section jump row; none on a page with one section, two lines on
          Accessibility (app/boot-skeleton.css). */}
      <SectionNavSkeleton className="boot-settings-one-section:hidden" secondRow="hidden boot-settings-two-rows:block" />
      <div className="space-y-8">
        {repeat(sections, (s) => (
          <div className="space-y-4">
            <div>
              <Line className="text-lg" bar="h-4" w={textWidth(s, 20, 20)} />
              <Line className="text-sm mt-1" bar="h-3" w={textWidth(s + 3, 45, 35)} />
            </div>
            <div className="space-y-4">
              {repeat(3, (r) => (
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4 py-3 border-b border-border last:border-0">
                  <div className="flex-1 min-w-0 sm:pe-4">
                    <Line className="text-sm" bar="h-3" w={textWidth(s * 3 + r, 25, 25)} />
                    <Line className="text-xs mt-1" bar="h-2.5" w={textWidth(s * 3 + r + 5, 45, 40)} />
                  </div>
                  <Block className={r % 2 ? "h-6 w-11 rounded-full" : "h-8 w-28"} />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

/** A phone header row: back arrow, title, then the ⋮ menu and the avatar (PhoneHeaderActions). */
function PhoneHeader({ list }: { list: boolean }) {
  return (
    <div data-app-bar="" data-window-row-right="" className="flex items-center gap-1 px-3 h-14 box-content border-b border-border bg-background shrink-0">
      <span className="grid place-items-center h-11 w-11 shrink-0">
        <ArrowLeft className="w-5 h-5" />
      </span>
      <Line className="text-base" bar="h-3.5" w={list ? "5rem" : "7rem"} />
      <span className="flex items-center gap-1 flex-shrink-0 ms-auto">
        <span className="grid place-items-center h-11 w-11">
          <MoreVertical className="w-5 h-5" />
        </span>
        <span className="flex items-center justify-center w-10 h-10 pointer-coarse:w-11 pointer-coarse:h-11">
          <Circle className="w-8 h-8" />
        </span>
      </span>
    </div>
  );
}

/** The phone and tablet list of pages (settings-app.tsx, "Mobile layout"). */
function PhoneList() {
  return (
    <div aria-hidden="true" className="flex flex-col flex-1 min-h-0 boot-open:hidden">
      <PhoneHeader list />
      <div className="flex-1 min-h-0 overflow-hidden">
        <div className="px-2 pt-2 pb-1">
          <SearchField />
        </div>
        <PageRows phone />
        <SidebarRule />
        <div className="px-1">
          <AdvancedRow />
        </div>
        <SidebarRule />
        <SidebarRowSkeleton icon={LogOut} className="text-destructive"><Bar className="h-3" w="4rem" /></SidebarRowSkeleton>
      </div>
    </div>
  );
}

/** One settings page on the phone or tablet, when the URL names one. */
function PhonePage() {
  return (
    <div aria-hidden="true" className="hidden boot-open:flex flex-col flex-1 min-h-0">
      <PhoneHeader list={false} />
      <div className="flex-1 min-h-0 overflow-hidden p-4">
        <SettingsPage sections={2} />
      </div>
    </div>
  );
}

/**
 * The settings page's own content: everything in the row next to the rail.
 * `embedded` is the variant drawn inside a Pro pane (useIsEmbedded()), which
 * has no rail, no Mountain View shell and fills its pane (h-full); it has no
 * back-to-mail box either, and the Pro shell is desktop only.
 */
export function SettingsSkeletonBody({ embedded = false }: { embedded?: boolean }) {
  return (
    <div
      className={cn("flex-1 min-w-0 min-h-0 flex", embedded ? "h-full" : "flex-col desk:flex-row")}
    >
      <div className={cn("flex-1 min-w-0 min-h-0", embedded ? "flex" : "hidden desk:flex")}>
        <SettingsNav embedded={embedded} />
        <div aria-hidden="true" className="flex-1 min-w-0 overflow-hidden">
          {embedded ? null : (
            <div data-window-only="" data-window-row-right="" className="items-center gap-2 h-14 box-content border-b border-border px-2 sm:px-4 lg:px-6 shrink-0">
              <Line className="text-sm" bar="h-3.5" w="6rem" />
            </div>
          )}
          <div className="max-w-3xl mx-auto px-6 py-6">
            <SettingsPage sections={3} />
          </div>
        </div>
      </div>
      {embedded ? null : (
        <div className="flex flex-col flex-1 min-h-0 desk:hidden">
          <PhoneList />
          <PhonePage />
        </div>
      )}
    </div>
  );
}

/** Skeleton of the settings page. */
export function SettingsSkeleton({ label, labels }: PageSkeletonProps) {
  return (
    <AppShellSkeleton
      surface="settings"
      label={label}
      labels={labels}
      active="settings"
      // Mountain View: the page sits on a card inset from the canvas.
      rowClassName={MV_CARD_ROW}
    >
      <SettingsSkeletonBody />
    </AppShellSkeleton>
  );
}
