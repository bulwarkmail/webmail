import { startNavigationProgress } from "./lib/navigation-progress";

/**
 * Next calls this when the app router starts a navigation: a link, a
 * router.push or replace, Back or Forward. It starts the page-loading bar
 * (lib/navigation-progress.ts).
 */
export function onRouterTransitionStart(url: string): void {
  startNavigationProgress(url);
}
