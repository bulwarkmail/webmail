"use client";

import dynamic from "next/dynamic";
import { useEffect, useState, useSyncExternalStore } from "react";
import { isDesktopApp } from "@/lib/desktop/bridge";
import { useFirstRunStore } from "@/lib/desktop/first-run";
import { LEGACY_DB_NAME } from "@/lib/offline/legacy-db-name";
import { OFFLINE_EVICTED_KEY, useOfflineStore } from "@/lib/offline/state";
import { STORE_DB_NAME, STORE_OPENED_KEY } from "@/lib/store/client/keys";
import { HostBoundary } from "@/components/providers/host-boundary";
import { afterSignInPage } from "@/lib/sign-in-hold";
import { pluginStartWait } from "@/lib/plugin-sandbox/start-gate";
import { head as headConsent, subscribe as subscribeConsent } from "@/lib/plugin-sandbox/consent";
import { useAuthStore } from "@/stores/auth-store";
import { usePhishingReportStore } from "@/stores/phishing-report-store";
import { useQuickRuleStore } from "@/stores/quick-rule-store";
import { useSaveAsTemplateStore } from "@/stores/save-as-template-store";

/**
 * The page-wide hosts the first screen doesn't need, out of the first script.
 *
 * Each is its own chunk. The desktop app's hosts load only in the desktop app:
 * a browser has no bridge for them to talk to, so it never fetches them. The
 * others load once the page has drawn and the browser is idle: what they do
 * (an import or export running in the background, offline mode, pop-out
 * windows, dropped files, notification buttons) can't be asked for before
 * then, and on a cold start their code held up the sign-in form and the
 * first rows.
 *
 * Each sits in a boundary of its own: one that fails stops by itself, logs
 * why and shows nothing, and the rest of the app goes on.
 */

const DesktopOsHost = dynamic(() => import("@/components/desktop/desktop-os-host").then((m) => m.DesktopOsHost), { ssr: false });
const EditedFilesHost = dynamic(() => import("@/components/desktop/edited-files-host").then((m) => m.EditedFilesHost), { ssr: false });
const FilesSyncHost = dynamic(() => import("@/components/providers/files-sync-host").then((m) => m.FilesSyncHost), { ssr: false });
const FilesSyncPrompts = dynamic(() => import("@/components/files-sync/files-sync-prompts").then((m) => m.FilesSyncPrompts), { ssr: false });
const WindowMenuBar = dynamic(() => import("@/components/layout/window-menu-bar").then((m) => m.WindowMenuBar), { ssr: false });
const FirstRunHost = dynamic(() => import("@/components/desktop/first-run-host").then((m) => m.FirstRunHost), { ssr: false });
const DesktopHost = dynamic(() => import("@/components/desktop/desktop-host").then((m) => m.DesktopHost), { ssr: false });

const MailTransferHost = dynamic(() => import("@/components/mail-transfer/mail-transfer-host").then((m) => m.MailTransferHost), { ssr: false });
const OfflineHost = dynamic(() => import("@/components/offline/offline-host").then((m) => m.OfflineHost), { ssr: false });
const PopoutHost = dynamic(() => import("@/components/popout/popout-host").then((m) => m.PopoutHost), { ssr: false });
const FileDropHost = dynamic(() => import("@/components/file-drop/file-drop-host").then((m) => m.FileDropHost), { ssr: false });
const NotificationActionsHost = dynamic(() => import("@/components/providers/notification-actions-host").then((m) => m.NotificationActionsHost), { ssr: false });
const AccountArchiveRestorePrompt = dynamic(() => import("@/components/account-archive-prompt").then((m) => m.AccountArchiveRestorePrompt), { ssr: false });
const SettingsSyncOffer = dynamic(() => import("@/components/providers/settings-sync-offer").then((m) => m.SettingsSyncOffer), { ssr: false });

