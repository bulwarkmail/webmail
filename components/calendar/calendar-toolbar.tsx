"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { ToolbarButton } from "@/components/ui/toolbar";
import { ChevronLeft, ChevronRight, Upload, ChevronDown, ArrowLeft, Menu, MoreVertical, PanelLeftClose, PanelLeftOpen, RefreshCw, Search, Printer, CalendarDot, Rss, Plus } from "@/components/icons";
import { ContextMenu, ContextMenuCheckItem, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useFoldLevel } from "@/hooks/use-fold-level";
import { cn } from "@/lib/cn";
import { startOfWeek } from "date-fns";
import { PhoneHeaderActions } from "@/components/layout/phone-header-actions";
import type { CalendarViewMode } from "@/stores/calendar/types";
import { TEAM_VIEWS } from "@/lib/team-availability";
import { useCalendarLocale } from "@/hooks/use-calendar-locale";
import { displayNow } from "@/lib/timezone";

interface CalendarToolbarProps {
  selectedDate: Date;
  /** Day at the top / start of the scrolled view, when it differs from the selection. */
  visibleDate?: Date | null;
  /** Days a narrow week shows at once; the title names those, not a whole week. */
  visibleSpan?: number | null;
  viewMode: CalendarViewMode;
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
  onViewModeChange: (mode: CalendarViewMode) => void;
  onCreateEvent: () => void;
  /** The create button's name: what it makes in the current view. */
  createLabel?: string;
  onBookings?: () => void;
  onPolls?: () => void;
  /** Off for everyone: the entry is an admin's way to the switch. */
  bookingsOff?: boolean;
  pollsOff?: boolean;
  onImport?: () => void;
  onSubscribe?: () => void;
  /** Reload calendars, events and subscriptions. */
  onRefresh?: () => void;
  /** Print the view with the dates on screen. */
  onPrint?: () => void;
  isMobile?: boolean;
  onNavigateBack?: () => void;
  enableCalendarTasks?: boolean;
  /** List the Team views (week and month) in the view menu: the server shares free/busy. */
  showTeamViews?: boolean;
  /** Show a burger button at the start that shows or hides the sidebar. */
  onMenuClick?: () => void;
  /** Whether the sidebar is currently shown (for the burger's aria-expanded). */
  sidebarOpen?: boolean;
  /** The burger shows and hides the sidebar beside the grid, rather than opening it over it. */
  menuTogglesSidebar?: boolean;
  /**
   * Show a compact create button in the bar. The full "Create" button lives
   * at the top of the sidebar, so this is only needed while it is hidden.
   */
  showCreateButton?: boolean;
  /** The search box, shown before the ⋮ on wider screens. */
  searchField?: ReactNode;
  /** Phones, and rows without room for the field: opens the search row in place of the date row. */
  onOpenSearch?: () => void;
  /** The open search row's field; null while it is closed. */
  mobileSearchField?: ReactNode;
  /** Closes the search row. */
  onCloseSearch?: () => void;
  /** The plugin side panel's button, at the very end of the row (desktop and tablet). */
  panelToggle?: ReactNode;
  /** The heading in place of the period, for an app that has none (the Tasks app). */
  title?: string;
  /** The view menu (desktop) and the view pills (phones). Off in the Tasks app. */
  showViewSwitcher?: boolean;
  /** More buttons before the ⋮ (desktop and tablet). */
  actions?: ReactNode;
  /** Entries at the end of the ⋮ menu, e.g. the plugin buttons of `actions` that didn't fit (PluginMenuSection). */
  moreExtra?: (close: () => void) => ReactNode;
}

// Shortcut keys handled by the calendar app (see its keydown handler).
const VIEW_SHORTCUTS: Partial<Record<CalendarViewMode, string>> = {
  day: "D",
  week: "W",
  month: "M",
  agenda: "A",
  tasks: "K",
};

