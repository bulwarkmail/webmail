"use client";

import { toast } from "@/stores/toast-store";
import { TasksSidebarFilters } from "@/components/calendar/tasks-sidebar-filters";
import { useCalendarPlaceMenu } from "@/components/calendar/calendar-place-menu";
import { MiniCalendar } from "@/components/calendar/mini-calendar";
import { CalendarSidebarPanel } from "@/components/calendar/calendar-sidebar-panel";
import { PendingInvitations } from "@/components/calendar/pending-invitations";
import { cn } from "@/lib/cn";
import type { Calendar } from "@/lib/jmap/types";
import { CalendarSidebarHeader } from "@/components/calendar/calendar-sidebar-header";
import { BIRTHDAY_CALENDAR_ID } from "@/lib/birthday-calendar";
import { sharedCalendarColorKey } from "@/lib/shared-calendar-colors";
import type { CalendarPage } from "@/components/calendar/use-calendar-page";
import { shownErrorText } from "@/lib/error-message";
import { CalendarPartlyClearedError } from "@/stores/calendar/event-removal";

export function CalendarPageSidebar({ page }: { page: CalendarPage }) {
  const { tasksSurface, shownName, appName, canSubscribe, isNarrow, setNarrowSidebarOpen, client } = page.shell;
  const { events, selectedDate, updateCalendar, removeCalendar, clearCalendarEvents,
    showWeekNumbers, updateSetting, setSharedCalendarColor, removeSharedCalendarColor,
    taskStore } = page.data;
  const { tasksAppOn, normalizedViewMode } = page.mode;
  const { userEmailsFor } = page.identity;
  const { setShowSubscriptionModal, setEditingSubscription, setSharingCalendarId,
    setDefaultCalendarIdForCreate, setShowCreateCalendar, confirmAction, tMgmt, miniMonth, setMiniMonth } = page.editors;
  const { multiAccountEnabled, accountClients } = page.loading;
  const { handleMiniCalendarSelect } = page.navigation;
  const { openCreateModal } = page.openEditors;
  const { openCreateForView, createLabel } = page.create;
  const { handlePendingRespond, handlePendingOpen } = page.actions;
  const { shownCalendarIds, toggleShownCalendar, allCalendars, hiddenTaskListIds } = page.visible;
  const placeMenu = useCalendarPlaceMenu(page, "sidebar");
  // The sidebar's content: beside the views on the full desktop, a drawer below it.
  return (
    <>
      <CalendarSidebarHeader
        onCreateEvent={() => { setNarrowSidebarOpen(false); openCreateForView(); }}
        createLabel={createLabel}
        tourTarget={!isNarrow}
        title={tasksSurface ? appName : undefined}
      />
      <div className={cn("flex-1 overflow-y-auto overflow-x-hidden", tasksSurface ? "py-1" : "py-3")} {...placeMenu.area}>
      {tasksSurface ? (
        <TasksSidebarFilters
          tasks={taskStore.tasks}
          hiddenTaskListIds={hiddenTaskListIds}
          filter={taskStore.filter}
          onFilterChange={(filter) => { setNarrowSidebarOpen(false); taskStore.setFilter(filter); }}
        />
      ) : (
      <div className="px-3">
      <MiniCalendar
        selectedDate={selectedDate}
        displayMonth={miniMonth}
        onSelectDate={handleMiniCalendarSelect}
        // The mini calendar's arrows page only the mini calendar, as in Outlook,
        // Google and Apple Calendar: look at next month, then pick a day there,
        // without losing the week on screen (pim-p3-4). Picking a day moves the view.
        onChangeMonth={setMiniMonth}
        events={events}
        showWeekNumbers={showWeekNumbers}
        dayMenu={page.details.dayMenu}
      />
      </div>
      )}
      {!tasksSurface && (
        <PendingInvitations userEmailsFor={userEmailsFor} onOpen={handlePendingOpen} onContextMenu={page.details.handleContextMenuEvent} onRespond={handlePendingRespond} />
      )}
      <CalendarSidebarPanel
        viewMode={normalizedViewMode}
        // The rail has the Tasks app; the calendar's sidebar needs no way there.
        showTasksEntry={!tasksSurface && !tasksAppOn}
        calendars={allCalendars}
        selectedCalendarIds={shownCalendarIds}
        onToggleVisibility={toggleShownCalendar}
        onColorChange={client ? (calendarId, color) => {
          if (calendarId === BIRTHDAY_CALENDAR_ID) {
            updateSetting('birthdayCalendarColor', color);
            return;
          }
          // Shared calendars: recolor locally only (the viewer usually
          // can't write the owner's calendar, and it'd recolor it for
          // everyone). Personal calendars write through to the server.
          const cal = allCalendars.find((c) => c.id === calendarId);
          if (cal?.isShared) {
            setSharedCalendarColor(sharedCalendarColorKey(cal), color);
            return;
          }
          updateCalendar(client, calendarId, { color });
        } : undefined}
        onResetColor={(cal) => {
          // Drop the local override. A calendar with a server color goes
          // back to it; one without gets a fresh unused color from the
          // auto-assign effect (so it never reverts to a collision).
          removeSharedCalendarColor(sharedCalendarColorKey(cal));
        }}
        onShareCalendar={client ? (cal) => setSharingCalendarId(cal.id) : undefined}
        onCreateEvent={(cal: Calendar) => {
          setDefaultCalendarIdForCreate(cal.id);
          openCreateModal();
        }}
        onClearCalendar={client ? async (cal: Calendar) => {
          const ok = await confirmAction({
            title: tMgmt("clear_events"),
            message: tMgmt("confirm_clear", { name: shownName.calendar(cal) }),
            variant: "destructive",
            confirmText: tMgmt("clear_events"),
          });
          if (!ok) return;
          try {
            const count = await clearCalendarEvents(client, cal.id);
            toast.success(tMgmt("events_cleared", { count }));
          } catch (err) {
            // The store rethrows the server's reason (#434).
            toast.error(shownErrorText(err, tMgmt("error_clear")), err instanceof CalendarPartlyClearedError ? tMgmt("events_cleared", { count: err.removed }) : undefined);
          }
        } : undefined}
        onDeleteCalendar={client ? async (cal: Calendar) => {
          const ok = await confirmAction({
            title: tMgmt("delete"),
            message: tMgmt("confirm_delete", { name: shownName.calendar(cal) }),
            variant: "destructive",
            confirmText: tMgmt("delete"),
          });
          if (!ok) return;
          try {
            await removeCalendar(client, cal.id);
            toast.success(tMgmt("calendar_deleted"));
          } catch {
            toast.error(tMgmt("error_delete"));
          }
        } : undefined}
        onCreateCalendar={client ? () => setShowCreateCalendar(true) : undefined}
        onSubscribe={canSubscribe ? () => setShowSubscriptionModal(true) : undefined}
        onEditSubscription={(subId) => setEditingSubscription(subId)}
        client={client}
        multiAccountMode={multiAccountEnabled && accountClients.length > 1}
      />
      </div>
      {placeMenu.menu}
    </>
  );
}
