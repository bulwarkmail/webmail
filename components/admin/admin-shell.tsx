'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { useShallow } from 'zustand/react/shallow';
import { AlertTriangle, ArrowLeft, LogOut, UserShield, Password } from '@/components/icons';
import { IconButton } from '@/components/ui/icon-button';
import { ToolbarSearch } from '@/components/ui/toolbar';
import { AppMain, SkipLink } from '@/components/layout/app-landmarks';
import { PageListEmpty, PageListGroup, PageListPane, PageListResult, PageListRow } from '@/components/layout/page-list';
import { useRouter } from '@/i18n/navigation';
import { NavigationRail } from '@/components/layout/navigation-rail';
import { MvTopBar } from '@/components/layout/mv-top-bar';
import { SidebarAppsModal } from '@/components/layout/sidebar-apps-modal';
import { InlineAppView } from '@/components/layout/inline-app-view';
import { LazyKeyboardShortcutsModal } from '@/components/lazy-keyboard-shortcuts-modal';
import { AboutFooter } from '@/components/settings/about-data-settings';
import { scrollToSettingsSection } from '@/components/settings/settings-section';
import { useIsDesktop } from '@/hooks/use-media-query';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { adminUrl, navigateAdmin, useAdminHash, useAdminLocation, useAdminPathname } from '@/hooks/use-admin-navigation';
import { useIsEmbedded } from '@/hooks/use-is-embedded';
import { SidebarRule } from '@/components/layout/sidebar/sidebar-parts';
import { usePageSearchKeys } from '@/hooks/use-page-search-keys';
import { useOwnsKeyboard } from '@/hooks/use-pane-context';
import { useSidebarApps } from '@/hooks/use-sidebar-apps';
import { useMountainViewShell } from '@/hooks/use-mountain-view-shell';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';
import { useUpdateStore, selectHasUpdate } from '@/stores/update-store';
import { savePendingMailto } from '@/lib/protocol-handlers/session';
import { adminAttention, adminLandingPage, adminPageStates, fetchAdminStatus, type AdminPageState, type AdminStatusData } from './admin-status';
import { useAdminUnsavedStore } from '@/stores/admin-unsaved-store';
import { getPathPrefix } from '@/lib/browser-navigation';
import { ADMIN_PAGES, adminPath, type AdminPageDef, type AdminPageId, type AdminSectionDef } from '@/lib/admin/admin-nav';
import { AdminSessionLinksSkeleton, AdminSkeleton } from '@/components/boot-skeleton/admin-skeleton';
import { useSkeletonLabels } from '@/components/boot-skeleton/use-skeleton-labels';
import { ADMIN_GROUPS, ADMIN_PAGE_ICONS as PAGE_ICONS } from './admin-page-icons';
import { useAdminNavText } from './admin-nav-text';
import { cn } from '@/lib/cn';
import { AdminLink } from './admin-link';
import { AdminShellContext } from './shell-context';

interface AdminShellProps {
  /** Whether the admin session is in place; the sidebar counts load then. */
  authenticated: boolean;
  /** Stalwart admins signed in automatically have no password to change. */
  isStalwartAutoLogin: boolean;
  configReadOnly: boolean;
  onLogout: () => void;
  children: ReactNode;
}

interface Match {
  page: AdminPageDef;
  sections: AdminSectionDef[];
}

const subscribeNothing = () => () => {};

/**
 * The admin panel's frame: the webmail's own navigation rail, the page list
 * laid out like the settings sidebar (search included), the content column
 * and, on phones, the settings' list-then-page flow. In a tab of the Pro
 * shell the rail, the bars and the way back are the shell's.
 */
