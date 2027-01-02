"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type DragEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import { useRouter as useNextRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { NavigationRail } from "@/components/layout/navigation-rail";
import { type RailItemId } from "@/components/layout/navigation-rail/rail-items";
import { KeyboardShortcutsModal } from "@/components/keyboard-shortcuts-modal";
import { SidebarAppsModal } from "@/components/layout/sidebar-apps-modal";
import { useSidebarApps } from "@/hooks/use-sidebar-apps";
import { useAuthStore } from "@/stores/auth-store";
import { redirectToLogin } from "@/stores/auth/login-redirect";
import { useAuthGate } from "@/hooks/use-auth-gate";
import { useEmailStore } from "@/stores/email-store";
import { useSettingsStore } from "@/stores/settings-store";
import { usePolicyStore } from "@/stores/policy-store";
import { toast } from "@/stores/toast-store";
import { flushComposers } from "@/lib/compose-flush-registry";
import { usePaneBox } from '@/hooks/use-pane-box';
import { useWindowRowHeight } from '@/hooks/use-window-row-height';
import { atLeast, PHONE_BELOW, useDeviceDetection } from "@/hooks/use-media-query";
import { EmbeddedContext } from "@/hooks/use-is-embedded";
import { PushPromptSlot } from "@/components/push-prompt-slot";
import { OrgAnnouncement } from "@/components/org/org-announcement";
import { PolicyMissingNotice } from "@/components/org/policy-missing-notice";
import { ImpersonationReturnBar } from "@/components/impersonation/impersonation-return-bar";
import { useDeepLinkUrl } from "@/hooks/use-deep-link-url";
import { useProHistory } from "@/hooks/use-pro-history";
import { openInMailTab, useProMailPlaceStore } from "@/stores/pro-mail-place-store";
import { useProTabLogins } from "@/hooks/use-pro-tab-logins";
import { useProTabAnnouncements, useProTabKeys } from "@/hooks/use-pro-tab-keys";
import { ResizeHandle } from "@/components/layout/resize-handle";
import { appPath, matchSurface } from "@/lib/deep-links";
import { setPendingDeepLink } from "@/lib/deep-link-handoff";
import { onPageClose, onPageNavigation } from "@/lib/plugin-sandbox/page-navigation";
import { findPage } from "@/lib/plugin-sandbox/pages";
import { pluginPageHref, pluginPageOf } from "@/hooks/use-plugin-pages";
import { SearchTabBody } from "@/components/global-search/search-tab-body";
import { useGlobalSearchStore } from "@/stores/global-search-store";
import { ProTabBar } from "@/components/pro/pro-tab-bar";
import { ProTabBodies, paneStyle } from "@/components/pro/pro-tab-bodies";
import { droppedEmailTabs, droppedFolderTab, emailTabPath, folderTabPath, mailTabPath, noteTabPlace, standardPathLeavingPro } from "@/components/pro/pro-tab-address";
import { EMAIL_SOURCES_DRAG_MIME, parseEmailSourcesPayload, type EmailDragSource } from "@/lib/email-drag-payload";
import {
  PRO_TAB_DRAG_MIME,
  MAILBOX_DRAG_MIME,
  dragKindFromTypes,
  MIDDLE_PLAY_PX,
  paneOnSide,
  parseMailboxDragPayload,
  resolveBodyDropTarget,
  type BodyDropTarget,
  type MailboxDragPayload,
} from "@/components/pro/pro-shell-drop";
import { handOffComposeTab, MIN_SPLIT_RATIO, noteTabLeft, useProTabStore, type ProTab, type ProTabKind, type ProPaneId, type ProSplitSide } from "@/stores/pro-tab-store";
import { useRouter } from "@/i18n/navigation";
import { noteProShell } from "@/lib/pro-shell";
import { ADMIN_ROOT, isAdminPanelPath } from "@/lib/admin/admin-nav";
import { openAdminTab } from "@/lib/admin/open-console";
import { onAdminSessionEnded } from "@/lib/admin/stalwart-sign-in";
import { useAdminUnsavedStore } from "@/stores/admin-unsaved-store";
import { getPathPrefix } from "@/lib/browser-navigation";
import { onOpenEmail, proEmailTabOpener } from "@/lib/plugin-sandbox/open-email";
import { ProSkeleton } from "@/components/boot-skeleton/pro-skeleton";
import { AdminSkeletonBody } from "@/components/boot-skeleton/admin-skeleton";
import { useSkeletonLabels } from "@/components/boot-skeleton/use-skeleton-labels";

