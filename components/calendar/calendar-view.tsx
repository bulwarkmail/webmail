"use client";

import { parseISO } from "date-fns";
import { toast } from "@/stores/toast-store";
import { CalendarViewSkeleton, calendarSkeletonText } from "@/components/boot-skeleton/calendar-skeleton";
import { TasksListSkeleton, tasksSkeletonText } from "@/components/boot-skeleton/tasks-skeleton";
import { CalendarMonthView } from "@/components/calendar/calendar-month-view";
import { CalendarWeekView } from "@/components/calendar/calendar-week-view";
import { CalendarDayView } from "@/components/calendar/calendar-day-view";
import { CalendarAgendaView } from "@/components/calendar/calendar-agenda-view";
import { CalendarTeamView } from "@/components/calendar/calendar-team-view";
import { useCalendarPlaceMenu } from "@/components/calendar/calendar-place-menu";
import { TaskChipMenuContext } from "@/components/calendar/task-chip";
import { TaskListView, useTaskMenu, type TaskMenuActions } from "@/components/calendar/task-list-view";
import { canCreateEventsIn } from "@/lib/calendar-editability";
import { defaultTaskList } from "@/lib/calendar-targets";
import { CalendarLoadErrorNotice } from "@/components/calendar/calendar-load-error-notice";
import { TaskToolbar } from "@/components/calendar/task-toolbar";
import { PluginTaskView } from "@/components/plugins/plugin-task-view";
import { TASKS_LOAD_ERROR } from "@/stores/task-store";
import { CalendarOwnersContext } from "@/hooks/use-reply-emails";
import { questionAt } from "@/components/calendar/calendar-dialogs";
import { CalendarSearchResults } from "@/components/calendar/calendar-search";
import type { CalendarPage } from "@/components/calendar/use-calendar-page";
import { isTeamView } from "@/lib/team-availability";

/** What a task's menu does, for the list and for the chips in the grids. */
function taskMenuActions(page: CalendarPage, onDeleteTask: TaskMenuActions["onDeleteTask"]): TaskMenuActions {
  const { handleToggleTaskComplete, handleSetTaskDue, handleMoveTask } = page.tasks;
  const { isSubscriptionCalendar } = page.data;
  const { displayCalendars } = page.visible;
  const isReadOnly = (task: import("@/lib/jmap/types").CalendarTask) => Object.keys(task.calendarIds ?? {}).some((id) => {
    if (!task.calendarIds[id]) return false;
    const cal = displayCalendars.find((c) => c.id === id);
    return !!cal && (cal.isCompany || !canCreateEventsIn(cal, isSubscriptionCalendar));
  });
  return {
    onSelectTask: page.openEditors.openEditTaskModal,
    onToggleComplete: handleToggleTaskComplete,
    onDeleteTask,
    onSetDue: handleSetTaskDue,
    moveLists: page.create.writableTaskCalendars,
    onMoveTask: handleMoveTask,
    onAddSubtask: page.openEditors.openCreateSubtaskModal,
    isReadOnly,
  };
}

