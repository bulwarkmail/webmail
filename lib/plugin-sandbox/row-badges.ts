// Plugins' row badges (onEmailListItemRender) are cached per message and
// keyword state. A plugin whose answer changed for another reason (a task
// was created elsewhere) asks for a refresh with api.ui.refreshRowBadges().

let generation = 0;
let lastRefresh = 0;
/** The refresh that runs once the interval is over, for calls that came too soon. */
let trailing: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

/** How often a refresh may happen. */
export const ROW_BADGE_REFRESH_INTERVAL_MS = 1000;

export function rowBadgeGeneration(): number {
  return generation;
}

export function subscribeRowBadges(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function bump(): void {
  generation += 1;
  for (const l of listeners) {
    try { l(); } catch { /* ignore */ }
  }
}

/**
 * A plugin's onEmailListItemRender handler came or went: ask every row
 * again. The list usually renders before the plugins have started, and
 * those rows would otherwise never show the plugin's badges.
 */
export function rowBadgeHandlersChanged(): void {
  bump();
}

/**
 * Ask every visible row again, at most once a second. A call within the
 * second isn't lost: the calls in it come together into one refresh when
 * the second is over (true: refreshed now; false: coming then).
 */
export function refreshRowBadges(now = Date.now()): boolean {
  const wait = ROW_BADGE_REFRESH_INTERVAL_MS - (now - lastRefresh);
  if (wait > 0) {
    trailing ??= setTimeout(() => {
      trailing = null;
      lastRefresh = Date.now();
      bump();
    }, wait);
    return false;
  }
  if (trailing) { clearTimeout(trailing); trailing = null; }
  lastRefresh = now;
  bump();
  return true;
}

/** Test helper. */
export function resetRowBadgeRefresh(): void {
  generation = 0;
  lastRefresh = 0;
  if (trailing) { clearTimeout(trailing); trailing = null; }
}