export function AdminShell({ authenticated, isStalwartAutoLogin, configReadOnly, onLogout, children }: AdminShellProps) {
  const isEmbedded = useIsEmbedded();
  const pathname = useAdminPathname();
  const router = useRouter();
  const tShell = useTranslations('shell');
  const tSettings = useTranslations('settings');
  const tSidebar = useTranslations('sidebar');
  const tAdmin = useTranslations('admin.shell');
  const tCommon = useTranslations('admin.common');
  const nav = useAdminNavText();
  const sessionLabels = { changePassword: tAdmin('change_password'), signOut: tAdmin('sign_out') };
  const location = useAdminLocation();
  const { label: loadingLabel, labels: railLabels } = useSkeletonLabels();
  const isDesktop = useIsDesktop();
  // The server can't know the window width, so its HTML would be the phone
  // layout, shown on desktop until hydration swaps it (the rail's Admin link
  // is a full page load).
  const hydrated = useSyncExternalStore(subscribeNothing, () => true, () => false);
  const requestLeave = useAdminUnsavedStore((s) => s.requestLeave);
  const accounts = useAccountStore((s) => s.accounts);
  const { isAuthenticated, client, activeAccountId: authActiveAccountId, logout: logoutWebmail } = useAuthStore(
    useShallow((s) => ({
      isAuthenticated: s.isAuthenticated,
      client: s.client,
      activeAccountId: s.activeAccountId,
      logout: s.logout,
    })),
  );
  const quota = useEmailStore((s) => s.quota);
  const hasRestorableAccount = accounts.some((a) => !a.awaitingSignIn);
  const hasActiveAccount = !!authActiveAccountId && accounts.some((a) => a.id === authActiveAccountId);
  const hasWebmailAccount = hasRestorableAccount && (isAuthenticated || hasActiveAccount);
  const mvShell = useMountainViewShell(isEmbedded);
  const { showAppsModal, inlineApp, handleManageApps, handleInlineApp, closeInlineApp, closeAppsModal } = useSidebarApps();
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);

  const restoreStartedRef = useRef(false);
  useEffect(() => {
    if (!hydrated || restoreStartedRef.current || !hasRestorableAccount) return;
    const auth = useAuthStore.getState();
    if (auth.client || auth.isLoading) return;
    restoreStartedRef.current = true;
    void auth.checkAuth().catch(() => {});
  }, [hydrated, hasRestorableAccount]);

  useEffect(() => {
    if (!client || quota !== null) return;
    void useEmailStore.getState().fetchQuota(client).catch(() => {});
  }, [client, quota]);

  const webmailLogout = useCallback(() => {
    requestLeave(() => { void logoutWebmail(); });
  }, [requestLeave, logoutWebmail]);

  const handleRailCompose = useCallback(() => {
    requestLeave(() => {
      savePendingMailto({ to: [], cc: [], bcc: [], subject: '', body: '', inApp: true });
      router.push('/');
    });
  }, [requestLeave, router]);
  const [query, setQuery] = useState('');
  const [saveBarHost, setSaveBarHost] = useState<HTMLElement | null>(null);
  // The states next to the entries and what needs the admin; null until read.
  const [status, setStatus] = useState<AdminStatusData | null>(null);
  // A link can name a section after the # (/admin/settings#scheduling).
  const hash = useAdminHash();
  const linked = !location.detail && location.page && ADMIN_PAGES.some((p) => p.id === location.page && p.sections.some((s) => s.id === hash))
    ? { page: location.page, id: hash }
    : null;
  const linkedKey = linked ? `${linked.page}#${linked.id}` : '';
  const [seenLink, setSeenLink] = useState(linkedKey);
  const [pendingSection, setPendingSection] = useState<{ page: AdminPageId; id: string } | null>(linked);
  if (seenLink !== linkedKey) {
    setSeenLink(linkedKey);
    if (linked) setPendingSection(linked);
  }
  // A tab lets go of it, so that the same link works again.
  useEffect(() => {
    if (!isEmbedded || !linkedKey) return;
    const url = adminUrl();
    navigateAdmin(`${adminPath(linkedKey.split('#')[0] as AdminPageId)}${url.search}`, { replace: true });
  }, [isEmbedded, linkedKey]);
  const scrollRef = useRef<HTMLElement>(null);
  const navRef = useRef<HTMLElement>(null);
  // The two layouts are different trees, so a page drawn inside them would be
  // remounted when the window crosses the breakpoint (a tablet turned round)
  // and lose what the admin had typed. It lives in one element instead, which
  // moves into whichever layout is showing. The portal comes after the layout
  // so the element is in the document before the page's effects run.
  const [pageHost] = useState(() => (typeof document === 'undefined' ? null : document.createElement('div')));
  const pageSlot = useCallback((slot: HTMLDivElement | null) => {
    if (slot && pageHost) slot.appendChild(pageHost);
  }, [pageHost]);

  const onChangePassword = pathname === '/admin/change-password';
  const activePage: AdminPageId | null = location.page;
  const activeDef = location.page ? ADMIN_PAGES.find((p) => p.id === location.page) ?? null : null;
  // "<Page> - Admin - <app>", so the tab and the window list say which
  // admin page is open (WCAG 2.4.2).
  const pageName = onChangePassword ? tAdmin('change_password') : activePage ? nav.page(activePage) : undefined;
  useDocumentTitle(pageName ? `${pageName} - ${tSidebar('admin')}` : tSidebar('admin'), { showAccount: false });

  // The update check, as the navigation rail reads it. A stale answer counts
  // as no update (selectHasUpdate).
  const hasUpdate = useUpdateStore(selectHasUpdate);
  const updateStatus = useUpdateStore((s) => s.status);
  const update = updateStatus && (hasUpdate || !updateStatus.updateAvailable) ? updateStatus : null;
  const startUpdatePolling = useUpdateStore((s) => s.startPolling);
  useEffect(() => { startUpdatePolling(); }, [startUpdatePolling]);

  const statusRequest = useRef(0);
  const refreshBadges = useCallback(() => {
    if (!authenticated) return;
    const request = ++statusRequest.current;
    fetchAdminStatus().then((data) => {
      if (request === statusRequest.current) setStatus(data);
    });
  }, [authenticated]);

  // A new page starts at the top; the back button restores nothing finer.
  const scrollKey = `${location.page ?? ''}/${location.detail ?? ''}`;
  // Read again on every page: what the admin did on the last one (a plugin
  // installed, a server set) shows in the sidebar without a reload.
  useEffect(() => { refreshBadges(); }, [refreshBadges, scrollKey]);

  const states = useMemo(() => adminPageStates(status, update, tAdmin, tCommon), [status, update, tAdmin, tCommon]);
  const attention = useMemo(() => adminAttention(status, tAdmin), [status, tAdmin]);

  // There is no overview: on a wide screen /admin (and an old link to the
  // overview) opens the first page that needs the admin, or the first page.
  // Phones keep the list at /admin, with the states in it.
  const landing = isDesktop && hydrated && location.page === null && !onChangePassword && status !== null
    ? adminLandingPage(status, update, tAdmin)
    : null;
  useEffect(() => {
    if (landing) navigateAdmin(`${adminPath(landing)}${adminUrl().search}${adminUrl().hash}`, { replace: true });
  }, [landing]);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [scrollKey]);

  // A page opened from a link or a reload can be far down the list, under its
  // fold on a laptop: bring its entry into view.
  useEffect(() => {
    navRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [activePage, isDesktop, hydrated]);

  // A section picked from the search scrolls into view once its page has
  // rendered it; pages fetch first, so retry for a moment.
  useEffect(() => {
    if (!pendingSection || pendingSection.page !== location.page) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = Date.now() + 2000;
    const attempt = () => {
      if (cancelled) return;
      // Its own page only: in the Pro shell Settings may have a section of that name.
      if (scrollToSettingsSection(pendingSection.id, scrollRef.current ?? document)) { setPendingSection(null); return; }
      if (Date.now() < deadline) timer = setTimeout(attempt, 80);
      else setPendingSection(null);
    };
    const raf = window.requestAnimationFrame(attempt);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
      if (timer) clearTimeout(timer);
    };
  }, [pendingSection, location.page]);

  const trimmed = query.trim().toLowerCase();
  const matches = useMemo<Match[]>(() => {
    if (!trimmed) return ADMIN_PAGES.map((page) => ({ page, sections: [] }));
    const words = trimmed.split(/\s+/);
    const hits = (text: string) => words.every((w) => text.includes(w));
    return ADMIN_PAGES.flatMap((page) => {
      const sections = page.sections.filter((s) => hits(`${nav.section(page.id, s.id)} ${s.keywords ?? ''}`.toLowerCase()));
      const pageHit = hits(`${nav.page(page.id)} ${nav.description(page.id)} ${page.keywords}`.toLowerCase());
      if (!pageHit && sections.length === 0) return [];
      return [{ page, sections: sections.slice(0, 5) }];
    });
  }, [trimmed, nav]);

  const groups = useMemo(() => (
    ADMIN_GROUPS
      .map((group) => ({ group, label: nav.group(group), items: matches.filter((m) => m.page.group === group) }))
      .filter((g) => g.items.length > 0)
  ), [matches, nav]);

  const goTo = (page: AdminPageId, section?: string) => {
    requestLeave(() => {
      setPendingSection(section ? { page, id: section } : null);
      navigateAdmin(adminPath(page));
      setQuery('');
    });
  };

  // A load of its own: the console is outside the webmail's [locale] tree.
  const backToMail = () => requestLeave(() => window.location.assign(`${getPathPrefix()}/`));
  const contextValue = useMemo(() => ({ saveBarHost, refreshBadges, attention }), [saveBarHost, refreshBadges, attention]);

  const stateFor = (id: AdminPageId): ReactNode => {
    const state = states[id];
    return state ? <PageState state={state} /> : null;
  };

  const searchFieldRef = useRef<HTMLInputElement>(null);
  usePageSearchKeys(searchFieldRef, useOwnsKeyboard());
  const searchBox = (
    <ToolbarSearch
      ref={searchFieldRef}
      value={query}
      onChange={(e) => setQuery(e.target.value)}
      onClear={() => setQuery('')}
      clearLabel={tSettings('search_clear')}
      placeholder={tShell('admin_search')}
      aria-label={tShell('admin_search')}
      aria-keyshortcuts="/ Control+F"
      autoComplete="off"
    />
  );

  const pageGroups = (phone: boolean) => (
    <>
      {groups.length === 0 && <PageListEmpty>{tAdmin('no_results')}</PageListEmpty>}
      {groups.map((group, groupIndex) => (
        <PageListGroup key={group.group} heading={group.label} first={groupIndex === 0}>
          {group.items.map(({ page, sections }) => {
            const active = !phone && activePage === page.id;
            return (
              <div key={page.id}>
                <PageListRow
                  as={AdminLink}
                  href={adminPath(page.id)}
                  icon={PAGE_ICONS[page.id]}
                  label={nav.page(page.id)}
                  active={active}
                  end={stateFor(page.id)}
                  onClick={(e) => { e.preventDefault(); if (!active || location.detail) goTo(page.id); }}
                  data-testid={`admin-page-${page.id}`}
                />
                {sections.map((section) => (
                  <PageListResult key={section.id} label={nav.section(page.id, section.id)} onClick={() => goTo(page.id, section.id)} />
                ))}
              </div>
            );
          })}
        </PageListGroup>
      ))}
    </>
  );

  // The admin session is its own: a password admin signs out of the panel,
  // not of their mailbox, so these stay with the panel rather than the rail.
  // A Stalwart admin signed in automatically has neither a password to change
  // nor a session worth ending, since opening the panel signs them back in.
  // Which kind of admin this is is known once the session check is done.
  const showSessionLinks = authenticated && !isStalwartAutoLogin;
  const sessionLinks = (
    <>
      <PageListRow as={AdminLink} href="/admin/change-password" icon={Password} label={tAdmin('change_password')} active={onChangePassword} />
      <PageListRow type="button" icon={LogOut} label={tAdmin('sign_out')} onClick={onLogout} />
    </>
  );

  const readOnlyBanner = configReadOnly && authenticated && (
    <div role="status" className="mb-6 rounded-lg border border-border bg-muted px-4 py-3 text-sm">
      <p className="font-medium text-foreground">{tAdmin('read_only_title')}</p>
      <p className="mt-1 text-muted-foreground">{tAdmin('read_only_body')}</p>
    </div>
  );

  // The server HTML and the hydration pass: the panel's skeleton, both
  // layouts drawn and picked by CSS until the width is known.
  if (!hydrated) {
    return (
      <AdminSkeleton
        page={location.page}
        label={loadingLabel}
        backLabel={tSettings('back_to_mail')}
        searchLabel={tShell('admin_search')}
        labels={railLabels}
        names={nav}
        sessionLabels={sessionLabels}
      />
    );
  }

  const showIndex = location.page === null && !onChangePassword;
  const page = pageHost && (isDesktop || !showIndex) ? createPortal(children, pageHost) : null;

  if (!isDesktop) {
    const title = onChangePassword ? tAdmin('change_password') : activeDef ? nav.page(activeDef.id) : tSidebar('admin');
    const backHref = location.detail ? adminPath(location.page) : '/admin';
    return (
      <AdminShellContext.Provider value={contextValue}>
        <div className={cn('flex flex-col bg-background', isEmbedded ? 'h-full' : 'h-dvh pt-[var(--app-top-inset)]')}>
          {inlineApp ? (
            <InlineAppView app={inlineApp} onClose={closeInlineApp} className="flex-1 min-h-0" />
          ) : (
            <>
              <div className="flex items-center gap-2 px-4 h-14 border-b border-border bg-background shrink-0">
                {(!showIndex || !isEmbedded) && (
                  <IconButton
                    label={showIndex ? tSettings('back_to_mail') : tShell('back')}
                    size="icon-lg"
                    onClick={() => { if (showIndex) backToMail(); else requestLeave(() => navigateAdmin(backHref)); }}
                  >
                    <ArrowLeft />
                  </IconButton>
                )}
                <div className="flex min-w-0 items-center gap-2">
                  {showIndex && <UserShield className="w-5 h-5 text-muted-foreground" />}
                  <h1 className="font-semibold text-lg truncate">{title}</h1>
                </div>
              </div>

              <AppMain ref={scrollRef} embedded={isEmbedded} label={title} className="relative flex-1 overflow-y-auto">
                {showIndex ? (
                  <>
                    <div className="px-2 pt-2 pb-1">{searchBox}</div>
                    {pageGroups(true)}
                    <SidebarRule />
                    {(showSessionLinks || !authenticated) && (
                      <>
                        {showSessionLinks ? sessionLinks : <AdminSessionLinksSkeleton labels={sessionLabels} />}
                        <SidebarRule />
                      </>
                    )}
                    <div className="px-1 pb-2"><AboutFooter showVersion={authenticated} /></div>
                  </>
                ) : (
                  <div className="p-4">
                    {readOnlyBanner}
                    <div ref={pageSlot} />
                  </div>
                )}
              </AppMain>

              <div ref={setSaveBarHost} className="shrink-0" />
            </>
          )}

          {!isEmbedded && (
            <NavigationRail
              orientation="horizontal"
              adminActive
              onManageApps={hasWebmailAccount ? handleManageApps : undefined}
              onInlineApp={handleInlineApp}
              onCloseInlineApp={closeInlineApp}
              activeAppId={inlineApp?.id ?? null}
            />
          )}
          {hasWebmailAccount && <SidebarAppsModal isOpen={showAppsModal} onClose={closeAppsModal} />}
        </div>
        {page}
      </AdminShellContext.Provider>
    );
  }

  return (
    <AdminShellContext.Provider value={contextValue}>
      <div className={cn('flex flex-col', mvShell ? 'bg-[var(--mv-canvas)]' : 'bg-background', isEmbedded ? 'h-full' : 'h-dvh pt-[var(--app-top-inset)]')}>
        {!isEmbedded && <SkipLink>{tShell('skip_to_content')}</SkipLink>}
        {mvShell && (
          <MvTopBar
            showMenuButton={false}
            adminActive
            showAccountSwitcher={hasWebmailAccount}
            onShowShortcuts={() => setShowShortcutsModal(true)}
            onManageApps={hasWebmailAccount ? handleManageApps : undefined}
            onInlineApp={handleInlineApp}
            onCloseInlineApp={closeInlineApp}
            activeAppId={inlineApp?.id ?? null}
          />
        )}
        <div data-mv-card={mvShell ? '' : undefined} className={cn('flex flex-1 min-h-0', mvShell && 'mb-4 mx-4')}>
          {/* The same rail as mail and settings, with Admin as the current app. */}
          {!isEmbedded && !mvShell && (
            <div className="flex w-14 shrink-0 flex-col bg-secondary" style={{ borderRight: '1px solid rgba(128, 128, 128, 0.3)' }}>
              <NavigationRail
                collapsed
                adminActive
                quota={hasWebmailAccount ? quota : null}
                onLogout={hasWebmailAccount ? webmailLogout : undefined}
                onCompose={hasWebmailAccount ? handleRailCompose : undefined}
                onShowShortcuts={() => setShowShortcutsModal(true)}
                onManageApps={hasWebmailAccount ? handleManageApps : undefined}
                onInlineApp={handleInlineApp}
                onCloseInlineApp={closeInlineApp}
                activeAppId={inlineApp?.id ?? null}
              />
            </div>
          )}

          {inlineApp ? (
            <InlineAppView app={inlineApp} onClose={closeInlineApp} className="flex-1" />
          ) : (
            <>
              <PageListPane
                label={tShell('admin_pages')}
                back={isEmbedded ? undefined : { label: tSettings('back_to_mail'), onClick: backToMail }}
                search={searchBox}
                listRef={navRef}
                keepWidth
                footer={<>
                  {/* Held in place while the session is checked, as the boot skeleton draws them. */}
                  {(showSessionLinks || !authenticated) && (
                    // As far in as the rows of the list above.
                    <div className="-mx-1 pb-1">
                      {showSessionLinks ? sessionLinks : <AdminSessionLinksSkeleton labels={sessionLabels} />}
                    </div>
                  )}
                  <AboutFooter showVersion={authenticated} />
                </>}
              >
                {pageGroups(false)}
              </PageListPane>

              <div className="flex-1 min-w-0 flex flex-col">
                {/* Only for the window's controls: the sidebar says which page is open. */}
                {!isEmbedded && (
                  <div data-window-only="" data-app-bar="" aria-hidden="true" className="hidden items-center gap-2 h-14 box-content border-b border-border px-2 sm:px-4 lg:px-6 shrink-0 text-sm font-semibold">
                    <span className="truncate">{pageName ?? tSidebar('admin')}</span>
                  </div>
                )}
                <AppMain ref={scrollRef} embedded={isEmbedded} label={pageName ?? tSidebar('admin')} className="relative flex-1 overflow-y-auto">
                  <div className="max-w-3xl mx-auto px-6 py-6">
                    {readOnlyBanner}
                    <div ref={pageSlot} />
                  </div>
                </AppMain>
                <div ref={setSaveBarHost} className="shrink-0" />
              </div>
            </>
          )}
        </div>
        {hasWebmailAccount && <SidebarAppsModal isOpen={showAppsModal} onClose={closeAppsModal} />}
        <LazyKeyboardShortcutsModal isOpen={showShortcutsModal} onClose={() => setShowShortcutsModal(false)} />
      </div>
      {page}
    </AdminShellContext.Provider>
  );
}

const STATE_TONE: Record<AdminPageState['tone'], string> = {
  muted: 'text-muted-foreground',
  warning: 'text-amber-700 dark:text-amber-400',
  danger: 'text-destructive',
};

/**
 * The state at the end of a sidebar entry: where it points, a count, or
 * what needs doing, with the warning sign when it does.
 */
function PageState({ state }: { state: AdminPageState }) {
  return (
    <span
      data-testid="admin-page-state"
      className={cn('flex max-w-28 items-center gap-1 text-xs font-normal', STATE_TONE[state.tone])}
    >
      {state.tone !== 'muted' && <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
      <span className="truncate">{state.text}</span>
    </span>
  );
}