export function CalendarToolbar({
  selectedDate,
  visibleDate,
  visibleSpan,
  viewMode,
  onPrev,
  onNext,
  onToday,
  onViewModeChange,
  onCreateEvent,
  createLabel,
  onBookings,
  onPolls,
  bookingsOff,
  pollsOff,
  onImport,
  onSubscribe,
  onRefresh,
  onPrint,
  isMobile,
  onNavigateBack,
  enableCalendarTasks,
  showTeamViews,
  onMenuClick,
  sidebarOpen,
  menuTogglesSidebar,
  showCreateButton,
  searchField,
  onOpenSearch,
  mobileSearchField,
  onCloseSearch,
  panelToggle,
  title,
  showViewSwitcher = true,
  actions,
  moreExtra,
}: CalendarToolbarProps) {
  const t = useTranslations("calendar");
  const tCommon = useTranslations("common");
  const tBooking = useTranslations("booking_pages");
  const tPolls = useTranslations("meeting_polls");
  const {
    weekStartsOn,
    formatMonthYear,
    formatMonthYearShort,
    formatWeekRange,
    formatWeekRangeShort,
    formatFullDate,
    formatDayShort,
  } = useCalendarLocale();
  // Desktop view menu, in the order Google Calendar lists them.
  const menuViews: CalendarViewMode[] = enableCalendarTasks
    ? ["day", "week", "month", "agenda", "tasks"]
    : ["day", "week", "month", "agenda"];
  const {
    contextMenu: viewMenu,
    openContextMenuFrom: openViewMenuFrom,
    closeContextMenu: closeViewMenu,
    menuRef: viewMenuRef,
  } = useContextMenu<true>();
  // The views scroll freely (#759): while the user has scrolled away from
  // the selected day, the title describes what is on screen instead.
  const titleDate = visibleDate ?? selectedDate;
  const getDateLabel = (short = isMobile): string => {
    if (title) return title;
    // A phone measures its title itself (FittingTitle).
    const monthLabel = short && !isMobile ? formatMonthYearShort(titleDate) : formatMonthYear(titleDate);
    switch (viewMode) {
      case "month":
        return monthLabel;
      case "week": {
        // A reported visible date is the first column in view; the selected
        // day is shown from the start of its week.
        // Three days a page start at the selected day, not the week's first.
        if (visibleSpan) return formatWeekRange(visibleDate ?? selectedDate, visibleSpan);
        const ws = visibleDate ?? startOfWeek(selectedDate, { weekStartsOn });
        return short
          ? formatWeekRangeShort(ws)
          : formatWeekRange(ws);
      }
      case "day":
        // A phone's row has room for "Oct 28"; the full date is the tooltip.
        return short
          ? formatDayShort(titleDate)
          : formatFullDate(titleDate);
      case "agenda":
      case "team-month":
        return monthLabel;
      case "team-week": {
        const ws = startOfWeek(selectedDate, { weekStartsOn });
        return short ? formatWeekRangeShort(ws) : formatWeekRange(ws);
      }
      case "tasks":
        return t("views.tasks");
    }
  };

  // Tasks have no dates to step through.
  const hasDateNav = viewMode !== "tasks";

  // The ⋮ menu: what the calendar as a whole offers.
  const {
    contextMenu: moreMenu,
    openContextMenuFrom: openMoreMenuFrom,
    closeContextMenu: closeMoreMenu,
    menuRef: moreMenuRef,
  } = useContextMenu<true>();
  const hasMoreMenu = !!(onBookings || onPolls || onImport || onSubscribe || onRefresh || onPrint);
  const pick = (fn: () => void) => () => { closeMoreMenu(); fn(); };
  const moreButton = hasMoreMenu ? (
    <>
      <ToolbarButton
        label={t("toolbar.more")}
        active={moreMenu.isOpen}
        onClick={(e) => openMoreMenuFrom(e.currentTarget, true, "end")}
        aria-haspopup="menu"
        aria-expanded={moreMenu.isOpen}
      >
        <MoreVertical />
      </ToolbarButton>
      <ContextMenu ref={moreMenuRef} isOpen={moreMenu.isOpen} position={moreMenu.position} onClose={closeMoreMenu}>
        {onBookings && <ContextMenuItem icon={CalendarDot} label={tBooking(bookingsOff ? "turn_on" : "title")} onClick={pick(onBookings)} />}
        {onPolls && <ContextMenuItem icon={CalendarDot} label={tPolls(pollsOff ? "turn_on" : "title")} onClick={pick(onPolls)} />}
        {onImport && <ContextMenuItem icon={Upload} label={t("toolbar.import")} onClick={pick(onImport)} />}
        {onSubscribe && <ContextMenuItem icon={Rss} label={t("toolbar.subscribe")} onClick={pick(onSubscribe)} />}
        {onRefresh && (onImport || onSubscribe) && <ContextMenuSeparator />}
        {onRefresh && <ContextMenuItem icon={RefreshCw} label={tCommon("refresh")} onClick={pick(onRefresh)} />}
        {onPrint && <ContextMenuItem icon={Printer} label={tCommon("print")} onClick={pick(onPrint)} />}
        {moreExtra?.(closeMoreMenu)}
      </ContextMenu>
    </>
  ) : null;
  // The same entries in the phone header's ⋮.
  const phoneMenuItems = hasMoreMenu ? (close: () => void) => (
    <>
      {onBookings && <ContextMenuItem icon={CalendarDot} label={tBooking(bookingsOff ? "turn_on" : "title")} onClick={() => { close(); onBookings(); }} />}
      {onPolls && <ContextMenuItem icon={CalendarDot} label={tPolls(pollsOff ? "turn_on" : "title")} onClick={() => { close(); onPolls(); }} />}
      {onImport && <ContextMenuItem icon={Upload} label={t("toolbar.import")} onClick={() => { close(); onImport(); }} />}
      {onSubscribe && <ContextMenuItem icon={Rss} label={t("toolbar.subscribe")} onClick={() => { close(); onSubscribe(); }} />}
      {onRefresh && <ContextMenuItem icon={RefreshCw} label={tCommon("refresh")} onClick={() => { close(); onRefresh(); }} />}
      {onPrint && <ContextMenuItem icon={Printer} label={tCommon("print")} onClick={() => { close(); onPrint(); }} />}
    </>
  ) : undefined;




  const currentViewLabel = t(`views.${viewLabelKey(viewMode)}`);
  // One menu of views for both layouts: on the desktop under the view
  // button, on a phone under the title.
  const viewMenuElement = (
    <ContextMenu ref={viewMenuRef} isOpen={viewMenu.isOpen} position={viewMenu.position} onClose={closeViewMenu}>
      {menuViews.map((v) => (
        <ContextMenuCheckItem
          key={v}
          kind="radio"
          checked={v === viewMode}
          label={t(`views.${v}`)}
          shortcut={isMobile ? undefined : VIEW_SHORTCUTS[v]}
          onClick={() => { closeViewMenu(); onViewModeChange(v); }}
        />
      ))}
      {/* Who is away, over a week or a month (#1878). */}
      {showTeamViews && <ContextMenuSeparator />}
      {showTeamViews && TEAM_VIEWS.map((v) => (
        <ContextMenuCheckItem
          key={v}
          kind="radio"
          checked={v === viewMode}
          label={t(`views.${viewLabelKey(v)}`)}
          onClick={() => { closeViewMenu(); onViewModeChange(v); }}
        />
      ))}
    </ContextMenu>
  );

  const rowRef = useRef<HTMLDivElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  const label = getDateLabel();
  // Too little room: first the search is a button, then the period is short.
  const fold = useFoldLevel(rowRef, toolsRef, 2, [isMobile, viewMode, label, currentViewLabel, !!searchField, !!mobileSearchField, hasMoreMenu, showCreateButton, !!panelToggle].join("|"));
  const searchFolded = fold >= 1 && !!searchField && !!onOpenSearch;

  const searchRow = (
    <>
      <IconButton size="icon-lg" label={t("search.close")} onClick={onCloseSearch} className="-ms-1 touch-manipulation">
        <ArrowLeft />
      </IconButton>
      <div className="flex-1 min-w-0">{mobileSearchField}</div>
    </>
  );

  if (isMobile) {
    // One row: the menu, the period with the views under it, search, today
    // and the account. Paging is a swipe, as the views scroll themselves.
    return (
      <div className="border-b border-border">
        <div data-window-top-row="" className="flex min-h-14 items-center gap-1 px-2 py-1">
          {mobileSearchField ? searchRow : (
            <>
              {/* The way back to the month takes the menu's place. */}
              {onMenuClick && !onNavigateBack && (
                <IconButton size="icon-lg" label={t("nav_open_menu")} onClick={onMenuClick} className="-ms-1 touch-manipulation">
                  <Menu />
                </IconButton>
              )}
              {onNavigateBack && (
                <IconButton size="icon-lg" label={t("back_to_month")} onClick={onNavigateBack} className="-ms-1 touch-manipulation">
                  <ArrowLeft />
                </IconButton>
              )}
              <FittingTitle
                full={getDateLabel()}
                // A month the row has no room for reads "Dec 2026".
                short={!title && (viewMode === "month" || viewMode === "agenda" || viewMode === "team-month") ? formatMonthYearShort(titleDate) : null}
                tooltip={viewMode === "day" ? formatFullDate(titleDate) : getDateLabel()}
                menu={showViewSwitcher ? {
                  open: viewMenu.isOpen,
                  label: t("toolbar.select_view", { view: currentViewLabel }),
                  onOpen: (anchor) => openViewMenuFrom(anchor, true, "start"),
                } : null}
              />
              {onOpenSearch && (
                <IconButton size="icon-lg" label={t("search.title")} onClick={onOpenSearch} className="touch-manipulation">
                  <Search />
                </IconButton>
              )}
              {hasDateNav && (
                <IconButton size="icon-lg" label={t("views.today")} title={formatFullDate(displayNow())} onClick={onToday} className="touch-manipulation">
                  <CalendarDot />
                </IconButton>
              )}
              {/* The shell's phone ⋮ (notifications, palette, account) with the calendar's own entries on top. */}
              <PhoneHeaderActions below="md" menuItems={phoneMenuItems} />
            </>
          )}
        </div>
        {viewMenuElement}
      </div>
    );
  }


  const headerClass = "flex items-center gap-1 px-3 h-14 box-content border-b border-border flex-shrink-0";
  if (mobileSearchField) return <div data-app-bar="" className={headerClass}>{searchRow}</div>;

  return (
    <div ref={rowRef} data-app-bar="" className={headerClass}>
      {onMenuClick && (
        <ToolbarButton
          label={menuTogglesSidebar ? t(sidebarOpen ? "nav_hide_sidebar" : "nav_show_sidebar") : t("nav_open_menu")}
          onClick={onMenuClick}
          className="me-1"
          aria-expanded={sidebarOpen}
        >
          {/* The sign Mail's sidebar has for the same; the drawer of a narrow window opens from a menu button. */}
          {!menuTogglesSidebar ? <Menu /> : sidebarOpen ? <PanelLeftClose /> : <PanelLeftOpen />}
        </ToolbarButton>
      )}
      {showCreateButton && (
        <ToolbarButton
          label={createLabel ?? t("events.create")}
          onClick={onCreateEvent}
          data-tour="create-event-button"
        >
          <Plus />
        </ToolbarButton>
      )}
      {hasDateNav && (
        <>
          <Button
            variant="outline"
            size="xs"
            onClick={onToday}
            className="me-1 shrink-0"
            title={formatFullDate(displayNow())}
          >
            {t("views.today")}
          </Button>
          <ToolbarButton label={t("nav_prev")} onClick={onPrev}>
            <ChevronLeft />
          </ToolbarButton>
          <ToolbarButton label={t("nav_next")} onClick={onNext}>
            <ChevronRight />
          </ToolbarButton>
        </>
      )}
      <h1 className={cn("ms-2 me-2 text-base font-semibold truncate select-none", fold < 2 && "shrink-0")} title={label}>
        {fold < 2 ? label : getDateLabel(true)}
      </h1>

      <div ref={toolsRef} className={cn("flex items-center gap-1", fold < 2 ? "flex-1 min-w-0 justify-end" : "ms-auto shrink-0")}>
      {searchFolded ? (
        <ToolbarButton label={t("search.title")} onClick={onOpenSearch}>
          <Search />
        </ToolbarButton>
      ) : searchField}

      {actions}

      {moreButton}

      {showViewSwitcher && (
      <div className="relative ms-1 shrink-0">
        <Button
          variant="outline"
          size="xs"
          className="gap-1"
          onClick={(e) => openViewMenuFrom(e.currentTarget, true, "end")}
          aria-haspopup="menu"
          aria-expanded={viewMenu.isOpen}
          aria-label={t("toolbar.select_view", { view: currentViewLabel })}
          data-testid="calendar-view-menu"
        >
          {currentViewLabel}
          <ChevronDown className="w-3 h-3" />
        </Button>
        {viewMenuElement}
      </div>
      )}

      {/* The row is px-3; the margin puts the button where the reader has it (px-4, lg:px-6). */}
      {panelToggle && <div className="flex items-center ms-1 me-1 lg:me-3 shrink-0" data-panel-toggle-slot="">{panelToggle}</div>}
      </div>
    </div>
  );
}

