"use client";

import { calendarEmail } from '@/lib/calendar-address';
import { useMemo } from "react";
import { useCalendarStore } from "@/stores/calendar-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useIdentityStore } from "@/stores/identity-store";
import { useAccountStore } from "@/stores/account-store";
import { usePolicyStore } from "@/stores/policy-store";
import { useAccountPrincipalEmails } from "@/hooks/use-account-principal-emails";
import { useEventUserEmails } from "@/hooks/use-event-user-emails";
import { withoutUnsubscribedShares } from "@/lib/calendar-visibility";
import { useContactNameResolver } from "@/hooks/use-contact-name-resolver";
import { useTaskStore } from "@/stores/task-store";
import { useContactStore } from "@/stores/contact-store";
import { collectUserCalendarAddresses } from "@/lib/calendar-participants";
import { usePrintListener, usePrinting } from "@/components/print/print-root";
import { usePrintStore } from "@/stores/print-store";
import type { useCalendarShell } from "@/components/calendar/use-calendar-shell";

export function useCalendarData() {
  const {
    calendars: storeCalendars, events, selectedDate, viewMode, selectedCalendarIds: storeSelectedCalendarIds,
    isLoading, isLoadingEvents, supportsCalendar, error, eventsLoadError,
    fetchCalendars, fetchEvents, createEvent, updateEvent, deleteEvent, rsvpEvent,
    setSelectedDate, setViewMode: storeSetViewMode, showViewMode, toggleCalendarVisibility, updateCalendar, shareCalendar,
    removeCalendar, clearCalendarEvents,
    refreshAllSubscriptions, icalSubscriptions, isSubscriptionCalendar,
  } = useCalendarStore();
  const calendarEnabled = usePolicyStore((s) => s.isFeatureEnabled('calendarEnabled'));
  const { firstDayOfWeek, timeFormat, showWeekNumbers, enableCalendarTasks, showTasksOnCalendar, calendarHoverPreview, showBirthdayCalendar, birthdayAddressBooks, birthdayCalendarColor, updateSetting } = useSettingsStore();
  const sharedCalendarColors = useSettingsStore((s) => s.sharedCalendarColors);
  // Shared calendars the user hasn't subscribed to stay out of the sidebar
  // and the grid while they asked for that (#1731).
  const hideUnsubscribedCalendars = useSettingsStore((s) => s.hideUnsubscribedCalendars);
  const { calendars, selectedIds: selectedCalendarIds } = useMemo(
    () => withoutUnsubscribedShares(storeCalendars, storeSelectedCalendarIds, hideUnsubscribedCalendars),
    [storeCalendars, storeSelectedCalendarIds, hideUnsubscribedCalendars],
  );
  const defaultEventLength = useSettingsStore((s) => s.defaultEventLength);
  const setSharedCalendarColor = useSettingsStore((s) => s.setSharedCalendarColor);
  const removeSharedCalendarColor = useSettingsStore((s) => s.removeSharedCalendarColor);
  const taskStore = useTaskStore();
  const fetchTasksFn = useTaskStore(state => state.fetchTasks);
  const toggleTaskCompleteFn = useTaskStore(state => state.toggleTaskComplete);
  const { identities } = useIdentityStore();
  const contacts = useContactStore((s) => s.contacts);
  const addressBooks = useContactStore((s) => s.addressBooks);
  // Settings > Calendar > Tasks as their own app (#1698): the calendar keeps
  // its four views and the Tasks app shows the list.
  const showTasksApp = useSettingsStore((s) => s.showTasksApp);
  const tasksPolicyEnabled = usePolicyStore((s) => s.isFeatureEnabled('calendarTasksEnabled'));

  return {
    events, selectedDate, viewMode, isLoading, isLoadingEvents, supportsCalendar, error,
    eventsLoadError, fetchCalendars, fetchEvents, createEvent, updateEvent, deleteEvent, rsvpEvent,
    setSelectedDate, storeSetViewMode, showViewMode, toggleCalendarVisibility, updateCalendar,
    shareCalendar, removeCalendar, clearCalendarEvents, refreshAllSubscriptions, icalSubscriptions,
    isSubscriptionCalendar, calendarEnabled, firstDayOfWeek, timeFormat, showWeekNumbers,
    enableCalendarTasks, showTasksOnCalendar, calendarHoverPreview, showBirthdayCalendar,
    birthdayAddressBooks, birthdayCalendarColor, updateSetting, sharedCalendarColors, calendars, selectedCalendarIds,
    defaultEventLength, setSharedCalendarColor, removeSharedCalendarColor, taskStore, fetchTasksFn,
    toggleTaskCompleteFn, identities, contacts, addressBooks, showTasksApp, tasksPolicyEnabled,
  };
}

export function useCalendarIdentity(
  { client }: ReturnType<typeof useCalendarShell>,
  { identities }: ReturnType<typeof useCalendarData>,
) {
  const activeLocalAccountId = useAccountStore((s) => s.activeAccountId);
  const lastEventCalendarIds = useCalendarStore((s) => s.lastEventCalendarIds);
  const rememberEventCalendar = useCalendarStore((s) => s.rememberEventCalendar);
  usePrintListener();
  const printing = usePrinting();
  const printTarget = usePrintStore((s) => s.target);

  // Aliases live on the principal, not on identities; the calendar needs them
  // so an alias-organized event is recognised as the user's own (see isOrganizer).
  const accountEmails = useAccountPrincipalEmails(client);

  // The default ParticipantIdentity (draft-ietf-jmap-calendars §6) is the
  // address new invitations are organised from, so it goes first: the event
  // modal takes currentUserEmails[0] as organizer.
  const participantIdentities = useCalendarStore((s) => s.participantIdentities);
  const currentUserEmails = useMemo(
    () => collectUserCalendarAddresses(
      participantIdentities.filter(i => i.isDefault).map(i => calendarEmail(i.calendarAddress)),
      participantIdentities.map(i => calendarEmail(i.calendarAddress)),
      identities.map(id => id.email),
      accountEmails,
    ),
    [participantIdentities, identities, accountEmails]
  );
  // An event of another signed-in login is answered as that login (pim-12).
  const userEmailsFor = useEventUserEmails(currentUserEmails);
  const resolveContactName = useContactNameResolver();

  return {
    activeLocalAccountId, lastEventCalendarIds, rememberEventCalendar, printing, printTarget,
    currentUserEmails, userEmailsFor, resolveContactName,
  };
}
