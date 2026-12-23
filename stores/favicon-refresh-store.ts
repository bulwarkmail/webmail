import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { remembered } from '@/lib/remembered';

const WEEK_MS = 7 * 86_400_000;
/** The server counts lookups by the minute (lib/sender-icon-access.ts): after one there is room again. */
const NOT_NOW_MS = 60_000;

/**
 * Domains whose sender icon answered "no icon" (the 1x1 placeholder of
 * /api/favicon and /api/bimi), kept for a week so a reload asks only for
 * icons that exist and draws the initials at once for the rest. Scope
 * 'favicon' or 'bimi', id the domain. A load that failed for another reason
 * (offline, an error status) is kept for this tab only, and "not now" (the 1x2
 * placeholder: the server was busy) for a minute.
 */
export const failedSenderIcons = remembered<true>({
  key: 'bulwark-failed-sender-icons-v1',
  max: 600,
  maxAgeMs: WEEK_MS,
  parse: (raw) => (raw === true ? true : undefined),
});

/** Why a sender icon didn't show: the server said there is none, or not now, or the load failed. */
export type NoIconReason = 'none' | 'not-now' | 'failed';

export interface FailedDomains {
  has: (domain: string) => boolean;
  /** Whether the server said there is no icon: `has` for that reason alone. */
  none: (domain: string) => boolean;
  add: (domain: string, reason: NoIconReason) => void;
  clear: () => void;
  /** Calls back when what `none` says may have changed. */
  subscribe: (listener: () => void) => () => void;
}

function failedDomains(scope: 'favicon' | 'bimi'): FailedDomains {
  // Until when (ms) this tab doesn't ask for them.
  const thisTab = new Map<string, number>();
  const listeners = new Set<() => void>();
  const changed = () => { for (const listener of [...listeners]) listener(); };
  const none = (domain: string) => failedSenderIcons.get(scope, domain) === true;
  return {
    has: (domain) => (thisTab.get(domain) ?? 0) > Date.now() || none(domain),
    none,
    add: (domain, reason) => {
      thisTab.set(domain, reason === 'not-now' ? Date.now() + NOT_NOW_MS : Infinity);
      if (reason !== 'none' || none(domain)) return;
      failedSenderIcons.set(scope, domain, true);
      changed();
    },
    clear: () => {
      thisTab.clear();
      changed();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

// Domains whose favicon failed to load. Avatars skip them so a missing icon
// isn't requested again on every render, or on the next visit.
export const failedFaviconDomains = failedDomains('favicon');
// The same for BIMI logos (/api/bimi), by From domain; for an answer that came
// from its organisational domain, by failedBrandKey (lib/brand-lookup.ts).
export const failedBrandDomains = failedDomains('bimi');

/**
 * From domains below an organisational one whose own logo came in this
 * browser, for as long as the server keeps it. A place that may not have the
 * domain looked up itself (a list row of a message whose pictures were loaded
 * once) then asks the server for the answer it has.
 */
const ownBrandLogos = remembered<true>({
  key: 'bulwark-own-brand-logos-v1',
  max: 300,
  maxAgeMs: 86_400_000,
  parse: (raw) => (raw === true ? true : undefined),
});
const ownBrandLogoListeners = new Set<() => void>();
const ownBrandLogosChanged = () => { for (const listener of [...ownBrandLogoListeners]) listener(); };

export const brandLogosSeen = {
  has: (domain: string) => ownBrandLogos.get('bimi', domain) === true,
  add: (domain: string) => {
    if (ownBrandLogos.get('bimi', domain)) return;
    ownBrandLogos.set('bimi', domain, true);
    ownBrandLogosChanged();
  },
  delete: (domain: string) => {
    if (!ownBrandLogos.get('bimi', domain)) return;
    ownBrandLogos.delete('bimi', domain);
    ownBrandLogosChanged();
  },
  clear: () => {
    ownBrandLogos.clear();
    ownBrandLogosChanged();
  },
  subscribe: (listener: () => void) => {
    ownBrandLogoListeners.add(listener);
    return () => { ownBrandLogoListeners.delete(listener); };
  },
};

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
        failedSenderIcons.clear();
        failedFaviconDomains.clear();
        failedBrandDomains.clear();
        brandLogosSeen.clear();
        set({ refreshedAt: Date.now() });
      },
    }),
    { name: 'favicon-refresh', partialize: (s) => ({ refreshedAt: s.refreshedAt }) },
  ),
);
