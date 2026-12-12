"use client";

import { hoverOpens } from "@/lib/open-on-hover";
import { useState, useEffect, useCallback, useRef, useMemo, type TouchEvent as ReactTouchEvent } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { Plus, Upload, RefreshCw, Search, ListCheck, CalendarPlus, CalendarDot, Rss, Columns1, Columns3, LayoutGrid, LayoutList, type AppIcon } from "@/components/icons";
import {
  addMonths, subMonths, addWeeks, subWeeks, addDays, subDays,
  differenceInCalendarDays, format, parseISO, startOfWeek,
} from "date-fns";
import { useCalendarStore } from "@/stores/calendar-store";
import { isCalendarViewMode, type CalendarViewMode } from "@/stores/calendar-store";
import { useAuthStore, redirectToLogin, saveRedirectAfterLogin } from '@/stores/auth-store';
import { useEmailStore } from "@/stores/email-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useIdentityStore } from "@/stores/identity-store";
import { useAccountStore } from "@/stores/account-store";
import { usePolicyStore } from "@/stores/policy-store";
import { toast, useToastStore } from "@/stores/toast-store";
import { useIsFullDesktop, useIsMobile } from "@/hooks/use-media-query";
import { useAccountPrincipalEmails } from "@/hooks/use-account-principal-emails";
import { Button } from "@/components/ui/button";
import { CalendarSkeleton, CalendarSkeletonBody, CalendarViewSkeleton, calendarSkeletonText } from "@/components/boot-skeleton/calendar-skeleton";
import { SkeletonRegion } from "@/components/boot-skeleton/kit";
import { TasksSkeleton, TasksSkeletonBody, TasksListSkeleton, tasksSkeletonText } from "@/components/boot-skeleton/tasks-skeleton";
import { useSkeletonLabels } from "@/components/boot-skeleton/use-skeleton-labels";
import dynamic from "next/dynamic";
import { CalendarToolbar } from "@/components/calendar/calendar-toolbar";
import { CalendarMonthView } from "@/components/calendar/calendar-month-view";
import { CalendarWeekView } from "@/components/calendar/calendar-week-view";
import { CalendarDayView } from "@/components/calendar/calendar-day-view";
import { CalendarAgendaView } from "@/components/calendar/calendar-agenda-view";
import { TaskListView, filterTasksForList, defaultTaskList } from "@/components/calendar/task-list-view";
import { CalendarLoadErrorNotice } from "@/components/calendar/calendar-load-error-notice";
import { TaskToolbar } from "@/components/calendar/task-toolbar";
import { TasksSidebarFilters } from "@/components/calendar/tasks-sidebar-filters";
import { PluginActions } from "@/components/plugins/plugin-actions";
import { PluginTaskView, usePluginTaskView } from "@/components/plugins/plugin-task-view";
import { onOpenTask } from "@/lib/plugin-sandbox/open-task";
import { TaskModal } from "@/components/calendar/task-modal";
import { dueFor, type TaskDueChoice } from "@/components/calendar/task-context-menu";
import { MiniCalendar } from "@/components/calendar/mini-calendar";
import { CalendarSidebarPanel } from "@/components/calendar/calendar-sidebar-panel";
import { EventModal, defaultShowAs, type PendingEventPreview } from "@/components/calendar/event-modal";
import { EventDetailPopover } from "@/components/calendar/event-detail-popover";
import { EventContextMenu } from "@/components/calendar/event-context-menu";
import { CopyToCalendarDialog } from "@/components/calendar/copy-to-calendar-dialog";
import { AppTopBannerSlot } from "@/components/plugins/app-top-banner-slot";
import { useStrictestDevices } from "@/hooks/use-device-policy";
import { EmptySpaceContextMenu } from "@/components/calendar/empty-space-context-menu";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useRefreshGesture } from "@/hooks/use-refresh-gesture";
import { useCalendarPushRefresh } from "@/hooks/use-calendar-push-refresh";
import { downloadEventICS } from "@/lib/calendar-ics-export";
import { isForwardableMeeting } from "@/lib/calendar-forward";
import { useForwardInvitation } from "@/components/calendar/use-forward-invitation";
import { PendingInvitations } from "@/components/calendar/pending-invitations";
import { answerTargetId } from "@/lib/calendar-pending-invitations";
import { consumePendingEventDraft } from "@/lib/event-from-mail";
import { ICalImportModal } from "@/components/calendar/ical-import-modal";
import { ICalSubscriptionModal } from "@/components/calendar/ical-subscription-modal";
import { ProtocolAccountPicker } from "@/components/protocol/protocol-account-picker";
import { RecurrenceScopeDialog, type RecurrenceEditScope } from "@/components/calendar/recurrence-scope-dialog";
import { NavigationRail } from "@/components/layout/navigation-rail";
import { SidebarAppsModal } from "@/components/layout/sidebar-apps-modal";
import { InlineAppView } from "@/components/layout/inline-app-view";
import { useSidebarApps } from "@/hooks/use-sidebar-apps";
import { useIsEmbedded } from "@/hooks/use-is-embedded";
import { useIsFocusedProTab, useIsPaneScoped } from "@/hooks/use-pane-context";
import { useProMultiAccountCalendars } from "@/hooks/use-pro-multi-account-calendars";
import { useEventUserEmails } from "@/hooks/use-event-user-emails";
import { ResizeHandle } from "@/components/layout/resize-handle";
import { EdgeDrawer } from "@/components/layout/edge-drawer";
import { descriptionWithNote } from "@/lib/calendar-description";
import { filterTasksByCalendars } from "@/lib/calendar-tasks";
import { withoutUnsubscribedShares } from "@/lib/calendar-visibility";
import { baseEventStoreId, isServerRecurrenceInstance, storeIdBeside } from "@/lib/recurrence-instances";
import { deleteOccurrence, movedEvent, saveOccurrenceEdit, whenAfterMove, type EventEditorState } from "@/lib/recurrence-scope-edit";
import { useContactNameResolver } from "@/hooks/use-contact-name-resolver";
import { getClientByLocalAccountId } from "@/stores/client-registry";
import { useCalendarErrorMessage } from "@/hooks/use-calendar-error-message";
import { getEventDisplayEndDate, getEventEndDate, getEventStartDate, getPrimaryCalendarId } from "@/lib/calendar-utils";
import { displayNow, getEffectiveTimeZone } from "@/lib/timezone";
import { accountAddress, buildCopyToCalendarData, copyTargetsFor, distinctAccountDefaultColors, eventTargets, preferredTarget, taskTargets } from "@/lib/calendar-targets";
import { canCreateEventsIn, canUserRsvp, getEventEditability, type EditabilityContext } from "@/lib/calendar-editability";
import { QuickCreatePopover, type QuickCreateDraft } from "@/components/calendar/quick-create-popover";
import { TASKS_LOAD_ERROR, useTaskStore } from "@/stores/task-store";
import { useContactStore } from "@/stores/contact-store";
import { cn, generateUUID } from "@/lib/utils";
import type { Calendar, CalendarEvent, CalendarParticipant, CalendarRights, CalendarTask } from "@/lib/jmap/types";
import { ShareCollectionDialog } from "@/components/settings/share-collection-dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { useFormatEventDate } from "@/hooks/use-format-event-date";
import { SchedulingDeniedError } from "@/lib/jmap/scheduling-error";
import { CreateCalendarModal } from "@/components/calendar/create-calendar-modal";
import { CalendarSidebarHeader } from "@/components/calendar/calendar-sidebar-header";
import { getUserParticipantId, collectUserCalendarAddresses, userOrganizes, getParticipantList } from "@/lib/calendar-participants";
import type { AnswerTarget } from "@/lib/calendar-delegate";
import { gridAnswerTargets, useAccountOwners } from "./answer-bars";
import { CalendarOwnersContext, ownerOfCalendar } from "@/hooks/use-reply-emails";
import type { MoveEventHandler } from "@/hooks/use-time-grid-interactions";
import type { RevealTime } from "@/hooks/use-display-hours";
import { generateBirthdayEvents, createBirthdayCalendar, BIRTHDAY_CALENDAR_ID } from "@/lib/birthday-calendar";
import { feedIdOf, isCompanyCalendarId } from "@/lib/company-calendars";
import { expandRecurringEvents } from "@/lib/recurrence-expansion";
import { useCompanyCalendars } from "./use-company-calendars";
import { sharedCalendarColorKey, autoAssignSharedCalendarColors } from "@/lib/shared-calendar-colors";
import { debug } from "@/lib/debug";
import { consumePendingWebcal, hasPendingWebcal, subscribeToPendingWebcal } from "@/lib/protocol-handlers/session";
import { useHandoffFiles } from "@/hooks/use-handoff-files";
import type { ParsedWebcal } from "@/lib/protocol-handlers/webcal";
import { endAfterEventLength } from "@/lib/calendar-event-length";
import { appPath, buildCalendarPath, calendarEventLinkState, parseCalendarPath, type CalendarDeepLink } from "@/lib/deep-links";
import { consumePendingDeepLinkEntry, subscribePendingDeepLink } from "@/lib/deep-link-handoff";
import { useDeepLinkUrl } from "@/hooks/use-deep-link-url";
import { useCloseOnBack } from "@/hooks/use-close-on-back";
import { useLeaveGuard } from "@/lib/leave-guard";
import { useCalendarEventSearch } from "@/hooks/use-calendar-event-search";
import { CalendarSearchField, CalendarSearchResults } from "@/components/calendar/calendar-search";
import { useProInterfaceActive } from "@/components/pro/pro-interface-redirect";
import { useCalendarLocale } from "@/hooks/use-calendar-locale";
import { useHoverPreviewGate } from "@/hooks/use-hover-preview-gate";
import {
  computeScrollWindow, fixedScrollWindowState, freshScrollWindowState, growScrollWindow, normalizeScrollWindowState,
  scrollWindowContains, type CalendarFocus, type ScrollViewMode, type ScrollWindowOptions,
  type ScrollWindowState, type ScrollWindowViewProps,
} from "@/lib/calendar-scroll-window";
import { useLiteLinkSegments } from "@/hooks/use-lite-link-segments";
import { IS_DESKTOP_BUILD } from "@/lib/desktop/flag";
import { IS_LITE } from "@/lib/lite";
import { findMeetingLink } from "@/lib/event-links";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { useDesktopWindowName } from "@/lib/desktop/window-name";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import { MvTopBar } from "@/components/layout/mv-top-bar";
import { useMountainViewShell } from "@/hooks/use-mountain-view-shell";
import { calendarHooks } from "@/lib/plugin-hooks";
import { eventToView } from "@/lib/plugin-projection";
import { useAppSidePanel } from "@/components/plugins/app-side-panel";
import { AppMain, SkipLink } from "@/components/layout/app-landmarks";
import { calendarShortcutAction } from "@/lib/calendar-shortcuts";
import { isAppShortcutBlocked, isArrowKeyWidgetTarget } from "@/lib/keyboard";
import { isContextMenuOpen } from "@/components/ui/context-menu";
import { useRegisterCommands } from "@/lib/command-registry";
import { useAppCommands } from "@/lib/app-commands";
import { useDesktopCommands } from "@/lib/desktop/commands";
import { useConfig } from "@/hooks/use-config";
import { CalendarPrint, type CalendarPrintContent } from "@/components/calendar/calendar-print";
import { usePrintListener, usePrinting } from "@/components/print/print-root";
import { requestPrint, usePrintStore } from "@/stores/print-store";
import { useCollectionNames } from "@/hooks/use-collection-names";
import { isRecurringTask, executeTaskScopeAction, type PendingTaskScopeAction } from "@/lib/calendar-task-scope";

// Keep the build flag at the import boundary. Hiding the menu alone still
// ships server-only request handlers in the static calendar chunk.
const BookingPages = process.env.NEXT_PUBLIC_BULWARK_LITE === "1" ? null :
  dynamic(() => import("@/components/calendar/booking-pages").then(module => module.BookingPages));
const MeetingPolls = process.env.NEXT_PUBLIC_BULWARK_LITE === "1" ? null :
  dynamic(() => import("@/components/calendar/meeting-polls").then(module => module.MeetingPolls));

// `fromEditor`: asked on the way out of the event or task editor, which stays
// open until a scope is picked, so Cancel goes back to it with the changes.
type PendingScopeAction =
  | { type: "edit"; event: CalendarEvent; updates: Partial<CalendarEvent>; editor?: EventEditorState; sendScheduling?: boolean; fromEditor?: boolean; note?: string }
  | { type: "delete"; event: CalendarEvent; sendScheduling?: boolean; fromEditor?: boolean }
  | { type: "rsvp"; event: CalendarEvent; participantId: string; status: CalendarParticipant["participationStatus"]; sentBy?: string }
  | PendingTaskScopeAction;

/**
 * Who a drag or resize of `event` reaches (#1752): the user as its
 * organizer moves it for its attendees, anyone else only their own copy.
 * Null for an event without attendees, which moves at once.
 */
function moveAudience(event: CalendarEvent, userEmails: string[]): { organizes: boolean; attendees: number } | null {
  const attendees = getParticipantList(event).filter((p) => !p.isOrganizer).length;
  return attendees > 0 ? { organizes: userOrganizes(event, userEmails), attendees } : null;
}

/** How long a sideways scroll rests on a day before that day becomes the selection. */
const VISIBLE_DATE_SETTLE_MS = 300;
/** How long a just-created event stays marked. */
const JUST_SAVED_MARK_MS = 3000;

/**
 * While the toast about a moved event shows, the event's blocks count as something docked
 * at the bottom (lib/toast-placement), so the toast stands above the event instead of over
 * it (pim-p3-17).
 */
function keepEventClearOfToast(eventId: string, toastId: string): void {
  const selector = `[data-event-id="${CSS.escape(eventId)}"]`;
  const blocks = () => Array.from(document.querySelectorAll<HTMLElement>(selector));
  requestAnimationFrame(() => {
    for (const el of blocks()) if (!el.hasAttribute("data-toast-avoid")) el.setAttribute("data-toast-avoid", "bottom");
  });
  const stop = useToastStore.subscribe((state) => {
    if (state.toasts.some((t) => t.id === toastId)) return;
    stop();
    for (const el of blocks()) if (el.getAttribute("data-toast-avoid") === "bottom") el.removeAttribute("data-toast-avoid");
  });
}

function isRecurringEvent(event: CalendarEvent): boolean {
  return (event.recurrenceRules?.length ?? 0) > 0 || event.recurrenceId != null;
}

type RsvpStatus = CalendarParticipant['participationStatus'];

/** The grid menu's answers: the user's own, and the owner's in a shared calendar (#1760). */
function gridAnswerMenuProps(targets: AnswerTarget[] | null, respond: (target: AnswerTarget, status: RsvpStatus) => void) {
  const self = targets?.find((target) => target.kind === "self");
  const owner = targets?.find((target) => target.kind === "owner");
  return {
    onRespond: self ? (status: RsvpStatus) => respond(self, status) : undefined,
    responseStatus: self?.status,
    ownerAnswer: owner
      ? { name: owner.ownerName ?? "", status: owner.status, onRespond: (status: RsvpStatus) => respond(owner, status) }
      : undefined,
  };
}

export interface CalendarAppProps {
  /** Path segments after `/calendar` (`['day', '2026-08-06']`). */
  linkSegments?: string[];
  /**
   * `tasks`: the Tasks app (/tasks, #1698). The calendar's task list, task
   * editor and task lists, under its own name and without the calendar's
   * views, dates and calendars.
   */
  surface?: "calendar" | "tasks";
}

/** Where a phone keeps the view picked on it (this device only). */
export const PHONE_VIEW_KEY = "calendar-phone-view";

/** The view a phone opens on: the one last picked there, else Agenda. */
export function readPhoneView(tasksAppOn: boolean): CalendarViewMode {
  try {
    const stored = localStorage.getItem(PHONE_VIEW_KEY);
    if (stored && isCalendarViewMode(stored) && !(stored === "tasks" && tasksAppOn)) return stored;
  } catch { /* storage blocked: the default */ }
  return "agenda";
}

function writePhoneView(mode: CalendarViewMode): void {
  try {
    localStorage.setItem(PHONE_VIEW_KEY, mode);
  } catch { /* storage blocked: the phone opens on Agenda next time */ }
}

