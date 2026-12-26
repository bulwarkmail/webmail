import type { MouseEvent } from 'react';
import { ADMIN_ROOT } from '@/lib/admin/admin-nav';
import { getPathPrefix } from '@/lib/browser-navigation';
import { isProShellUp } from '@/lib/pro-shell';
import { useAdminUnsavedStore } from '@/stores/admin-unsaved-store';
import { useProTabStore } from '@/stores/pro-tab-store';

/** Opens the admin console in its tab, on `path` when one is asked for. */
export function openAdminTab(path?: string): void {
  const { openTab, showAdminPage } = useProTabStore.getState();
  openTab('admin');
  if (path && path !== ADMIN_ROOT) useAdminUnsavedStore.getState().requestLeave(() => showAdminPage(path));
}

/**
 * Goes to the admin console from the webmail: its tab while the Pro shell is
 * up, else its page, which is a load of its own (it is outside the [locale] tree).
 */
export function openAdminConsole(path: string = ADMIN_ROOT): void {
  if (isProShellUp()) openAdminTab(path);
  else window.location.assign(`${getPathPrefix()}${path}`);
}

/** For a link to the console: a plain click opens the tab while the Pro shell is up, everything else is the browser's. */
export function onAdminLinkClick(path: string = ADMIN_ROOT) {
  return (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!isProShellUp()) return;
    event.preventDefault();
    openAdminTab(path);
  };
}
