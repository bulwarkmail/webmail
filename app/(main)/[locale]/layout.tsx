import { notFound } from "next/navigation";
import { AppLockGate } from "@/components/app-lock/app-lock-gate";
import { IntlProvider } from "@/components/providers/intl-provider";
import { loadCatalog, loadFirstScreenCatalog } from "@/i18n/catalog";
import { FIRST_SCREEN_SURFACES } from "@/i18n/first-screen";
import { surfaceFromPath } from "@/lib/boot-skeleton/surfaces";
import { headers } from "next/headers";
import { ThemeProvider } from "@/components/providers/theme-provider";
import { CalendarAlertProvider } from "@/components/providers/calendar-alert-provider";
import { InboxCountsHost } from "@/components/providers/inbox-counts-host";
import { PushBindingsHost } from "@/components/providers/push-bindings-host";
import { EmbeddedBridgeProvider } from "@/components/providers/embedded-bridge-provider";
import { RateLimitToastProvider } from "@/components/providers/rate-limit-toast-provider";
import { TourProvider } from "@/components/tour/tour-provider";
import { ProtocolLaunchHandlerProvider } from "@/components/protocol/protocol-launch-handler-provider";
import { ProInterfaceRedirect } from "@/components/pro/pro-interface-redirect";
import { StartAppRedirect } from "@/components/layout/start-app-redirect";
import { ImpersonationReconciler } from "@/components/impersonation/impersonation-reconciler";
import { PluginPageNavigator } from "@/components/plugins/plugin-page-navigator";
import { PaneCycleHost } from "@/components/layout/pane-cycle";
import { FindInMessageHost } from "@/components/email/find-in-message";
import { SidebarAppFramesHost } from "@/components/layout/sidebar-app-frames-host";
import { FocusRescueHost } from "@/components/layout/focus-rescue";
import { NavigationProgress } from "@/components/layout/navigation-progress";
import { LazyDocumentHost } from "@/components/documents/lazy-document-host";
import { CommandPaletteHost } from "@/components/command-palette/command-palette";
import { AccountShortcutsHost } from "@/components/layout/account-shortcuts";
import { PluginConnectDialog } from "@/components/plugins/plugin-connect-dialog";
import { PluginAppEvents } from "@/components/providers/plugin-app-events";
import { PluginOAuthCallbackListener } from "@/components/providers/plugin-oauth-callback-listener";
import { DevicePolicyHost } from "@/components/device/device-policy-host";
import { SessionTimeoutGuard } from "@/components/session/session-timeout-guard";
import { PushPromptProvider } from "@/components/push-prompt-slot";
import { MainWindowOnly } from "@/components/popout/main-window-only";
import { UnsavedDraftsGate } from "@/components/session/unsaved-drafts-gate";
import { WindowSyncHost } from "@/components/popout/window-sync-host";
import { AccessibilityQuickPanelHost } from "@/components/accessibility/accessibility-quick-panel";
import {
  DeferredAccountArchiveRestorePrompt,
  DeferredAccountTemplateSync,
  DeferredOwnTagSync,
  DeferredAppUpdatePrompt,
  DeferredCalendarAlertsRunner,
  DeferredDesktopHost,
  DeferredDesktopOsHost,
  DeferredDeviceWipeHost as DeviceWipeHost,
  DeferredEditedFilesHost,
  DeferredExternalRecipientConfirmHost,
  DeferredFileDropHost,
  DeferredFilesSyncHost,
  DeferredFilesSyncPrompts,
  DeferredFirstRunHost,
  DeferredFreeBusyAutoShare,
  DeferredMailToasters,
  DeferredMailTransferHost,
  DeferredNotificationActionsHost,
  DeferredOfflineHost,
  DeferredPWAInstallPrompt,
  DeferredPhishingReportHost,
  DeferredPluginConsentDialog,
  DeferredPluginDialogHost,
  DeferredPluginFileViewerHost,
  DeferredPluginNoticeHost,
  DeferredPopoutHost,
  DeferredPushNotificationPrompt,
  DeferredQuickRuleHost,
  DeferredSaveAsTemplateHost,
  DeferredSettingsSyncOffer,
  DeferredShareSheetHost,
  DeferredWindowMenuBar,
} from "@/components/providers/deferred-hosts";
import { IS_LITE } from "@/lib/lite";
import { setRequestLocale } from "next-intl/server";
import { locales } from "@/i18n/routing";
import { generateLiteLocaleParams } from "@/lib/lite-static-params";

// The static Lite export enumerates every locale here. In the server build the
// export is `undefined`, which Next treats as absent, so the routes stay
// dynamic (lib/lite-static-params.ts).
export const generateStaticParams = generateLiteLocaleParams;