const CalendarAlertsRunner = dynamic(() => import("@/components/providers/calendar-alerts-runner").then((m) => m.CalendarAlertsRunner), { ssr: false });
const FreeBusyAutoShare = dynamic(() => import("@/components/calendar/free-busy-auto-share").then((m) => m.FreeBusyAutoShare), { ssr: false });
const AccountTemplateSync = dynamic(() => import("@/components/templates/account-template-sync").then((m) => m.AccountTemplateSync), { ssr: false });
const PluginDialogHost = dynamic(() => import("@/components/plugins/plugin-dialog-host").then((m) => m.PluginDialogHost), { ssr: false });
const PluginNoticeHost = dynamic(() => import("@/components/plugins/plugin-notice-host").then((m) => m.PluginNoticeHost), { ssr: false });
const PluginFileViewerHost = dynamic(() => import("@/components/plugins/plugin-file-viewer-host").then((m) => m.PluginFileViewerHost), { ssr: false });
const ExternalRecipientConfirmHost = dynamic(() => import("@/components/email/external-recipient-confirm").then((m) => m.ExternalRecipientConfirmHost), { ssr: false });
const PhishingReportHost = dynamic(() => import("@/components/email/phishing-report-host").then((m) => m.PhishingReportHost), { ssr: false });
const SaveAsTemplateHost = dynamic(() => import("@/components/templates/save-as-template-host").then((m) => m.SaveAsTemplateHost), { ssr: false });
const QuickRuleHost = dynamic(() => import("@/components/filters/quick-rule-host").then((m) => m.QuickRuleHost), { ssr: false });
const PluginConsentDialog = dynamic(() => import("@/components/plugins/plugin-consent-dialog").then((m) => m.PluginConsentDialog), { ssr: false });
const PWAInstallPrompt = dynamic(() => import("@/components/pwa-install-prompt").then((m) => m.PWAInstallPrompt), { ssr: false });
const AppUpdatePrompt = dynamic(() => import("@/components/app-update-prompt").then((m) => m.AppUpdatePrompt), { ssr: false });
const ShareSheetHost = dynamic(() => import("@/components/share-sheet-host").then((m) => m.ShareSheetHost), { ssr: false });
const PushNotificationPrompt = dynamic(() => import("@/components/push-notification-prompt").then((m) => m.PushNotificationPrompt), { ssr: false });
const ShareNotificationToaster = dynamic(() => import("@/components/layout/share-notification-toaster").then((m) => m.ShareNotificationToaster), { ssr: false });
const TeamAssignDialogHost = dynamic(() => import("@/components/team-mailboxes/team-actions").then((m) => m.TeamAssignDialogHost), { ssr: false });
const TeamMentionHost = dynamic(() => import("@/components/team-mailboxes/team-mention-host").then((m) => m.TeamMentionHost), { ssr: false });
const CalendarEventNotificationToaster = dynamic(() => import("@/components/layout/calendar-event-notification-toaster").then((m) => m.CalendarEventNotificationToaster), { ssr: false });
const DeviceWipeHost = dynamic(() => import("@/components/offline/device-wipe-host").then((m) => m.DeviceWipeHost), { ssr: false });

/** Renders its children only in the desktop app, after hydration. */
function DesktopOnly({ name, children }: { name: string; children: React.ReactNode }) {
  const [desktop, setDesktop] = useState(false);
  useEffect(() => setDesktop(isDesktopApp()), []);
  return desktop ? <HostBoundary name={name}>{children}</HostBoundary> : null;
}

// One idle wait for every deferred host on the page.
let booted = false;
const bootListeners = new Set<() => void>();
let bootScheduled = false;
const IDLE_TIMEOUT_MS = 2_000;

function scheduleBoot(): void {
  if (bootScheduled || typeof window === "undefined") return;
  bootScheduled = true;
  const done = () => {
    booted = true;
    for (const listener of bootListeners) listener();
  };
  // None of them is for the sign-in page (lib/sign-in-hold.ts). On a mail
  // route, wait until the first rows have painted too (start-gate.ts) so
  // ~40 background-host chunks never compete with the inbox load.
  afterSignInPage(() => {
    const wait = pluginStartWait();
    if (wait) {
      void wait.then(done);
      return;
    }
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(done, { timeout: IDLE_TIMEOUT_MS });
    else window.setTimeout(done, 200);
  });
}

function subscribeBoot(listener: () => void): () => void {
  bootListeners.add(listener);
  scheduleBoot();
  return () => { bootListeners.delete(listener); };
}

/** Whether the page has drawn and gone idle once since it loaded. */
export function useAfterBoot(): boolean {
  return useSyncExternalStore(subscribeBoot, () => booted, () => false);
}

