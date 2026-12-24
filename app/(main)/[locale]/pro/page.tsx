"use client";

import { useEffect, useMemo, useRef, useState, type ComponentType, type DragEvent } from "react";
import { shortcutKey } from "@/lib/keyboard";
import { useTranslations } from "next-intl";
import { NavigationRail } from "@/components/layout/navigation-rail";
import { type RailItemId } from "@/components/layout/navigation-rail/rail-items";
import { KeyboardShortcutsModal } from "@/components/keyboard-shortcuts-modal";
import { SidebarAppsModal } from "@/components/layout/sidebar-apps-modal";
import { InlineAppView } from "@/components/layout/inline-app-view";
import { useSidebarApps } from "@/hooks/use-sidebar-apps";
import { useAuthStore } from "@/stores/auth-store";
import { redirectToLogin } from "@/stores/auth/login-redirect";
import { useAuthGate } from "@/hooks/use-auth-gate";
import { useEmailStore } from "@/stores/email-store";
import { useSettingsStore } from "@/stores/settings-store";
import { usePolicyStore } from "@/stores/policy-store";
import { toast } from "@/stores/toast-store";
import { flushComposers } from "@/lib/compose-flush-registry";
import { atLeast, PHONE_BELOW, useDeviceDetection } from "@/hooks/use-media-query";
import { EmbeddedContext } from "@/hooks/use-is-embedded";
import { OrgAnnouncement } from "@/components/org/org-announcement";
import { PolicyMissingNotice } from "@/components/org/policy-missing-notice";
import { ImpersonationReturnBar } from "@/components/impersonation/impersonation-return-bar";
import { useDeepLinkUrl } from "@/hooks/use-deep-link-url";
import { useProHistory } from "@/hooks/use-pro-history";
import { useDesktopCommands } from "@/lib/desktop/commands";
import { appPath, buildMailPath } from "@/lib/deep-links";
import { GlobalSearchPalette } from "@/components/global-search/global-search-palette";
import { SearchTabBody } from "@/components/global-search/search-tab-body";
import { useGlobalSearchStore } from "@/stores/global-search-store";
import { ProTabBar } from "@/components/pro/pro-tab-bar";
import { ProTabBodies } from "@/components/pro/pro-tab-bodies";
import { droppedEmailTabs, droppedFolderTab, emailTabPath, mailTabPath, standardPathLeavingPro } from "@/components/pro/pro-tab-address";
import { tabLogin } from "@/components/pro/pro-tab-login";
import { EMAIL_SOURCES_DRAG_MIME, parseEmailSourcesPayload, type EmailDragSource } from "@/lib/email-drag-payload";
import {
  PRO_TAB_DRAG_MIME,
  MAILBOX_DRAG_MIME,
  dragKindFromTypes,
  parseMailboxDragPayload,
  resolveBodyDropTarget,
  type BodyDropTarget,
  type MailboxDragPayload,
} from "@/components/pro/pro-shell-drop";
import { handOffComposeTab, useProTabStore, type ProTab, type ProTabKind, type ProPaneId, type ProSplitSide } from "@/stores/pro-tab-store";
import { useRouter } from "@/i18n/navigation";
import { cn } from "@/lib/cn";
import { getPathPrefix } from "@/lib/browser-navigation";
import { onOpenEmail, proEmailTabOpener } from "@/lib/plugin-sandbox/open-email";
import { ProSkeleton } from "@/components/boot-skeleton/pro-skeleton";
import { useSkeletonLabels } from "@/components/boot-skeleton/use-skeleton-labels";

import { MailApp } from "@/components/mail/mail-app";
import { CalendarApp } from "@/components/calendar/calendar-app";
import { ContactsApp } from "@/components/contacts/contacts-app";
import { FilesApp } from "@/components/files/files-app";
import { SettingsApp } from "@/components/settings/settings-app";
import { ProComposeTabBody } from "@/components/pro/pro-compose-tab-body";
import { ProEmailTabBody } from "@/components/pro/pro-email-tab-body";
import { ProFolderTabBody } from "@/components/pro/pro-folder-tab-body";