import { DragDropProvider } from "@/contexts/drag-drop-context";
import { MailApp } from "@/components/mail/mail-app";
import { CalendarApp } from "@/components/calendar/calendar-app";
import { ContactsApp } from "@/components/contacts/contacts-app";
import { FilesApp } from "@/components/files/files-app";
import { SettingsApp } from "@/components/settings/settings-app";
import { ProComposeTabBody } from "@/components/pro/pro-compose-tab-body";
import { ProEmailTabBody } from "@/components/pro/pro-email-tab-body";
import { ProFolderTabBody } from "@/components/pro/pro-folder-tab-body";
import { ProDocumentTabBody } from "@/components/pro/pro-document-tab-body";
import { ProSidebarAppTabBody } from "@/components/pro/pro-sidebar-app-tab-body";
import { PluginPageApp } from "@/components/plugins/plugin-page-app";
import { MvSidePanel } from "@/components/layout/mv-side-panel";
import { MvTopBar } from "@/components/layout/mv-top-bar";
import { SidePanelToggle } from "@/components/layout/side-panel-toggle";
import { StatusBar } from "@/components/layout/status-bar";
import { TabsIntro } from "@/components/tour/tabs-intro";
import { RailUnfoldButton } from "@/components/layout/navigation-rail/rail-fold";
import { isDocumentRTL } from "@/i18n/direction";

/** How long leaving the shell waits for the open composers to save. */
const LEAVE_FLUSH_MS = 5000;

// Each surface renders the same component the standard routes do. Deep links
// reach them through the handoff ProInterfaceRedirect parks (#733), not as
// props - Pro tabs have no route of their own.
// The Tasks app is the calendar's task surface (#1698).
function TasksApp() {
  return <CalendarApp surface="tasks" />;
}

/** The app on the rail a tab belongs to: messages, folders and drafts are Mail's. */
const RAIL_ITEM_OF_TAB: Partial<Record<ProTabKind, RailItemId>> = {
  mail: 'mail',
  email: 'mail',
  folder: 'mail',
  compose: 'mail',
  calendar: 'calendar',
  tasks: 'tasks',
  contacts: 'contacts',
  files: 'files',
  settings: 'settings',
  admin: 'admin',
};

const APP_TAB_COMPONENTS: Partial<Record<ProTabKind, ComponentType>> = {
  mail: MailApp,
  calendar: CalendarApp,
  tasks: TasksApp,
  contacts: ContactsApp,
  files: FilesApp,
  settings: SettingsApp,
};

/** The admin console, a chunk of its own that loads with its tab. The Lite build has none, nor its files. */
const AdminTab = process.env.NEXT_PUBLIC_BULWARK_LITE === '1'
  ? null
  : dynamic(() => import("@/app/(main)/admin/_tab").then((m) => m.AdminTab), { loading: () => <div className="flex h-full"><AdminSkeletonBody embedded /></div> });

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
  if (tab.kind === 'document' && tab.documentData) {
    return <ProDocumentTabBody tabId={tab.id} doc={tab.documentData} />;
  }
  if (tab.kind === 'sidebar-app' && tab.appData) {
    return <ProSidebarAppTabBody tabId={tab.id} appId={tab.appData.appId} />;
  }
  if (tab.kind === 'plugin-page' && tab.pageData) {
    const { pluginId, pageId, path } = tab.pageData;
    return <PluginPageApp linkSegments={[pluginId, pageId, ...(path ? path.split('/') : [])]} />;
  }
  if (tab.kind === 'admin' && AdminTab) return <AdminTab tabId={tab.id} />;
  const Component = APP_TAB_COMPONENTS[tab.kind];
  return Component ? <Component /> : null;
}

