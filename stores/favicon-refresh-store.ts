import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { remembered } from '@/lib/remembered';

const WEEK_MS = 7 * 86_400_000;

/**
 * Domains whose sender icon answered "no icon" (the 1x1 placeholder of
 * /api/favicon and /api/bimi), kept for a week so a reload asks only for
 * icons that exist and draws the initials at once for the rest. Scope
 * 'favicon' or 'bimi', id the domain. A load that failed for another reason
 * (offline, an error status) is kept for this tab only.
 */
export const failedSenderIcons = remembered<true>({
  key: 'bulwark-failed-sender-icons-v1',
  max: 600,
  maxAgeMs: WEEK_MS,
  parse: (raw) => (raw === true ? true : undefined),
});

export interface FailedDomains {
  has: (domain: string) => boolean;
  /** `remember`: the server said there is no icon, so later visits skip it too. */
  add: (domain: string, remember?: boolean) => void;
  clear: () => void;
}

function failedDomains(scope: 'favicon' | 'bimi'): FailedDomains {
  const thisTab = new Set<string>();
  return {
    has: (domain) => thisTab.has(domain) || failedSenderIcons.get(scope, domain) === true,
    add: (domain, remember = false) => {
      thisTab.add(domain);
      if (remember) failedSenderIcons.set(scope, domain, true);
    },
    clear: () => thisTab.clear(),
  };
}

// Domains whose favicon failed to load. Avatars skip them so a missing icon
// isn't requested again on every render, or on the next visit.
export const failedFaviconDomains = failedDomains('favicon');
// The same for BIMI logos (/api/bimi), by From domain.
export const failedBrandDomains = failedDomains('bimi');

interface FaviconRefreshState {
  /** When the user last asked for fresh sender icons (ms), 0 if never. */
  refreshedAt: number;
  refresh: () => void;
}

// Sender favicons are cached for two weeks by the browser and by the
// /api/favicon proxy. Refreshing stamps a new time that avatars append to the
// favicon URL (so the browser and any proxy in between miss their cache) and
// that the route compares against its own cache entry (issue #960).
export const useFaviconRefreshStore = create<FaviconRefreshState>()(
  persist(
    (set) => ({
      refreshedAt: 0,
      refresh: () => {
        failedFaviconDomains.clear();
        failedBrandDomains.clear();
        failedSenderIcons.clear();
        set({ refreshedAt: Date.now() });
      },
    }),
    { name: 'favicon-refresh', partialize: (s) => ({ refreshedAt: s.refreshedAt }) },
  ),
);
