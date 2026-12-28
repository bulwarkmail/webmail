import type { MouseEvent } from 'react';
import { ADMIN_ROOT } from '@/lib/admin/admin-nav';
import { getPathPrefix } from '@/lib/browser-navigation';
import { isEmbedded } from '@/lib/iframe-bridge';
import { isProShellUp } from '@/lib/pro-shell';
import { useAdminUnsavedStore } from '@/stores/admin-unsaved-store';
import { useProTabStore } from '@/stores/pro-tab-store';

/** The console's page in a window of its own: it doesn't show inside another site's page. */
function openAdminWindow(path: string): void {
  window.open(`${getPathPrefix()}${path}`, '_blank', 'noopener,noreferrer');
}

/** Opens the admin console in its tab, on `path` when one is asked for. */
export function openAdminTab(path?: string): void {
  if (isEmbedded()) {
    openAdminWindow(path ?? ADMIN_ROOT);
    return;
  }
  const { openTab, showAdminPage } = useProTabStore.getState();
  openTab('admin');
  if (path && path !== ADMIN_ROOT) useAdminUnsavedStore.getState().requestLeave(() => showAdminPage(path));
}

/**
 * Goes to the admin console from the webmail: its tab while the Pro shell is
 * up, else its page, which is a load of its own (it is outside the [locale] tree).
 * While the webmail is embedded in another site, a window of its own.
 */
export function openAdminConsole(path: string = ADMIN_ROOT): void {
  if (isEmbedded() || isProShellUp()) openAdminTab(path);
  else window.location.assign(`${getPathPrefix()}${path}`);
}

/** For a link to the console: a plain click opens the tab or the window as openAdminConsole does, everything else is the browser's. */
export function onAdminLinkClick(path: string = ADMIN_ROOT) {
  return (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!isEmbedded() && !isProShellUp()) return;
    event.preventDefault();
    openAdminTab(path);
  };
}