/** Renders its children once the page has drawn and gone idle. */
function AfterBoot({ name, children }: { name: string; children: React.ReactNode }) {
  return useAfterBoot() ? <HostBoundary name={name}>{children}</HostBoundary> : null;
}

/** Idle wait regardless of sign-in route, for security wipe while locked. */
function useAfterIdle(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const done = () => { if (!cancelled) setReady(true); };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(done, { timeout: IDLE_TIMEOUT_MS });
      return () => { cancelled = true; window.cancelIdleCallback(id); };
    }
    const timer = window.setTimeout(done, 200);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, []);
  return ready;
}

function AfterIdle({ name, children }: { name: string; children: React.ReactNode }) {
  return useAfterIdle() ? <HostBoundary name={name}>{children}</HostBoundary> : null;
}

export function DeferredDesktopOsHost() { return <DesktopOnly name="DesktopOsHost"><DesktopOsHost /></DesktopOnly>; }
export function DeferredEditedFilesHost() { return <DesktopOnly name="EditedFilesHost"><EditedFilesHost /></DesktopOnly>; }
export function DeferredFilesSyncHost() { return <DesktopOnly name="FilesSyncHost"><FilesSyncHost /></DesktopOnly>; }
export function DeferredFilesSyncPrompts() { return <DesktopOnly name="FilesSyncPrompts"><FilesSyncPrompts /></DesktopOnly>; }
export function DeferredWindowMenuBar() { return <DesktopOnly name="WindowMenuBar"><WindowMenuBar /></DesktopOnly>; }
/** Its code comes only where the app says that something may be left to ask. */
export function DeferredFirstRunHost() { return useFirstRunStore((s) => s.phase) === "over" ? null : <DesktopOnly name="FirstRunHost"><FirstRunHost /></DesktopOnly>; }
export function DeferredDesktopHost() { return <DesktopOnly name="DesktopHost"><DesktopHost /></DesktopOnly>; }

export function DeferredMailTransferHost() { return <AfterBoot name="MailTransferHost"><MailTransferHost /></AfterBoot>; }
/** Something stored says offline mode has been used here (or the desktop app, where it's on by default). */
function offlineUsedHere(): boolean {
  if (isDesktopApp()) return true;
  const s = useOfflineStore.getState();
  if (s.enabled.length > 0 || Object.keys(s.choices).length > 0 || Object.keys(s.health).length > 0) return true;
  try {
    return localStorage.getItem(STORE_OPENED_KEY) !== null || localStorage.getItem(OFFLINE_EVICTED_KEY) !== null;
  } catch {
    return true;
  }
}

/**
 * Whether offline mode is in use in this browser: turned on for an account, or
 * data kept from it (the store, or an outbox from before the store). Turning it
 * on, here or in another tab, starts it.
 */
function useOfflineInUse(): boolean {
  const [inUse, setInUse] = useState(false);
  useEffect(() => {
    if (offlineUsedHere()) { setInUse(true); return; }
    let done = false;
    const now = () => { if (!done) { done = true; setInUse(true); } };
    const off = useOfflineStore.subscribe(() => { if (offlineUsedHere()) now(); });
    const onStorage = () => { if (offlineUsedHere()) now(); };
    window.addEventListener("storage", onStorage);
    // A database left from an earlier start; a browser that can't list them may have one.
    const listing = typeof indexedDB !== "undefined" && typeof indexedDB.databases === "function" ? indexedDB.databases() : null;
    if (listing) listing.then((dbs) => { if (dbs.some((db) => db.name === STORE_DB_NAME || db.name === LEGACY_DB_NAME)) now(); }, now);
    else if (typeof indexedDB !== "undefined") now();
    return () => { done = true; off(); window.removeEventListener("storage", onStorage); };
  }, []);
  return inUse;
}

function OfflineWhenUsed() {
  return useOfflineInUse() ? <OfflineHost /> : null;
}