/** How many messages one drop opens. */
const MAX_DROPPED = 10;

/**
 * Open dragged emails as Pro tabs in `pane`, one per message, up to
 * MAX_DROPPED so a stray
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
  // The first one in front, the others behind it: nothing of them loads until it is opened.
  targets.forEach((data, index) => openEmailTab(data, { pane, background: index > 0 }));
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
  // For the admin console's page, which has no locale in its address.
  const nextRouter = useNextRouter();

  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const {
    showAppsModal,
    handleManageApps,
    handleInlineApp,
    closeAppsModal,
  } = useSidebarApps({ onOpen: (app) => useProTabStore.getState().openSidebarAppTab(app.id, app.name) });

  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const client = useAuthStore((s) => s.client);
  const logout = useAuthStore((s) => s.logout);
  const authLoading = useAuthStore((s) => s.isLoading);
  const quota = useEmailStore((s) => s.quota);
  const proInterface = useSettingsStore((s) => s.proInterface);
  const topBar = useSettingsStore((s) => s.topBar);
  const statusBar = useSettingsStore((s) => s.statusBar);
  const hideSingleTab = useSettingsStore((s) => s.hideSingleTab);
  const railFolded = useSettingsStore((s) => s.railFolded);

  const tabs = useProTabStore((s) => s.tabs);
  const activeMainTabId = useProTabStore((s) => s.activeTabId);
  const activeSplitTabId = useProTabStore((s) => s.activeSplitTabId);
  const focusedPaneId = useProTabStore((s) => s.focusedPaneId);
  const splitSide = useProTabStore((s) => s.splitSide);
  const splitRatio = useProTabStore((s) => s.splitRatio);
  const loadedTabIds = useProTabStore((s) => s.loadedTabIds);
  const openTab = useProTabStore((s) => s.openTab);
  const requestCloseTab = useProTabStore((s) => s.requestCloseTab);
  const setActiveTab = useProTabStore((s) => s.setActiveTab);
  const setFocusedPane = useProTabStore((s) => s.setFocusedPane);
  const moveTabToPane = useProTabStore((s) => s.moveTabToPane);

  /** The width of both panes and where the divider was when a drag began. */
  const areaRef = useRef<HTMLElement | null>(null);
  const [attachArea, paneBox] = usePaneBox(areaRef, railFolded);
  const dividerStart = useRef({ ratio: 0.5, width: 0 });
  /** The shell has been on screen: see the gate above its markup. */
  const shownRef = useRef(false);
  /** Tab id currently being dragged from either strip, if any. */
  const [draggedTabId, setDraggedTabId] = useState<string | null>(null);
  const [bodyDropTarget, setBodyDropTarget] = useState<BodyDropTarget>(null);

  const initialCheckDone = useAuthGate(redirectToLogin);
  const tUnsaved = useTranslations('session_limits');
  const tDocuments = useTranslations('documents');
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
        // Only turning Pro off loads the page again, and the documents with it.
        void flushComposers(LEAVE_FLUSH_MS, { keepDocuments: proInterface }).then((result) => {
          leavingRef.current = false;
          if (result.failed > 0 || result.timedOut) {
            toast.error(result.documents ? tDocuments('not_confirmed', { names: result.documents.join(', ') }) : tUnsaved('drafts_not_saved'));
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
      if (window.matchMedia(atLeast(PHONE_BELOW)).matches) return;
      // A narrower window (snapped to half a screen, say) is no reason to
      // reload: compose tabs live in memory, and they come back when the window
      // widens again. The one in front goes along to the standard composer.
      leave(() => {
        // Wide again meanwhile: nothing to leave for.
        if (window.matchMedia(atLeast(PHONE_BELOW)).matches) return;
        if (kind === 'compose' && focusedId) handOffComposeTab(focusedId);
        else if (surface === '/' && kind !== 'mail' && focusedId) {
          const { selectedMailbox: folder, selectedEmail: open } = useEmailStore.getState();
          noteTabLeft(focusedId, () => {
            const now = useEmailStore.getState();
            return now.selectedMailbox === folder && now.selectedEmail?.id === open?.id;
          });
        }
        // The console's page of its own, which asks about unsaved edits first: they don't go along.
        if (kind === 'admin') {
          const path = allTabs.find((tab) => tab.id === focusedId)?.adminPath ?? ADMIN_ROOT;
          useAdminUnsavedStore.getState().requestLeave(() => nextRouter.replace(path));
          return;
        }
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
  const mailPlace = useProMailPlaceStore((s) => s.place);
  const selectedEmail = openInMailTab(mailPlace, selectedMailbox, useEmailStore((s) => s.selectedEmail));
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
        return appPath(folderTabPath(data) ?? '/pro');
      }
      case 'plugin-page':
        return focusedActiveTab.pageData
          ? appPath([pluginPageHref({ pluginId: focusedActiveTab.pageData.pluginId, id: focusedActiveTab.pageData.pageId }), focusedActiveTab.pageData.path].filter(Boolean).join('/'))
          : null;
      case 'compose':
      case 'search':
      case 'document':
      case 'sidebar-app':
        // A draft, a search, a document in its editor and an app have no permalink - fall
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
  // The address the front tab wrote is its link later on, too, from behind another tab.
  useLayoutEffect(() => {
    if (!focusedActiveTab) return;
    return () => noteTabPlace(focusedActiveTab);
  }, [focusedActiveTab]);
  useProHistory(isAuthenticated && !!client && isDesktop);
  useProTabLogins(isAuthenticated);
  useProTabKeys(isAuthenticated);
  useProTabAnnouncements(isAuthenticated);
  // Documents and pages opened from anywhere go to a tab while the shell is up.
  const shellUp = isAuthenticated && isDesktop;
  useEffect(() => (shellUp ? noteProShell() : undefined), [shellUp]);
  // The admin console's tab goes with its session: signed out of it, or of the account it came with.
  useEffect(() => onAdminSessionEnded(() => useProTabStore.getState().closeAppTab('admin')), []);

  // A plugin opening a message (api.ui.openEmail) gets an email tab, as a
  // message link does here: the mail tab stays mounted while hidden, so its
  // reader is not one the user would see.
  const loadingTitle = t('common.loading');
  useEffect(() => onOpenEmail(proEmailTabOpener(loadingTitle)), [loadingTitle]);

  // A plugin asking for one of its pages, or for a view of the calendar: a tab, too. The
  // router would leave the shell for the page's own route and come back.
  useEffect(() => onPageNavigation((href) => {
    const page = pluginPageOf(href);
    if (page) {
      useProTabStore.getState().openPluginPageTab(page, findPage(page.pluginId, page.pageId)?.title ?? '');
      return;
    }
    const match = matchSurface(href);
    if (!match && isAdminPanelPath(href)) {
      openAdminTab(href);
      return;
    }
    if (!match) {
      router.push(href as never);
      return;
    }
    openTab(match.surface);
    // The query names the account an event or a file is in.
    const query = href.indexOf('?');
    if (match.segments.length > 0) setPendingDeepLink(match.surface, match.segments, query < 0 ? '' : href.slice(query).split('#')[0]);
  }), [openTab, router]);

  useEffect(() => onPageClose((pluginId, pageId) => {
    useProTabStore.getState().closePluginPageTab(pluginId, pageId);
  }), []);

  const handleRailNavigate = (itemId: RailItemId) => {
    if (itemId === 'admin') openAdminTab();
    else openTab(itemId);
    return true;
  };

  const railActiveItemId = (focusedActiveTab && RAIL_ITEM_OF_TAB[focusedActiveTab.kind]) || null;

  // ---- Body-level drop targets (tab drags and email drags) ----

  const emailFallbackTitle = t('email_composer.new_message');
  const sayCut = (opened: number, total: number) => toast.info(t('pro_tabs.opened_some', { opened, total }));

  const resolveTargetForEvent = (e: DragEvent<HTMLDivElement>): BodyDropTarget => {
    const kind = dragKindFromTypes(e.dataTransfer.types);
    if (!kind) return null;
    const rect = e.currentTarget.getBoundingClientRect();
    const xFrac = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
    // A drag of a message or a folder starts in the focused pane.
    const from = kind === 'tab' ? null : (e.target as Element).closest?.('[data-tour="email-list"], [data-tour="sidebar"]');
    return resolveBodyDropTarget({
      xFrac,
      overSource: !!from && (!isSplit || paneOnSide(xFrac < splitRatio ? 'left' : 'right', splitSide) === focusedPaneId),
      isSplit,
      splitSide,
      splitRatio,
      kind,
      // A tab can only create a split if another tab stays behind; emails
      // and folders always can (their source surface keeps existing).
      canCreateSplit: kind === 'tab' ? tabs.length > 1 : true,
      draggedTabPane: kind === 'tab'
        ? (tabs.find((t) => t.id === draggedTabId)?.paneId ?? null)
        : null,
      shownSide: sideOf(bodyDropTarget),
      play: rect.width > 0 ? MIDDLE_PLAY_PX / rect.width : 0,
    });
  };

  const sideOf = (target: BodyDropTarget) => (target && target.type !== 'here' ? target.side : null);
  const sameTarget = (a: BodyDropTarget, b: BodyDropTarget) =>
    a === b || (!!a && !!b && a.type === b.type && sideOf(a) === sideOf(b)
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
      // An illegal drop is visibly illegal, never a silent no-op: without preventDefault the
      // browser shows it. A tab says so itself, or a text field under it would take its address.
      if (kind === 'tab') {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'none';
      }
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
    // As the preview showed it, wherever the divider was the last time.
    if (target?.type === 'create-split') useProTabStore.getState().setSplitRatio(0.5);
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
      } else if (target.type === 'pane') {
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
        openDroppedFolder(payload, target.type === 'here' ? 'main' : target.pane, undefined);
      }
      return;
    }

    const sources = parseEmailSourcesPayload(e.dataTransfer.getData(EMAIL_SOURCES_DRAG_MIME));
    if (sources.length === 0) return;
    if (target.type === 'create-split') {
      openDroppedEmails(sources, 'split', target.side, emailFallbackTitle, sayCut);
    } else {
      openDroppedEmails(sources, target.type === 'here' ? 'main' : target.pane, undefined, emailFallbackTitle, sayCut);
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

  // The button of the side panel and the one that brings the folded rail back: in the status
  // bar, else in the bar above the tabs, else at the strip's ends, beside what they open.
  const buttonsInStrip = !statusBar && !topBar;
  // With neither bar the strip stays: it holds those buttons and is the row the window is dragged by.
  const stripHidden = hideSingleTab && !buttonsInStrip && tabs.length === 1;
  // Without the bar above them the tabs are the window's top row.
  const stripOnTop = !topBar && !stripHidden;
  const topRow = topBar || stripOnTop;
  const shellRef = useWindowRowHeight(topRow ? (topBar ? 'bar' : 'tabs') : null);

  // Until the session is up: the same skeleton the server drew, so hydration
  // matches and nothing moves. Below desktop width the effect above is about
  // to send the visitor to the standard page; keep the skeleton up meanwhile
  // rather than a blank page.
  // Once it has been up it stays, until that page takes over (its composers save meanwhile)
  // and while another account connects: tabs drawn again would lose what is typed in them.
  if (!initialCheckDone || !isAuthenticated || (!shownRef.current && (authLoading || !client || !isDesktop))) {
    return <ProSkeleton label={skeletonLabel} />;
  }
  shownRef.current = true;

  // Each pane has its own tab strip above its half of the bodies, so a tab
  // visibly belongs to the pane beneath it and clicking a tab only ever
  // changes that pane. The bodies are one list for both panes (ProTabBodies).
  const renderStrip = (paneId: ProPaneId) => {
    const onLeft = !isSplit || (paneId === 'split') === (splitSide === 'left');
    const onRight = !isSplit || !onLeft;
    const [first, last] = isDocumentRTL() ? [onRight, onLeft] : [onLeft, onRight];
    return (
    <ProTabBar
      start={buttonsInStrip && first ? <RailUnfoldButton className="ms-1 h-8 w-8 self-center" /> : undefined}
      end={buttonsInStrip && last ? <SidePanelToggle className="me-1 h-8 w-8 self-center" /> : undefined}
      key={`strip-${paneId}`}
      className="min-w-0"
      // At the top of the window the strip on the reading side's end runs on over the side panel.
      style={!stripOnTop ? { width: paneStyle(paneId, isSplit, splitSide, splitRatio).width } : last ? { flex: '1 1 0' } : { width: paneBox.width * (onLeft ? splitRatio : 1 - splitRatio) }}
      side={isSplit ? ((paneId === 'split') === (splitSide === 'left') ? 'left' : 'right') : undefined}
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
  };

  const strips = !stripHidden && (
    <>
      <TabsIntro />
      <div
        data-tab-strips={stripOnTop ? "top" : ""}
        // The strips are physical (left, right), as the panes are. The first tab begins where the panes do.
        className="relative flex flex-row rtl:flex-row-reverse flex-shrink-0 bg-secondary"
        style={stripOnTop ? { paddingInlineStart: Math.max(0, paneBox.start - 1) } : undefined}
      >
        {isSplit
          ? (splitSide === 'left'
              ? <>{renderStrip('split')}{renderStrip('main')}</>
              : <>{renderStrip('main')}{renderStrip('split')}</>)
          : renderStrip('main')}
      </div>
    </>
  );

  // Drop-zone overlay: a half-body preview of where the dragged tab/email
  // would land, driven by the same resolver that performs the drop.
  const dropZone = bodyDropTarget ? <DropZone area={areaRef} side={sideOf(bodyDropTarget)} ratio={bodyDropTarget.type === 'pane' ? splitRatio : 0.5} /> : null;

  // Once for the whole shell: email and folder tabs have no app strip, and split panes would show it twice.
  const notices = (
    <>
      <OrgAnnouncement />
      <PolicyMissingNotice />
      <ImpersonationReturnBar />
      <PushPromptSlot />
    </>
  );

  return (
    <EmbeddedContext.Provider value={true}>
      {/* data-pro-shell: a page skeleton inside a pane draws its own frame, not the Pro one. */}
      <div ref={shellRef} data-pro-shell="" data-window-frame={topRow ? '' : undefined} className="flex flex-col h-dvh bg-background overflow-hidden pt-[var(--app-top-inset)]">
        {/* One row across the whole window: the bar with the search, else the tabs. The rail and the side panel start below it, level with each other. */}
        {topBar && (
          <MvTopBar
            pro={{
              onSearch: () => useGlobalSearchStore.getState().openPalette(),
              railFolded,
              corner: paneBox.start,
              start: statusBar ? undefined : <RailUnfoldButton className="h-9 w-9" />,
              end: statusBar ? undefined : <SidePanelToggle className="h-9 w-9" />,
            }}
          />
        )}
        {stripOnTop && strips}
        {notices}
        <div className="flex flex-1 overflow-hidden min-h-0">
          {/* Leftmost Navigation Rail - identical to the standard layout */}
          {!railFolded && <div
            data-pro-rail=""
            className="w-14 bg-secondary flex flex-col flex-shrink-0"
            style={{ borderInlineEnd: '1px solid rgba(128, 128, 128, 0.3)' }}
          >
            <NavigationRail
              collapsed
              foldable
              quota={quota}
              onLogout={logout}
              onShowShortcuts={() => setShowShortcutsModal(true)}
              onManageApps={handleManageApps}
              onInlineApp={handleInlineApp}
              activeAppId={focusedActiveTab?.appData?.appId ?? null}
              onNavigate={handleRailNavigate}
              activeItemId={railActiveItemId}
              onOpenPage={(page) => useProTabStore.getState().openPluginPageTab({ pluginId: page.pluginId, pageId: page.id }, page.title)}
              activePagePath={focusedActiveTab?.pageData ? pluginPageHref({ pluginId: focusedActiveTab.pageData.pluginId, id: focusedActiveTab.pageData.pageId }) : null}
              // With the bar above the tabs the search is there.
              onOpenSearch={topBar ? undefined : () => useGlobalSearchStore.getState().openPalette()}
            />
          </div>}

          <div className="flex flex-1 flex-col min-w-0">
          <div className="flex flex-1 overflow-hidden min-h-0">
          <div className="flex flex-1 flex-col overflow-hidden min-w-0">
          {!stripOnTop && strips}
          {/* The split's side and the drop zones are physical (left, right), so the row must
              not flip in RTL: a drop on the right went left. */}
          <div
            ref={attachArea}
            className="relative flex flex-col flex-1 overflow-hidden min-w-0"
            onDragOverCapture={handleBodyDragOverCapture}
            onDropCapture={handleBodyDropCapture}
            onDragOver={handleBodyDragOver}
            onDragLeave={handleBodyDragLeave}
            onDrop={handleBodyDrop}
          >
            {/* One drag for all of them: a message goes from a folder's tab to Mail's folders. */}
            <DragDropProvider>
            <ProTabBodies
              tabs={tabs}
              activeTabId={activeMainTabId}
              activeSplitTabId={activeSplitTabId}
              focusedPaneId={focusedPaneId}
              splitSide={splitSide}
              splitRatio={splitRatio}
              loadedTabIds={loadedTabIds}
              hasStrip={!stripHidden}
              onPaneFocus={setFocusedPane}
              renderBody={renderTabBody}
            />
            </DragDropProvider>
            {isSplit && (
              // The split counts from the left in every language.
              <div dir="ltr" className="absolute inset-y-0 w-0" style={{ left: `${splitRatio * 100}%` }}>
                <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 -left-px w-px" style={{ background: 'rgba(128, 128, 128, 0.3)' }} />
                <ResizeHandle
                  label={t('pro_tabs.divider')}
                  className="absolute inset-y-0 -left-0.5 mx-0"
                  testId="pro-divider"
                  value={splitRatio * 100}
                  min={MIN_SPLIT_RATIO * 100}
                  max={(1 - MIN_SPLIT_RATIO) * 100}
                  onResizeStart={() => { dividerStart.current = { ratio: useProTabStore.getState().splitRatio, width: areaRef.current?.clientWidth ?? 0 }; }}
                  onResize={(delta) => {
                    const { ratio, width } = dividerStart.current;
                    if (width > 0) useProTabStore.getState().setSplitRatio(ratio + delta / width);
                  }}
                  onDoubleClick={() => useProTabStore.getState().setSplitRatio(0.5)}
                />
              </div>
            )}

            {dropZone}
          </div>
          </div>
          {/* One for both panes, as beside the mail in the standard layout. */}
          <MvSidePanel pro />
          </div>
          {statusBar && <StatusBar />}
          </div>
        </div>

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

function DropZone({ area, side, ratio }: { area: RefObject<HTMLElement | null>; /** Null for the whole width. */ side: 'left' | 'right' | null; ratio: number }) {
  const place = (zone: HTMLDivElement | null) => {
    const box = area.current?.getBoundingClientRect();
    if (!zone || !box) return;
    const width = box.width * (!side ? 1 : side === 'left' ? ratio : 1 - ratio);
    Object.assign(zone.style, { top: `${box.top}px`, height: `${box.height}px`, width: `${width}px`, left: `${side === 'right' ? box.right - width : box.left}px` });
  };
  // Over the page: an app's or a document's frame is drawn above the panes (SidebarAppFramesHost, DocumentHost).
  return createPortal(
    <div ref={place} aria-hidden="true" data-drop-preview={side ?? 'whole'} className="pointer-events-none fixed z-50 bg-primary/15 ring-2 ring-primary/40 ring-inset" />,
    document.body,
  );
}
