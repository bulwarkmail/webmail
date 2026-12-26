"use client";

import "./calendar-animations.css";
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
import { cn } from "@/lib/cn";
import type { CalendarEvent } from "@/lib/jmap/types";
import { IS_DESKTOP_BUILD } from "@/lib/desktop/flag";
import { MvTopBar } from "@/components/layout/mv-top-bar";
import { AppMain, SkipLink } from "@/components/layout/app-landmarks";
import { CalendarPrint, type CalendarPrintContent } from "@/components/calendar/calendar-print";
import type { CalendarAppProps } from "@/components/calendar/use-calendar-shell";
import { type CalendarPage, useCalendarPage } from "@/components/calendar/use-calendar-page";
import { CalendarView } from "@/components/calendar/calendar-view";
import { CalendarPageSidebar } from "@/components/calendar/calendar-page-sidebar";
import { CalendarPageToolbar } from "@/components/calendar/calendar-page-toolbar";
import { CalendarMenus, CalendarDialogs, WebcalAccountPicker, questionAt } from "@/components/calendar/calendar-dialogs";
import { isTeamView } from "@/lib/team-availability";

// Keep the build flag at the import boundary. Hiding the menu alone still
// ships server-only request handlers in the static calendar chunk.
const BookingPages = process.env.NEXT_PUBLIC_BULWARK_LITE === "1" ? null :
  dynamic(() => import("@/components/calendar/booking-pages").then(module => module.BookingPages));
const MeetingPolls = process.env.NEXT_PUBLIC_BULWARK_LITE === "1" ? null :
  dynamic(() => import("@/components/calendar/meeting-polls").then(module => module.MeetingPolls));

export function CalendarApp(props: CalendarAppProps = {}) {
  const page = useCalendarPage(props);
  const { bookingOpen, setBookingOpen, meetingPollsEnabled, bookingPagesEnabled, pollsOpen,
    setPollsOpen, pollSlot, isMobile, isEmbedded, mvShell, inlineApp, handleManageApps,
    handleInlineApp, closeInlineApp, client, isAuthenticated, logout, quota } = page.shell;
  const { supportsCalendar, calendarEnabled, calendars } = page.data;
  const { activeLocalAccountId, printing } = page.identity;
  const { pendingWebcalAccountChoice } = page.editors;
  const { refreshIndicator } = page.refresh;
  const { handleDuplicateEvent } = page.create;
  const { tShell } = page.commands;
  if (!isAuthenticated) return <PageSkeleton page={page} />;
  // Turned off by policy: nothing, while the access check leaves for mail.
  if (!calendarEnabled) return null;
  if (!supportsCalendar) return pendingWebcalAccountChoice ? <WebcalAccountPicker page={page} /> : <PageSkeleton page={page} />;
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

        {!inlineApp && <CalendarContent page={page} />}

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
        {isMobile && <MobileEditors page={page} />}
        <CalendarDialogs page={page} />
      </div>
      {/* The Team view has no print layout: the browser prints the page as it is. */}
      {printing && !isTeamView(page.mode.normalizedViewMode) && <PagePrint page={page} />}
    </div>
  );
}

function PageSkeleton({ page }: { page: CalendarPage }) {
  const { tasksSurface, t, tSidebar, skeletonLabels, isEmbedded } = page.shell;
  // Until the session says what the account has, the page is drawn as the
  // skeleton the server sent (components/boot-skeleton): the same markup, so
  // nothing moves while the sign-in is restored or the redirects decide.
  const skeletonText = calendarSkeletonText(t);
  const tasksText = tasksSurface ? tasksSkeletonText(t, tSidebar) : undefined;
  return tasksSurface ? (isEmbedded ? (
    <SkeletonRegion surface="tasks" label={skeletonLabels.label} className="flex flex-col h-full">
      <TasksSkeletonBody text={tasksText} />
    </SkeletonRegion>
  ) : (
    <TasksSkeleton label={skeletonLabels.label} labels={skeletonLabels.labels} text={tasksText} />
  )) : isEmbedded ? (
    <SkeletonRegion surface="calendar" label={skeletonLabels.label} className="flex flex-col h-full">
      <CalendarSkeletonBody text={skeletonText} />
    </SkeletonRegion>
  ) : (
    <CalendarSkeleton label={skeletonLabels.label} labels={skeletonLabels.labels} text={skeletonText} />
  );
}

function PagePrint({ page }: { page: CalendarPage }) {
  const { selectedDate, timeFormat, taskStore } = page.data;
  const { normalizedViewMode } = page.mode;
  const { printTarget, currentUserEmails } = page.identity;
  const { searchQuery, detailEvent, detailPinned } = page.editors;
  const { weekStartsOn, visibleDate, scrollWindow } = page.dateWindow;
  const { searchResults, shownCalendarIds, allCalendars, visibleEvents, calendarTasks } = page.visible;
  // The print copy (Ctrl+P or Print): an event opened by click, else the
  // view with the dates on screen.
  const printContent: CalendarPrintContent = printTarget?.kind === "calendar-event"
    ? { kind: "event", event: printTarget.event }
    : !printTarget && detailPinned && detailEvent
      ? { kind: "event", event: detailEvent }
      : { kind: "view" };
  return (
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
      timeFormat={timeFormat}
      timeZone={getEffectiveTimeZone()}
      currentUserEmails={currentUserEmails}
      search={searchResults && normalizedViewMode !== "tasks"
        ? { query: searchQuery, events: [...searchResults.upcoming, ...searchResults.past] }
        : null}
    />
  );
}