// Pro runs wherever the desktop layout does, the compact one included.
const DESKTOP_MIN_WIDTH = PHONE_BELOW;

/** How long leaving the shell waits for the open composers to save. */
const LEAVE_FLUSH_MS = 5000;

// Each surface renders the same component the standard routes do. Deep links
// reach them through the handoff ProInterfaceRedirect parks (#733), not as
// props - Pro tabs have no route of their own.
// The Tasks app is the calendar's task surface (#1698).
function TasksApp() {
  return <CalendarApp surface="tasks" />;
}

const APP_TAB_COMPONENTS: Partial<Record<ProTabKind, ComponentType>> = {
  mail: MailApp,
  calendar: CalendarApp,
  tasks: TasksApp,
  contacts: ContactsApp,
  files: FilesApp,
  settings: SettingsApp,
};

function renderTabBody(tab: ProTab): React.ReactNode {
  if (tab.kind === 'compose' && (tab.composeData || tab.draft)) {
    return <ProComposeTabBody tabId={tab.id} data={tab.composeData} draft={tab.draft} />;
  }
  if (tab.kind === 'email' && tab.emailData) {
    return <ProEmailTabBody tabId={tab.id} data={tab.emailData} />;
  }
  if (tab.kind === 'folder' && tab.folderData) {
    return <ProFolderTabBody tabId={tab.id} data={tab.folderData} />;
  }
  if (tab.kind === 'search' && tab.searchData) {
    return <SearchTabBody tabId={tab.id} data={tab.searchData} />;
  }
  const Component = APP_TAB_COMPONENTS[tab.kind];
  return Component ? <Component /> : null;
}

/** How many messages one drop opens. */
const MAX_DROPPED = 10;

/**
 * Open dragged emails as Pro tabs in `pane`. A single email reuses the
 * shared reader tab (so repeated drags/double-clicks drive one tab); a
 * multi-selection opens one tab per message, up to MAX_DROPPED so a stray
 * select-all drag can't explode the tab strip. `onCut` hears when that left some out.
 */
function openDroppedEmails(
  sources: EmailDragSource[],
  pane: ProPaneId,
  side: ProSplitSide | undefined,
  fallbackTitle: string,
  onCut: (opened: number, total: number) => void,
) {
  const { setSplitSide, openEmailTab } = useProTabStore.getState();
  const dropped = droppedEmailTabs(sources, fallbackTitle);
  const targets = dropped.slice(0, MAX_DROPPED);
  if (targets.length === 0) return;
  if (dropped.length > targets.length) onCut(targets.length, dropped.length);
  if (side) setSplitSide(side);
  const reuseReader = targets.length === 1;
  for (const data of targets) openEmailTab(data, { pane, reuseReader });
}

/** Open a dragged sidebar folder as a folder tab in `pane`. */
function openDroppedFolder(
  payload: MailboxDragPayload,
  pane: ProPaneId,
  side: ProSplitSide | undefined,
) {
  const { setSplitSide, openFolderTab } = useProTabStore.getState();
  // With its login named, the active one's too (droppedFolderTab).
  const data = droppedFolderTab(payload);
  if (!data) return;
  if (side) setSplitSide(side);
  openFolderTab(data, { pane });
}