function CalendarTaskList({ page }: { page: CalendarPage }) {
  const { tasksSurface, t, describeError, isMobile, client } = page.shell;
  const { selectedCalendarIds, taskStore, fetchTasksFn } = page.data;
  const { activeLocalAccountId } = page.identity;
  const placeMenu = useCalendarPlaceMenu(page, "tasks");
  const { writableTaskCalendars } = page.create;
  const { displayCalendars, pluginTaskView, listedTaskIds } = page.visible;
  const { deleteAsk } = page.editors;
  const taskList = (
    <TaskListView
      tasks={taskStore.tasks}
      calendars={displayCalendars}
      filter={taskStore.filter}
      isSubscriptionCalendar={page.data.isSubscriptionCalendar}
      onReorderTasks={page.tasks.handleReorderTasks}
      {...taskMenuActions(page, page.tasks.askDeleteTaskInRow)}
      asking={deleteAsk?.at === "row" ? { taskId: deleteAsk.task.id, question: questionAt(page, "task", "row", "px-4"), onGone: () => page.editors.setDeleteAsk((ask) => (ask?.at === "row" ? null : ask)) } : null}
      onQuickCreate={(title, due) => {
        const target = defaultTaskList(writableTaskCalendars, activeLocalAccountId, page.data.isSubscriptionCalendar);
        if (!target) {
          page.openEditors.openCreateTaskModal(due ? parseISO(due) : undefined, title);
          return;
        }
        if (!client) {
          toast.error(t("notifications.task_save_error"));
          return;
        }
        taskStore.createTask(client, { "@type": "Task", title, progress: "needs-action", calendarIds: { [target.id]: true }, ...(due ? { due, showWithoutTime: true } : {}) })
          .then((created) => { if (created) toast.success(t("notifications.task_created")); })
          .catch((error: unknown) => toast.error(describeError(error, t("notifications.task_save_error"))));
      }}
    />
  );
  return (
    <div className="flex flex-col h-full" {...placeMenu.area}>
      {placeMenu.menu}
      {taskStore.error === TASKS_LOAD_ERROR && (
        <CalendarLoadErrorNotice what="tasks" onRetry={() => { if (client) void fetchTasksFn(client); }} />
      )}
      {(!tasksSurface || isMobile) && (
        <TaskToolbar
          filter={taskStore.filter}
          onFilterChange={taskStore.setFilter}
          taskIds={listedTaskIds}
          compact={isMobile}
        />
      )}
      {/* A plugin may draw the list itself (the calendar-task-view
          slot), with Bulwark's list back while its frame is not
          drawn; the toolbar above stays Bulwark's. */}
      {pluginTaskView ? (
        <PluginTaskView
          pluginId={pluginTaskView.pluginId}
          fill={pluginTaskView.fill}
          filter={taskStore.filter}
          calendarIds={selectedCalendarIds}
          fallback={taskList}
        />
      ) : taskList}
    </div>
  );
}

function CalendarViewContent({ page }: { page: CalendarPage }) {
  const { isMobile } = page.shell;
  const { selectedDate, firstDayOfWeek, timeFormat } = page.data;
  const { normalizedViewMode } = page.mode;
  const { currentUserEmails } = page.identity;
  const { searchQuery, setSearchQuery, searchInputRef, justSaved } = page.editors;
  const { weekStartsOn, jumpTo, scrollViewProps } = page.dateWindow;
  const { handleSelectDate, handleOpenDay } = page.navigation;
  const { openCreateModal, openEditTaskModal } = page.openEditors;
  const { handleToggleTaskComplete } = page.tasks;
  const { handleClickEvent, handleContextMenuEvent, handleContextMenuEmpty, handleHoverEvent,
    handleHoverLeave } = page.details;
  const { revealAt } = page.save;
  const { handleGridCreate, handleGridCreateAllDay, canCreateEvents, handleGridCreateDays,
    gridPreview } = page.create;
  const { handleMoveEvent } = page.mutations;
  const { searchResults, allCalendars, canEditEvent, visibleEvents, calendarTasks } = page.visible;
  const { handleReplyEvent, selectedEventId } = page.answers;
  if (searchResults && normalizedViewMode !== "tasks") {
    return (
      <CalendarSearchResults
        query={searchQuery}
        results={searchResults}
        calendars={allCalendars}
        timeFormat={timeFormat}
        currentUserEmails={currentUserEmails}
        onSelectEvent={handleClickEvent}
        onContextMenuEvent={handleContextMenuEvent}
        onClearSearch={() => { setSearchQuery(""); searchInputRef.current?.focus(); }}
      />
    );
  }
  const shared = {
    ...scrollViewProps,
    events: visibleEvents,
    calendars: allCalendars,
    onSelectEvent: handleClickEvent,
    onHoverEvent: handleHoverEvent,
    onHoverLeave: handleHoverLeave,
    onContextMenuEvent: handleContextMenuEvent,
    onReplyEvent: handleReplyEvent,
    currentUserEmails,
  };
  const grid = {
    ...shared,
    selectedDate,
    onContextMenuEmpty: handleContextMenuEmpty,
    isMobile,
    pendingPreview: gridPreview,
    tasks: calendarTasks,
    onToggleTaskComplete: handleToggleTaskComplete,
    onSelectTask: openEditTaskModal,
    canEditEvent,
    selectedEventId,
    onMoveEvent: handleMoveEvent,
  };
  const timed = { ...grid, timeFormat, onCreateAtTime: handleGridCreate, revealAt };
  switch (normalizedViewMode) {
    case "month":
      return (
        <CalendarMonthView
          {...grid}
          onSelectDate={handleSelectDate}
          onOpenDay={handleOpenDay}
          onCreateAllDay={canCreateEvents ? handleGridCreateAllDay : undefined}
          onCreateRange={canCreateEvents ? handleGridCreateDays : undefined}
          recentEventId={justSaved?.id ?? null}
          highlightEventId={justSaved?.marked ? justSaved.id : null}
        />
      );
    case "week":
      return (
        <CalendarWeekView
          {...timed}
          onSelectDate={handleSelectDate}
          onOpenDay={handleOpenDay}
          onCreateAllDay={canCreateEvents ? handleGridCreateAllDay : undefined}
          onCreateRange={canCreateEvents ? handleGridCreateDays : undefined}
          firstDayOfWeek={firstDayOfWeek}
        />
      );
    case "day":
      return <CalendarDayView {...timed} />;
    case "agenda":
      return (
        <CalendarAgendaView
          {...shared}
          timeFormat={timeFormat}
          onCreateEvent={() => openCreateModal()}
          onContextMenuEmpty={handleContextMenuEmpty}
          layout={isMobile ? "phone" : "list"}
          weekStartsOn={weekStartsOn}
          onPickDay={jumpTo}
        />
      );
    case "team-week":
      return <CalendarTeamView selectedDate={selectedDate} range="week" />;
    case "team-month":
      return <CalendarTeamView selectedDate={selectedDate} range="month" />;
    case "tasks":
      return <CalendarTaskList page={page} />;
  }
}