/** A view's key under calendar.views (team-week is views.team_week). */
function viewLabelKey(view: CalendarViewMode): string {
  return view.replace("-", "_");
}

/**
 * The title: the period, and the views' menu when it opens one. It
 * takes the room the row leaves and shows `short` when `full` doesn't fit,
 * instead of cutting the year off.
 */
function FittingTitle({ full, short, tooltip, menu }: {
  full: string;
  short: string | null;
  tooltip: string;
  menu: { open: boolean; label: string; onOpen: (anchor: HTMLElement) => void } | null;
}) {
  const roomRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const room = roomRef.current;
    const measure = measureRef.current;
    if (!short || !room || !measure) return;
    // The text, the chevron and the button's padding.
    const check = () => setFits(measure.offsetWidth + 32 <= room.clientWidth);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(check);
    observer.observe(room);
    return () => observer.disconnect();
  }, [full, short]);
  const text = fits || !short ? full : short;
  return (
    <div ref={roomRef} className="relative flex min-w-0 flex-1">
      {short && (
        <span ref={measureRef} aria-hidden="true" className="invisible absolute start-0 top-0 whitespace-nowrap text-lg font-semibold">{full}</span>
      )}
      {menu ? (
        <button
          type="button"
          onClick={(e) => menu.onOpen(e.currentTarget)}
          aria-haspopup="menu"
          aria-expanded={menu.open}
          data-testid="calendar-title-menu"
          className="flex min-h-11 min-w-0 items-center gap-1 rounded-md px-1.5 text-start touch-manipulation hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          title={tooltip}
        >
          <span className="truncate text-lg font-semibold">{text}</span>
          <span className="sr-only">{menu.label}</span>
          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>
      ) : (
        <span className="truncate px-1.5 text-lg font-semibold select-none" title={tooltip}>{text}</span>
      )}
    </div>
  );
}