function CalendarSidebarFrame({ page }: { page: CalendarPage }) {
  const { isEmbedded, mvShell, isNarrow, narrowSidebarOpen, closeNarrowSidebar } = page.shell;
  const { sidebarPane, sidebarCollapsed } = page.pane;
  return (
    <>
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
          data-side-pane=""
          className="border-e border-border bg-secondary overflow-hidden"
        >
          <CalendarPageSidebar page={page} />
        </EdgeDrawer>
      )}
      {!isNarrow && !sidebarCollapsed && (
        <>
          <div
            data-pane="sidebar"
            data-side-pane=""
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
    </>
  );
}

function CalendarContent({ page }: { page: CalendarPage }) {
  const { appName, isMobile, isEmbedded } = page.shell;
  const { showEventModal, eventEditorExpanded, showTaskModal } = page.editors;
  const { swipeDirection, swipeKey } = page.pane;
  const { handleTouchStart, handleTouchEnd } = page.navigation;
  const { openCreateForView, createLabel } = page.create;
  const { sidePanel } = page.answers;
  const { taskEditorKey, taskEditorProps } = taskEditor(page);
  return (
    <div className="flex flex-col flex-1 min-w-0 min-h-0">
      <div className="flex flex-1 min-w-0 min-h-0">
        <CalendarSidebarFrame page={page} />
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
                <EventEditor page={page} />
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
  );
}

function EventEditor({ page }: { page: CalendarPage }) {
  const { isMobile } = page.shell;
  const { isSubscriptionCalendar } = page.data;
  const { userEmailsFor } = page.identity;
  const { eventEditorExpanded, toggleEventEditorExpanded, defaultCalendarIdForCreate, editEvent,
    maxParticipants, defaultModalDate, defaultModalEndDate, defaultModalAllDay, setPendingPreview,
    defaultModalTitle, modalStartsInEdit, copySource, keepEventDraft, restored } = page.editors;
  const { openEventContextMenuFrom } = page.details;
  const { discardEditors } = page.openEditors;
  const { closeEventEditor } = page.dismissal;
  const { handleSaveEvent } = page.save;
  const { handleDuplicateEvent } = page.create;
  const { askDeleteInEditor, answerInEditor } = page.mutations;
  const { displayCalendars, visibleEvents } = page.visible;
  return (
    <EventModal
      key={`${editEvent?.id ?? (copySource ? `copy:${copySource.id}` : 'new')}${modalStartsInEdit ? ':edit' : ''}${restored?.event ? `:restored-${restored.nonce}` : ''}`}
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
      onDelete={askDeleteInEditor}
      onDuplicate={handleDuplicateEvent}
      onRsvp={answerInEditor}
      question={questionAt(page, "event", "editor", "shrink-0 border-t border-border px-6 py-4")}
      onMore={editEvent ? (anchor) => openEventContextMenuFrom(anchor, editEvent, "end") : undefined}
      onDraftChange={keepEventDraft}
      onDiscard={discardEditors}
      restore={restored?.event}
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
  );
}

function taskEditor(page: CalendarPage) {
  const { isMobile } = page.shell;
  const { isSubscriptionCalendar } = page.data;
  const {
    editTask, defaultTaskDueDate, editTaskRevision, editTaskAutoFocus, newTaskParent, keepTaskDraft, restored,
  } = page.editors;
  const { openCreateSubtaskModal } = page.openEditors;
  const { handleSaveTask, askDeleteInTaskEditor } = page.tasks;
  const { closeTaskEditor } = page.dismissal;
  const { displayCalendars } = page.visible;
  const taskEditorProps = {
    task: editTask,
    defaultDueDate: defaultTaskDueDate,
    parentTask: newTaskParent,
    onAddSubtask: openCreateSubtaskModal,
    calendars: displayCalendars,
    isSubscriptionCalendar,
    onSave: handleSaveTask,
    onDelete: askDeleteInTaskEditor,
    question: questionAt(page, "task", "editor", "shrink-0 border-t border-border px-4 py-3"),
    onDraftChange: keepTaskDraft,
    restore: restored?.task,
    onClose: closeTaskEditor,
    isMobile,
    autoFocus: editTaskAutoFocus,
  };
  const taskEditorKey = (editTask
    ? `${editTask.id}:${editTaskRevision}`
    : (newTaskParent ? `new-subtask:${newTaskParent.id}` : `new-task:${defaultTaskDueDate?.getTime() ?? ''}`))
    + (restored?.task ? `:restored-${restored.nonce}` : "");
  return { taskEditorKey, taskEditorProps };
}

function MobileEditors({ page }: { page: CalendarPage }) {
  const { t } = page.shell;
  const { showEventModal, showTaskModal, editTask } = page.editors;
  const { isPaneScoped, mobileTaskEditorRef } = page.links;
  const { taskEditorKey, taskEditorProps } = taskEditor(page);
  return (
    <>
      {showEventModal && <EventEditor page={page} />}
      {/* Mobile task editor: full screen, like the event editor. */}
      {showTaskModal && (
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
    </>
  );
}
