import { create } from 'zustand';
import { apiFetch } from '@/lib/browser-navigation';
import { IS_LITE } from '@/lib/lite';
import type { UpdateStatus } from '@/lib/version-check/types';

const POLL_INTERVAL_MS = 15 * 60 * 1000;

interface UpdateState {
  status: UpdateStatus | null;
  loading: boolean;
  lastFetchedAt: number | null;

  fetchStatus: () => Promise<void>;
  startPolling: () => void;
  stopPolling: () => void;
}

let pollTimer: ReturnType<typeof setInterval> | null = null;
let inFlight: Promise<void> | null = null;

interface ApiResponse {
  status: UpdateStatus | null;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
}

export const useUpdateStore = create<UpdateState>()((set, get) => ({
  status: null,
  loading: false,
  lastFetchedAt: null,

  fetchStatus: async () => {
    if (inFlight) return inFlight;
    set({ loading: true });
    inFlight = (async () => {
      try {
        const res = await apiFetch('/api/system/update-status');
        if (!res.ok) return;
        const body = (await res.json()) as ApiResponse;
        set({
          status: body.status,
          lastFetchedAt: Date.now(),
        });
      } catch {
        // Silent - the notice just won't appear, no need to disrupt the UI.
      } finally {
        set({ loading: false });
        inFlight = null;
      }
    })();
    return inFlight;
  },

  startPolling: () => {
    // The update check is served by the Node.js backend; the static build has none.
    if (IS_LITE) return;
    if (pollTimer) {
      // Signed-out visitors get no status, and the store outlives the
      // sign-in, so a view that opens without one asks again instead of
      // waiting for the next poll.
      if (!get().status) void get().fetchStatus();
      return;
    }
    void get().fetchStatus();
    pollTimer = setInterval(() => {
      void get().fetchStatus();
    }, POLL_INTERVAL_MS);
  },

  stopPolling: () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  },
}));

// Selectors. Keep them outside the store creator so components subscribing
// to a single derived value don't re-render on unrelated state changes.

// A status whose `current` isn't the build we're running was cached by a
// previous version and can't be trusted - after an upgrade it still reports
// the old version as outdated (#913). The server drops those too; this is the
// last line of defence against a response cached in the browser.
function isStale(st: UpdateStatus): boolean {
  const running = (process.env.NEXT_PUBLIC_APP_VERSION || '').trim();
  return !!running && st.current !== running;
}

// Used by the admin shield + admin sidebar to show a dot when an update is
// available.
export function selectHasUpdate(s: UpdateState): boolean {
  const st = s.status;
  if (!st || !st.updateAvailable || st.severity === 'unknown') return false;
  return !isStale(st);
}