export default function ProHome() {
  const t = useTranslations();
  const { label: skeletonLabel } = useSkeletonLabels();
  const { isMobile, isDesktop } = useDeviceDetection();
  const router = useRouter();

  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const {
    showAppsModal,
    inlineApp,
    handleManageApps,
    handleInlineApp,
    closeInlineApp,
    closeAppsModal,
  } = useSidebarApps();

  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const client = useAuthStore((s) => s.client);
  const logout = useAuthStore((s) => s.logout);
  const authLoading = useAuthStore((s) => s.isLoading);
  const quota = useEmailStore((s) => s.quota);
  const isPushConnected = useEmailStore((s) => s.isPushConnected);
  const proInterface = useSettingsStore((s) => s.proInterface);

  const tabs = useProTabStore((s) => s.tabs);
  const activeMainTabId = useProTabStore((s) => s.activeTabId);
  const activeSplitTabId = useProTabStore((s) => s.activeSplitTabId);
  const focusedPaneId = useProTabStore((s) => s.focusedPaneId);
  const splitSide = useProTabStore((s) => s.splitSide);
  const loadedTabIds = useProTabStore((s) => s.loadedTabIds);
  const openTab = useProTabStore((s) => s.openTab);
  const requestCloseTab = useProTabStore((s) => s.requestCloseTab);
  const setActiveTab = useProTabStore((s) => s.setActiveTab);
  const setFocusedPane = useProTabStore((s) => s.setFocusedPane);
  const moveTabToPane = useProTabStore((s) => s.moveTabToPane);

  /** The shell has been on screen: see the gate above its markup. */
  const shownRef = useRef(false);
  /** Tab id currently being dragged from either strip, if any. */
  const [draggedTabId, setDraggedTabId] = useState<string | null>(null);
  const [bodyDropTarget, setBodyDropTarget] = useState<BodyDropTarget>(null);

  const initialCheckDone = useAuthGate(redirectToLogin);
  const tUnsaved = useTranslations('session_limits');
  const leavingRef = useRef(false);

  useEffect(() => {
    if (!initialCheckDone || typeof window === "undefined") return;
    // Pro is desktop-only, and only used when the user has explicitly
    // enabled it. If either precondition stops holding, hand the user back
    // to the standard shell - on the surface they were just using, so
    // switching Pro off from Settings lands back in Settings rather than
    // on the mail list. Read imperatively: the focused tab must not retrigger
    // this effect, it only matters at the moment a precondition flips.
    if (isMobile || !proInterface) {
      const { tabs: allTabs, focusedPaneId: pane, activeTabId, activeSplitTabId } = useProTabStore.getState();
      const focusedId = pane === 'split' ? activeSplitTabId : activeTabId;
      const kind = allTabs.find((tab) => tab.id === focusedId)?.kind;
      const surface = kind === 'calendar' || kind === 'tasks' || kind === 'contacts' || kind === 'files' || kind === 'settings'
        ? `/${kind}`
        : '/';
      // The composers go with the shell. They save first, all of them, and the shell
      // stays on screen until they have (see `shown` below).
      const leave = (go: () => void, stay?: () => void) => {
        if (leavingRef.current) return;
        leavingRef.current = true;
        void flushComposers(LEAVE_FLUSH_MS).then((result) => {
          leavingRef.current = false;
          if (result.failed > 0 || result.timedOut) {
            toast.error(tUnsaved('drafts_not_saved'));
            if (stay) {
              stay();
              return;
            }
          }
          go();
        });
      };
      if (!proInterface) {
        const locked = usePolicyStore.getState().isSettingLocked('proInterface');
        leave(
          () => window.location.replace(standardPathLeavingPro(kind, `${getPathPrefix()}${surface}`)),
          // Its text is nowhere else: Pro stays on. Not against a policy, which decides.
          locked ? undefined : () => useSettingsStore.getState().updateSetting('proInterface', true),
        );
        return;
      }
      // The flags come from a store that a standard page may have left behind
      // from before the window widened: arriving here from there is no reason
      // to go straight back. The window itself says.
      if (window.matchMedia(atLeast(DESKTOP_MIN_WIDTH)).matches) return;
      // A narrower window (snapped to half a screen, say) is no reason to
      // reload: compose tabs live in memory, and they come back when the window
      // widens again. The one in front goes along to the standard composer.
      leave(() => {
        // Wide again meanwhile: nothing to leave for.
        if (window.matchMedia(atLeast(DESKTOP_MIN_WIDTH)).matches) return;
        if (kind === 'compose' && focusedId) handOffComposeTab(focusedId);
        router.replace(surface);
      });
    }
    // tUnsaved is stable per locale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCheckDone, isMobile, proInterface, router]);

  const mainTabs = useMemo(() => tabs.filter((t) => t.paneId === 'main'), [tabs]);
  const splitTabs = useMemo(() => tabs.filter((t) => t.paneId === 'split'), [tabs]);
  const isSplit = splitTabs.length > 0;

  const focusedActiveTab = useMemo(() => {
    const id = focusedPaneId === 'main' ? activeMainTabId : activeSplitTabId;
    return tabs.find((t) => t.id === id) ?? null;
  }, [tabs, focusedPaneId, activeMainTabId, activeSplitTabId]);

  // ---- Address bar: reflect the focused tab's permalink ----
  // Mail-family tabs are reflected here (MailApp's own URL machinery is
  // suppressed when embedded); calendar/contacts/files/settings write their
  // own, more precise paths via useDeepLinkUrl gated on ProTabFocusContext.
  // replaceState only, and ProInterfaceRedirect doesn't observe it - a reload
  // of the shown URL goes through the redirect's handoff and restores the view.
  // A message is named with its login and account (pro-tab-address), so a
  // reload opens that message or nothing.
  const selectedMailbox = useEmailStore((s) => s.selectedMailbox);
  const selectedEmail = useEmailStore((s) => s.selectedEmail);
  const viewingAccountId = useEmailStore((s) => s.viewingAccountId);
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const mailboxes = useEmailStore((s) => s.mailboxes);
  const accountMailboxes = useEmailStore((s) => s.accountMailboxes);
  const reflectedPath = useMemo(() => {
    if (!isAuthenticated || !client || !focusedActiveTab) return null;
    switch (focusedActiveTab.kind) {
      case 'mail':
        return appPath(mailTabPath(selectedMailbox || null, selectedEmail, mailboxes));
      case 'email':
        return focusedActiveTab.emailData ? appPath(emailTabPath(focusedActiveTab.emailData)) : null;
      case 'folder': {
        const data = focusedActiveTab.folderData;
        if (!data) return null;
        // The folder's login: the store's own list while it is the active
        // one, else the list kept for it. A tab that names none and has
        // several logins to choose from has no address of its own.
        const login = tabLogin(data.accountId);
        if (!login) return appPath('/pro');
        const list = login === activeAccountId ? mailboxes : accountMailboxes[login] ?? [];
        return appPath(buildMailPath({ mailboxId: data.mailboxId, emailId: null, threadId: null, loginId: login }, list));
      }
      case 'compose':
      case 'search':
        // Neither a draft nor a search-results tab has a permalink - fall
        // back to the shell's own route so the bar never shows a message the
        // user is no longer looking at.
        return appPath('/pro');
      default:
        return null;
    }
    // viewingAccountId and activeAccountId: the login an open message is named with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, client, focusedActiveTab, selectedMailbox, selectedEmail, viewingAccountId, activeAccountId, mailboxes, accountMailboxes]);
  useDeepLinkUrl(reflectedPath);
  useProHistory(isAuthenticated && !!client && isDesktop);

  // File > Close in the desktop app (Ctrl+W): the tab in front. The fixed Mail tab stays.
  // Said only while there are other tabs: with Mail alone the app closes the window.
  useDesktopCommands({
    'file.close': () => { if (focusedActiveTab?.closeable) requestCloseTab(focusedActiveTab.id); },
  }, { 'file.close': true }, isAuthenticated && tabs.length > 1);

  // Global search shortcuts: Ctrl/⌘+K toggles the palette, Ctrl+Shift+F
  // opens it (features doc §"Focus global search"). Window-level so they fire
  // from inside inputs; shortcutKey keeps them on non-Latin layouts. Not when
  // something closer took the key: Ctrl+K in the composer's text is Insert link.
  useEffect(() => {
    const onSearchShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (shortcutKey(event) === 'k' && !event.shiftKey) {
        event.preventDefault();
        useGlobalSearchStore.getState().togglePalette();
      } else if (shortcutKey(event) === 'f' && event.shiftKey) {
        event.preventDefault();
        useGlobalSearchStore.getState().openPalette();
      }
    };
    window.addEventListener('keydown', onSearchShortcut);
    return () => window.removeEventListener('keydown', onSearchShortcut);
  }, []);

  // A plugin opening a message (api.ui.openEmail) gets an email tab, as a
  // message link does here: the mail tab stays mounted while hidden, so its
  // reader is not one the user would see.
  const loadingTitle = t('common.loading');
  useEffect(() => onOpenEmail(proEmailTabOpener(loadingTitle)), [loadingTitle]);

  const handleRailNavigate = (itemId: RailItemId) => {
    openTab(itemId);
    return true;
  };

  const railActiveItemId: RailItemId | null =
    focusedActiveTab && (
      focusedActiveTab.kind === 'mail' || focusedActiveTab.kind === 'calendar' || focusedActiveTab.kind === 'tasks'
      || focusedActiveTab.kind === 'contacts' || focusedActiveTab.kind === 'files'
      || focusedActiveTab.kind === 'settings'
    ) ? focusedActiveTab.kind : null;

  // ---- Body-level drop targets (tab drags and email drags) ----

  const emailFallbackTitle = t('email_composer.new_message');
  const sayCut = (opened: number, total: number) => toast.info(t('pro_tabs.opened_some', { opened, total }));

  const resolveTargetForEvent = (e: DragEvent<HTMLDivElement>): BodyDropTarget => {
    const kind = dragKindFromTypes(e.dataTransfer.types);
    if (!kind) return null;
    const rect = e.currentTarget.getBoundingClientRect();
    const xFrac = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
    return resolveBodyDropTarget({
      xFrac,
      isSplit,
      splitSide,
      kind,
      // A tab can only create a split if another tab stays behind; emails
      // and folders always can (their source surface keeps existing).
      canCreateSplit: kind === 'tab' ? tabs.length > 1 : true,
      draggedTabPane: kind === 'tab'
        ? (tabs.find((t) => t.id === draggedTabId)?.paneId ?? null)
        : null,
    });
  };

  const sameTarget = (a: BodyDropTarget, b: BodyDropTarget) =>
    a === b || (!!a && !!b && a.type === b.type && a.side === b.side
      && (a.type !== 'pane' || b.type !== 'pane' || a.pane === b.pane));

  const handleBodyDragOver = (e: DragEvent<HTMLDivElement>) => {
    // Something inside the pane (a folder drop target, a tab strip) already
    // claimed this position - stand down so we never double-handle.
    if (e.defaultPrevented) {
      if (bodyDropTarget) setBodyDropTarget(null);
      return;
    }
    const kind = dragKindFromTypes(e.dataTransfer.types);
    if (!kind) return;
    const target = resolveTargetForEvent(e);
    if (!target) {
      // Not calling preventDefault leaves the browser's no-drop feedback in
      // place - an illegal drop is visibly illegal, never a silent no-op.
      if (bodyDropTarget) setBodyDropTarget(null);
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = kind === 'tab' ? 'move' : 'copy';
    setBodyDropTarget((prev) => (sameTarget(prev, target) ? prev : target));
  };

  const handleBodyDragLeave = (e: DragEvent<HTMLDivElement>) => {
    const next = e.relatedTarget as Node | null;
    if (next && e.currentTarget.contains(next)) return;
    setBodyDropTarget(null);
  };

  const handleBodyDrop = (e: DragEvent<HTMLDivElement>) => {
    setBodyDropTarget(null);
    if (e.defaultPrevented) return;
    const kind = dragKindFromTypes(e.dataTransfer.types);
    if (!kind) return;
    const target = resolveTargetForEvent(e);
    setDraggedTabId(null);
    // Also with nowhere to put it: a field under the pointer would take the text
    // a message row carries.
    e.preventDefault();
    if (!target) return;

    if (kind === 'tab') {
      const draggedId = e.dataTransfer.getData(PRO_TAB_DRAG_MIME);
      if (!draggedId) return;
      if (target.type === 'create-split') {
        moveTabToPane(draggedId, 'split', { side: target.side });
      } else {
        moveTabToPane(draggedId, target.pane);
      }
      return;
    }

    if (kind === 'folder') {
      const payload = parseMailboxDragPayload(e.dataTransfer.getData(MAILBOX_DRAG_MIME));
      if (!payload) return;
      if (target.type === 'create-split') {
        openDroppedFolder(payload, 'split', target.side);
      } else {
        openDroppedFolder(payload, target.pane, undefined);
      }
      return;
    }

    const sources = parseEmailSourcesPayload(e.dataTransfer.getData(EMAIL_SOURCES_DRAG_MIME));
    if (sources.length === 0) return;
    if (target.type === 'create-split') {
      openDroppedEmails(sources, 'split', target.side, emailFallbackTitle, sayCut);
    } else {
      openDroppedEmails(sources, target.pane, undefined, emailFallbackTitle, sayCut);
    }
  };

  // A tab being dragged is the shell's business wherever it goes, except onto
  // a tab strip: no surface takes tabs, and many drop handlers (settings rows,
  // address books, calendar days) stop or claim whatever crosses them. So the
  // shell answers on the way down, before they see it. Messages and folders
  // stay on the way up: a folder row in a pane is a real target for those.
  const isTabDragOffStrip = (e: DragEvent<HTMLDivElement>) =>
    dragKindFromTypes(e.dataTransfer.types) === 'tab'
    && !(e.target instanceof Element && e.target.closest('[data-pane-strip]'));

  const handleBodyDragOverCapture = (e: DragEvent<HTMLDivElement>) => {
    if (!isTabDragOffStrip(e)) return;
    e.stopPropagation();
    handleBodyDragOver(e);
  };

  const handleBodyDropCapture = (e: DragEvent<HTMLDivElement>) => {
    if (!isTabDragOffStrip(e)) return;
    e.stopPropagation();
    handleBodyDrop(e);
  };

  // Until the session is up: the same skeleton the server drew, so hydration
  // matches and nothing moves. Below desktop width the effect above is about
  // to send the visitor to the standard page; keep the skeleton up meanwhile
  // rather than a blank page.
  // Once it has been up it stays until that page takes over: its composers save meanwhile.
  if (!initialCheckDone || authLoading || !isAuthenticated || !client || (!isDesktop && !shownRef.current)) {
    return <ProSkeleton label={skeletonLabel} />;
  }
  shownRef.current = true;

  // Each pane has its own tab strip above its half of the bodies, so a tab
  // visibly belongs to the pane beneath it and clicking a tab only ever
  // changes that pane. The bodies are one list for both panes (ProTabBodies).
  const renderStrip = (paneId: ProPaneId) => (
    <ProTabBar
      key={`strip-${paneId}`}
      className="flex-1 basis-0 min-w-0"
      paneId={paneId}
      tabs={paneId === 'main' ? mainTabs : splitTabs}
      activeTabId={paneId === 'main' ? activeMainTabId : activeSplitTabId}
      isFocused={focusedPaneId === paneId}
      onActivate={setActiveTab}
      onClose={requestCloseTab}
      onDragStateChange={(dragging, tabId) => setDraggedTabId(dragging ? tabId : null)}
      onEmailDrop={(sources) => openDroppedEmails(sources, paneId, undefined, emailFallbackTitle, sayCut)}
      onFolderDrop={(payload) => openDroppedFolder(payload, paneId, undefined)}
    />
  );

  // Drop-zone overlay: a half-body preview of where the dragged tab/email
  // would land, driven by the same resolver that performs the drop.
  const dropZone = bodyDropTarget ? <DropZone side={bodyDropTarget.side} /> : null;

  return (
    <EmbeddedContext.Provider value={true}>
      {/* data-pro-shell: a page skeleton inside a pane draws its own frame, not the Pro one. */}
      <div data-pro-shell="" className="flex flex-col h-dvh bg-background overflow-hidden pt-[var(--app-top-inset)]">
        {/* Once for the whole shell: email and folder tabs have no app strip, and split panes would show it twice. */}
        <OrgAnnouncement />
        <PolicyMissingNotice />
        <ImpersonationReturnBar />
        <div className="flex flex-1 overflow-hidden">
          {/* Leftmost Navigation Rail - identical to the standard layout */}
          <div
            className="w-14 bg-secondary flex flex-col flex-shrink-0"
            style={{ borderInlineEnd: '1px solid rgba(128, 128, 128, 0.3)' }}
          >
            <NavigationRail
              collapsed
              quota={quota}
              isPushConnected={isPushConnected}
              onLogout={logout}
              onShowShortcuts={() => setShowShortcutsModal(true)}
              onManageApps={handleManageApps}
              onInlineApp={handleInlineApp}
              onCloseInlineApp={closeInlineApp}
              activeAppId={inlineApp?.id ?? null}
              onNavigate={handleRailNavigate}
              activeItemId={railActiveItemId}
              onOpenSearch={() => useGlobalSearchStore.getState().openPalette()}
            />
          </div>

          {inlineApp && (
            <InlineAppView
              app={inlineApp}
              onClose={closeInlineApp}
              className="flex-1"
            />
          )}

          {/* Under an open sidebar app the tabs stay as they are, only out of sight: unmounted,
              they lost their scroll position, selection and unsaved fields. The split's side and
              the drop zones are physical (left, right), so the row must not flip in RTL: a drop
              on the right went left. */}
            <div
              className={cn("relative flex flex-col flex-1 overflow-hidden min-w-0", inlineApp && "hidden")}
              onDragOverCapture={handleBodyDragOverCapture}
              onDropCapture={handleBodyDropCapture}
              onDragOver={handleBodyDragOver}
              onDragLeave={handleBodyDragLeave}
              onDrop={handleBodyDrop}
            >
              <div className="flex flex-row rtl:flex-row-reverse flex-shrink-0">
                {isSplit
                  ? (splitSide === 'left'
                      ? <>{renderStrip('split')}{renderStrip('main')}</>
                      : <>{renderStrip('main')}{renderStrip('split')}</>)
                  : renderStrip('main')}
              </div>
              <ProTabBodies
                tabs={tabs}
                activeTabId={activeMainTabId}
                activeSplitTabId={activeSplitTabId}
                focusedPaneId={focusedPaneId}
                splitSide={splitSide}
                loadedTabIds={loadedTabIds}
                covered={!!inlineApp}
                onPaneFocus={setFocusedPane}
                renderBody={renderTabBody}
              />
              {isSplit && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2"
                  style={{ borderLeft: '1px solid rgba(128, 128, 128, 0.3)' }}
                />
              )}

              {dropZone}
            </div>
        </div>

        <GlobalSearchPalette />

        <KeyboardShortcutsModal
          isOpen={showShortcutsModal}
          onClose={() => setShowShortcutsModal(false)}
        />
        {showAppsModal && (
          <SidebarAppsModal isOpen={showAppsModal} onClose={closeAppsModal} />
        )}
      </div>
    </EmbeddedContext.Provider>
  );
}

function DropZone({ side }: { side: 'left' | 'right' }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute top-0 bottom-0 w-1/2 z-10",
        "bg-primary/15 ring-2 ring-primary/40 ring-inset",
        side === 'left' ? "left-0" : "right-0",
      )}
    />
  );
}