export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;

  if (!(locales as readonly string[]).includes(locale)) notFound();
  // Pins the request locale for next-intl's server helpers, which is what lets
  // the tree render without request headers (static export).
  setRequestLocale(locale);

  // Lite leaves the catalog out: a prop here is baked into every exported page
  // (the HTML and three RSC payloads per route and locale), which pushed the
  // Stalwart zip past its size limit. IntlProvider loads it as a chunk instead.
  let messages;
  // The sign-in page and the mail view get the first screen's part of the
  // catalog; IntlProvider fetches the rest after the first paint
  // (i18n/first-screen.ts). Other pages get all of it.
  let partial = false;
  if (!IS_LITE) {
    const pathname = (await headers()).get("x-pathname") || "/";
    const surface = surfaceFromPath(pathname, locales);
    partial = surface !== null && FIRST_SCREEN_SURFACES.has(surface);
    try {
      messages = partial ? await loadFirstScreenCatalog(locale, pathname) : await loadCatalog(locale);
    } catch {
      notFound();
    }
  }

  return (
    <IntlProvider locale={locale} messages={messages} partial={partial}>
      <AppLockGate>
      <ThemeProvider>
        <CalendarAlertProvider>
          <RateLimitToastProvider>
            <EmbeddedBridgeProvider>
              <TourProvider>
                <ProtocolLaunchHandlerProvider>
                  <ProInterfaceRedirect />
                  <StartAppRedirect />
                  <MainWindowOnly>
                    <ImpersonationReconciler />
                    <PushBindingsHost />
                    <InboxCountsHost />
                    <DeferredDesktopOsHost />
                    <UnsavedDraftsGate />
                    {!IS_LITE && <DeferredEditedFilesHost />}
                    {!IS_LITE && <DeferredFilesSyncHost />}
                    <DeferredFreeBusyAutoShare />
                    {!IS_LITE && <DeferredFirstRunHost />}
                    {!IS_LITE && <DeferredPopoutHost />}
                    {!IS_LITE && <DeferredFilesSyncPrompts />}
                  </MainWindowOnly>
                  {!IS_LITE && <WindowSyncHost />}
                  {!IS_LITE && <DeferredWindowMenuBar />}
                  {!IS_LITE && <DeferredDesktopHost />}
                  <SessionTimeoutGuard />
                  <NavigationProgress />
                  <DeferredAccountTemplateSync />
                  <DeferredOwnTagSync />
                  <DeferredCalendarAlertsRunner />
                  <PushPromptProvider>{children}</PushPromptProvider>
                  {/* After the page, so the open app's frame lies over its pane. */}
                  <MainWindowOnly>
                    <SidebarAppFramesHost />
                  </MainWindowOnly>
                  {/* In every window: a document has one of its own, and a message's opens from its window. */}
                  {!IS_LITE && <LazyDocumentHost />}
                  <DeferredFileDropHost />
                  <DeferredPluginDialogHost />
                  <DeferredPluginNoticeHost />
                  {/* After PluginDialogHost: a file a plugin opens from its dialog has the
                      dialog's z-index and is painted over it by coming later. */}
                  {!IS_LITE && <DeferredPluginFileViewerHost />}
                  <DeferredExternalRecipientConfirmHost />
                  <DeferredPhishingReportHost />
                  <DeferredSaveAsTemplateHost />
                  <MainWindowOnly>
                    <CommandPaletteHost />
                    <AccountShortcutsHost />
                  </MainWindowOnly>
                  <AccessibilityQuickPanelHost />
                  <PaneCycleHost />
                  <FindInMessageHost />
                  <FocusRescueHost />
                  <PluginConnectDialog />
                  <DeferredQuickRuleHost />
                  <DeferredMailTransferHost />
                  <DeferredPluginConsentDialog />
                  <PluginOAuthCallbackListener />
                  <PluginAppEvents />
                  <MainWindowOnly>
                    <PluginPageNavigator />
                    <DeferredPWAInstallPrompt />
                    <DeferredAppUpdatePrompt />
                    <DeferredMailToasters />
                  </MainWindowOnly>
                  {/* Offline mode isn't in Lite (no service worker there). */}
                  {!IS_LITE && <DeferredOfflineHost />}
                  {!IS_LITE && <DeferredNotificationActionsHost />}
                  <DevicePolicyHost />
                  <DeferredShareSheetHost />
                  <MainWindowOnly>
                    <DeferredPushNotificationPrompt />
                    {/* Lite is a static bundle: no server keeps an archive there. */}
                    {!IS_LITE && <DeferredAccountArchiveRestorePrompt />}
                    <DeferredSettingsSyncOffer />
                  </MainWindowOnly>
                </ProtocolLaunchHandlerProvider>
              </TourProvider>
            </EmbeddedBridgeProvider>
          </RateLimitToastProvider>
        </CalendarAlertProvider>
      </ThemeProvider>
      </AppLockGate>
      {/* Beside the gate, not under it: a stolen device at the lock screen still has to hear a wipe. */}
      {!IS_LITE && <DeviceWipeHost />}
    </IntlProvider>
  );
}