export function CalendarView({ page }: { page: CalendarPage }) {
  const { tasksSurface, t, tSidebar } = page.shell;
  const { events, isLoading, isLoadingEvents, eventsLoadError, calendars } = page.data;
  const { normalizedViewMode } = page.mode;
  const taskMenu = useTaskMenu(page.data.taskStore.tasks, taskMenuActions(page, page.tasks.askDeleteTaskFromGrid));
  const { retryEventsLoad } = page.loading;
  const { accountOwners } = page.answers;
  // The calendars are loading: the view's grid in the skeleton's shapes,
  // where the real one is about to be drawn.
  // The Team view draws its own rows while it loads.
  if (isLoading && calendars.length === 0 && !isTeamView(normalizedViewMode)) {
    const skeletonText = calendarSkeletonText(t);
    const tasksText = tasksSurface ? tasksSkeletonText(t, tSidebar) : undefined;
    if (tasksSurface) return <TasksListSkeleton label={t("status.loading_calendars")} text={tasksText} />;
    return <CalendarViewSkeleton view={normalizedViewMode} label={t("status.loading_calendars")} text={skeletonText} />;
  }
  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {eventsLoadError && normalizedViewMode !== "tasks" && (
        <CalendarLoadErrorNotice onRetry={retryEventsLoad} />
      )}
      {/* Shared calendars draw their owner's answers (#1760). */}
      <CalendarOwnersContext.Provider value={accountOwners}>
        <TaskChipMenuContext.Provider value={taskMenu.task}>
          <CalendarViewContent page={page} />
        </TaskChipMenuContext.Provider>
      </CalendarOwnersContext.Provider>
      {taskMenu.menu}
      {/* The first events: the grid is drawn already and they fill in on
          it, so this is said rather than shown (a dimmed grid with a
          spinner flashed between the skeleton and the events). */}
      {isLoadingEvents && calendars.length > 0 && events.length === 0 && (
        <span role="status" className="sr-only">{t("status.loading_events")}</span>
      )}
    </div>
  );
}
