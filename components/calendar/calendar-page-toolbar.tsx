"use client";

import { CalendarToolbar } from "@/components/calendar/calendar-toolbar";
import { TaskSortButton } from "@/components/calendar/task-toolbar";
import { PluginActions, PluginMenuSection } from "@/components/plugins/plugin-actions";
import { CalendarSearchField } from "@/components/calendar/calendar-search";
import { IS_DESKTOP_BUILD } from "@/lib/desktop/flag";
import { IS_LITE } from "@/lib/lite";
import { adminPath } from "@/lib/admin/admin-nav";
import { openAdminConsole } from "@/lib/admin/open-console";
import { requestPrint } from "@/stores/print-store";
import type { CalendarPage } from "@/components/calendar/use-calendar-page";
import { isTeamView } from "@/lib/team-availability";

export function CalendarPageToolbar({ page }: { page: CalendarPage }) {
  const { tasksSurface, printOff, appName, setBookingOpen, demoMode, meetingPollsEnabled,
    bookingPagesEnabled, canTurnOnScheduling, setPollsOpen, pollSlot, canSubscribe, isMobile, isNarrow,
    narrowSidebarOpen, setNarrowSidebarOpen } = page.shell;
  const { selectedDate, enableCalendarTasks } = page.data;
  const { tasksAppOn, teamViewAvailable, normalizedViewMode, setViewMode } = page.mode;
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
  const schedulingShown = !IS_DESKTOP_BUILD && !IS_LITE && !demoMode && !tasksSurface && pollSlot !== undefined;
  const openSchedulingSettings = canTurnOnScheduling
    ? () => openAdminConsole(`${adminPath('settings')}#scheduling`) : undefined;
  return (
    <CalendarToolbar
      selectedDate={selectedDate}
      visibleDate={isTeamView(normalizedViewMode) ? null : visibleDate}
      visibleSpan={isTeamView(normalizedViewMode) ? null : visibleSpan}
      viewMode={normalizedViewMode}
      onPrev={() => { leaveSearch(); navigatePrev(); }}
      onNext={() => { leaveSearch(); navigateNext(); }}
      onToday={() => { leaveSearch(); goToToday(); }}
      onViewModeChange={(mode) => { setMobileReturnToMonth(false); leaveSearch(); setViewMode(mode); }}
      onCreateEvent={openCreateForView}
      createLabel={createLabel}
      onBookings={!schedulingShown ? undefined : bookingPagesEnabled ? () => setBookingOpen(true) : openSchedulingSettings}
      onPolls={!schedulingShown ? undefined : meetingPollsEnabled ? () => setPollsOpen(true) : openSchedulingSettings}
      bookingsOff={!bookingPagesEnabled}
      pollsOff={!meetingPollsEnabled}
      onImport={demoMode || tasksSurface ? undefined : () => setShowImportModal(true)}
      onSubscribe={canSubscribe && !tasksSurface ? () => setShowSubscriptionModal(true) : undefined}
      onRefresh={() => { void refreshCalendar(); }}
      // The Team view has no print layout.
      onPrint={printOff || isTeamView(normalizedViewMode) ? undefined : () => { void requestPrint({ kind: "calendar-view" }); }}
      isMobile={isMobile}
      onNavigateBack={isMobile && mobileReturnToMonth && normalizedViewMode === "day" ? navigateBackToMonth : undefined}
      // With Tasks as its own app the calendar offers its four views.
      enableCalendarTasks={enableCalendarTasks && !tasksAppOn}
      showTeamViews={teamViewAvailable && !tasksSurface}
      title={tasksSurface ? appName : undefined}
      showViewSwitcher={!tasksSurface}
      actions={tasksSurface && !isMobile ? (
        <>
          <TaskSortButton />
          <PluginActions surface="task-list-actions" context={taskPluginContext} fold className="justify-end" />
        </>
      ) : undefined}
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
          className="w-40 lg:w-56 xl:w-64 min-w-32 shrink me-1"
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
