"use client";

import { Plus } from "@/components/icons";
import { startOfWeek } from "date-fns";
import { Button } from "@/components/ui/button";
import { CalendarSkeleton, CalendarSkeletonBody, calendarSkeletonText } from "@/components/boot-skeleton/calendar-skeleton";
import { SkeletonRegion } from "@/components/boot-skeleton/kit";
import { TasksSkeleton, TasksSkeletonBody, tasksSkeletonText } from "@/components/boot-skeleton/tasks-skeleton";
import dynamic from "next/dynamic";
import { TaskModal } from "@/components/calendar/task-modal";
import { EventModal } from "@/components/calendar/event-modal";
import { AppTopBannerSlot } from "@/components/plugins/app-top-banner-slot";
import { NavigationRail } from "@/components/layout/navigation-rail";
import { InlineAppView } from "@/components/layout/inline-app-view";
import { ResizeHandle } from "@/components/layout/resize-handle";
import { EdgeDrawer } from "@/components/layout/edge-drawer";
import { getEffectiveTimeZone } from "@/lib/timezone";
import { cn } from "@/lib/utils";
import type { CalendarEvent } from "@/lib/jmap/types";
import { IS_DESKTOP_BUILD } from "@/lib/desktop/flag";
import { MvTopBar } from "@/components/layout/mv-top-bar";
import { AppMain, SkipLink } from "@/components/layout/app-landmarks";
import { CalendarPrint, type CalendarPrintContent } from "@/components/calendar/calendar-print";
import type { CalendarAppProps } from "@/components/calendar/use-calendar-shell";
import { useCalendarPage } from "@/components/calendar/use-calendar-page";
import { CalendarView } from "@/components/calendar/calendar-view";
import { CalendarPageSidebar } from "@/components/calendar/calendar-page-sidebar";
import { CalendarPageToolbar } from "@/components/calendar/calendar-page-toolbar";
import { CalendarMenus, CalendarDialogs, WebcalAccountPicker } from "@/components/calendar/calendar-dialogs";

// Keep the build flag at the import boundary. Hiding the menu alone still
// ships server-only request handlers in the static calendar chunk.
const BookingPages = process.env.NEXT_PUBLIC_BULWARK_LITE === "1" ? null :
  dynamic(() => import("@/components/calendar/booking-pages").then(module => module.BookingPages));
const MeetingPolls = process.env.NEXT_PUBLIC_BULWARK_LITE === "1" ? null :
  dynamic(() => import("@/components/calendar/meeting-polls").then(module => module.MeetingPolls));

