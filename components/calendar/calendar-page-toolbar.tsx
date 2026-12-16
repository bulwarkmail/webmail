"use client";

import { CalendarToolbar } from "@/components/calendar/calendar-toolbar";
import { PluginActions, PluginMenuSection } from "@/components/plugins/plugin-actions";
import { CalendarSearchField } from "@/components/calendar/calendar-search";
import { IS_DESKTOP_BUILD } from "@/lib/desktop/flag";
import { IS_LITE } from "@/lib/lite";
import { requestPrint } from "@/stores/print-store";
import type { CalendarPage } from "@/components/calendar/use-calendar-page";

export function CalendarPageToolbar({ page }: { page: CalendarPage }) {
  const { tasksSurface, printOff, appName, setBookingOpen, demoMode, meetingPollsEnabled,
    bookingPagesEnabled, setPollsOpen, pollSlot, canSubscribe, isMobile, isNarrow,
    narrowSidebarOpen, setNarrowSidebarOpen } = page.shell;
  const { selectedDate, enableCalendarTasks } = page.data;
  const { tasksAppOn, normalizedViewMode, setViewMode } = page.mode;
  const { setShowImportModal, searchQuery, setSearchQuery, mobileSearchOpen, setMobileSearchOpen,
    searchInputRef, setShowSubscriptionModal, mobileReturnToMonth, setMobileReturnToMonth } = page.editors;
  const { sidebarCollapsed, toggleSidebarCollapsed } = page.pane;
  const { visibleDate, visibleSpan } = page.dateWindow;
  const { navigatePrev, navigateNext, goToToday, navigateBackToMonth } = page.navigation;
  const { refreshCalendar } = page.refresh;
  const { openCreateForView, createLabel } = page.create;
  const { leaveSearch } = page.commands;
  const { taskPluginContext } = page.visible;
  const { sidePanel } = page.answers;
  return (
    <CalendarToolbar
      selectedDate={selectedDate}
      visibleDate={visibleDate}
      visibleSpan={visibleSpan}
      viewMode={normalizedViewMode}
      onPrev={() => { leaveSearch(); navigatePrev(); }}
      onNext={() => { leaveSearch(); navigateNext(); }}
      onToday={() => { leaveSearch(); goToToday(); }}
      onViewModeChange={(mode) => { setMobileReturnToMonth(false); leaveSearch(); setViewMode(mode); }}
      onCreateEvent={openCreateForView}
      createLabel={createLabel}
      onBookings={bookingPagesEnabled && !IS_DESKTOP_BUILD && !IS_LITE && !demoMode && !tasksSurface && pollSlot !== undefined ? () => setBookingOpen(true) : undefined}
      onPolls={meetingPollsEnabled && !IS_DESKTOP_BUILD && !IS_LITE && !demoMode && !tasksSurface && pollSlot !== undefined ? () => setPollsOpen(true) : undefined}
      onImport={demoMode || tasksSurface ? undefined : () => setShowImportModal(true)}
      onSubscribe={canSubscribe && !tasksSurface ? () => setShowSubscriptionModal(true) : undefined}
      onRefresh={() => { void refreshCalendar(); }}
      onPrint={printOff ? undefined : () => { void requestPrint({ kind: "calendar-view" }); }}
      isMobile={isMobile}
      onNavigateBack={isMobile && mobileReturnToMonth && normalizedViewMode === "day" ? navigateBackToMonth : undefined}
      // With Tasks as its own app the calendar offers its four views.
      enableCalendarTasks={enableCalendarTasks && !tasksAppOn}
      title={tasksSurface ? appName : undefined}
      showViewSwitcher={!tasksSurface}
      actions={tasksSurface && !isMobile ? <PluginActions surface="task-list-actions" context={taskPluginContext} fold className="justify-end" /> : undefined}
      moreExtra={tasksSurface && !isMobile ? (close) => <PluginMenuSection surface="task-list-actions" context={taskPluginContext} root="document" onRan={close} /> : undefined}
      onMenuClick={isNarrow ? () => setNarrowSidebarOpen(true) : isMobile ? undefined : toggleSidebarCollapsed}
      sidebarOpen={isNarrow ? narrowSidebarOpen : !sidebarCollapsed}
      menuTogglesSidebar={!isNarrow}
      showCreateButton={isNarrow || sidebarCollapsed}
      // Tasks have their own list and no events to search.
      searchField={normalizedViewMode === "tasks" ? undefined : (
        <CalendarSearchField
          ref={searchInputRef}
          value={searchQuery}
          onChange={setSearchQuery}
          className="w-40 lg:w-56 xl:w-64 me-1"
        />
      )}
      onOpenSearch={normalizedViewMode === "tasks" ? undefined : () => setMobileSearchOpen(true)}
      mobileSearchField={mobileSearchOpen ? (
        <CalendarSearchField
          ref={searchInputRef}
          value={searchQuery}
          onChange={setSearchQuery}
          onDismiss={leaveSearch}
          autoFocus
        />
      ) : null}
      onCloseSearch={leaveSearch}
      panelToggle={sidePanel.toggle}
    />
  );
}
