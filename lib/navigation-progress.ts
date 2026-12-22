/**
 * Whether the bar at the top of the window shows that a page is loading
 * (components/layout/navigation-progress.tsx, #2196).
 *
 * instrumentation-client.ts starts it from Next's router: every link,
 * router.push or replace, and Back or Forward. The bar finishes it when the
 * new page has drawn. It shows only once a navigation has taken
 * SHOW_DELAY_MS, so a quick one doesn't flash it.
 *
 * Plain module state, no React: it runs before the app has hydrated.
 */

/** How long a navigation runs before the bar shows, as long as the mail list waits with its skeleton. */
export const SHOW_DELAY_MS = 300;
/** When the bar goes away anyway: a navigation that fails or lands on the same page never finishes. */
export const GIVE_UP_MS = 10_000;

let shown = false;
let showTimer: ReturnType<typeof setTimeout> | undefined;
let giveUpTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function setShown(next: boolean): void {
  if (shown === next) return;
  shown = next;
  for (const listener of listeners) listener();
}

/** The pathname of the page on screen; null until the first one has drawn. */
let drawnPath: string | null = null;

/**
 * Whether `href` opens the page on screen. Search and hash changes are
 * updates within the page, and the pathname the bar waits for would not
 * change. The address bar can't tell: on Back and Forward it already has the
 * new address. `href` comes without the deployment's base path when the
 * router pushes and with it on Back and Forward.
 */
function isCurrentPage(href: string): boolean {
  const target = new URL(href, window.location.href).pathname;
  const current = drawnPath ?? window.location.pathname;
  return target === current || `${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}${target}` === current;
}

/** The page at the current address has drawn: the navigation to it is over. */
export function pageDrawn(): void {
  drawnPath = window.location.pathname;
  finishNavigationProgress();
}

export function startNavigationProgress(href: string): void {
  if (isCurrentPage(href)) {
    finishNavigationProgress();
    return;
  }
  clearTimeout(giveUpTimer);
  giveUpTimer = setTimeout(finishNavigationProgress, GIVE_UP_MS);
  if (!shown && showTimer === undefined) {
    showTimer = setTimeout(() => {
      showTimer = undefined;
      setShown(true);
    }, SHOW_DELAY_MS);
  }
}

export function finishNavigationProgress(): void {
  clearTimeout(showTimer);
  clearTimeout(giveUpTimer);
  showTimer = undefined;
  giveUpTimer = undefined;
  setShown(false);
}

export function isNavigationProgressShown(): boolean {
  return shown;
}

export function subscribeNavigationProgress(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
