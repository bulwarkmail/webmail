'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useShallow } from 'zustand/react/shallow';
import { AlertTriangle, ArrowLeft, ChevronRight, LogOut, Search, X, UserShield, Password } from '@/components/icons';
import { Input } from '@/components/ui/input';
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
import { useAdminLocation, navigateAdmin } from '@/hooks/use-admin-navigation';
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
 * and, on phones, the settings' list-then-page flow.
 */
export function AdminShell({ authenticated, isStalwartAutoLogin, configReadOnly, onLogout, children }: AdminShellProps) {
  const pathname = usePathname();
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
  const { quota, isPushConnected } = useEmailStore(
    useShallow((s) => ({ quota: s.quota, isPushConnected: s.isPushConnected })),
  );
  const hasRestorableAccount = accounts.some((a) => !a.awaitingSignIn);
  const hasActiveAccount = !!authActiveAccountId && accounts.some((a) => a.id === authActiveAccountId);
  const hasWebmailAccount = hasRestorableAccount && (isAuthenticated || hasActiveAccount);
  const mvShell = useMountainViewShell(false);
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
  const [pendingSection, setPendingSection] = useState<{ page: AdminPageId; id: string } | null>(() => {
    if (typeof window === 'undefined') return null;
    const id = window.location.hash.slice(1);
    const page = id && ADMIN_PAGES.find((p) => window.location.pathname.endsWith(adminPath(p.id)) && p.sections.some((s) => s.id === id));
    return page ? { page: page.id, id } : null;
  });
  const scrollRef = useRef<HTMLDivElement>(null);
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
    if (landing) navigateAdmin(`${adminPath(landing)}${window.location.search}${window.location.hash}`, { replace: true });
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
      if (scrollToSettingsSection(pendingSection.id)) { setPendingSection(null); return; }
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

  const prefix = getPathPrefix();
  const contextValue = useMemo(() => ({ saveBarHost, refreshBadges, attention }), [saveBarHost, refreshBadges, attention]);

  const stateFor = (id: AdminPageId): ReactNode => {
    const state = states[id];
    return state ? <PageState state={state} /> : null;
  };

  const searchBox = (
    <div className="relative">
      <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={tShell('admin_search')}
        aria-label={tShell('admin_search')}
        className={cn('h-9 ps-9 [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none', query && 'pe-8')}
      />
      {query && (
        <button
          type="button"
          onClick={() => setQuery('')}
          className="absolute end-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          aria-label={tSettings('search_clear')}
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );

  const noResults = (
    <div className="px-3 py-6 text-center text-sm text-muted-foreground">{tAdmin('no_results')}</div>
  );

  // The admin session is its own: a password admin signs out of the panel,
  // not of their mailbox, so these stay with the panel rather than the rail.
  // A Stalwart admin signed in automatically has neither a password to change
  // nor a session worth ending, since opening the panel signs them back in.
  // Which kind of admin this is is known once the session check is done.
  const showSessionLinks = authenticated && !isStalwartAutoLogin;
  const sessionLinks = (mobile: boolean) => (
    <>
      <AdminLink
        href="/admin/change-password"
        aria-current={onChangePassword ? 'page' : undefined}
        className={cn(
          'flex w-full items-center gap-2.5 rounded-md text-sm transition-colors duration-150',
          mobile ? 'px-3 py-2.5' : 'px-3 py-2',
          onChangePassword ? 'bg-accent font-medium text-accent-foreground' : 'text-foreground hover:bg-muted',
        )}
      >
        <Password className={cn('h-4 w-4 shrink-0', onChangePassword ? 'text-accent-foreground' : 'text-muted-foreground')} />
        {tAdmin('change_password')}
      </AdminLink>
      <button
        type="button"
        onClick={onLogout}
        className={cn(
          'flex w-full items-center gap-2.5 rounded-md text-sm text-foreground transition-colors duration-150 hover:bg-muted',
          mobile ? 'px-3 py-2.5' : 'px-3 py-2',
        )}
      >
        <LogOut className="h-4 w-4 shrink-0 text-muted-foreground" />
        {tAdmin('sign_out')}
      </button>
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
        <div className="flex h-dvh flex-col bg-background pt-[var(--app-top-inset)]">
          {inlineApp ? (
            <InlineAppView app={inlineApp} onClose={closeInlineApp} className="flex-1 min-h-0" />
          ) : (
            <>
              <div className="flex h-14 shrink-0 items-center gap-1 border-b border-border bg-background px-2">
                {showIndex ? (
                  <a
                    href={`${prefix}/`}
                    className="flex h-10 w-10 items-center justify-center rounded-md text-foreground transition-colors hover:bg-muted"
                    aria-label={tSettings('back_to_mail')}
                    title={tSettings('back_to_mail')}
                  >
                    <ArrowLeft className="h-5 w-5" />
                  </a>
                ) : (
                  <AdminLink
                    href={backHref}
                    className="flex h-10 w-10 items-center justify-center rounded-md text-foreground transition-colors hover:bg-muted"
                    aria-label={tShell('back')}
                  >
                    <ArrowLeft className="h-5 w-5" />
                  </AdminLink>
                )}
                <div className="flex min-w-0 items-center gap-2">
                  {showIndex && <UserShield className="h-5 w-5 text-muted-foreground" />}
                  <h1 className="truncate text-lg font-semibold">{title}</h1>
                </div>
              </div>

              <div ref={scrollRef} className="flex-1 overflow-y-auto">
                {showIndex ? (
                  <>
                    <div className="px-4 pb-1 pt-3">{searchBox}</div>
                    <div className="py-2">
                      {groups.length === 0 && noResults}
                      {groups.map((group, groupIndex) => (
                        <div key={group.group}>
                          {groupIndex > 0 && <div className="mx-5 my-2 border-t border-border" />}
                          {group.label && (
                            <div className="px-5 pb-1.5 pt-3">
                              <span className="text-xs font-semibold text-muted-foreground">{group.label}</span>
                            </div>
                          )}
                          {group.items.map(({ page, sections }) => {
                            const Icon = PAGE_ICONS[page.id];
                            return (
                              <div key={page.id}>
                                <AdminLink
                                  href={adminPath(page.id)}
                                  onClick={(e) => { e.preventDefault(); goTo(page.id); }}
                                  data-testid={`admin-page-${page.id}`}
                                  className="flex w-full items-center justify-between py-3.5 pe-5 ps-5 text-sm text-foreground transition-colors duration-150 hover:bg-muted"
                                >
                                  <span className="flex min-w-0 items-center gap-3">
                                    <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                                    <span className="truncate">{nav.page(page.id)}</span>
                                  </span>
                                  {stateFor(page.id)}
                                  <ChevronRight className="ms-2 h-4 w-4 shrink-0 text-muted-foreground" />
                                </AdminLink>
                                {sections.map((section) => (
                                  <button
                                    key={section.id}
                                    type="button"
                                    onClick={() => goTo(page.id, section.id)}
                                    className="flex w-full items-center pe-5 ps-12 py-2 text-start text-xs text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
                                  >
                                    <span className="truncate">{nav.section(page.id, section.id)}</span>
                                  </button>
                                ))}
                              </div>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                    {(showSessionLinks || !authenticated) && (
                      <div className="border-t border-border px-2 py-2">
                        {showSessionLinks ? sessionLinks(true) : <AdminSessionLinksSkeleton mobile labels={sessionLabels} />}
                      </div>
                    )}
                    <div className="border-t border-border px-2 py-2"><AboutFooter showVersion={authenticated} /></div>
                  </>
                ) : (
                  <div className="p-4 pb-6">
                    {readOnlyBanner}
                    <div ref={pageSlot} />
                  </div>
                )}
              </div>

              <div ref={setSaveBarHost} className="shrink-0" />
            </>
          )}

          <NavigationRail
            orientation="horizontal"
            adminActive
            onManageApps={hasWebmailAccount ? handleManageApps : undefined}
            onInlineApp={handleInlineApp}
            onCloseInlineApp={closeInlineApp}
            activeAppId={inlineApp?.id ?? null}
          />
          {hasWebmailAccount && <SidebarAppsModal isOpen={showAppsModal} onClose={closeAppsModal} />}
        </div>
        {page}
      </AdminShellContext.Provider>
    );
  }

  return (
    <AdminShellContext.Provider value={contextValue}>
      <div className={cn('flex h-dvh flex-col pt-[var(--app-top-inset)]', mvShell ? 'bg-[var(--mv-canvas)]' : 'bg-background')}>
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
          {!mvShell && (
            <div className="flex w-14 shrink-0 flex-col bg-secondary" style={{ borderRight: '1px solid rgba(128, 128, 128, 0.3)' }}>
              <NavigationRail
                collapsed
                adminActive
                quota={hasWebmailAccount ? quota : null}
                isPushConnected={isPushConnected}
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
              {/* The page list, laid out like the settings sidebar. */}
              <aside data-side-pane="" className="flex w-64 shrink-0 flex-col border-e border-border bg-secondary">
                <div className="border-b border-border">
                  <div className="flex h-14 items-center px-2">
                    <a
                      href={`${prefix}/`}
                      className="flex h-9 w-full items-center rounded-md px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                    >
                      <ArrowLeft className="me-2 h-4 w-4" />
                      {tSettings('back_to_mail')}
                    </a>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto py-2" data-page-list="">
                  <div className="px-3 pb-1 pt-1">{searchBox}</div>
                  <nav ref={navRef} className="space-y-0.5 px-2" aria-label={tShell('admin_pages')}>
                    {groups.length === 0 && noResults}
                    {groups.map((group, groupIndex) => (
                      <div key={group.group}>
                        {groupIndex > 0 && <div className="mx-1 my-2 border-t border-border" />}
                        {group.label && (
                          <div className="px-3 pb-1 pt-2.5">
                            <span className="text-2xs font-semibold text-muted-foreground">{group.label}</span>
                          </div>
                        )}
                        {group.items.map(({ page, sections }) => {
                          const Icon = PAGE_ICONS[page.id];
                          const active = activePage === page.id;
                          return (
                            <div key={page.id}>
                              <AdminLink
                                href={adminPath(page.id)}
                                onClick={(e) => { e.preventDefault(); if (!active || location.detail) goTo(page.id); }}
                                aria-current={active ? 'page' : undefined}
                                data-testid={`admin-page-${page.id}`}
                                className={cn(
                                  'flex w-full items-center gap-2.5 rounded-md py-2 pe-3 ps-3 text-start text-sm transition-colors duration-150',
                                  active ? 'bg-accent font-medium text-accent-foreground' : 'text-foreground hover:bg-muted',
                                )}
                              >
                                <Icon className={cn('h-4 w-4 shrink-0', active ? 'text-accent-foreground' : 'text-muted-foreground')} />
                                <span className="truncate">{nav.page(page.id)}</span>
                                {stateFor(page.id)}
                              </AdminLink>
                              {sections.map((section) => (
                                <button
                                  key={section.id}
                                  type="button"
                                  onClick={() => goTo(page.id, section.id)}
                                  className="w-full rounded-md py-1.5 pe-3 ps-9 text-start text-xs text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
                                >
                                  <span className="block truncate">{nav.section(page.id, section.id)}</span>
                                </button>
                              ))}
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </nav>
                </div>

                <div className="border-t border-border px-1 py-1">
                  {/* Held in place while the session is checked, as the boot skeleton draws them. */}
                  {(showSessionLinks || !authenticated) && (
                    <div className="space-y-0.5 px-1 py-1">
                      {showSessionLinks ? sessionLinks(false) : <AdminSessionLinksSkeleton mobile={false} labels={sessionLabels} />}
                    </div>
                  )}
                  <AboutFooter showVersion={authenticated} />
                </div>
              </aside>

              <main className="flex min-w-0 flex-1 flex-col">
                {/* Only for the window's controls: the sidebar says which page is open. */}
                <div data-window-only="" aria-hidden="true" className="h-14 box-content shrink-0 items-center border-b border-border px-6 text-sm font-semibold">
                  <span className="truncate">{pageName ?? tSidebar('admin')}</span>
                </div>
                <div ref={scrollRef} className="flex-1 overflow-y-auto">
                  <div className="mx-auto max-w-3xl px-6 py-6">
                    {readOnlyBanner}
                    <div ref={pageSlot} />
                  </div>
                </div>
                <div ref={setSaveBarHost} className="shrink-0" />
              </main>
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
      className={cn('ms-auto flex min-w-0 max-w-[55%] shrink items-center gap-1 ps-2 text-xs font-normal', STATE_TONE[state.tone])}
    >
      {state.tone !== 'muted' && <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
      <span className="truncate">{state.text}</span>
    </span>
  );
}
