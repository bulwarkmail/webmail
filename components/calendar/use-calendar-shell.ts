"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { useAccountStore } from "@/stores/account-store";
import { useIsFullDesktop, useIsMobile } from "@/hooks/use-media-query";
import { useSkeletonLabels } from "@/components/boot-skeleton/use-skeleton-labels";
import { useStrictestDevices } from "@/hooks/use-device-policy";
import { useSidebarApps } from "@/hooks/use-sidebar-apps";
import { useIsEmbedded } from "@/hooks/use-is-embedded";
import { useCalendarErrorMessage } from "@/hooks/use-calendar-error-message";
import { useHandoffFiles } from "@/hooks/use-handoff-files";
import { useProInterfaceActive } from "@/components/pro/pro-interface-redirect";
import { useLiteLinkSegments } from "@/hooks/use-lite-link-segments";
import { IS_LITE } from "@/lib/lite";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { useDesktopWindowName } from "@/lib/desktop/window-name";
import { useMountainViewShell } from "@/hooks/use-mountain-view-shell";
import { useConfig } from "@/hooks/use-config";
import { useStalwartAdmin } from "@/hooks/use-stalwart-admin";
import { IS_DESKTOP_BUILD } from "@/lib/desktop/flag";
import { useCollectionNames } from "@/hooks/use-collection-names";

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

export function useCalendarShell({ linkSegments: routeSegments, surface = "calendar" }: CalendarAppProps) {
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
  // An admin gets an entry for each one that is off, leading to its switch.
  const canTurnOnScheduling = useStalwartAdmin(!IS_DESKTOP_BUILD && !demoMode && !(meetingPollsEnabled && bookingPagesEnabled));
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
  const { client, isAuthenticated, logout, switchAccount, activeAccountId, isLoading: authLoading } = useAuthStore();
  // A .ics opened from the OS (lib/launch-handoff.ts). The standard page that
  // renders while the Pro shell takes over leaves it for the Pro one. A demo
  // has no import.
  const launchedFile = useHandoffFiles("calendar", isAuthenticated && !!client && !demoMode && (isEmbedded || !proInterfaceActive));
  const { quota, isPushConnected } = useEmailStore();

  return {
    tasksSurface, linkSegments, shownName, router, t, printOff, describeError, tSidebar, tOffline,
    appName, skeletonLabels, bookingOpen, setBookingOpen, demoMode, meetingPollsEnabled,
    bookingPagesEnabled, canTurnOnScheduling, pollsOpen, setPollsOpen, pollSlot, canSubscribe, tDeepLink, tP2Cal,
    isMobile, isEmbedded, proInterfaceActive, mvShell, isNarrow, narrowSidebarOpen,
    setNarrowSidebarOpen, closeNarrowSidebar, showAppsModal, inlineApp, handleManageApps,
    handleInlineApp, closeInlineApp, closeAppsModal, client, isAuthenticated, logout,
    switchAccount, activeAccountId, authLoading, launchedFile, quota, isPushConnected,
  };
}
