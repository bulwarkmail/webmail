// A plugin moving the tab to one of its own pages (api.ui.openPage): a link
// in its dialog or banner to a record its page shows. Only the plugin's own
// pages, so a plugin can never send the tab anywhere else; the path is the
// one the `app-page` slot gets as `path`. The app's router answers through
// the handler PluginPageNavigator sets; without one (nothing mounted yet)
// the request resolves to false and the plugin can open a tab instead.

import { findPage, isRememberedOnly } from './pages';
import { pluginPageHref } from '@/hooks/use-plugin-pages';
import { latestHandler } from './latest-handler';
import { assertWithinRate } from './host-api-input';

/** The longest path a plugin may pass. */
export const MAX_PAGE_PATH_LENGTH = 2000;

/** At most this many pages closed a minute: the tab that comes up next could get a click meant for the page. */
export const PAGE_CLOSES_PER_MINUTE = 10;

export type PageNavigationHandler = (href: string) => void;
export type PageCloseHandler = (pluginId: string, pageId: string) => void;

// The Pro shell opens a tab where the router would leave the page, so it answers while it
// is up, whichever of the two came first.
const handlers = latestHandler<PageNavigationHandler>();
const routers = latestHandler<PageNavigationHandler>();
const closeHandlers = latestHandler<PageCloseHandler>();
const current = () => handlers.current() ?? routers.current();

export const onPageNavigation = handlers.add;
/** The app's router, for when nothing above takes the page. */
export const onRouterNavigation = routers.add;
/** The Tabs layout shell closes one of a plugin's own page tabs while it is up. */
export const onPageClose = closeHandlers.add;

/**
 * The in-app href of a plugin's page and a path below it, each segment
 * encoded once (the route decodes each once), or an error the plugin sees.
 */
export function pagePathHref(pluginId: string, pageId: unknown, path: unknown): string {
  if (typeof pageId !== 'string' || !findPage(pluginId, pageId)) {
    throw new Error(`ui.openPage: "${String(pageId)}" is not a page of this plugin`);
  }
  const href = pluginPageHref({ pluginId, id: pageId });
  if (path === undefined || path === null || path === '') return href;
  if (typeof path !== 'string') throw new Error('ui.openPage: path must be a string');
  if (path.length > MAX_PAGE_PATH_LENGTH) throw new Error(`ui.openPage: path longer than ${MAX_PAGE_PATH_LENGTH} characters`);
  const segments = path.replace(/^\/+/, '').split('/');
  if (segments.some((s) => s === '.' || s === '..')) throw new Error('ui.openPage: path must not contain "." or ".." segments');
  return `${href}/${segments.map(encodeURIComponent).join('/')}`;
}

/** Checks the request and moves the tab: true when it went, false when nothing could take it. */
export function requestPageNavigation(pluginId: string, pageId: unknown, path: unknown): boolean {
  return navigateInApp(pagePathHref(pluginId, pageId, path));
}

/**
 * Checks that `pageId` is a page this plugin registered itself via setPages,
 * then asks the Tabs layout to close that page's tab if it is open. Always
 * returns void so a plugin cannot tell whether the tab was open or whether
 * the Tabs layout is active.
 */
export function requestPageClose(pluginId: string, pageId: unknown): void {
  if (typeof pageId !== 'string' || !pageId) {
    throw new Error('ui.closePage: pageId must be a non-empty string');
  }
  if (isRememberedOnly(pluginId) || !findPage(pluginId, pageId)) {
    throw new Error(`ui.closePage: "${pageId.slice(0, 64)}" is not a page of this plugin`);
  }
  // Counted whether or not the page is open, or the limit would tell.
  assertWithinRate('ui.closePage', 'close-page', pluginId, PAGE_CLOSES_PER_MINUTE, 'a minute');
  closeHandlers.current()?.(pluginId, pageId);
}

/** Whether something can move the tab now (the router is mounted). */
export function canNavigateInApp(): boolean {
  return !!current();
}

/** Moves the tab to an in-app href the host built: false while nothing can. */
export function navigateInApp(href: string): boolean {
  const handler = current();
  if (!handler) return false;
  handler(href);
  return true;
}

/**
 * Moves the tab through the router, which keeps the page, and with it the app lock's key.
 * A full load makes the user type the PIN again.
 */
export function goInApp(routerHref: string, fullHref: string): void {
  if (navigateInApp(routerHref)) return;
  // full-load: no router in this window, as in a pop-out or before the app has mounted.
  window.location.assign(fullHref);
}

/** Test helper. */
export const resetPageNavigation = () => { handlers.clear(); routers.clear(); closeHandlers.clear(); };
