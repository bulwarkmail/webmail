'use client';

import { useEffect, useMemo } from 'react';
import { AdminTabPathContext, setAdminTabPlace } from '@/hooks/use-admin-navigation';
import { useDeepLinkUrl } from '@/hooks/use-deep-link-url';
import { useIsFocusedProTab } from '@/hooks/use-pane-context';
import { ADMIN_ROOT } from '@/lib/admin/admin-nav';
import { getPathPrefix, withBasePath } from '@/lib/browser-navigation';
import { appPath } from '@/lib/deep-links';
import { selectHasUnsaved, useAdminUnsavedStore } from '@/stores/admin-unsaved-store';
import { registerProTabCloseInterceptor, useProTabStore } from '@/stores/pro-tab-store';
import { AdminLayoutClient } from './_layout-client';
import AdminPage from './[[...segments]]/page';
import ChangePasswordPage from './change-password/page';

/** Where the tab is; the one tab the console has. */
const tabPath = () => useProTabStore.getState().tabs.find((tab) => tab.kind === 'admin')?.adminPath ?? ADMIN_ROOT;
const PLACE = { path: tabPath, go: (path: string) => useProTabStore.getState().showAdminPage(path) };

/**
 * The admin console as a tab of the Pro shell: the same layout and pages as
 * under /admin, with the page kept in the tab. The address bar follows it
 * while the tab is in front, as it does Settings.
 */
export function AdminTab({ tabId }: { tabId: string }) {
  // Before the pages draw: they read their address while they do.
  useMemo(() => setAdminTabPlace(PLACE), []);
  useEffect(() => {
    setAdminTabPlace(PLACE);
    return () => setAdminTabPlace(null);
  }, []);

  const path = useProTabStore((s) => s.tabs.find((tab) => tab.id === tabId)?.adminPath) ?? ADMIN_ROOT;
  const isFocused = useIsFocusedProTab();
  // A mount path only the locale in the address tells (lib/browser-navigation.ts)
  // is lost under /admin, which has none: the other tabs would ask the wrong server path.
  const mountFromAddress = !process.env.NEXT_PUBLIC_BASE_PATH && getPathPrefix() !== '';
  useDeepLinkUrl(!isFocused ? null : mountFromAddress ? appPath('/pro') : withBasePath(path.split('#')[0]));

  // Its unsaved edits ask before it closes, with the question over the tab.
  useEffect(() => registerProTabCloseInterceptor(tabId, () => {
    const { setActiveTab, closeTab } = useProTabStore.getState();
    if (selectHasUnsaved(useAdminUnsavedStore.getState())) setActiveTab(tabId);
    useAdminUnsavedStore.getState().requestLeave(() => closeTab(tabId));
  }), [tabId]);

  return (
    <AdminTabPathContext.Provider value={path}>
      <div data-admin-console="" className="h-full">
        <AdminLayoutClient onClose={() => useProTabStore.getState().closeTab(tabId)}>
          {path.startsWith('/admin/change-password') ? <ChangePasswordPage /> : <AdminPage />}
        </AdminLayoutClient>
      </div>
    </AdminTabPathContext.Provider>
  );
}