export function DeferredOfflineHost() { return <AfterBoot name="OfflineHost"><OfflineWhenUsed /></AfterBoot>; }
export function DeferredPopoutHost() { return <AfterBoot name="PopoutHost"><PopoutHost /></AfterBoot>; }
export function DeferredFileDropHost() { return <AfterBoot name="FileDropHost"><FileDropHost /></AfterBoot>; }
export function DeferredNotificationActionsHost() { return <AfterBoot name="NotificationActionsHost"><NotificationActionsHost /></AfterBoot>; }
/** Settings sync with the mobile app, and the offer to keep settings chosen here that its first round replaced. */
export function DeferredSettingsSyncOffer() { return <AfterBoot name="SettingsSyncOffer"><SettingsSyncOffer /></AfterBoot>; }
/** The offer to bring back a saved account list: it waits for a sign-in and a lookup anyway. */
export function DeferredAccountArchiveRestorePrompt() { return <AfterBoot name="AccountArchiveRestorePrompt"><AccountArchiveRestorePrompt /></AfterBoot>; }

export function DeferredCalendarAlertsRunner() { return <AfterBoot name="CalendarAlertsRunner"><CalendarAlertsRunner /></AfterBoot>; }
export function DeferredFreeBusyAutoShare() { return <AfterBoot name="FreeBusyAutoShare"><FreeBusyAutoShare /></AfterBoot>; }
export function DeferredAccountTemplateSync() { return <AfterBoot name="AccountTemplateSync"><AccountTemplateSync /></AfterBoot>; }
export function DeferredPluginDialogHost() { return <AfterBoot name="PluginDialogHost"><PluginDialogHost /></AfterBoot>; }
export function DeferredPluginNoticeHost() { return <AfterBoot name="PluginNoticeHost"><PluginNoticeHost /></AfterBoot>; }
export function DeferredPluginFileViewerHost() { return <AfterBoot name="PluginFileViewerHost"><PluginFileViewerHost /></AfterBoot>; }
export function DeferredExternalRecipientConfirmHost() { return <AfterBoot name="ExternalRecipientConfirmHost"><ExternalRecipientConfirmHost /></AfterBoot>; }
export function DeferredPhishingReportHost() {
  const open = usePhishingReportStore((s) => !!s.pending);
  return open ? <HostBoundary name="PhishingReportHost"><PhishingReportHost /></HostBoundary> : null;
}
export function DeferredSaveAsTemplateHost() {
  const open = useSaveAsTemplateStore((s) => !!s.pending);
  return open ? <HostBoundary name="SaveAsTemplateHost"><SaveAsTemplateHost /></HostBoundary> : null;
}
export function DeferredQuickRuleHost() {
  const open = useQuickRuleStore((s) => !!s.editor || !!s.newFolder || !!s.trashQuestion);
  return open ? <HostBoundary name="QuickRuleHost"><QuickRuleHost /></HostBoundary> : null;
}
export function DeferredPluginConsentDialog() {
  const pending = useSyncExternalStore(subscribeConsent, headConsent, () => null);
  return pending ? <HostBoundary name="PluginConsentDialog"><PluginConsentDialog /></HostBoundary> : null;
}
export function DeferredPWAInstallPrompt() { return <AfterBoot name="PWAInstallPrompt"><PWAInstallPrompt /></AfterBoot>; }
export function DeferredAppUpdatePrompt() { return <AfterBoot name="AppUpdatePrompt"><AppUpdatePrompt /></AfterBoot>; }
export function DeferredShareSheetHost() { return <AfterBoot name="ShareSheetHost"><ShareSheetHost /></AfterBoot>; }
export function DeferredPushNotificationPrompt() { return <AfterBoot name="PushNotificationPrompt"><PushNotificationPrompt /></AfterBoot>; }
function AuthShareNotificationToaster() {
  const client = useAuthStore((s) => s.client);
  return <ShareNotificationToaster client={client} />;
}
function AuthCalendarEventNotificationToaster() {
  const client = useAuthStore((s) => s.client);
  return <CalendarEventNotificationToaster client={client} />;
}
export function DeferredMailToasters() {
  return (
    <AfterBoot name="MailToasters">
      <AuthShareNotificationToaster />
      <TeamAssignDialogHost />
      <TeamMentionHost />
      <AuthCalendarEventNotificationToaster />
    </AfterBoot>
  );
}
export function DeferredDeviceWipeHost() { return <AfterIdle name="DeviceWipeHost"><DeviceWipeHost /></AfterIdle>; }
