/**
 * Tracks whether a partial first-screen i18n catalog (`IntlProvider partial`)
 * is still waiting for the rest of the locale catalog to load.
 *
 * Confirm dialogs whose strings live outside the first-screen subset await
 * `waitForFullCatalog()` before reading translations so they never open with a
 * blank title, message, or button during the first second after mail view load
 * (#2176). When no partial catalog is pending (full catalog, non-first-screen
 * routes, or unit tests), `isFullCatalogReady()` is true and
 * `waitForFullCatalog()` resolves immediately.
 */

type CatalogLoader = () => Promise<boolean>;

interface PendingCatalog {
  token: symbol;
  loadNow: CatalogLoader;
}

let pending: PendingCatalog | null = null;

/**
 * Registers an active partial catalog and returns a cleanup function.
 * Calling `markFullCatalogReady` (or the returned cleanup) clears it.
 */
export function registerPartialCatalog(loadNow: CatalogLoader): {
  token: symbol;
  clear: () => void;
} {
  const token = Symbol('partial-catalog');
  pending = { token, loadNow };
  return {
    token,
    clear: () => {
      if (pending?.token === token) pending = null;
    },
  };
}

/** True when the full locale catalog is loaded (or no partial catalog is active). */
export function isFullCatalogReady(): boolean {
  return pending === null;
}

/**
 * Triggers the pending full-catalog fetch immediately and waits for it to
 * settle, bounded by `timeoutMs` so offline / failed chunks never hang UI
 * actions. Resolves true once the full catalog is ready, false if loading
 * failed or timed out.
 */
export function waitForFullCatalog(timeoutMs = 3_000): Promise<boolean> {
  if (!pending) return Promise.resolve(true);
  const { loadNow } = pending;
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ready: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ready);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    void loadNow().then(finish, () => finish(false));
  });
}