export function CalendarApp(props: CalendarAppProps = {}) {
  const page = useCalendarPage(props);
  const { tasksSurface, t, tSidebar, appName, skeletonLabels, bookingOpen, setBookingOpen,
    meetingPollsEnabled, bookingPagesEnabled, pollsOpen, setPollsOpen, pollSlot, isMobile,
    isEmbedded, mvShell, isNarrow, narrowSidebarOpen, closeNarrowSidebar, inlineApp,
    handleManageApps, handleInlineApp, closeInlineApp, client, isAuthenticated, logout,
    quota, isPushConnected } = page.shell;
  const { selectedDate, supportsCalendar, isSubscriptionCalendar, calendarEnabled, timeFormat,
    calendars, selectedCalendarIds, taskStore } = page.data;
  const { normalizedViewMode } = page.mode;
  const { activeLocalAccountId, printing, printTarget, currentUserEmails, userEmailsFor } = page.identity;
  const { showEventModal, eventEditorExpanded, toggleEventEditorExpanded, searchQuery,
    pendingWebcalAccountChoice, defaultCalendarIdForCreate, editEvent, maxParticipants,
    defaultModalDate, defaultModalEndDate, defaultModalAllDay, detailEvent, detailPinned,
    setPendingPreview, defaultModalTitle, modalStartsInEdit, copySource, showTaskModal,
    setShowTaskModal, editTask, setEditTask, newTaskParent, setEventEditorDirty,
    setTaskEditorDirty } = page.editors;
  const { swipeDirection, swipeKey, sidebarPane, sidebarCollapsed } = page.pane;
  const { weekStartsOn, visibleDate, scrollWindow } = page.dateWindow;
  const { handleTouchStart, handleTouchEnd } = page.navigation;
  const { openCreateSubtaskModal } = page.openEditors;
  const { handleSaveTask, handleDeleteTask } = page.tasks;
  const { openEventContextMenuFrom } = page.details;
  const { isPaneScoped, mobileTaskEditorRef } = page.links;
  const { closeEventEditor } = page.dismissal;
  const { refreshIndicator } = page.refresh;
  const { handleSaveEvent } = page.save;
  const { openCreateForView, createLabel, handleDuplicateEvent } = page.create;
  const { handleDeleteEvent, handleRsvp } = page.mutations;
  const { tShell } = page.commands;
  const { searchResults, displayCalendars, shownCalendarIds, allCalendars, visibleEvents,
    calendarTasks } = page.visible;
  const { sidePanel } = page.answers;
  // Until the session says what the account has, the page is drawn as the
  // skeleton the server sent (components/boot-skeleton): the same markup, so
  // nothing moves while the sign-in is restored or the redirects decide.
  const skeletonText = calendarSkeletonText(t);
  const tasksText = tasksSurface ? tasksSkeletonText(t, tSidebar) : undefined;
  const skeleton = tasksSurface ? (isEmbedded ? (
    <SkeletonRegion surface="tasks" label={skeletonLabels.label} className="flex flex-col h-full">
      <TasksSkeletonBody embedded text={tasksText} />
    </SkeletonRegion>
  ) : (
    <TasksSkeleton label={skeletonLabels.label} labels={skeletonLabels.labels} text={tasksText} />
  )) : isEmbedded ? (
    <SkeletonRegion surface="calendar" label={skeletonLabels.label} className="flex flex-col h-full">
      <CalendarSkeletonBody embedded text={skeletonText} />
    </SkeletonRegion>
  ) : (
    <CalendarSkeleton label={skeletonLabels.label} labels={skeletonLabels.labels} text={skeletonText} />
  );
  if (!isAuthenticated) return skeleton;
  // Turned off by policy: nothing, while the effect above leaves for mail.
  if (!calendarEnabled) return null;
  if (!supportsCalendar) return pendingWebcalAccountChoice ? <WebcalAccountPicker page={page} /> : skeleton;

  // The print copy (Ctrl+P or Print): an event opened by click, else the
  // view with the dates on screen.
  const printContent: CalendarPrintContent = printTarget?.kind === "calendar-event"
    ? { kind: "event", event: printTarget.event }
    : !printTarget && detailPinned && detailEvent
      ? { kind: "event", event: detailEvent }
      : { kind: "view" };
  const printCopy = printing ? (
    <CalendarPrint
      content={printContent}
      viewMode={normalizedViewMode}
      periodDate={visibleDate ?? selectedDate}
      weekStart={visibleDate ?? startOfWeek(selectedDate, { weekStartsOn })}
      rangeStart={scrollWindow?.start ?? selectedDate}
      rangeEnd={scrollWindow?.end ?? selectedDate}
      events={visibleEvents}
      calendars={allCalendars}
      shownCalendars={allCalendars.filter((c) => shownCalendarIds.includes(c.id))}
      gridTasks={calendarTasks}
      tasks={taskStore.tasks}
      taskFilter={taskStore.filter}
      selectedCalendarIds={selectedCalendarIds}
      timeFormat={timeFormat}
      timeZone={getEffectiveTimeZone()}
      currentUserEmails={currentUserEmails}
      search={searchResults && normalizedViewMode !== "tasks"
        ? { query: searchQuery, events: [...searchResults.upcoming, ...searchResults.past] }
        : null}
    />
  ) : null;

  const eventEditor = showEventModal ? (
    <EventModal
      key={`${editEvent?.id ?? (copySource ? `copy:${copySource.id}` : 'new')}${modalStartsInEdit ? ':edit' : ''}`}
      event={editEvent}
      copyOf={copySource}
      calendars={displayCalendars}
      defaultDate={defaultModalDate}
      defaultEndDate={defaultModalEndDate}
      defaultAllDay={defaultModalAllDay}
      defaultTitle={defaultModalTitle}
      startInEditMode={modalStartsInEdit}
      defaultCalendarId={defaultCalendarIdForCreate}
      onSave={handleSaveEvent}
      onDelete={handleDeleteEvent}
      onDuplicate={handleDuplicateEvent}
      onRsvp={handleRsvp}
      onMore={editEvent ? (anchor) => openEventContextMenuFrom(anchor, editEvent, "end") : undefined}
      onDirtyChange={setEventEditorDirty}
      onClose={closeEventEditor}
      currentUserEmails={userEmailsFor(editEvent ?? copySource)}
      isSubscriptionCalendar={isSubscriptionCalendar}
      maxParticipants={maxParticipants}
      isMobile={isMobile}
      {...(!isMobile && {
        onPreviewChange: setPendingPreview,
        expanded: eventEditorExpanded,
        onToggleExpand: toggleEventEditorExpanded,
      })}
      overlapEvents={visibleEvents}
    />
  ) : null;
  const taskEditorProps = {
    task: editTask,
    parentTask: newTaskParent,
    onAddSubtask: openCreateSubtaskModal,
    calendars: displayCalendars,
    isSubscriptionCalendar,
    onSave: handleSaveTask,
    onDelete: handleDeleteTask,
    onDirtyChange: setTaskEditorDirty,
    onClose: () => { setShowTaskModal(false); setEditTask(null); },
    isMobile,
  };
  const taskEditorKey = editTask?.id ?? (newTaskParent ? `new-subtask:${newTaskParent.id}` : 'new-task');

  return (
    <div className={cn("flex flex-col overflow-hidden pt-[var(--app-top-inset)]", mvShell ? "bg-[var(--mv-canvas)]" : "bg-background", isEmbedded ? "h-full" : "h-dvh")}>
      {!isEmbedded && <SkipLink>{tShell("skip_to_content")}</SkipLink>}
      <AppTopBannerSlot />
      {BookingPages && !IS_DESKTOP_BUILD && bookingOpen && bookingPagesEnabled && pollSlot !== undefined && <BookingPages key={activeLocalAccountId}
        client={client} slot={pollSlot} onClose={() => setBookingOpen(false)} schedule={draft => handleDuplicateEvent(draft as CalendarEvent)} />}
      {MeetingPolls && !IS_DESKTOP_BUILD && pollsOpen && meetingPollsEnabled && pollSlot !== undefined && <MeetingPolls key={activeLocalAccountId}
        client={client} calendars={calendars} slot={pollSlot} onClose={() => setPollsOpen(false)} schedule={draft => handleDuplicateEvent(draft as CalendarEvent)} />}
      {refreshIndicator}
      {mvShell && (
        <MvTopBar
          showMenuButton={false}
          onManageApps={handleManageApps}
          onInlineApp={handleInlineApp}
          onCloseInlineApp={closeInlineApp}
          activeAppId={inlineApp?.id ?? null}
        />
      )}
      <div data-mv-card={mvShell ? "" : undefined} className={cn("relative flex flex-1 min-h-0 overflow-hidden", isMobile && "flex-col", mvShell && "mb-4 mx-4")}>
      {/* Left Navigation Rail (hidden when embedded in Pro shell) */}
      {!isMobile && !isEmbedded && !mvShell && (
        <div className="w-14 bg-secondary flex flex-col flex-shrink-0" style={{ borderRight: '1px solid rgba(128, 128, 128, 0.3)' }}>
          <NavigationRail
            collapsed
            quota={quota}
            isPushConnected={isPushConnected}
            onLogout={logout}
            onManageApps={handleManageApps}
            onInlineApp={handleInlineApp}
            onCloseInlineApp={closeInlineApp}
            activeAppId={inlineApp?.id ?? null}
          />
        </div>
      )}

      {inlineApp && (
        <InlineAppView app={inlineApp} onClose={closeInlineApp} className="flex-1" />
      )}

      {!inlineApp && (
      <div className="flex flex-col flex-1 min-w-0 min-h-0">
      <div className="flex flex-1 min-w-0 min-h-0">
      {/* The sidebar: in flow on the full desktop; below it a drawer from
          the window's edge, over the app rail, as Mail's folders. */}
      {isNarrow && (
        <EdgeDrawer
          open={narrowSidebarOpen}
          onClose={closeNarrowSidebar}
          contained={isEmbedded || mvShell}
          // A closed drawer is off-screen: not a pane for F6.
          data-pane={narrowSidebarOpen ? "sidebar" : undefined}
          data-testid="calendar-sidebar-drawer"
          className="border-e border-border bg-secondary overflow-hidden"
        >
          <CalendarPageSidebar page={page} />
        </EdgeDrawer>
      )}
      {!isNarrow && !sidebarCollapsed && (
        <>
          <div
            data-pane="sidebar"
            className={cn(
              "border-e border-border bg-secondary flex flex-col overflow-hidden flex-shrink-0",
              !sidebarPane.isResizing && "transition-[width] duration-300",
            )}
            style={{ width: `${sidebarPane.width}px` }}
          >
            <CalendarPageSidebar page={page} />
          </div>
          <ResizeHandle
            pane="sidebar"
            {...sidebarPane.handleProps}
          />
        </>
      )}

      <AppMain embedded={isEmbedded} label={appName} className="flex flex-col flex-1 min-w-0 min-h-0">
        <CalendarPageToolbar page={page} />

        {/* isolate keeps the views' sticky headers (z-50) below the toolbar's
            import dropdown, which overlaps this area (#1049). */}
        <div
          ref={sidePanel.rowRef}
          className="flex flex-1 overflow-hidden relative isolate"
          data-tour="calendar-view"
          // Where the focus goes after an event is saved or deleted and
          // what opened its editor is gone (components/layout/focus-rescue).
          data-focus-fallback=""
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          <div
            key={swipeKey}
            className={cn(
              "flex flex-1 min-w-0",
              isMobile && swipeDirection === 'left' && "animate-slide-in-right",
              isMobile && swipeDirection === 'right' && "animate-slide-in-left",
            )}
          >
            <CalendarView page={page} />
          </div>

          {/* Desktop event panel: a sheet over the grid from the right, as
              on small screens, so the week keeps its width (pim-25). Above
              the views' sticky headers (z-50) inside this isolated row.
              Expanded (#1757), the same editor is a large dialog over the
              views; only the frame changes, so the form keeps what it holds. */}
          {!isMobile && showEventModal && eventEditorExpanded && (
            <div aria-hidden="true" className="absolute inset-0 z-[55] bg-black/40" />
          )}
          {!isMobile && showEventModal && (
            <div data-testid="event-panel" data-end-sheet="" data-expanded={eventEditorExpanded || undefined} className={eventEditorExpanded
              ? "absolute inset-0 z-[55] m-auto h-[min(56rem,calc(100%-2rem))] w-[min(48rem,calc(100%-2rem))] overflow-hidden rounded-lg border border-border bg-background shadow-2xl"
              : "absolute inset-y-0 end-0 z-[55] w-[400px] max-w-full border-s border-border bg-background shadow-xl overflow-hidden"}>
              {eventEditor}
            </div>
          )}

          {/* Desktop task panel */}
          {!isMobile && showTaskModal && (
            <div data-end-sheet="" className="w-[400px] border-s border-border flex-shrink-0 overflow-hidden">
              <TaskModal key={taskEditorKey} {...taskEditorProps} />
            </div>
          )}

          {/* Floating Create Event Button (mobile) */}
          {isMobile && (
            <Button
              onClick={openCreateForView}
              className="absolute bottom-4 end-4 z-40 h-14 w-14 rounded-full shadow-lg"
              aria-label={createLabel}
              data-tour="create-event-button"
            >
              <Plus className="h-6 w-6" />
            </Button>
          )}

          {sidePanel.panel}
        </div>
      </AppMain>
      </div>
      </div>
      )}

      {/* Mobile Bottom Navigation */}
      {isMobile && !isEmbedded && (
        <div className="shrink-0">
          <NavigationRail
            orientation="horizontal"
            onManageApps={handleManageApps}
            onInlineApp={handleInlineApp}
            onCloseInlineApp={closeInlineApp}
            activeAppId={inlineApp?.id ?? null}
          />
        </div>
      )}

      <CalendarMenus page={page} />
      {isMobile && eventEditor}
      {/* Mobile task editor: full screen, like the event editor. */}
      {showTaskModal && isMobile && (
        <div
          ref={mobileTaskEditorRef}
          role="dialog"
          aria-modal="true"
          aria-label={editTask ? t("tasks.edit") : t("tasks.create")}
          className={isPaneScoped ? "absolute inset-0 z-40 flex flex-col bg-background" : "fixed inset-0 z-50 flex flex-col bg-background pt-[var(--titlebar-inset)]"}
        >
          <TaskModal key={taskEditorKey} {...taskEditorProps} />
        </div>
      )}

      <CalendarDialogs page={page} />
      </div>
      {printCopy}
    </div>
  );
}