export function CalendarApp({ linkSegments: routeSegments, surface = "calendar" }: CalendarAppProps = {}) {
  const tasksSurface = surface === "tasks";
  // Static Lite build: the route params are empty, read the link from the URL.
  const liteLinkSegments = useLiteLinkSegments(tasksSurface ? 'tasks' : 'calendar', routeSegments);
  // The Tasks app takes no permalinks of its own.
  const linkSegments = tasksSurface ? undefined : liteLinkSegments;
  const shownName = useCollectionNames();
  const router = useRouter();
  const t = useTranslations("calendar");
  // Organisation > Devices > No printing: no Print buttons (Ctrl+P prints a note).
  const printOff = useStrictestDevices().noPrint;
  // The server's reason for a refused change, where the user can act on it.
  const describeError = useCalendarErrorMessage();
  const tSidebar = useTranslations("sidebar");
  const tOffline = useTranslations("calendar_offline");
  const appName = tSidebar(tasksSurface ? "tasks" : "calendar");
  useDocumentTitle(appName);
  useDesktopWindowName(appName, { withAccount: true });
  const skeletonLabels = useSkeletonLabels();
  const [bookingOpen, setBookingOpen] = useState(false);
  const { demoMode, meetingPollsEnabled, bookingPagesEnabled } = useConfig();
  const [pollsOpen, setPollsOpen] = useState(false);
  const pollSlot = useAccountStore(s => s.accounts.find(a => a.id === s.activeAccountId)?.cookieSlot);
  // Subscriptions fetch the feed through /api/fetch-ical, which the demo has no
  // mail server for and the Lite static build does not have at all.
  const canSubscribe = !demoMode && !IS_LITE;
  const tDeepLink = useTranslations("deep_link");
  const tP2Cal = useTranslations("ux_p2_pim_cal");
  const isMobile = useIsMobile();
  // Below the full desktop the sidebar opens over the page.
  const isFullDesktop = useIsFullDesktop();
  const isEmbedded = useIsEmbedded();
  // The Pro interface takes over this route; the Pro tab loads the data then.
  const proInterfaceActive = useProInterfaceActive();
  // Mountain View's desktop chrome: its top bar in place of the left rail.
  const mvShell = useMountainViewShell(isEmbedded);
  // When the pane (Pro shell) or window is narrower than `lg`, the sidebar
  // collapses into a burger-toggled overlay instead of taking inline space.
  const isNarrow = !isFullDesktop;
  const [narrowSidebarOpen, setNarrowSidebarOpen] = useState(false);
  const closeNarrowSidebar = useCallback(() => setNarrowSidebarOpen(false), []);
  useEffect(() => { if (!isNarrow) setNarrowSidebarOpen(false); }, [isNarrow]);
  const { showAppsModal, inlineApp, handleManageApps, handleInlineApp, closeInlineApp, closeAppsModal } = useSidebarApps();
  const { client, isAuthenticated, logout, checkAuth, switchAccount, activeAccountId, isLoading: authLoading } = useAuthStore();
  const [initialCheckDone, setInitialCheckDone] = useState(() => useAuthStore.getState().isAuthenticated && !!useAuthStore.getState().client);
  // A .ics opened from the OS (lib/launch-handoff.ts). The standard page that
  // renders while the Pro shell takes over leaves it for the Pro one. A demo
  // has no import.
  const launchedFile = useHandoffFiles("calendar", isAuthenticated && !!client && !demoMode && (isEmbedded || !proInterfaceActive));
  const { quota, isPushConnected } = useEmailStore();
  const {
    calendars: storeCalendars, events, selectedDate, viewMode, selectedCalendarIds: storeSelectedCalendarIds,
    isLoading, isLoadingEvents, supportsCalendar, error, eventsLoadError,
    fetchCalendars, fetchEvents, createEvent, updateEvent, deleteEvent, rsvpEvent,
    setSelectedDate, setViewMode: storeSetViewMode, showViewMode, toggleCalendarVisibility, updateCalendar, shareCalendar,
    removeCalendar, clearCalendarEvents,
    refreshAllSubscriptions, icalSubscriptions, isSubscriptionCalendar,
  } = useCalendarStore();
  const calendarEnabled = usePolicyStore((s) => s.isFeatureEnabled('calendarEnabled'));
  const { firstDayOfWeek, timeFormat, showWeekNumbers, enableCalendarTasks, showTasksOnCalendar, calendarHoverPreview, showBirthdayCalendar, birthdayCalendarColor, updateSetting } = useSettingsStore();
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
  // Settings > Calendar > Tasks as their own app (#1698): the calendar keeps
  // its four views and the Tasks app shows the list.
  const showTasksApp = useSettingsStore((s) => s.showTasksApp);
  const tasksPolicyEnabled = usePolicyStore((s) => s.isFeatureEnabled('calendarTasksEnabled'));
  const tasksAppOn = enableCalendarTasks && showTasksApp && tasksPolicyEnabled;
  const storedViewMode = isCalendarViewMode(viewMode) ? viewMode : "month";
  const normalizedViewMode: CalendarViewMode = tasksSurface
    ? "tasks"
    : tasksAppOn && storedViewMode === "tasks" ? "month" : storedViewMode;
  // A view picked here: the calendar's views stay in the calendar, the task
  // list opens in the Tasks app while that has its own icon.
  const setViewMode = useCallback((mode: CalendarViewMode) => {
    if (tasksSurface) {
      if (mode === "tasks") return;
      storeSetViewMode(mode);
      router.push("/calendar");
      return;
    }
    if (mode === "tasks" && tasksAppOn) {
      router.push("/tasks");
      return;
    }
    // A phone keeps its own view, on this device: the desktop's stays.
    if (isMobile) {
      writePhoneView(mode);
      showViewMode(mode);
      return;
    }
    storeSetViewMode(mode);
  }, [tasksSurface, tasksAppOn, storeSetViewMode, showViewMode, router, isMobile]);

  // Phones open on the week strip and the list (Agenda), or on the view
  // last picked on this phone; a link that names a view wins. Back at
  // desktop width the desktop's view returns.
  const phoneViewShown = useRef(false);
  const desktopViewRef = useRef<CalendarViewMode | null>(null);
  useEffect(() => {
    if (tasksSurface) return;
    if (isMobile && !phoneViewShown.current) {
      phoneViewShown.current = true;
      desktopViewRef.current = useCalendarStore.getState().viewMode;
      const linked = linkSegments?.[0];
      if (linked && isCalendarViewMode(linked)) return;
      showViewMode(readPhoneView(tasksAppOn));
    } else if (!isMobile && phoneViewShown.current) {
      phoneViewShown.current = false;
      if (desktopViewRef.current) showViewMode(desktopViewRef.current);
    }
  }, [isMobile, tasksSurface, linkSegments, showViewMode, tasksAppOn]);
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
      participantIdentities.filter(i => i.isDefault).map(i => i.calendarAddress.replace(/^mailto:/i, '')),
      participantIdentities.map(i => i.calendarAddress.replace(/^mailto:/i, '')),
      identities.map(id => id.email),
      accountEmails,
    ),
    [participantIdentities, identities, accountEmails]
  );
  // An event of another signed-in login is answered as that login (pim-12).
  const userEmailsFor = useEventUserEmails(currentUserEmails);
  const resolveContactName = useContactNameResolver();

  const [showEventModal, setShowEventModal] = useState(false);
  // The desktop editor as a large dialog (#1757). Like the composer's full
  // screen it isn't remembered: each editor opens as the sheet.
  const [eventEditorExpanded, setEventEditorExpanded] = useState(false);
  const toggleEventEditorExpanded = useCallback(() => setEventEditorExpanded((v) => !v), []);
  useEffect(() => {
    if (!showEventModal) setEventEditorExpanded(false);
  }, [showEventModal]);
  const [showImportModal, setShowImportModal] = useState(false);
  // Event search (CAL-16): the query in the toolbar box; on phones the box
  // opens as a row of its own.
  const [searchQuery, setSearchQuery] = useState("");
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [showSubscriptionModal, setShowSubscriptionModal] = useState(false);
  const [pendingSubscription, setPendingSubscription] = useState<{ url: string; name: string } | null>(null);
  const [pendingWebcalAccountChoice, setPendingWebcalAccountChoice] = useState<ParsedWebcal | null>(null);
  const [isProtocolAccountSwitching, setIsProtocolAccountSwitching] = useState(false);
  const [editingSubscription, setEditingSubscription] = useState<string | null>(null);
  const [sharingCalendarId, setSharingCalendarId] = useState<string | null>(null);
  const [defaultCalendarIdForCreate, setDefaultCalendarIdForCreate] = useState<string | undefined>(undefined);
  const [showCreateCalendar, setShowCreateCalendar] = useState(false);
  const { dialogProps: confirmDialogProps, confirm: confirmAction } = useConfirmDialog();
  const tMgmt = useTranslations("calendar.management");
  const [editEvent, setEditEvent] = useState<CalendarEvent | null>(null);
  // The attendee limit of the account the edited (or a new) event is in, for
  // the editor's warning.
  const maxParticipants = useMemo(() => {
    const accountClient = (editEvent?.localAccountId && getClientByLocalAccountId(editEvent.localAccountId)) || client;
    return accountClient?.getMaxParticipantsPerEvent?.(editEvent?.accountId) ?? null;
  }, [client, editEvent]);
  const [defaultModalDate, setDefaultModalDate] = useState<Date | undefined>();
  const [defaultModalEndDate, setDefaultModalEndDate] = useState<Date | undefined>();
  const [defaultModalAllDay, setDefaultModalAllDay] = useState(false);
  const [miniMonth, setMiniMonth] = useState(() => displayNow());
  const [pendingScopeAction, setPendingScopeAction] = useState<PendingScopeAction | null>(null);
  const [detailEvent, setDetailEvent] = useState<CalendarEvent | null>(null);
  // The event created last keeps the top row of its week in Month, so a full
  // day doesn't hide it, and is marked for a moment so it can be found
  // (pim-p3-3).
  const [justSaved, setJustSaved] = useState<{ id: string; marked: boolean } | null>(null);
  useEffect(() => {
    if (!justSaved?.marked) return;
    const timer = setTimeout(() => setJustSaved((prev) => (prev ? { ...prev, marked: false } : prev)), JUST_SAVED_MARK_MS);
    return () => clearTimeout(timer);
  }, [justSaved]);
  const [detailAnchorRect, setDetailAnchorRect] = useState<DOMRect | null>(null);
  // A clicked event's card stays until closed; a hover preview goes when
  // the pointer leaves. Held in a ref too for the hover timers.
  const [detailPinned, setDetailPinned] = useState(false);
  const detailPinnedRef = useRef(false);
  useEffect(() => { detailPinnedRef.current = detailPinned; }, [detailPinned]);
  const [pendingPreview, setPendingPreview] = useState<PendingEventPreview | null>(null);
  // Quick create (#calendar redesign): an empty slot clicked in the week or
  // day view opens a small editor beside a placeholder block.
  const [quickDraft, setQuickDraft] = useState<QuickCreateDraft | null>(null);
  const [defaultModalTitle, setDefaultModalTitle] = useState<string | undefined>();
  const [modalStartsInEdit, setModalStartsInEdit] = useState(false);
  // Duplicate opens the editor on an unsaved copy of this event (pim-p2-17).
  const [copySource, setCopySource] = useState<CalendarEvent | null>(null);
  useEffect(() => {
    if (!showEventModal) setCopySource(null);
  }, [showEventModal]);
  const [showTaskModal, setShowTaskModal] = useState(false);
  const [editTask, setEditTask] = useState<import("@/lib/jmap/types").CalendarTask | null>(null);
  const [newTaskParent, setNewTaskParent] = useState<CalendarTask | null>(null);
  const [mobileReturnToMonth, setMobileReturnToMonth] = useState(false);
  // Whether the open event or task editor holds unsaved changes (R5).
  const eventEditorDirtyRef = useRef(false);
  const taskEditorDirtyRef = useRef(false);
  const setEventEditorDirty = useCallback((dirty: boolean) => { eventEditorDirtyRef.current = dirty; }, []);
  const setTaskEditorDirty = useCallback((dirty: boolean) => { taskEditorDirtyRef.current = dirty; }, []);
  const [swipeDirection, setSwipeDirection] = useState<'left' | 'right' | null>(null);
  const [swipeKey, setSwipeKey] = useState(0);
  const hasFetched = useRef(false);

  // Sidebar resize state
  const [calSidebarWidth, setCalSidebarWidth] = useState(() => {
    try { const v = localStorage.getItem("calendar-sidebar-width"); return v ? Number(v) : 256; } catch { return 256; }
  });
  const [isResizing, setIsResizing] = useState(false);
  const dragStartWidth = useRef(256);
  // The burger in the toolbar hides the sidebar on wide screens, like
  // Google Calendar's main menu button; remembered across visits.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return localStorage.getItem("calendar-sidebar-collapsed") === "1"; } catch { return false; }
  });
  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try { localStorage.setItem("calendar-sidebar-collapsed", next ? "1" : "0"); } catch { /* storage unavailable */ }
      return next;
    });
  }, []);

  // Swipe navigation ref (handlers defined after navigatePrev/navigateNext)
  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);

  // Keep detailEvent in sync with store events (e.g. after update + refetch)
  useEffect(() => {
    if (detailEvent) {
      const updated = events.find(e => e.id === detailEvent.id);
      if (updated && updated !== detailEvent) {
        setDetailEvent(updated);
      }
    }
  }, [events, detailEvent]);

  // Check auth on mount – skip when already authenticated so that navigating
  // between routes doesn't retrigger checkAuth's transient `{ client: null,
  // isLoading: true }` reset, which was flashing the spinner on every nav.
  useEffect(() => {
    const state = useAuthStore.getState();
    if (state.isAuthenticated && state.client) {
      setInitialCheckDone(true);
      return;
    }
    checkAuth().finally(() => {
      setInitialCheckDone(true);
    });
  }, [checkAuth]);

  useEffect(() => {
    if (initialCheckDone && !isAuthenticated && !authLoading) {
      saveRedirectAfterLogin();
      redirectToLogin();
    } else if (client && !calendarEnabled) {
      // Calendar disabled by admin policy - send the user back to mail.
      router.push("/");
    } else if (client && tasksSurface && !(enableCalendarTasks && tasksPolicyEnabled)) {
      // Tasks turned off: the Tasks app has nothing to show.
      router.replace("/calendar");
    } else if (client && !supportsCalendar && !pendingWebcalAccountChoice && !isProtocolAccountSwitching && !pendingSubscription && !hasPendingWebcal()) {
      router.push("/");
    }
  }, [initialCheckDone, isAuthenticated, authLoading, client, calendarEnabled, supportsCalendar, pendingWebcalAccountChoice, isProtocolAccountSwitching, pendingSubscription, router, tasksSurface, enableCalendarTasks, tasksPolicyEnabled]);

  useEffect(() => {
    if (error) {
      toast.error(error);
    }
  }, [error]);

  const getWebcalProtocolAccounts = useCallback(() => {
    const connectedClients = useAuthStore.getState().getAllConnectedClients();
    return useAccountStore.getState().accounts.filter((account) => {
      if (!account.isConnected) return false;
      return connectedClients.get(account.id)?.supportsCalendars() === true;
    });
  }, []);

  // A webcal: link asks to subscribe, so that dialog opens with the address and name filled
  // in and is the one question. Where subscribing isn't offered (Lite, demo) it's the import.
  const openWebcalDialog = useCallback((pending: ParsedWebcal) => {
    setPendingSubscription({
      url: pending.subscriptionUrl,
      name: pending.suggestedName,
    });
    if (canSubscribe) setShowSubscriptionModal(true);
    else setShowImportModal(true);
  }, [canSubscribe]);

  const openWebcalForAccount = useCallback(async (pending: ParsedWebcal, accountId: string) => {
    setIsProtocolAccountSwitching(true);
    try {
      if (useAuthStore.getState().activeAccountId !== accountId) {
        await switchAccount(accountId);
      }
      setPendingWebcalAccountChoice(null);
      openWebcalDialog(pending);
    } finally {
      setIsProtocolAccountSwitching(false);
    }
  }, [switchAccount, openWebcalDialog]);

  const handleWebcalProtocolRequest = useCallback((pending: ParsedWebcal) => {
    const protocolAccounts = getWebcalProtocolAccounts();
    if (protocolAccounts.length > 1) {
      setPendingWebcalAccountChoice(pending);
      return;
    }

    if (protocolAccounts.length === 0 && !supportsCalendar) {
      return;
    }

    const accountId = protocolAccounts[0]?.id ?? activeAccountId;
    if (accountId) {
      void openWebcalForAccount(pending, accountId);
      return;
    }

    openWebcalDialog(pending);
  }, [activeAccountId, getWebcalProtocolAccounts, openWebcalForAccount, openWebcalDialog, supportsCalendar]);

  useEffect(() => {
    if (!isAuthenticated || !client) return;

    const openPendingWebcal = () => {
      const pending = consumePendingWebcal();
      if (!pending) return;

      handleWebcalProtocolRequest(pending);
    };

    openPendingWebcal();
    return subscribeToPendingWebcal(openPendingWebcal);
  }, [isAuthenticated, client, handleWebcalProtocolRequest]);

  // Single-account fetch path. The Pro shell aggregates calendars from
  // every connected account via [[useProMultiAccountCalendars]] below, so
  // skip this fetch there to avoid clobbering the merged list with the
  // active client's calendars only. That includes the standard instance
  // that renders while the Pro interface takes over the route: its raw ids
  // replaced the merged list after the Pro tab loaded it, and the selection
  // the user made in between went to another account's calendar.
  useEffect(() => {
    if (isEmbedded || proInterfaceActive) return;
    if (client && !hasFetched.current) {
      hasFetched.current = true;
      fetchCalendars(client);
    }
  }, [client, fetchCalendars, isEmbedded, proInterfaceActive]);

  // Auto-add birthday calendar to selected IDs only when the setting flips
  // off→on. Firing on every mount would undo a user's manual hide via the
  // sidebar each time they navigate back to the calendar (see #204).
  const prevShowBirthdayRef = useRef(showBirthdayCalendar);
  useEffect(() => {
    const wasShown = prevShowBirthdayRef.current;
    prevShowBirthdayRef.current = showBirthdayCalendar;
    if (!wasShown && showBirthdayCalendar && !selectedCalendarIds.includes(BIRTHDAY_CALENDAR_ID)) {
      toggleCalendarVisibility(BIRTHDAY_CALENDAR_ID);
    }
  }, [showBirthdayCalendar]); // eslint-disable-line react-hooks/exhaustive-deps

  // Free scrolling (#759): every view keeps one window of days around the
  // day the user navigated to (the "focus"). Reaching an edge of the view
  // widens that side and the whole window is refetched. Grid clicks only
  // change the selection; navigation moves the focus and, when that leaves
  // the loaded window, starts a fresh window there.
  const { weekStartsOn, getMonthGridDays } = useCalendarLocale();
  const monthGridDaysRef = useRef(getMonthGridDays);
  useEffect(() => {
    monthGridDaysRef.current = getMonthGridDays;
  }, [getMonthGridDays]);
  const scrollWindowOptions = useMemo<ScrollWindowOptions>(
    () => ({ weekStartsOn, monthGridDays: (date) => monthGridDaysRef.current(date) }),
    [weekStartsOn],
  );
  const scrollMode: ScrollViewMode | null = normalizedViewMode === "tasks" ? null : normalizedViewMode;
  const [focus, setFocus] = useState<CalendarFocus>(() => ({ date: selectedDate, nonce: 0 }));
  const [visibleDate, setVisibleDate] = useState<Date | null>(null);
  const [scrollWindowState, setScrollWindowState] = useState<ScrollWindowState>(
    () => freshScrollWindowState(scrollMode ?? "month", selectedDate),
  );
  // With free scrolling off, every view shows exactly one period around the
  // focus and the edges never widen it.
  const calendarFreeScroll = useSettingsStore((s) => s.calendarFreeScroll);
  const focusKey = format(focus.date, "yyyy-MM-dd");
  const fixedWindowState = useMemo(
    () => (scrollMode ? fixedScrollWindowState(scrollMode, parseISO(focusKey)) : null),
    [scrollMode, focusKey],
  );
  const windowState = !scrollMode
    ? null
    : calendarFreeScroll
      ? normalizeScrollWindowState(scrollWindowState, scrollMode, focus.date)
      : fixedWindowState;
  useEffect(() => {
    if (windowState && windowState !== scrollWindowState) setScrollWindowState(windowState);
  }, [windowState, scrollWindowState]);
  const scrollWindow = useMemo(
    () => windowState ? computeScrollWindow(windowState, scrollWindowOptions) : null,
    [windowState, scrollWindowOptions],
  );
  const windowKey = windowState ? `${windowState.mode}:${windowState.anchorKey}` : "";

  const jumpTo = useCallback((date: Date) => {
    setSelectedDate(date);
    setMiniMonth(date);
    setVisibleDate(null);
    setFocus((prev) => ({ date, nonce: prev.nonce + 1 }));
    if (!scrollMode) return;
    setScrollWindowState((prev) => {
      const current = normalizeScrollWindowState(prev, scrollMode, date);
      const loaded = computeScrollWindow(current, scrollWindowOptions);
      return scrollWindowContains(loaded, scrollMode, date, scrollWindowOptions)
        ? current
        : freshScrollWindowState(scrollMode, date);
    });
  }, [setSelectedDate, scrollMode, scrollWindowOptions]);

  const extendScrollWindow = useCallback((side: "before" | "after") => {
    if (!scrollMode) return;
    setScrollWindowState((prev) => growScrollWindow(normalizeScrollWindowState(prev, scrollMode, focus.date), side));
  }, [scrollMode, focus.date]);
  const extendWindowStart = useCallback(() => extendScrollWindow("before"), [extendScrollWindow]);
  const extendWindowEnd = useCallback(() => extendScrollWindow("after"), [extendScrollWindow]);

  // The views report the day they show as the user scrolls; the title and
  // the mini calendar follow it. In Month and Agenda the selection stays.
  // Day and Week scroll sideways (a trackpad swipe, a horizontal wheel):
  // once that rests on a day the selection moves there as with the arrows,
  // so the address and the mini calendar's marked day follow and a reload
  // or Back comes back to it (pim-p3-9).
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleVisibleDateChange = useCallback((date: Date) => {
    // Hidden for printing, a view scrolls on its own; the copy keeps the dates on screen.
    if (usePrintStore.getState().printing) return;
    setVisibleDate(date);
    setMiniMonth(date);
    if (settleTimerRef.current !== null) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = null;
    if (normalizedViewMode !== "day" && normalizedViewMode !== "week") return;
    const mode = normalizedViewMode;
    settleTimerRef.current = setTimeout(() => {
      settleTimerRef.current = null;
      const offset = differenceInCalendarDays(useCalendarStore.getState().selectedDate, date);
      // In Week the selected day may stay where it is while it's on screen.
      if (mode === "day" ? offset === 0 : offset >= 0 && offset < 7) return;
      setSelectedDate(date);
    }, VISIBLE_DATE_SETTLE_MS);
  }, [normalizedViewMode, setSelectedDate]);
  useEffect(() => () => {
    if (settleTimerRef.current !== null) clearTimeout(settleTimerRef.current);
  }, []);
  useEffect(() => {
    setVisibleDate(null);
  }, [normalizedViewMode]);

  const scrollViewProps: ScrollWindowViewProps = {
    focus,
    rangeStart: scrollWindow?.start ?? focus.date,
    rangeEnd: scrollWindow?.end ?? focus.date,
    windowKey,
    onExtendStart: calendarFreeScroll && scrollWindow?.canExtendStart ? extendWindowStart : undefined,
    onExtendEnd: calendarFreeScroll && scrollWindow?.canExtendEnd ? extendWindowEnd : undefined,
    isLoading: isLoadingEvents,
    onVisibleDateChange: handleVisibleDateChange,
  };

  const dateRange = useMemo(() => {
    if (!scrollWindow) return null;
    return {
      start: format(scrollWindow.start, "yyyy-MM-dd'T'00:00:00"),
      end: format(scrollWindow.end, "yyyy-MM-dd'T'23:59:59"),
    };
  }, [scrollWindow]);

  // Fetch tasks when tasks view is active or when tasks are shown on calendar grid
  useEffect(() => {
    if (client && enableCalendarTasks && (normalizedViewMode === "tasks" || showTasksOnCalendar)) {
      fetchTasksFn(client);
    }
  }, [client, enableCalendarTasks, normalizedViewMode, showTasksOnCalendar, fetchTasksFn]);

  useEffect(() => {
    if (isEmbedded || proInterfaceActive) return;
    if (client && calendars.length > 0 && dateRange) {
      fetchEvents(client, dateRange.start, dateRange.end);
    }
  }, [client, calendars.length, dateRange, fetchEvents, isEmbedded, proInterfaceActive]);

  // Aggregate calendars and events from every connected account so the
  // sidebar lists them all (and the views render their events together):
  // in the Pro shell, and with two or more signed-in logins (pim-12). The
  // standard instance behind the Pro shell leaves the loading to the shell.
  const { enabled: multiAccountEnabled, accountClients } = useProMultiAccountCalendars(
    isEmbedded || !proInterfaceActive ? dateRange?.start ?? null : null,
    isEmbedded || !proInterfaceActive ? dateRange?.end ?? null : null,
  );
  const fetchAllAccountsCalendarsFn = useCalendarStore((s) => s.fetchAllAccountsCalendars);
  const fetchAllAccountsEventsFn = useCalendarStore((s) => s.fetchAllAccountsEvents);

  // Loads the range the view shows now - after a failed load the same as the
  // store's dateRange, which then holds the range asked for.
  const retryEventsLoad = useCallback(() => {
    if (!client || !dateRange) return;
    if (multiAccountEnabled && accountClients.length > 0) {
      void fetchAllAccountsEventsFn(accountClients, dateRange.start, dateRange.end);
      return;
    }
    void fetchEvents(client, dateRange.start, dateRange.end);
  }, [client, dateRange, multiAccountEnabled, accountClients, fetchAllAccountsEventsFn, fetchEvents]);

  // The arrows step from what is on screen, which may have been scrolled
  // away from the selected day.
  const navigatePrev = useCallback(() => {
    const base = visibleDate ?? selectedDate;
    let next: Date;
    switch (normalizedViewMode) {
      case "month": next = subMonths(base, 1); break;
      case "week": next = subWeeks(base, 1); break;
      case "day": next = subDays(base, 1); break;
      // A phone's agenda pages by the week of its strip.
      case "agenda": next = isMobile ? subWeeks(base, 1) : subMonths(base, 1); break;
      case "tasks": return;
    }
    jumpTo(next);
  }, [normalizedViewMode, selectedDate, visibleDate, jumpTo, isMobile]);

  const navigateNext = useCallback(() => {
    const base = visibleDate ?? selectedDate;
    let next: Date;
    switch (normalizedViewMode) {
      case "month": next = addMonths(base, 1); break;
      case "week": next = addWeeks(base, 1); break;
      case "day": next = addDays(base, 1); break;
      case "agenda": next = isMobile ? addWeeks(base, 1) : addMonths(base, 1); break;
      case "tasks": return;
    }
    jumpTo(next);
  }, [normalizedViewMode, selectedDate, visibleDate, jumpTo, isMobile]);

  const goToToday = useCallback(() => {
    jumpTo(displayNow());
  }, [jumpTo]);

  // Swipe navigation handlers for mobile
  const handleTouchStart = useCallback((e: ReactTouchEvent) => {
    const touch = e.touches[0];
    touchStartRef.current = { x: touch.clientX, y: touch.clientY, time: Date.now() };
  }, []);

  const handleTouchEnd = useCallback((e: ReactTouchEvent) => {
    if (!touchStartRef.current || !isMobile) return;
    // Week and day views scroll sideways themselves, skip swipe navigation
    if (normalizedViewMode === 'week' || normalizedViewMode === 'day') { touchStartRef.current = null; return; }
    const touch = e.changedTouches[0];
    const dx = touch.clientX - touchStartRef.current.x;
    const dy = touch.clientY - touchStartRef.current.y;
    const elapsed = Date.now() - touchStartRef.current.time;
    touchStartRef.current = null;

    // Only trigger swipe if horizontal movement is dominant and fast enough
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && elapsed < 400) {
      if (dx > 0) {
        setSwipeDirection('right');
        navigatePrev();
      } else {
        setSwipeDirection('left');
        navigateNext();
      }
      setSwipeKey(k => k + 1);
      // Clear direction after animation completes
      setTimeout(() => setSwipeDirection(null), 250);
    }
  }, [isMobile, normalizedViewMode, navigatePrev, navigateNext]);

  const handleSelectDate = useCallback((date: Date) => {
    // On mobile month view, tapping a date shows that day in day view. It is
    // a look at one day, not a view picked: not kept, not synced (#1953).
    if (isMobile && normalizedViewMode === "month") {
      jumpTo(date);
      setMobileReturnToMonth(true);
      showViewMode("day");
    } else {
      // A click in the grid selects the day without moving the view.
      setSelectedDate(date);
      setMiniMonth(date);
    }
    // Close the narrow-pane sidebar overlay after the user picks a date.
    setNarrowSidebarOpen(false);
  }, [setSelectedDate, jumpTo, isMobile, normalizedViewMode, showViewMode]);

  // Clicking a date number in the week or month header opens that day in
  // the day view, as in Google Calendar.
  const handleOpenDay = useCallback((date: Date) => {
    const drillDown = isMobile && normalizedViewMode === "month";
    setMobileReturnToMonth(drillDown);
    jumpTo(date);
    setSelectedDate(date);
    setMiniMonth(date);
    if (drillDown) showViewMode("day");
    else setViewMode("day");
    setNarrowSidebarOpen(false);
  }, [jumpTo, setSelectedDate, setViewMode, showViewMode, isMobile, normalizedViewMode]);

  // The mini calendar is a navigation control: unlike a click in the week or
  // month grid, which marks a day that is already on screen, picking a day
  // here has to bring that day into view.
  const handleMiniCalendarSelect = useCallback((date: Date) => {
    jumpTo(date);
    if (isMobile && normalizedViewMode === "month") {
      setMobileReturnToMonth(true);
      showViewMode("day");
    }
    setNarrowSidebarOpen(false);
  }, [jumpTo, isMobile, normalizedViewMode, showViewMode]);

  const navigateBackToMonth = useCallback(() => {
    setMobileReturnToMonth(false);
    showViewMode("month");
  }, [showViewMode]);

  // The mini calendar's arrows page only the mini calendar, as in Outlook,
  // Google and Apple Calendar: look at next month, then pick a day there,
  // without losing the week on screen (pim-p3-4). Picking a day moves the view.
  const handleMiniMonthChange = useCallback((date: Date) => {
    setMiniMonth(date);
  }, []);

  // Runs `then` at once, or, while an editor holds unsaved changes, after
  // the user agreed to drop them: a click elsewhere in the calendar must
  // not throw away what was typed (R5).
  const discardingRef = useRef(false);
  const whenEditorsDiscarded = useCallback((then: () => void) => {
    const dirty = eventEditorDirtyRef.current || taskEditorDirtyRef.current;
    if (!dirty) { then(); return; }
    if (discardingRef.current) return;
    discardingRef.current = true;
    void confirmAction({
      title: t("discard.title"),
      message: t("discard.message"),
      confirmText: t("discard.confirm"),
      cancelText: t("discard.keep"),
      variant: "destructive",
    }).then((ok) => {
      discardingRef.current = false;
      if (!ok) return;
      eventEditorDirtyRef.current = false;
      taskEditorDirtyRef.current = false;
      then();
    });
  }, [confirmAction, t]);

  const openCreateModal = useCallback((date?: Date, endDate?: Date, allDay?: boolean) => whenEditorsDiscarded(() => {
    setQuickDraft(null);
    setDefaultModalTitle(undefined);
    setEditEvent(null);
    setCopySource(null);
    const d = date || selectedDate;
    setDefaultModalDate(d);
    setDefaultModalEndDate(endDate);
    setDefaultModalAllDay(allDay ?? false);
    setSelectedDate(d);
    setShowTaskModal(false);
    setEditTask(null);
    setShowEventModal(true);
  }), [selectedDate, setSelectedDate, whenEditorsDiscarded]);

  const openEditModal = useCallback((event: CalendarEvent, startInForm = false) => whenEditorsDiscarded(() => {
    setModalStartsInEdit(startInForm);
    setCopySource(null);
    setEditEvent(event);
    setDefaultModalDate(undefined);
    setShowTaskModal(false);
    setEditTask(null);
    setShowEventModal(true);
  }), [whenEditorsDiscarded]);

  // The event and task panels share the space beside the grid; now that
  // tasks open from the month, week and day views (#1107), opening one
  // closes the other.
  const closeEventPanelForTask = useCallback(() => {
    setShowEventModal(false);
    setEditEvent(null);
    setPendingPreview(null);
    setDefaultCalendarIdForCreate(undefined);
    setDefaultModalAllDay(false);
  }, []);

  const openCreateTaskModal = useCallback(() => whenEditorsDiscarded(() => {
    closeEventPanelForTask();
    setEditTask(null);
    setNewTaskParent(null);
    setShowTaskModal(true);
  }), [closeEventPanelForTask, whenEditorsDiscarded]);

  // The list's "Add subtask…" (#1048): a new task under `parent`.
  const openCreateSubtaskModal = useCallback((parent: CalendarTask) => whenEditorsDiscarded(() => {
    closeEventPanelForTask();
    setEditTask(null);
    setNewTaskParent(parent);
    setShowTaskModal(true);
  }), [closeEventPanelForTask, whenEditorsDiscarded]);

  const openEditTaskModal = useCallback((task: CalendarTask) => whenEditorsDiscarded(() => {
    closeEventPanelForTask();
    // The occurrence itself: the scope dialog needs its recurrenceId; saving
    // finds the series through seriesId.
    setEditTask(task);
    setShowTaskModal(true);
  }), [closeEventPanelForTask, whenEditorsDiscarded]);

  // A plugin drawing the task view opens a task in the editor
  // (api.ui.openTask), as a click in Bulwark's list does.
  useEffect(() => onOpenTask((taskId) => {
    const task = useTaskStore.getState().tasks.find((t) => t.id === taskId);
    if (!task) return false;
    openEditTaskModal(task);
    return true;
  }), [openEditTaskModal]);

  const handleToggleTaskComplete = useCallback((task: CalendarTask) => {
    if (!client) return;
    // The checkbox shows the result; only a failure needs saying.
    toggleTaskCompleteFn(client, task).catch((error: unknown) => {
      toast.error(describeError(error, t("notifications.task_update_error")));
    });
  }, [client, toggleTaskCompleteFn, describeError, t]);

  // false: a plugin stopped it and said why, or the save failed: the task
  // form stays open with what was typed.
  const handleSaveTask = useCallback(async (data: Partial<import("@/lib/jmap/types").CalendarTask>) => {
    if (!client) return false;
    if (editTask && isRecurringTask(editTask)) {
      setPendingScopeAction({ type: "edit_task", task: editTask, updates: data, fromEditor: true });
      return false;
    }
    let saved: boolean;
    try {
      saved = editTask
        ? await taskStore.updateTask(client, editTask.id, data)
        : (await taskStore.createTask(client, data)) !== null;
    } catch (error) {
      toast.error(describeError(error, t("notifications.task_save_error")));
      return false;
    }
    if (!saved) return false;
    toast.success(t(editTask ? "notifications.task_updated" : "notifications.task_created"));
    setShowTaskModal(false);
    setEditTask(null);
    return true;
  }, [client, editTask, taskStore, describeError, t]);

  // A task delete can't be taken back: ask first (R3), then say how it went.
  const handleDeleteTask = useCallback(async (id: string) => {
    if (!client) return;
    const task = editTask?.id === id ? editTask : taskStore.tasks.find((x) => x.id === id);
    if (task && isRecurringTask(task)) {
      setPendingScopeAction({
        type: "delete_task",
        task,
        fromEditor: showTaskModal && editTask?.id === task.id,
      });
      return;
    }
    const ok = await confirmAction({
      title: t("delete_dialog.task_title"),
      message: t("delete_dialog.task_message", { title: task?.title || t("tasks.no_title") }),
      confirmText: t("delete_dialog.confirm"),
      variant: "destructive",
    });
    if (!ok) return;
    try {
      // false: a plugin stopped it and said why.
      if (!(await taskStore.deleteTask(client, id))) return;
    } catch (error) {
      toast.error(describeError(error, t("notifications.task_delete_error")));
      return;
    }
    toast.success(t("notifications.task_deleted"));
    setShowTaskModal(false);
    setEditTask(null);
  }, [client, editTask, showTaskModal, taskStore, confirmAction, describeError, t]);

  // Del and the list's right-click Delete (pim-p3-10): at once, with Undo instead of a
  // question, as Mail does. Undo makes the task again from what it held.
  const handleDeleteTaskWithUndo = useCallback(async (task: CalendarTask) => {
    if (!client) return;
    const raw = useTaskStore.getState().tasks.find((t) => t.id === task.id) ?? task;
    try {
      if (!(await taskStore.deleteTask(client, raw.id))) return;
    } catch (error) {
      toast.error(describeError(error, t("notifications.task_delete_error")));
      return;
    }
    const { id: _id, created: _c, updated: _u, localAccountId: _l, originalId: _o, accountId: _a, isShared: _s, progressUpdated: _p, seriesId: _sid, recurrenceId: _rid, ...kept } = raw;
    toast.success(t("notifications.task_deleted"), {
      action: {
        label: t("notifications.undo"),
        onClick: () => {
          void taskStore.createTask(client, kept).catch((error: unknown) => {
            toast.error(describeError(error, t("notifications.task_save_error")));
          });
        },
      },
    });
  }, [client, taskStore, describeError, t]);

  const handleSetTaskDue = useCallback((task: CalendarTask, choice: TaskDueChoice) => {
    if (!client) return;
    taskStore.updateTask(client, task.id, dueFor(task, choice)).catch((error: unknown) => {
      toast.error(describeError(error, t("notifications.task_update_error")));
    });
  }, [client, taskStore, describeError, t]);

  const handleMoveTask = useCallback((task: CalendarTask, calendarId: string) => {
    if (!client) return;
    taskStore.updateTask(client, task.id, { calendarIds: { [calendarId]: true } }).catch((error: unknown) => {
      toast.error(describeError(error, t("notifications.task_update_error")));
    });
  }, [client, taskStore, describeError, t]);

  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const closeDetail = useCallback(() => {
    if (hoverTimerRef.current) { clearTimeout(hoverTimerRef.current); hoverTimerRef.current = null; }
    detailPinnedRef.current = false;
    setDetailPinned(false);
    setDetailEvent(null);
    setDetailAnchorRect(null);
  }, []);

  const handleSelectEvent = useCallback((event: CalendarEvent, anchorRect: DOMRect) => {
    // Phones open the full editor; wide screens show the event's card next
    // to it, with edit and delete at the top (as in Google Calendar).
    if (isMobile) {
      closeDetail();
      openEditModal(event);
      return;
    }
    // The panel already shows it: no card on top of it for the same event (pim-p3-8).
    if (showEventModal && editEvent?.id === event.id) {
      closeDetail();
      return;
    }
    if (hoverTimerRef.current) { clearTimeout(hoverTimerRef.current); hoverTimerRef.current = null; }
    setQuickDraft(null);
    detailPinnedRef.current = true;
    setDetailPinned(true);
    setDetailEvent(event);
    setDetailAnchorRect(anchorRect);
    // A click opens the event's card; the hover preview does not count as
    // opening it. The editor reports its own opens (event-modal).
    void calendarHooks.onCalendarEventOpen.emit(eventToView(event));
  }, [isMobile, closeDetail, openEditModal, showEventModal, editEvent]);

  const {
    contextMenu: eventContextMenu,
    openContextMenu: openEventContextMenu,
    openContextMenuFrom: openEventContextMenuFrom,
    closeContextMenu: closeEventContextMenu,
    menuRef: eventContextMenuRef,
  } = useContextMenu<CalendarEvent>();
  // The grid's "?" / "Reply" marker opens the answers alone (pim-9).
  const [answersOnlyMenu, setAnswersOnlyMenu] = useState(false);

  const handleContextMenuEvent = useCallback((e: React.MouseEvent, event: CalendarEvent) => {
    closeDetail();
    setAnswersOnlyMenu(false);
    openEventContextMenu(e, event);
  }, [closeDetail, openEventContextMenu]);

  const handleMoreFromDetail = useCallback((e: React.MouseEvent) => {
    setAnswersOnlyMenu(false);
    const target = e.currentTarget instanceof HTMLElement ? e.currentTarget : null;
    if (target && detailEvent) {
      openEventContextMenuFrom(target, detailEvent, "end");
    } else if (detailEvent) {
      openEventContextMenu(e, detailEvent);
    }
  }, [detailEvent, openEventContextMenu, openEventContextMenuFrom]);

  const {
    contextMenu: emptyContextMenu,
    openContextMenu: openEmptyContextMenu,
    closeContextMenu: closeEmptyContextMenu,
    menuRef: emptyContextMenuRef,
  } = useContextMenu<{ date: Date; hour?: number; allDayArea?: boolean }>();

  const handleContextMenuEmpty = useCallback(
    (e: React.MouseEvent, date: Date, hour?: number, allDayArea?: boolean) => {
      closeDetail();
      openEmptyContextMenu(e, { date, hour, allDayArea });
    },
    [closeDetail, openEmptyContextMenu],
  );

  // No preview over an open editor, card or dialog, nor after one closed
  // until the pointer moves.
  const canHoverPreview = useHoverPreviewGate(showEventModal || showTaskModal || detailPinned || quickDraft !== null);

  const handleHoverEvent = useCallback((event: CalendarEvent, anchorRect: DOMRect) => {
    if (isMobile) return;
    if (detailPinnedRef.current) return;
    if (calendarHoverPreview === 'off') return;
    // Settings > Accessibility: previews open on click only.
    if (!hoverOpens()) return;
    if (hoverTimerRef.current) { clearTimeout(hoverTimerRef.current); hoverTimerRef.current = null; }
    if (!canHoverPreview()) return;
    if (calendarHoverPreview === 'delay-500ms' || calendarHoverPreview === 'delay-1s' || calendarHoverPreview === 'delay-2s') {
      const ms = calendarHoverPreview === 'delay-500ms' ? 500 : calendarHoverPreview === 'delay-1s' ? 1000 : 2000;
      hoverTimerRef.current = setTimeout(() => {
        if (!canHoverPreview()) return;
        setDetailEvent(event);
        setDetailAnchorRect(anchorRect);
      }, ms);
    } else {
      setDetailEvent(event);
      setDetailAnchorRect(anchorRect);
    }
  }, [isMobile, calendarHoverPreview, canHoverPreview]);

  const handleHoverLeave = useCallback(() => {
    if (hoverTimerRef.current) { clearTimeout(hoverTimerRef.current); hoverTimerRef.current = null; }
    if (detailPinnedRef.current) return;
    hoverTimerRef.current = setTimeout(() => {
      if (detailPinnedRef.current) return;
      setDetailEvent(null);
      setDetailAnchorRect(null);
    }, 300);
  }, []);

  // ---- Deep links (#733) ---------------------------------------------------
  // `/calendar/<view>/<date>` moves the grid; `/calendar/event/<id>` opens the
  // event's sidebar and parks the grid on the day it starts. Applied once the
  // JMAP session is up, then the URL becomes an output of the view (below).
  // Held in a ref so the live-delivery subscription (Pro shell) always calls
  // the copy that closes over the current client and handlers.
  const applyCalendarDeepLink = (link: CalendarDeepLink) => {
    if (link.kind === 'view') {
      // Shown in this tab only: an old address must not replace the view the
      // user picked since, in this tab or another (#1727).
      if (link.view === 'tasks' && tasksAppOn) router.push('/tasks');
      else showViewMode(link.view);
      if (link.date) jumpTo(link.date);
      return;
    }

    // A hit from another login (global search) is fetched through that
    // login's client - the active one can't see it (#847), and asked for the
    // same id it may answer with another event.
    const reachingClient = link.login ? getClientByLocalAccountId(link.login) : client;
    if (!reachingClient) {
      if (link.login) toast.error(tDeepLink('event_not_found'));
      return;
    }
    void (async () => {
      try {
        const event = await reachingClient.getCalendarEvent(link.id, link.accountId);
        if (!event) {
          toast.error(tDeepLink('event_not_found'));
          return;
        }
        const start = getEventStartDate(event);
        if (start) jumpTo(start);
        openEditModal(event);
      } catch (err) {
        debug.error('Failed to open calendar deep link:', err);
        toast.error(tDeepLink('event_not_found'));
      }
    })();
  };
  const applyCalendarDeepLinkRef = useRef(applyCalendarDeepLink);
  applyCalendarDeepLinkRef.current = applyCalendarDeepLink;

  const deepLinkHandledRef = useRef(false);
  useEffect(() => {
    if (deepLinkHandledRef.current) return;
    if (!isAuthenticated || !client) return;
    if (tasksSurface) return;

    const entry = linkSegments ? { segments: linkSegments } : consumePendingDeepLinkEntry('calendar');
    const segments = entry?.segments ?? [];
    const link = parseCalendarPath(segments, new URLSearchParams(entry?.search ?? window.location.search));
    deepLinkHandledRef.current = true;
    if (!link) return;
    applyCalendarDeepLinkRef.current(link);
  }, [isAuthenticated, client, linkSegments, tasksSurface]);

  // Pro shell only: this surface stays mounted for the whole session, so links
  // arriving after mount are delivered live instead of being parked forever.
  // Embedded-only: during a cold-load redirect the standard instance renders
  // briefly and must not steal the link parked for the Pro one.
  useEffect(() => {
    if (!isEmbedded || tasksSurface) return;
    return subscribePendingDeepLink('calendar', (segments, search) => {
      const link = parseCalendarPath(segments, new URLSearchParams(search ?? window.location.search));
      if (link) applyCalendarDeepLinkRef.current(link);
    });
  }, [isEmbedded, tasksSurface]);

  // The permalink for what the calendar is currently showing. In the Pro
  // shell only the focused tab writes the address bar; the standard instance
  // that renders while Pro takes over a route stays silent.
  const isFocusedProTab = useIsFocusedProTab();
  const isPaneScoped = useIsPaneScoped();
  // This app is the one on screen: in the Pro shell its focused tab, outside
  // it the page (and not the standard page the Pro shell is taking over).
  const inFront = isEmbedded ? isFocusedProTab : !proInterfaceActive;
  // The phone's full-screen task editor: Tab stays in it and the focus goes
  // back to the button that opened it. Escape is the editor's own (it asks
  // about unsaved changes).
  const mobileTaskEditorRef = useFocusTrap({ isActive: showTaskModal && isMobile, restoreFocus: true });
  const calendarLinkPath = appPath(tasksSurface ? "/tasks" : buildCalendarPath({
    view: normalizedViewMode,
    date: selectedDate,
    ...(showEventModal && editEvent ? calendarEventLinkState(editEvent, activeLocalAccountId) : {}),
  }));
  useDeepLinkUrl(
    isEmbedded
      ? (isFocusedProTab ? calendarLinkPath : null)
      : proInterfaceActive ? null : calendarLinkPath,
  );

  // Browser Back closes the event or task editor (asking first when it has
  // unsaved changes) instead of leaving the calendar (R5).
  const closeEditors = useCallback(() => {
    setShowEventModal(false);
    setEditEvent(null);
    setPendingPreview(null);
    setDefaultCalendarIdForCreate(undefined);
    setDefaultModalAllDay(false);
    setShowTaskModal(false);
    setEditTask(null);
  }, []);
  // The editors, the event's card and the scope question hold the ids of the
  // login they were opened under (the event, its calendar, the task), and the
  // same ids name other events and tasks in every other login. When the
  // active login changes they close, as the contact editor does, instead of
  // saving through the new one.
  const editorsLoginRef = useRef(activeAccountId);
  useEffect(() => {
    const before = editorsLoginRef.current;
    editorsLoginRef.current = activeAccountId;
    if (!before || before === activeAccountId) return;
    eventEditorDirtyRef.current = false;
    taskEditorDirtyRef.current = false;
    closeEditors();
    setCopySource(null);
    setQuickDraft(null);
    setPendingScopeAction(null);
    closeDetail();
  }, [activeAccountId, closeEditors, closeDetail]);
  const editorsInView = (showEventModal || showTaskModal) && (isEmbedded ? isFocusedProTab : !proInterfaceActive);
  useCloseOnBack({
    active: editorsInView,
    shouldHold: () => eventEditorDirtyRef.current || taskEditorDirtyRef.current,
    onBack: () => whenEditorsDiscarded(closeEditors),
  });
  // The rail, the phone tab bar and the Mountain View top bar ask too,
  // before they leave the calendar (R5). Only ask there: leaving unmounts
  // the editor, and clearing it first would let the Back guard above take
  // its history step back over the navigation.
  useLeaveGuard(
    () => editorsInView && (eventEditorDirtyRef.current || taskEditorDirtyRef.current),
    () => confirmAction({
      title: t("discard.title"),
      message: t("discard.message"),
      confirmText: t("discard.confirm"),
      cancelText: t("discard.keep"),
      variant: "destructive",
    }),
  );

  // Closing the event panel or editor goes back to the grid with the event
  // focused, when the focus would otherwise fall to the page: the card's
  // Edit button it came from is gone (pim-p3-8).
  const closeEventEditor = useCallback(() => {
    const closedId = editEvent?.id ?? null;
    setShowEventModal(false);
    setEditEvent(null);
    setCopySource(null);
    setPendingPreview(null);
    setDefaultCalendarIdForCreate(undefined);
    setDefaultModalAllDay(false);
    if (!closedId) return;
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      document.querySelector<HTMLElement>(`[data-event-id="${CSS.escape(closedId)}"]`)?.focus();
    });
  }, [editEvent]);

  const handleEditFromDetail = useCallback(() => {
    if (detailEvent) {
      const ev = detailEvent;
      closeDetail();
      // The pencil on the event card goes straight to the form.
      openEditModal(ev, true);
    }
  }, [detailEvent, closeDetail, openEditModal]);

  const findMasterEvent = useCallback(async (occurrence: CalendarEvent): Promise<CalendarEvent | null> => {
    if ((occurrence.recurrenceRules?.length ?? 0) > 0 && !occurrence.recurrenceId) {
      return occurrence;
    }
    // Only through the occurrence's own login, and nothing while that login
    // has no client: through any other login the base event's id, or its
    // uid, names another event or none.
    const login = occurrence.localAccountId;
    const loginClient = login ? getClientByLocalAccountId(login) ?? null : client;
    // An occurrence expanded by the server names its base event outright.
    // Fetch it through the occurrence's own account and hand it back under
    // the store id the base would have, so the store routes mutations on it
    // through the same account (see resolveMutationTarget).
    if (isServerRecurrenceInstance(occurrence) && occurrence.baseEventId) {
      if (!loginClient) return null;
      const master = await loginClient.getCalendarEvent(occurrence.baseEventId, occurrence.accountId);
      if (!master) return null;
      return {
        ...master,
        id: baseEventStoreId(occurrence) ?? master.id,
        originalId: master.id,
        originalCalendarIds: master.calendarIds,
        calendarIds: occurrence.calendarIds,
        accountId: occurrence.accountId,
        accountName: occurrence.accountName,
        localAccountId: occurrence.localAccountId,
        isShared: occurrence.isShared,
      };
    }
    // A uid is the same in every calendar that got the invitation: the series
    // has to be in the occurrence's login and account too.
    const master = events.find(e =>
      e.uid === occurrence.uid && !e.recurrenceId && (e.recurrenceRules?.length ?? 0) > 0
      && e.localAccountId === login && e.accountId === occurrence.accountId
    );
    if (master) return master;
    if (!loginClient) return null;
    try {
      const results = await loginClient.queryCalendarEvents({ uid: occurrence.uid }, undefined, undefined, login ? occurrence.accountId : undefined);
      const found = results.find(e => !e.recurrenceId && (e.recurrenceRules?.length ?? 0) > 0);
      if (!found || !login) return found ?? null;
      // Under the store id it has in that login, so the store routes what is
      // done to it there (see resolveMutationTarget).
      const id = storeIdBeside(occurrence, found.id);
      if (!id) return null;
      return {
        ...found,
        id,
        originalId: found.id,
        originalCalendarIds: found.calendarIds,
        calendarIds: occurrence.calendarIds,
        accountId: occurrence.accountId,
        accountName: occurrence.accountName,
        localAccountId: login,
        isShared: occurrence.isShared,
      };
    } catch (error) {
      debug.error("Failed to query master event for UID:", occurrence.uid, error);
      throw error;
    }
  }, [events, client]);

  // `accountIds`: reload only these accounts' events (see fetchEvents).
  const refetchCurrentRange = useCallback(async (accountIds?: string[]) => {
    if (!client || !activeAccountId) return;
    const { dateRange: currentRange } = useCalendarStore.getState();
    if (!currentRange) return;
    if (multiAccountEnabled && accountClients.length > 0) {
      await fetchAllAccountsEventsFn(accountClients, currentRange.start, currentRange.end);
      return;
    }
    if (accountIds) await fetchEvents(client, currentRange.start, currentRange.end, { accountIds });
    else await fetchEvents(client, currentRange.start, currentRange.end);
  }, [client, fetchEvents, multiAccountEnabled, accountClients, activeAccountId, fetchAllAccountsEventsFn]);

  // Intercept browser refresh gestures (F5, Ctrl/Cmd+R, pull-to-refresh)
  // and refresh calendar data via JMAP instead of reloading the page.
  const refreshCalendar = useCallback(async () => {
    if (!client) return;
    const calendarRefresh = multiAccountEnabled && accountClients.length > 0 && activeAccountId
      ? fetchAllAccountsCalendarsFn(accountClients, activeAccountId)
      : fetchCalendars(client);
    await Promise.all([
      calendarRefresh,
      refetchCurrentRange(),
      refreshAllSubscriptions(client),
    ]);
  }, [client, multiAccountEnabled, accountClients, activeAccountId, fetchAllAccountsCalendarsFn, fetchCalendars, refetchCurrentRange, refreshAllSubscriptions]);
  const { indicator: refreshIndicator } = useRefreshGesture({
    enabled: isAuthenticated && !!client,
    onRefresh: refreshCalendar,
  });

  // Changes made elsewhere (another device, another session, an invitation)
  // reach the open calendar through push (#1349).
  useCalendarPushRefresh((changes) => {
    if (!client || !supportsCalendar) return;
    // The standard instance under the Pro takeover leaves the data to the Pro tab.
    if (!isEmbedded && proInterfaceActive) return;
    const merged = multiAccountEnabled && accountClients.length > 0 && activeAccountId;
    // A changed event reloads its account's events only: a reload of every
    // calendar shared with the user took seconds for each save (#1857).
    if (changes.calendars || changes.eventAccountIds === null || merged) {
      void (merged ? fetchAllAccountsCalendarsFn(accountClients, activeAccountId) : fetchCalendars(client));
      void refetchCurrentRange();
    } else if (changes.eventAccountIds.length > 0) {
      const { dateRange: currentRange } = useCalendarStore.getState();
      if (currentRange) void fetchEvents(client, currentRange.start, currentRange.end, { accountIds: changes.eventAccountIds });
    }
    // Tasks are calendar objects too (e.g. one created over CalDAV).
    if (enableCalendarTasks && (normalizedViewMode === "tasks" || showTasksOnCalendar)) void fetchTasksFn(client);
  }, { enabled: isAuthenticated && !!client, includeBackground: multiAccountEnabled });

  // The time a saved event starts at, for the week and day grids to show it
  // even when it is outside the hours on screen.
  const [revealAt, setRevealAt] = useState<RevealTime | null>(null);
  const focusCalendarOnEvent = useCallback((event: Pick<Partial<CalendarEvent>, "start" | "utcStart" | "showWithoutTime">) => {
    if (!event.start) {
      return;
    }

    const eventDate = getEventStartDate({
      start: event.start,
      utcStart: event.utcStart ?? null,
      showWithoutTime: event.showWithoutTime ?? false,
    });
    if (Number.isNaN(eventDate.getTime())) {
      return;
    }

    jumpTo(eventDate);
    if (!event.showWithoutTime) {
      setRevealAt((prev) => ({ minutes: eventDate.getHours() * 60 + eventDate.getMinutes(), nonce: (prev?.nonce ?? 0) + 1 }));
    }
  }, [jumpTo]);

  const handleSaveEvent = useCallback(async (data: Partial<CalendarEvent>, requestedScheduling?: boolean, editor?: EventEditorState) => {
    if (!client) { toast.error(t("notifications.event_error")); return; }
    const save = async (sendSchedulingMessages: boolean | undefined): Promise<void> => {
      try {
        if (editEvent) {
          if (isRecurringEvent(editEvent)) {
            setPendingScopeAction({
              type: "edit",
              event: editEvent,
              updates: data,
              editor,
              sendScheduling: sendSchedulingMessages,
              fromEditor: true,
            });
            return;
          }
          // false: a plugin stopped it and said why; the form stays open.
          if (!(await updateEvent(client, editEvent.id, data, sendSchedulingMessages))) return;
          if (data.start) {
            // An all-day event keeps the hours in view (#1970).
            focusCalendarOnEvent({ start: data.start, showWithoutTime: data.showWithoutTime ?? editEvent.showWithoutTime });
          }
          toast.success(t("notifications.event_updated"));
        } else {
          const created = await createEvent(client, data, sendSchedulingMessages);
          if (!created) {
            toast.error(t("notifications.event_error"));
            return;
          }
          // The next new event in this account starts in the same calendar (pim-p2-4).
          const pickedId = Object.keys(data.calendarIds ?? {})[0];
          const picked = pickedId ? useCalendarStore.getState().calendars.find((c) => c.id === pickedId) : undefined;
          if (picked) rememberEventCalendar(picked);
          focusCalendarOnEvent(created);
          setJustSaved({ id: created.id, marked: true });
          if (sendSchedulingMessages) {
            toast.success(t("notifications.invitation_sent"));
          } else {
            toast.success(t("notifications.event_created"));
          }
        }
        setShowEventModal(false);
        setEditEvent(null);
      } catch (error) {
        // The server refuses to send the invitations (Stalwart 0.16.21+ fails
        // the whole save then). Offer to keep the event without them.
        if (error instanceof SchedulingDeniedError && sendSchedulingMessages) {
          const ok = await confirmAction({
            title: t("notifications.invitations_denied_title"),
            message: t("notifications.invitations_denied", { reason: error.reason }),
            confirmText: t("notifications.save_without_invitations"),
          });
          if (ok) await save(false);
          return;
        }
        toast.error(describeError(error, t("notifications.event_error")));
      }
    };
    await save(requestedScheduling);
  }, [client, editEvent, createEvent, updateEvent, focusCalendarOnEvent, confirmAction, describeError, t, rememberEventCalendar]);

  // Lists a new task can go into: task lists, writable, not a subscription (pim-p2-13).
  const writableTaskCalendars = useMemo(
    () => taskTargets(calendars, isSubscriptionCalendar, { holdingTasks: taskStore.tasks.flatMap((x) => Object.keys(x.calendarIds ?? {})) }),
    [calendars, isSubscriptionCalendar, taskStore.tasks],
  );

  // Calendars a new event can go into: never a subscription or read-only one
  // (#762), nor a task list (pim-p2-2). Coloured as the grid shows them.
  const writableCalendars = useMemo(
    () => eventTargets(distinctAccountDefaultColors(calendars), isSubscriptionCalendar),
    [calendars, isSubscriptionCalendar],
  );

  // A click or drag on empty grid space. On wide screens it opens the quick
  // editor at that spot; on phones the full editor, as before.
  const handleGridCreate = useCallback((start: Date, end?: Date, allDay = false) => whenEditorsDiscarded(() => {
    if (isMobile) {
      openCreateModal(start, end, allDay);
      return;
    }
    const finalEnd = end ?? (allDay ? start : endAfterEventLength(start, defaultEventLength));
    // The account on screen's calendar, not the first account's (pim-p2-4).
    const preferred = preferredTarget(writableCalendars, activeLocalAccountId, lastEventCalendarIds);
    setShowEventModal(false);
    setEditEvent(null);
    setShowTaskModal(false);
    setEditTask(null);
    closeDetail();
    setQuickDraft((prev) => ({
      start,
      end: finalEnd,
      title: "",
      allDay,
      calendarId: prev && writableCalendars.some((c) => c.id === prev.calendarId)
        ? prev.calendarId
        : preferred?.id ?? "",
    }));
  }), [isMobile, openCreateModal, writableCalendars, closeDetail, whenEditorsDiscarded, activeLocalAccountId, lastEventCalendarIds, defaultEventLength]);

  // A day in the month view or the all-day row: an all-day event, the same
  // quick editor as a slot in week and day view.
  const handleGridCreateAllDay = useCallback((day: Date) => {
    const start = new Date(day);
    start.setHours(0, 0, 0, 0);
    handleGridCreate(start, start, true);
  }, [handleGridCreate]);

  // Days picked in the calendar: an all-day event from the first to the
  // last, in the same quick editor. Not offered without a calendar that can
  // take it (read-only and subscribed ones only).
  const canCreateEvents = writableCalendars.length > 0;
  const handleGridCreateDays = useCallback((first: Date, last: Date) => {
    const start = new Date(first);
    start.setHours(0, 0, 0, 0);
    const end = new Date(last);
    end.setHours(0, 0, 0, 0);
    handleGridCreate(start, end, true);
  }, [handleGridCreate]);

  const closeQuickCreate = useCallback(() => setQuickDraft(null), []);

  // The create button and `n` make what the view shows: a task in Tasks.
  const inTasksView = normalizedViewMode === "tasks";
  const openCreateForView = useCallback(() => {
    if (inTasksView) openCreateTaskModal();
    else openCreateModal();
  }, [inTasksView, openCreateTaskModal, openCreateModal]);
  const createLabel = inTasksView ? t("events.new_task") : t("events.create");

  const handleQuickCreateMoreOptions = useCallback(() => {
    if (!quickDraft) return;
    const draft = quickDraft;
    openCreateModal(draft.start, draft.end, draft.allDay);
    setDefaultCalendarIdForCreate(draft.calendarId || undefined);
    setDefaultModalTitle(draft.title || undefined);
  }, [quickDraft, openCreateModal]);

  const handleQuickCreateSave = useCallback(async () => {
    if (!quickDraft) return;
    const { start, end, calendarId, allDay } = quickDraft;
    // Saving without a title is allowed, as in Google Calendar. The title
    // stays empty on the server, and only the screen says "(No title)", in
    // each reader's language: other apps and attendees saw the words
    // (pim-p3-12).
    const title = quickDraft.title.trim();
    if (allDay) {
      setQuickDraft(null);
      // The editor uses the last selected day. The stored duration includes it.
      const days = Math.max(1, differenceInCalendarDays(end, start) + 1);
      await handleSaveEvent({
        uid: generateUUID(),
        title,
        start: format(start, "yyyy-MM-dd'T'00:00:00"),
        duration: `P${days}D`,
        timeZone: null,
        showWithoutTime: true,
        calendarIds: { [calendarId]: true },
        status: "confirmed",
        // An all-day event doesn't block the day, as in the full editor (#1684).
        freeBusyStatus: defaultShowAs(true),
        privacy: "public",
      });
      return;
    }
    const minutes = Math.max(15, Math.round((end.getTime() - start.getTime()) / 60000));
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    const duration = `PT${hours > 0 ? `${hours}H` : ""}${rest > 0 ? `${rest}M` : ""}`;
    setQuickDraft(null);
    // Grid dates are wall-clock times in the user's zone (#755), the same
    // as the full editor's fields, so they are labelled with that zone.
    await handleSaveEvent({
      uid: generateUUID(),
      title,
      start: format(start, "yyyy-MM-dd'T'HH:mm:ss"),
      duration,
      timeZone: getEffectiveTimeZone(),
      showWithoutTime: false,
      calendarIds: { [calendarId]: true },
      status: "confirmed",
      freeBusyStatus: defaultShowAs(false),
      privacy: "public",
    });
  }, [quickDraft, handleSaveEvent]);

  // While the quick editor is open its placeholder takes the preview slot.
  const gridPreview = useMemo<PendingEventPreview | null>(() => {
    if (!quickDraft) return pendingPreview;
    return {
      start: quickDraft.start,
      end: quickDraft.end,
      title: quickDraft.title.trim() || t("events.no_title"),
      allDay: !!quickDraft.allDay,
      calendarId: quickDraft.calendarId,
    };
  }, [quickDraft, pendingPreview, t]);

  // Duplicate, from every place that offers it: the editor opens on a copy at
  // the same date and time, as in Google and Outlook. Nothing is saved until
  // Save, so a mistaken click leaves nothing behind (pim-p2-17). The copy goes
  // to the original's calendar when the user can write there.
  const handleDuplicateEvent = useCallback((event: CalendarEvent) => whenEditorsDiscarded(() => {
    const primary = getPrimaryCalendarId(event);
    const calendar = calendars.find((c) => c.id === primary);
    setDefaultCalendarIdForCreate(calendar && !calendar.isTasksOnly && canCreateEventsIn(calendar, isSubscriptionCalendar) ? calendar.id : undefined);
    setEditEvent(null);
    setCopySource(event);
    setModalStartsInEdit(true);
    setDefaultModalDate(undefined);
    setDefaultModalEndDate(undefined);
    setDefaultModalTitle(undefined);
    setShowTaskModal(false);
    setEditTask(null);
    setShowEventModal(true);
  }), [calendars, isSubscriptionCalendar, whenEditorsDiscarded]);

  // A new event from a message (#1579), parked by the mail page: the
  // editor opens on it once the calendars are there.
  useEffect(() => {
    if (!client || calendars.length === 0) return;
    const draft = consumePendingEventDraft();
    if (draft) handleDuplicateEvent({ id: "", calendarIds: {}, ...draft } as CalendarEvent);
  }, [client, calendars.length, handleDuplicateEvent]);

  const handleDeleteEvent = useCallback(async (id: string, sendSchedulingMessages?: boolean) => {
    if (!client) { toast.error(t("notifications.event_error")); return; }
    const eventToDelete = events.find(e => e.id === id) || editEvent;
    if (eventToDelete && isRecurringEvent(eventToDelete)) {
      setPendingScopeAction({
        type: "delete",
        event: eventToDelete,
        sendScheduling: sendSchedulingMessages || undefined,
        fromEditor: showEventModal && editEvent?.id === eventToDelete.id,
      });
      return;
    }
    // One event: asked here, from every place Delete is offered (R3). A
    // series gets the scope question above instead.
    const title = eventToDelete?.title || t("events.no_title");
    const cancels = !!sendSchedulingMessages && !!eventToDelete && userOrganizes(eventToDelete, userEmailsFor(eventToDelete));
    const ok = await confirmAction({
      title: t("delete_dialog.event_title"),
      message: cancels
        ? t("delete_dialog.event_message_attendees", { title })
        : t("delete_dialog.event_message", { title }),
      confirmText: t("delete_dialog.confirm"),
      variant: "destructive",
    });
    if (!ok) return;
    try {
      if (!(await deleteEvent(client, id, sendSchedulingMessages))) return;
      toast.success(t("notifications.event_deleted"));
      if (editEvent?.id === id) {
        setShowEventModal(false);
        setEditEvent(null);
      }
    } catch (error) {
      toast.error(describeError(error, t("notifications.event_delete_error")));
    }
  }, [client, deleteEvent, events, editEvent, showEventModal, confirmAction, userEmailsFor, describeError, t]);

  const submitRsvp = useCallback(async (
    eventId: string,
    participantId: string,
    status: CalendarParticipant['participationStatus'],
    scope: 'occurrence' | 'series' = 'series',
    sentBy?: string,
  ) => {
    if (!client) return;
    try {
      if (await rsvpEvent(client, eventId, participantId, status, undefined, scope, sentBy ? { sentBy } : undefined)) toast.success(t("notifications.rsvp_updated"));
    } catch (error) {
      toast.error(describeError(error, t("notifications.rsvp_error")));
    }
  }, [client, rsvpEvent, describeError, t]);

  const handleScopeSelect = useCallback(async (scope: RecurrenceEditScope) => {
    if (!client || !pendingScopeAction) { toast.error(t("notifications.event_error")); return; }
    if (pendingScopeAction.type === "rsvp") {
      const { event, participantId, status, sentBy } = pendingScopeAction;
      setPendingScopeAction(null);
      await submitRsvp(event.id, participantId, status, scope === "this" ? "occurrence" : "series", sentBy);
      return;
    }
    if (pendingScopeAction.type === "edit_task" || pendingScopeAction.type === "delete_task") {
      const action = pendingScopeAction;
      setPendingScopeAction(null);
      try {
        // false: a plugin stopped it and said why; keep the editor open.
        if (!(await executeTaskScopeAction(client, taskStore, action, scope))) return;
        if (action.fromEditor) {
          setShowTaskModal(false);
          setEditTask(null);
        }
        toast.success(t(action.type === "delete_task" ? "notifications.task_deleted" : "notifications.task_updated"));
      } catch (error) {
        debug.error("Failed to execute task scope action:", error);
        toast.error(describeError(error, t(action.type === "delete_task" ? "notifications.task_delete_error" : "notifications.task_save_error")));
      }
      return;
    }
    const { type, event, sendScheduling, fromEditor } = pendingScopeAction;
    const updates = type === "edit" ? pendingScopeAction.updates : undefined;
    const editor = type === "edit" ? pendingScopeAction.editor : undefined;
    setPendingScopeAction(null);
    // The editor the question came from closes once the change went through.
    const closeEditor = () => {
      if (!fromEditor) return;
      setShowEventModal(false);
      setEditEvent(null);
    };

    // false when a plugin stopped the change (it says why): no "updated".
    let done = true;
    try {
      if (type === "edit" && updates) {
        const saved = await saveOccurrenceEdit(scope, {
          event,
          updates,
          editor,
          sendScheduling,
          userEmails: userEmailsFor(event),
          resolveName: resolveContactName,
        }, { client, updateEvent, createEvent, findMasterEvent });
        done = saved !== "stopped";
        if (!saved) {
          toast.error(t("notifications.event_error"));
          return;
        }
        if (!done) return;
        closeEditor();
        toast.success(t("notifications.event_updated"));
      } else {
        const deleted = await deleteOccurrence(scope, {
          event,
          sendScheduling,
          userEmails: userEmailsFor(event),
        }, { client, updateEvent, deleteEvent, findMasterEvent });
        done = deleted !== "stopped";
        if (!deleted) {
          toast.error(t("notifications.event_error"));
          return;
        }
        if (!done) return;
        closeEditor();
        toast.success(t("notifications.event_deleted"));
      }
      try {
        // The series' account only: the calendars shared with the user
        // didn't change (#1857).
        await refetchCurrentRange([event.accountId ?? client.getCalendarsAccountId()]);
      } catch {
        debug.error("Failed to refresh calendar after scope operation");
      }
    } catch (error) {
      if (error instanceof Error && error.name === "SeriesSplitNeedsServerError") {
        toast.error(tOffline("split_needs_server"));
        return;
      }
      toast.error(describeError(error, t(type === "delete" ? "notifications.event_delete_error" : "notifications.event_error")));
    }
  }, [client, pendingScopeAction, taskStore, updateEvent, deleteEvent, createEvent, findMasterEvent, userEmailsFor, resolveContactName, refetchCurrentRange, submitRsvp, describeError, t, tOffline]);

  // When a moved event happens, as the move question names it: its day,
  // and its times for a timed one.
  const formatEventDate = useFormatEventDate();
  const movedWhen = useCallback((moved: CalendarEvent) => {
    const start = getEventStartDate(moved);
    if (moved.showWithoutTime) {
      const last = getEventDisplayEndDate(moved);
      return last.getTime() > start.getTime() ? `${formatEventDate(start)} – ${formatEventDate(last)}` : formatEventDate(start);
    }
    const time = timeFormat === "12h" ? "h:mm a" : "HH:mm";
    return `${formatEventDate(start)}, ${format(start, time)}–${format(getEventEndDate(moved), time)}`;
  }, [formatEventDate, timeFormat]);

  // A drag or resize. A series asks which occurrences it covers, as the
  // editor does; one event moves at once and can be moved back. With
  // attendees, the user says first that the move goes out to them, or that
  // only their own copy moves (#1752).
  const handleMoveEvent = useCallback<MoveEventHandler>(async (event, updates, sendScheduling, kind) => {
    if (!client) { toast.error(t("notifications.event_move_error")); return; }
    const audience = moveAudience(event, userEmailsFor(event));
    const audienceNote = audience
      ? (audience.organizes ? t("move_confirm_organizer_message") : t("move_confirm_attendee_message"))
      : undefined;
    if (isRecurringEvent(event)) {
      // The attendees stay as they are; the save works out the rest from
      // where the occurrence went, as for a time changed in the editor.
      const attendees = getParticipantList(event, { resolveName: resolveContactName })
        .filter((p) => !p.isOrganizer && p.email)
        .map((p) => ({ name: p.name, email: p.email.trim() }));
      setPendingScopeAction({
        type: "edit",
        event,
        updates,
        sendScheduling,
        editor: {
          initialAttendees: attendees,
          attendees,
          when: whenAfterMove(event, updates),
          ruleChanged: false,
        },
        // The scope question says it too: one dialog, not two in a row.
        note: audienceNote,
      });
      return;
    }
    if (audience) {
      const moved = movedEvent(event, updates);
      const title = event.title || t("events.no_title");
      const confirmed = await confirmAction(audience.organizes
        ? {
            title: t("move_confirm_organizer_title", { title, when: movedWhen(moved) }),
            message: audienceNote!,
            confirmText: t("move_confirm_organizer_confirm"),
          }
        : {
            title: t("move_confirm_attendee_title", { title }),
            message: audienceNote!,
            confirmText: t("move_confirm_attendee_confirm"),
          });
      if (!confirmed) return;
    }
    try {
      // false: a plugin stopped it and said why.
      if (!(await updateEvent(client, event.id, updates, sendScheduling))) return;
    } catch (error) {
      toast.error(describeError(error, t(kind === "resize" ? "notifications.event_resize_error" : "notifications.event_move_error")));
      return;
    }
    const before: Partial<CalendarEvent> = { start: event.start, duration: event.duration };
    if (updates.timeZone !== undefined) before.timeZone = event.timeZone;
    const shown = toast.success(t(kind === "resize" ? "notifications.event_updated" : "notifications.event_moved"), {
      action: {
        label: t("notifications.undo"),
        onClick: () => {
          void updateEvent(client, event.id, before, sendScheduling).catch((error: unknown) => {
            toast.error(describeError(error, t("notifications.event_move_error")));
          });
        },
      },
    });
    keepEventClearOfToast(event.id, shown);
  }, [client, updateEvent, resolveContactName, describeError, t, userEmailsFor, confirmAction, movedWhen]);

  const handleRsvp = useCallback(async (eventId: string, participantId: string, status: CalendarParticipant['participationStatus'], sentBy?: string) => {
    if (!client) return;
    // An answer on one occurrence of a series asks whether it covers just
    // that occurrence or the whole series (#1086).
    const occurrence = events.find(e => e.id === eventId && e.recurrenceId != null);
    if (occurrence) {
      setPendingScopeAction({ type: "rsvp", event: occurrence, participantId, status, sentBy });
      return;
    }
    await submitRsvp(eventId, participantId, status, "series", sentBy);
  }, [client, events, submitRsvp]);

  const handleDeleteFromDetail = useCallback(() => {
    if (!detailEvent) return;
    const hasParticipants = detailEvent.participants && Object.keys(detailEvent.participants).length > 0;
    closeDetail();
    handleDeleteEvent(detailEvent.id, hasParticipants || undefined);
  }, [detailEvent, closeDetail, handleDeleteEvent]);

  const handleDuplicateFromDetail = useCallback(() => {
    if (!detailEvent) return;
    const source = detailEvent;
    closeDetail();
    handleDuplicateEvent(source);
  }, [detailEvent, closeDetail, handleDuplicateEvent]);

  const handleSaveNoteFromDetail = useCallback(async (note: string) => {
    if (!detailEvent || !client) return;
    const timestamp = format(displayNow(), "yyyy-MM-dd HH:mm");
    const fields = descriptionWithNote(detailEvent, `--- ${timestamp} ---`, note);
    try {
      if (!(await updateEvent(client, detailEvent.id, fields))) return;
      setDetailEvent({ ...detailEvent, ...fields });
      toast.success(t("detail.note_saved"));
    } catch (error) {
      toast.error(describeError(error, t("notifications.event_error")));
    }
  }, [detailEvent, client, updateEvent, describeError, t]);

  const handleDuplicateContextMenu = useCallback((event: CalendarEvent) => {
    if (detailEvent?.id === event.id) closeDetail();
    handleDuplicateEvent(event);
  }, [detailEvent, closeDetail, handleDuplicateEvent]);

  const forwardInvitation = useForwardInvitation();

  // The sidebar's list of invitations not answered yet (#1669).
  const handlePendingRespond = useCallback(async (event: CalendarEvent, participantId: string, status: RsvpStatus) => {
    if (!client) return false;
    try {
      const sent = await rsvpEvent(client, answerTargetId(event), participantId, status, undefined, "series");
      if (sent) toast.success(t("notifications.rsvp_updated"));
      return sent;
    } catch (error) {
      toast.error(describeError(error, t("notifications.rsvp_error")));
      return false;
    }
  }, [client, rsvpEvent, describeError, t]);
  const handlePendingOpen = useCallback((event: CalendarEvent) => {
    setNarrowSidebarOpen(false);
    const start = getEventStartDate(event);
    if (!Number.isNaN(start.getTime())) jumpTo(start);
    openEditModal(event);
  }, [jumpTo, openEditModal]);

  const handleExportICS = useCallback((event: CalendarEvent) => {
    try {
      downloadEventICS(event);
      toast.success(t("notifications.event_exported"));
    } catch {
      toast.error(t("notifications.event_error"));
    }
  }, [t]);

  const handleCopyTitle = useCallback(async (event: CalendarEvent) => {
    try {
      await navigator.clipboard.writeText(event.title || "");
      toast.success(t("notifications.title_copied"));
    } catch {
      toast.error(t("notifications.event_error"));
    }
  }, [t]);

  const handleCopyMeetingLink = useCallback(async (event: CalendarEvent) => {
    const uri = findMeetingLink(event)?.uri;
    if (!uri) return;
    try {
      await navigator.clipboard.writeText(uri);
      toast.success(t("notifications.link_copied"));
    } catch {
      toast.error(t("notifications.event_error"));
    }
  }, [t]);

  const handleDeleteContextMenu = useCallback((event: CalendarEvent) => {
    if (detailEvent?.id === event.id) closeDetail();
    const hasParticipants = event.participants && Object.keys(event.participants).length > 0;
    handleDeleteEvent(event.id, hasParticipants || undefined);
  }, [detailEvent, closeDetail, handleDeleteEvent]);

  // "Copy to <other account>" (pim-p2-16): an event can't move between
  // accounts, so the other one gets a copy, and the toast offers to delete
  // the original. A series is copied whole, read from its own server.
  const localAccounts = useAccountStore((s) => s.accounts);
  const copyTargetsOf = useCallback(
    (event: CalendarEvent) => copyTargetsFor(event, writableCalendars, localAccounts),
    [writableCalendars, localAccounts],
  );
  // An independent copy in another calendar, under a new UID; a series
  // whole. False when it couldn't be made, after saying so.
  const copyEventInto = useCallback(async (event: CalendarEvent, calendarId: string): Promise<boolean> => {
    if (!client) { toast.error(t("notifications.event_error")); return false; }
    let source = event;
    if (event.recurrenceId && event.recurrenceRules?.length && event.originalId) {
      // From its own login only: the same id is another event elsewhere.
      const sourceClient = event.localAccountId ? useAuthStore.getState().getClientForAccount(event.localAccountId) : client;
      if (!sourceClient) { toast.error(t("notifications.event_error")); return false; }
      const isSharedSource = calendars.some((c) => event.calendarIds?.[c.id] && c.isShared);
      const master = await sourceClient.getCalendarEvent(event.originalId, isSharedSource ? event.accountId : undefined).catch(() => null);
      if (master) source = master;
    }
    try {
      return !!(await createEvent(client, buildCopyToCalendarData(source, calendarId)));
    } catch (error) {
      toast.error(describeError(error, t("notifications.event_error")));
      return false;
    }
  }, [client, calendars, createEvent, describeError, t]);
  const handleCopyToAccount = useCallback(async (event: CalendarEvent, target: { account: { email?: string; username?: string; id: string }; calendar: Calendar }) => {
    if (!(await copyEventInto(event, target.calendar.id))) return;
    toast.success(tP2Cal("copied_to_account", { address: accountAddress(target.account) }), {
      action: { label: tP2Cal("delete_original"), onClick: () => handleDeleteContextMenu(event) },
    });
  }, [copyEventInto, tP2Cal, handleDeleteContextMenu]);

  // "Copy to calendar…" (#1513): a subscription's event, or another one the
  // user can't change, kept as their own in a calendar they pick. Refreshing
  // the subscription leaves the copy alone.
  const [copyToCalendarEvent, setCopyToCalendarEvent] = useState<CalendarEvent | null>(null);
  const handleCopyToCalendar = useCallback(async (event: CalendarEvent, calendar: Calendar) => {
    setCopyToCalendarEvent(null);
    if (!(await copyEventInto(event, calendar.id))) return;
    toast.success(tP2Cal("copied_to_calendar", { calendar: shownName.calendar(calendar) }));
  }, [copyEventInto, tP2Cal, shownName]);

  const handleRsvpFromDetail = useCallback(async (status: CalendarParticipant['participationStatus'], target?: AnswerTarget) => {
    if (!detailEvent || !client) return;
    // A target names the event and participant: the owner's in a calendar
    // shared with the user, or the user's own copy (lib/calendar-delegate.ts).
    const participantId = target?.participantId ?? getUserParticipantId(detailEvent, userEmailsFor(detailEvent));
    if (!participantId) return;
    closeDetail();
    await handleRsvp(target?.eventId ?? detailEvent.id, participantId, status, target?.sentBy);
  }, [detailEvent, client, userEmailsFor, closeDetail, handleRsvp]);

  // `/` and the palette's "Search events" go to the search box.
  const openSearch = useCallback(() => {
    if (isMobile) { setMobileSearchOpen(true); return; }
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  }, [isMobile]);
  // Moving the calendar (a view, a date) goes back to the grid.
  const leaveSearch = useCallback(() => {
    setSearchQuery("");
    setMobileSearchOpen(false);
  }, []);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      // An open menu, popup or dialog owns the keyboard; a hover preview
      // doesn't, only a card the user opened.
      if (isAppShortcutBlocked(e)) return;
      if (isContextMenuOpen()) return;
      if (showEventModal || showTaskModal || detailPinned) return;
      if (!inFront) return;

      const action = calendarShortcutAction(e, useSettingsStore.getState().singleKeyShortcuts !== false);
      if (!action) return;
      // The Tasks app has no dates or views to switch: N makes a task.
      if (tasksSurface && action !== "new") return;
      // A slider, tabs or a menu keeps its own arrows.
      if ((action === "prev" || action === "next") && isArrowKeyWidgetTarget(e)) return;
      if (action !== "new" && action !== "search") leaveSearch();
      switch (action) {
        case "prev": e.preventDefault(); navigatePrev(); break;
        case "next": e.preventDefault(); navigateNext(); break;
        case "today": goToToday(); break;
        case "month": setViewMode("month"); break;
        case "week": setViewMode("week"); break;
        case "day": setViewMode("day"); break;
        case "agenda": setViewMode("agenda"); break;
        case "tasks": if (enableCalendarTasks) setViewMode("tasks"); break;
        // Kept from typing itself into the title field the editor focuses.
        case "new": e.preventDefault(); openCreateForView(); break;
        case "search": e.preventDefault(); openSearch(); break;
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [navigatePrev, navigateNext, goToToday, setViewMode, openCreateForView, openSearch, leaveSearch, showEventModal, showTaskModal, detailPinned, enableCalendarTasks, inFront, tasksSurface]);

  // The command palette's Calendar group, while this calendar is the one in
  // front (in the Pro shell: its focused tab).
  const tCommon = useTranslations("common");
  const tShell = useTranslations("shell");
  const paletteViews: { mode: CalendarViewMode; key: string; icon: AppIcon }[] = [
    { mode: "day", key: "d", icon: Columns1 },
    { mode: "week", key: "w", icon: Columns3 },
    { mode: "month", key: "m", icon: LayoutGrid },
    { mode: "agenda", key: "a", icon: LayoutList },
    { mode: "tasks", key: "k", icon: ListCheck },
  ];
  // File > New event and New task in the desktop app's menus, from any app.
  useAppCommands(tasksSurface ? {
    "new-task": () => { if (enableCalendarTasks) openCreateTaskModal(); },
  } : {
    "new-event": () => openCreateModal(),
    "new-task": () => { if (enableCalendarTasks) openCreateTaskModal(); },
    "import-calendar": () => { if (!demoMode) setShowImportModal(true); },
  }, tasksSurface ? inFront : true);
  // Its View menu's Day, Week, Month and Agenda, Go's Today and periods, and Edit > Search events.
  const viewFromMenu = (mode: CalendarViewMode) => () => { setMobileReturnToMonth(false); leaveSearch(); setViewMode(mode); };
  useDesktopCommands({
    "view.calendar.day": viewFromMenu("day"),
    "view.calendar.week": viewFromMenu("week"),
    "view.calendar.month": viewFromMenu("month"),
    "view.calendar.agenda": viewFromMenu("agenda"),
    "edit.search": openSearch,
    // Go > Today, Next period and Previous period: the toolbar's arrows and T.
    "go.today": () => { leaveSearch(); goToToday(); },
    "go.nextPeriod": () => { leaveSearch(); navigateNext(); },
    "go.previousPeriod": () => { leaveSearch(); navigatePrev(); },
  }, {
    "go.today": normalizedViewMode !== "tasks",
    "go.nextPeriod": normalizedViewMode !== "tasks",
    "go.previousPeriod": normalizedViewMode !== "tasks",
    "view.calendar.day": { enabled: true, checked: normalizedViewMode === "day" },
    "view.calendar.week": { enabled: true, checked: normalizedViewMode === "week" },
    "view.calendar.month": { enabled: true, checked: normalizedViewMode === "month" },
    "view.calendar.agenda": { enabled: true, checked: normalizedViewMode === "agenda" },
    "edit.search": normalizedViewMode !== "tasks",
    "file.newTask": enableCalendarTasks,
    "file.importCalendar": !demoMode && !tasksSurface,
  }, tasksSurface ? inFront : true);

  useRegisterCommands(appName, tasksSurface ? [
    { id: "new-task", label: t("events.new_task"), icon: ListCheck, shortcut: "n", run: openCreateTaskModal },
    { id: "refresh", label: tCommon("refresh"), icon: RefreshCw, shortcut: "F5", run: () => { void refreshCalendar(); } },
  ] : [
    { id: "new-event", label: t("events.new_event"), icon: CalendarPlus, shortcut: "n", run: () => openCreateModal() },
    { id: "new-task", label: t("events.new_task"), icon: ListCheck, run: openCreateTaskModal, when: () => enableCalendarTasks },
    { id: "search-events", label: t("search.title"), icon: Search, shortcut: "/", run: openSearch },
    { id: "today", label: t("events.go_to_today"), icon: CalendarDot, shortcut: "t", run: goToToday, when: () => normalizedViewMode !== "tasks" },
    ...paletteViews.map(({ mode, key, icon }) => ({
      id: `view-${mode}`,
      label: t(`commands.${mode}`),
      icon,
      shortcut: key,
      run: () => { setMobileReturnToMonth(false); leaveSearch(); setViewMode(mode); },
      when: () => mode !== normalizedViewMode && (mode !== "tasks" || enableCalendarTasks),
    })),
    { id: "import", label: t("toolbar.import"), icon: Upload, run: () => setShowImportModal(true), when: () => !demoMode },
    { id: "subscribe", label: t("toolbar.subscribe"), icon: Rss, run: () => setShowSubscriptionModal(true), when: () => canSubscribe },
    { id: "refresh", label: tCommon("refresh"), icon: RefreshCw, shortcut: "F5", run: () => { void refreshCalendar(); } },
  ], inFront);

  const birthdayEvents = useMemo(() => {
    if (!showBirthdayCalendar || !dateRange) return [];
    return generateBirthdayEvents(contacts, dateRange.start, dateRange.end);
  }, [showBirthdayCalendar, contacts, dateRange]);

  // Loaded events answer a search at once; the server adds the rest.
  const searchableEvents = useMemo(() => [...events, ...birthdayEvents], [events, birthdayEvents]);
  const searchResults = useCalendarEventSearch(searchQuery, client, searchableEvents);

  const birthdayCalendarName = (() => {
    try { return t('birthday_calendar'); } catch { return 'Birthdays'; }
  })();

  // Apply each shared calendar's local color override (per-viewer recolor,
  // #345). The override replaces the calendar's color and wins over per-event
  // colors via the `colorIsLocalOverride` flag (see getEventColor). Personal
  // calendars are passed through untouched.
  const displayCalendars = useMemo(() => {
    // Two accounts' default calendars come in one blue: the second gets a colour of its own (pim-p2-3).
    return distinctAccountDefaultColors(calendars).map((cal) => {
      if (!cal.isShared) return cal;
      const override = sharedCalendarColors[sharedCalendarColorKey(cal)];
      if (!override) return cal;
      return { ...cal, color: override, colorIsLocalOverride: true, serverColor: cal.color };
    });
  }, [calendars, sharedCalendarColors]);

  // Auto-assign a random, not-yet-used palette color to any freshly shared
  // calendar the server gives no color, so multiple shared calendars don't
  // collide on one color. Runs once per calendar (guarded by the presence of
  // an existing key), and the user can still overwrite it from the sidebar.
  useEffect(() => {
    const assigned = autoAssignSharedCalendarColors(calendars, sharedCalendarColors);
    for (const [key, color] of Object.entries(assigned)) {
      setSharedCalendarColor(key, color);
    }
  }, [calendars, sharedCalendarColors, setSharedCalendarColor]);

  // Company calendars the admin set (lib/company-calendars.ts): read-only,
  // shown under "Organisation"; hiding one is a synced setting of its own.
  const company = useCompanyCalendars(client);
  const hiddenCompanyCalendars = useSettingsStore((s) => s.hiddenCompanyCalendars);
  const shownCalendarIds = useMemo(() => {
    if (company.calendars.length === 0) return selectedCalendarIds;
    const hidden = new Set(company.hiddenIds);
    return [...selectedCalendarIds, ...company.calendars.map((c) => c.id).filter((id) => !hidden.has(id))];
  }, [selectedCalendarIds, company.calendars, company.hiddenIds]);
  const toggleShownCalendar = useCallback((calendarId: string) => {
    if (!isCompanyCalendarId(calendarId)) {
      toggleCalendarVisibility(calendarId);
      return;
    }
    const feedId = feedIdOf(calendarId);
    const hidden = Array.isArray(hiddenCompanyCalendars) ? hiddenCompanyCalendars : [];
    updateSetting('hiddenCompanyCalendars', hidden.includes(feedId) ? hidden.filter((id) => id !== feedId) : [...hidden, feedId]);
  }, [toggleCalendarVisibility, hiddenCompanyCalendars, updateSetting]);
  const companyEvents = useMemo(() => {
    if (!dateRange || company.events.length === 0) return [];
    const hidden = new Set(company.hiddenIds);
    return expandRecurringEvents(company.events.filter((e) => !Object.keys(e.calendarIds).some((id) => hidden.has(id))), dateRange.start, dateRange.end);
  }, [company.events, company.hiddenIds, dateRange]);

  const allCalendars = useMemo(() => {
    const withBirthdays = showBirthdayCalendar
      ? [...displayCalendars, createBirthdayCalendar(birthdayCalendarName, birthdayCalendarColor)]
      : displayCalendars;
    return company.calendars.length > 0 ? [...withBirthdays, ...company.calendars] : withBirthdays;
  }, [displayCalendars, showBirthdayCalendar, birthdayCalendarName, birthdayCalendarColor, company.calendars]);

  // What the user may change, by the rights of each event's calendar
  // (birthdays, subscriptions and read-only shares can't be changed).
  const editabilityContext = useMemo<EditabilityContext>(() => ({
    calendarsById: new Map(allCalendars.map((c) => [c.id, c])),
    userCalendarAddresses: currentUserEmails,
    isSubscriptionCalendar,
  }), [allCalendars, currentUserEmails, isSubscriptionCalendar]);
  const canEditEvent = useCallback(
    (event: CalendarEvent) => getEventEditability(event, editabilityContext) === "editable",
    [editabilityContext],
  );
  // An event the user can neither change nor answer can be copied into one
  // of their calendars instead (#1513).
  const canCopyToCalendar = useCallback(
    (event: CalendarEvent) => writableCalendars.length > 0 && getEventEditability(event, editabilityContext) === "read-only",
    [writableCalendars, editabilityContext],
  );

  // Answering an invitation from the grid (pim-9), as the login the event is
  // in, the popover's way (handleRsvp: a series asks "this event or all").
  // In a calendar of another person's or a group's account, for its owner
  // as the popover offers it (#1760, lib/calendar-delegate.ts).
  const accountOwners = useAccountOwners(client, allCalendars);
  const gridAnswerFor = useCallback((event: CalendarEvent): AnswerTarget[] | null => {
    const emails = userEmailsFor(event);
    const canRsvpSelf = canUserRsvp(event, { ...editabilityContext, userCalendarAddresses: emails });
    const calendar = allCalendars.find((c) => event.calendarIds?.[c.id]);
    const owner = ownerOfCalendar(accountOwners, calendar);
    const targets = gridAnswerTargets({ event, calendar, userEmails: emails, canRsvpSelf, owner, events, client });
    return targets.length > 0 ? targets : null;
  }, [userEmailsFor, editabilityContext, allCalendars, accountOwners, events, client]);
  const handleRespondFromGrid = useCallback((target: AnswerTarget, status: RsvpStatus) => {
    void handleRsvp(target.eventId, target.participantId, status, target.sentBy);
  }, [handleRsvp]);
  const handleReplyEvent = useCallback((anchor: HTMLElement, event: CalendarEvent) => {
    closeDetail();
    // Nothing to answer here (no right to): the event's card says why.
    if (!gridAnswerFor(event)) { handleSelectEvent(event, anchor.getBoundingClientRect()); return; }
    setAnswersOnlyMenu(true);
    openEventContextMenuFrom(anchor, event, "end");
  }, [closeDetail, gridAnswerFor, handleSelectEvent, openEventContextMenuFrom]);

  // The event the user opened, marked in the grid (APP.md: the selected
  // event gets the primary ring).
  const selectedEventId = detailPinned ? detailEvent?.id ?? null : showEventModal ? editEvent?.id ?? null : null;

  // The plugin side panel (app-side-panel), with the event the user opened.
  const openEvent = detailPinned ? detailEvent : showEventModal ? editEvent : null;
  const sidePanelContext = useMemo(() => (openEvent ? { event: eventToView(openEvent) } : {}), [openEvent]);
  const sidePanel = useAppSidePanel({ view: "calendar", context: sidePanelContext });

  const visibleEvents = useMemo(() => {
    const filtered = events.filter((e) => {
      if (!e.start || !e.calendarIds) return false;
      const calIds = Object.keys(e.calendarIds);
      return calIds.some((id) => selectedCalendarIds.includes(id));
    });
    const withCompany = companyEvents.length > 0 ? [...filtered, ...companyEvents] : filtered;
    if (showBirthdayCalendar && selectedCalendarIds.includes(BIRTHDAY_CALENDAR_ID)) {
      return [...withCompany, ...birthdayEvents];
    }
    return withCompany;
  }, [events, selectedCalendarIds, showBirthdayCalendar, birthdayEvents, companyEvents]);

  // The plugin drawing the task view's list, if one offers it.
  const pluginTaskView = usePluginTaskView();
  const hiddenTaskListIds = useCalendarStore((s) => s.hiddenTaskListIds);
  // The tasks the task list shows; plugin buttons in its toolbar act on them.
  const listedTaskIds = useMemo(
    () => filterTasksForList(taskStore.tasks, hiddenTaskListIds, taskStore.filter).map((task) => task.id),
    [taskStore.tasks, hiddenTaskListIds, taskStore.filter],
  );
  const taskPluginContext = useMemo(() => ({ taskIds: listedTaskIds }), [listedTaskIds]);

  // Tasks on the month, week and day grids follow the calendar filter like
  // the events do (#1107); tasks in task-only lists follow the task list tick.
  const calendarTasks = useMemo(() => {
    if (!enableCalendarTasks || !showTasksOnCalendar) return undefined;
    return filterTasksByCalendars(taskStore.tasks, selectedCalendarIds, calendars, hiddenTaskListIds);
  }, [enableCalendarTasks, showTasksOnCalendar, taskStore.tasks, selectedCalendarIds, calendars, hiddenTaskListIds]);

  useEffect(() => {
    const hiddenEvents = events.filter((event) => {
      if (!event.start || !event.calendarIds) {
        return true;
      }

      return !Object.keys(event.calendarIds).some((calendarId) => selectedCalendarIds.includes(calendarId));
    });

    if (hiddenEvents.length === 0) {
      return;
    }

    debug.log('calendar', 'Calendar visibility summary', {
      totalEvents: events.length,
      visibleEvents: visibleEvents.length,
      hiddenEvents: hiddenEvents.length,
      selectedCalendarIds,
      hiddenSamples: hiddenEvents.slice(0, 5).map((event) => ({
        id: event.id,
        originalId: event.originalId,
        title: event.title,
        calendarIds: event.calendarIds,
        originalCalendarIds: event.originalCalendarIds,
        accountId: event.accountId,
      })),
    });
  }, [events, selectedCalendarIds, visibleEvents]);

  const renderWebcalAccountPicker = () => pendingWebcalAccountChoice ? (
    <ProtocolAccountPicker
      kind="webcal"
      operation={pendingWebcalAccountChoice}
      accounts={getWebcalProtocolAccounts()}
      activeAccountId={activeAccountId}
      isSwitching={isProtocolAccountSwitching}
      onSelect={(accountId) => void openWebcalForAccount(pendingWebcalAccountChoice, accountId)}
      onCancel={() => setPendingWebcalAccountChoice(null)}
    />
  ) : null;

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
  if (!supportsCalendar) return renderWebcalAccountPicker() ?? skeleton;

  const renderView = () => {
    // The calendars are loading: the view's grid in the skeleton's shapes,
    // where the real one is about to be drawn.
    if (isLoading && calendars.length === 0) {
      if (tasksSurface) return <TasksListSkeleton label={t("status.loading_calendars")} text={tasksText} />;
      return <CalendarViewSkeleton view={normalizedViewMode} label={t("status.loading_calendars")} text={skeletonText} />;
    }

    const viewContent = (() => {
      if (searchResults && normalizedViewMode !== "tasks") {
        return (
          <CalendarSearchResults
            query={searchQuery}
            results={searchResults}
            calendars={allCalendars}
            timeFormat={timeFormat}
            currentUserEmails={currentUserEmails}
            onSelectEvent={handleSelectEvent}
            onContextMenuEvent={handleContextMenuEvent}
            onClearSearch={() => { setSearchQuery(""); searchInputRef.current?.focus(); }}
          />
        );
      }
      switch (normalizedViewMode) {
        case "month":
          return (
            <CalendarMonthView
              {...scrollViewProps}
              selectedDate={selectedDate}
              events={visibleEvents}
              calendars={allCalendars}
              onSelectDate={handleSelectDate}
              onOpenDay={handleOpenDay}
              onSelectEvent={handleSelectEvent}
              onHoverEvent={handleHoverEvent}
              onHoverLeave={handleHoverLeave}
              onContextMenuEvent={handleContextMenuEvent}
              onContextMenuEmpty={handleContextMenuEmpty}
              onReplyEvent={handleReplyEvent}
              onCreateAllDay={canCreateEvents ? handleGridCreateAllDay : undefined}
              onCreateRange={canCreateEvents ? handleGridCreateDays : undefined}
              firstDayOfWeek={firstDayOfWeek}
              isMobile={isMobile}
              pendingPreview={gridPreview}
              tasks={calendarTasks}
              onToggleTaskComplete={handleToggleTaskComplete}
              onSelectTask={openEditTaskModal}
              currentUserEmails={currentUserEmails}
              canEditEvent={canEditEvent}
              selectedEventId={selectedEventId}
              recentEventId={justSaved?.id ?? null}
              highlightEventId={justSaved?.marked ? justSaved.id : null}
              onMoveEvent={handleMoveEvent}
            />
          );
        case "week":
          return (
            <CalendarWeekView
              {...scrollViewProps}
              selectedDate={selectedDate}
              events={visibleEvents}
              calendars={allCalendars}
              onSelectDate={handleSelectDate}
              onOpenDay={handleOpenDay}
              onSelectEvent={handleSelectEvent}
              onHoverEvent={handleHoverEvent}
              onHoverLeave={handleHoverLeave}
              onContextMenuEvent={handleContextMenuEvent}
              onContextMenuEmpty={handleContextMenuEmpty}
              onReplyEvent={handleReplyEvent}
              onCreateAtTime={handleGridCreate}
              onCreateAllDay={canCreateEvents ? handleGridCreateAllDay : undefined}
              onCreateRange={canCreateEvents ? handleGridCreateDays : undefined}
              firstDayOfWeek={firstDayOfWeek}
              timeFormat={timeFormat}
              isMobile={isMobile}
              pendingPreview={gridPreview}
              tasks={calendarTasks}
              onToggleTaskComplete={handleToggleTaskComplete}
              onSelectTask={openEditTaskModal}
              currentUserEmails={currentUserEmails}
              canEditEvent={canEditEvent}
              selectedEventId={selectedEventId}
              onMoveEvent={handleMoveEvent}
              revealAt={revealAt}
            />
          );
        case "day":
          return (
            <CalendarDayView
              {...scrollViewProps}
              selectedDate={selectedDate}
              events={visibleEvents}
              calendars={allCalendars}
              onSelectEvent={handleSelectEvent}
              onHoverEvent={handleHoverEvent}
              onHoverLeave={handleHoverLeave}
              onContextMenuEvent={handleContextMenuEvent}
              onContextMenuEmpty={handleContextMenuEmpty}
              onReplyEvent={handleReplyEvent}
              onCreateAtTime={handleGridCreate}
              timeFormat={timeFormat}
              isMobile={isMobile}
              pendingPreview={gridPreview}
              tasks={calendarTasks}
              onToggleTaskComplete={handleToggleTaskComplete}
              onSelectTask={openEditTaskModal}
              currentUserEmails={currentUserEmails}
              canEditEvent={canEditEvent}
              selectedEventId={selectedEventId}
              onMoveEvent={handleMoveEvent}
              revealAt={revealAt}
            />
          );
        case "agenda":
          return (
            <CalendarAgendaView
              {...scrollViewProps}
              events={visibleEvents}
              calendars={allCalendars}
              onSelectEvent={handleSelectEvent}
              onHoverEvent={handleHoverEvent}
              onHoverLeave={handleHoverLeave}
              onContextMenuEvent={handleContextMenuEvent}
              onReplyEvent={handleReplyEvent}
              timeFormat={timeFormat}
              currentUserEmails={currentUserEmails}
              onCreateEvent={() => openCreateModal()}
              layout={isMobile ? "phone" : "list"}
              weekStartsOn={weekStartsOn}
              onPickDay={jumpTo}
            />
          );
        case "tasks": {
          const taskList = (
            <TaskListView
              tasks={taskStore.tasks}
              calendars={displayCalendars}
              filter={taskStore.filter}
              onSelectTask={openEditTaskModal}
              onToggleComplete={handleToggleTaskComplete}
              selectedTaskId={taskStore.selectedTaskId}
              onDeleteTask={(task) => { void handleDeleteTaskWithUndo(task); }}
              onSetDue={handleSetTaskDue}
              moveLists={writableTaskCalendars}
              onMoveTask={handleMoveTask}
              onAddSubtask={openCreateSubtaskModal}
              onQuickCreate={(title, due) => {
                // Into the first task-only list, else the default calendar,
                // else the first the user may write to (pim-8).
                const target = defaultTaskList(writableTaskCalendars, activeLocalAccountId);
                if (!client || !target) {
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
            <div className="flex flex-col h-full">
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
      }
    })();

    return (
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {eventsLoadError && normalizedViewMode !== "tasks" && (
          <CalendarLoadErrorNotice onRetry={retryEventsLoad} />
        )}
        {/* Shared calendars draw their owner's answers (#1760). */}
        <CalendarOwnersContext.Provider value={accountOwners}>
          {viewContent}
        </CalendarOwnersContext.Provider>
        {/* The first events: the grid is drawn already and they fill in on
            it, so this is said rather than shown (a dimmed grid with a
            spinner flashed between the skeleton and the events). */}
        {isLoadingEvents && calendars.length > 0 && events.length === 0 && (
          <span role="status" className="sr-only">{t("status.loading_events")}</span>
        )}
      </div>
    );
  };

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

  const calendarToolbar = (
    <CalendarToolbar
      selectedDate={selectedDate}
      visibleDate={visibleDate}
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
      actions={tasksSurface && !isMobile ? <PluginActions surface="task-list-actions" context={taskPluginContext} /> : undefined}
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

  // The sidebar's content: beside the views on the full desktop, a drawer below it.
  const calendarSidebar = (
    <>
      <CalendarSidebarHeader
        onCreateEvent={() => { setNarrowSidebarOpen(false); openCreateForView(); }}
        createLabel={createLabel}
        tourTarget={!isNarrow}
        title={tasksSurface ? appName : undefined}
      />
      <div className={cn("flex-1 overflow-y-auto overflow-x-hidden", tasksSurface ? "py-1" : "py-3")}>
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
        onChangeMonth={handleMiniMonthChange}
        events={events}
        firstDayOfWeek={firstDayOfWeek}
        showWeekNumbers={showWeekNumbers}
      />
      </div>
      )}
      {!tasksSurface && (
        <PendingInvitations userEmailsFor={userEmailsFor} onOpen={handlePendingOpen} onRespond={handlePendingRespond} />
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
            toast.error(err instanceof Error && err.message ? err.message : tMgmt("error_clear"));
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
    </>
  );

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
          {calendarSidebar}
        </EdgeDrawer>
      )}
      {!isNarrow && !sidebarCollapsed && (
        <>
          <div
            data-pane="sidebar"
            className={cn(
              "border-e border-border bg-secondary flex flex-col overflow-hidden flex-shrink-0",
              !isResizing && "transition-[width] duration-300",
            )}
            style={{ width: `${calSidebarWidth}px` }}
          >
            {calendarSidebar}
          </div>
          <ResizeHandle
            pane="sidebar"
            value={calSidebarWidth}
            min={180}
            max={400}
            onResizeStart={() => { dragStartWidth.current = calSidebarWidth; setIsResizing(true); }}
            onResize={(delta) => setCalSidebarWidth(Math.max(180, Math.min(400, dragStartWidth.current + delta)))}
            onResizeEnd={() => {
              setIsResizing(false);
              localStorage.setItem("calendar-sidebar-width", String(calSidebarWidth));
            }}
            onDoubleClick={() => { setCalSidebarWidth(256); localStorage.setItem("calendar-sidebar-width", "256"); }}
          />
        </>
      )}

      <AppMain embedded={isEmbedded} label={appName} className="flex flex-col flex-1 min-w-0 min-h-0">
        {calendarToolbar}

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
            {renderView()}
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
                onPreviewChange={setPendingPreview}
                currentUserEmails={userEmailsFor(editEvent ?? copySource)}
                isSubscriptionCalendar={isSubscriptionCalendar}
                maxParticipants={maxParticipants}
                isMobile={false}
                expanded={eventEditorExpanded}
                onToggleExpand={toggleEventEditorExpanded}
                overlapEvents={visibleEvents}
              />
            </div>
          )}

          {/* Desktop task panel */}
          {!isMobile && showTaskModal && (
            <div data-end-sheet="" className="w-[400px] border-s border-border flex-shrink-0 overflow-hidden">
              <TaskModal
                key={editTask?.id ?? (newTaskParent ? `new-subtask:${newTaskParent.id}` : 'new-task')}
                task={editTask}
                parentTask={newTaskParent}
                onAddSubtask={openCreateSubtaskModal}
                calendars={displayCalendars}
                isSubscriptionCalendar={isSubscriptionCalendar}
                onSave={handleSaveTask}
                onDelete={handleDeleteTask}
                onDirtyChange={setTaskEditorDirty}
                onClose={() => { setShowTaskModal(false); setEditTask(null); }}
                isMobile={false}
              />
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

      {eventContextMenu.data && (
        <EventContextMenu
          event={eventContextMenu.data}
          position={eventContextMenu.position}
          isOpen={eventContextMenu.isOpen}
          onClose={closeEventContextMenu}
          menuRef={eventContextMenuRef}
          // Edit opens the form, as the card's pencil and `e` do.
          onEdit={() => {
            closeDetail();
            openEditModal(eventContextMenu.data!, true);
          }}
          onDuplicate={() => handleDuplicateContextMenu(eventContextMenu.data!)}
          onExportICS={() => handleExportICS(eventContextMenu.data!)}
          onCopyTitle={() => handleCopyTitle(eventContextMenu.data!)}
          onCopyMeetingLink={() => handleCopyMeetingLink(eventContextMenu.data!)}
          onDelete={() => handleDeleteContextMenu(eventContextMenu.data!)}
          onPrint={printOff ? undefined : () => { void requestPrint({ kind: "calendar-event", event: eventContextMenu.data! }); }}
          editable={canEditEvent(eventContextMenu.data)}
          {...gridAnswerMenuProps(gridAnswerFor(eventContextMenu.data), handleRespondFromGrid)}
          answersOnly={answersOnlyMenu}
          overDialog={true}
          copyTo={answersOnlyMenu ? [] : copyTargetsOf(eventContextMenu.data).map((target) => ({
            address: accountAddress(target.account),
            onCopy: () => { void handleCopyToAccount(eventContextMenu.data!, target); },
          }))}
          onCopyToCalendar={!answersOnlyMenu && canCopyToCalendar(eventContextMenu.data) ? () => {
            const event = eventContextMenu.data!;
            setCopyToCalendarEvent(event);
          } : undefined}
          onForward={!answersOnlyMenu && isForwardableMeeting(eventContextMenu.data) ? () => {
            const event = eventContextMenu.data!;
            // It goes to the mail page: an editor's unsaved changes are asked about first.
            whenEditorsDiscarded(() => {
              closeDetail();
              void forwardInvitation(event);
            });
          } : undefined}
        />
      )}

      {copyToCalendarEvent && (
        <CopyToCalendarDialog
          isOpen
          calendars={writableCalendars}
          onClose={() => setCopyToCalendarEvent(null)}
          onCopy={(calendar) => { void handleCopyToCalendar(copyToCalendarEvent, calendar); }}
        />
      )}

      {emptyContextMenu.data && (() => {
        const { date, hour } = emptyContextMenu.data;
        return (
          <EmptySpaceContextMenu
            position={emptyContextMenu.position}
            isOpen={emptyContextMenu.isOpen}
            onClose={closeEmptyContextMenu}
            menuRef={emptyContextMenuRef}
            onNewEvent={() => {
              const d = new Date(date);
              if (typeof hour === "number") {
                d.setHours(hour, 0, 0, 0);
                // Explicit end so the modal keeps the clicked hour instead of
                // applying its next-hour fallback for date-only defaults (#435).
                openCreateModal(d, endAfterEventLength(d, defaultEventLength));
              } else {
                const now = displayNow();
                d.setHours(now.getHours() + 1, 0, 0, 0);
                openCreateModal(d);
              }
            }}
            onNewAllDayEvent={() => {
              const d = new Date(date);
              d.setHours(0, 0, 0, 0);
              openCreateModal(d, undefined, true);
            }}
            onNewTask={enableCalendarTasks ? openCreateTaskModal : undefined}
            onGoToToday={goToToday}
          />
        );
      })()}

      {quickDraft && !isMobile && (
        <QuickCreatePopover
          draft={quickDraft}
          calendars={writableCalendars}
          timeFormat={timeFormat}
          onChange={setQuickDraft}
          onSave={handleQuickCreateSave}
          onMoreOptions={handleQuickCreateMoreOptions}
          onClose={closeQuickCreate}
        />
      )}

      {detailEvent && detailAnchorRect && (
        <EventDetailPopover
          event={detailEvent}
          calendar={allCalendars.find(c => detailEvent.calendarIds[c.id])}
          anchorRect={detailAnchorRect}
          onEdit={handleEditFromDetail}
          onDelete={handleDeleteFromDetail}
          onDuplicate={handleDuplicateFromDetail}
          onMore={handleMoreFromDetail}
          onPrint={printOff ? undefined : () => { void requestPrint({ kind: "calendar-event", event: detailEvent }); }}
          onClose={closeDetail}
          onSaveNote={handleSaveNoteFromDetail}
          onRsvp={handleRsvpFromDetail}
          onMouseEnter={() => { if (hoverTimerRef.current) { clearTimeout(hoverTimerRef.current); hoverTimerRef.current = null; } }}
          onMouseLeave={handleHoverLeave}
          currentUserEmails={userEmailsFor(detailEvent)}
          isSubscriptionCalendar={isSubscriptionCalendar}
          timeFormat={timeFormat}
          isMobile={isMobile}
          pinned={detailPinned}
        />
      )}

      {showEventModal && isMobile && (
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
          isMobile={true}
          overlapEvents={visibleEvents}
        />
      )}

      {/* Mobile task editor: full screen, like the event editor. */}
      {showTaskModal && isMobile && (
        <div
          ref={mobileTaskEditorRef}
          role="dialog"
          aria-modal="true"
          aria-label={editTask ? t("tasks.edit") : t("tasks.create")}
          className={isPaneScoped ? "absolute inset-0 z-40 flex flex-col bg-background" : "fixed inset-0 z-50 flex flex-col bg-background pt-[var(--titlebar-inset)]"}
        >
          <TaskModal
            key={editTask?.id ?? (newTaskParent ? `new-subtask:${newTaskParent.id}` : 'new-task')}
            task={editTask}
            parentTask={newTaskParent}
            onAddSubtask={openCreateSubtaskModal}
            calendars={displayCalendars}
            isSubscriptionCalendar={isSubscriptionCalendar}
            onSave={handleSaveTask}
            onDelete={handleDeleteTask}
            onDirtyChange={setTaskEditorDirty}
            onClose={() => { setShowTaskModal(false); setEditTask(null); }}
            isMobile={true}
          />
        </div>
      )}

      {showImportModal && client && (
        <ICalImportModal
          calendars={displayCalendars}
          client={client}
          initialUrl={pendingSubscription?.url}
          onClose={() => {
            setShowImportModal(false);
            setPendingSubscription(null);
          }}
        />
      )}

      {launchedFile.file && client && (
        <ICalImportModal
          key={`${launchedFile.file.name}:${launchedFile.file.lastModified}`}
          calendars={displayCalendars}
          client={client}
          initialFile={launchedFile.file}
          onClose={launchedFile.done}
        />
      )}

      {showSubscriptionModal && client && (
        <ICalSubscriptionModal
          client={client}
          initialUrl={pendingSubscription?.url}
          initialName={pendingSubscription?.name}
          onClose={() => {
            setShowSubscriptionModal(false);
            setPendingSubscription(null);
          }}
        />
      )}

      {editingSubscription && client && (() => {
        const sub = icalSubscriptions.find(s => s.id === editingSubscription);
        if (!sub) return null;
        return (
          <ICalSubscriptionModal
            client={client}
            editSubscription={sub}
            onClose={() => setEditingSubscription(null)}
          />
        );
      })()}

      <SidebarAppsModal isOpen={showAppsModal} onClose={closeAppsModal} />
      {renderWebcalAccountPicker()}
      <RecurrenceScopeDialog
        isOpen={!!pendingScopeAction}
        actionType={
          pendingScopeAction?.type === "delete" || pendingScopeAction?.type === "delete_task"
            ? "delete"
            : pendingScopeAction?.type === "rsvp"
            ? "rsvp"
            : "edit"
        }
        itemType={
          pendingScopeAction?.type === "edit_task" || pendingScopeAction?.type === "delete_task"
            ? "task"
            : "event"
        }
        note={pendingScopeAction?.type === "delete" && pendingScopeAction.sendScheduling
          && userOrganizes(pendingScopeAction.event, userEmailsFor(pendingScopeAction.event))
          ? t("participants.cancel_notification")
          : pendingScopeAction?.type === "edit" ? pendingScopeAction.note : undefined}
        eventTitle={
          pendingScopeAction?.type === "edit_task" || pendingScopeAction?.type === "delete_task"
            ? pendingScopeAction.task.title || t("tasks.no_title")
            : pendingScopeAction?.event.title || t("events.no_title")
        }
        onSelect={handleScopeSelect}
        onClose={() => setPendingScopeAction(null)}
      />

      <ConfirmDialog {...confirmDialogProps} />

      {showCreateCalendar && client && (
        <CreateCalendarModal
          client={client}
          onClose={() => setShowCreateCalendar(false)}
        />
      )}

      {sharingCalendarId && client && (() => {
        const cal = allCalendars.find((c) => c.id === sharingCalendarId);
        if (!cal) return null;
        return (
          <ShareCollectionDialog
            client={client}
            kind="calendar"
            collectionName={shownName.calendar(cal)}
            shareWith={cal.shareWith}
            ownAccountId={cal.isShared && cal.accountId ? cal.accountId : client.getAccountId()}
            onShare={async (principalId, rights) => {
              await shareCalendar(client, cal.id, principalId, rights as CalendarRights | null);
            }}
            onClose={() => setSharingCalendarId(null)}
          />
        );
      })()}
      </div>
      {printCopy}
    </div>
  );
}
