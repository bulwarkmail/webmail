import { create, type StoreApi, type UseBoundStore } from "zustand";
import type { IJMAPClient } from "@/lib/jmap/client-interface";

/**
 * A server-side notification inbox (RFC 9670 ShareNotification,
 * draft-ietf-jmap-calendars CalendarEventNotification): the server records
 * an object per event, the client fetches them on login and on push, shows
 * them, and destroys them once shown. This factory holds the shared
 * fetch / acknowledge bookkeeping; the toaster components do the showing.
 */
export interface PendingNotificationStore<T extends { id: string }> {
  /** Notifications fetched but not yet shown / acknowledged. */
  pending: T[];
  /** The login they belong to: the one fetched for last. Ids are only unique within it. */
  owner: IJMAPClient | null;
  fetch: (client: IJMAPClient) => Promise<void>;
  /** Acknowledge shown notifications: drop them locally and destroy them on the server. */
  acknowledge: (client: IJMAPClient, ids: string[]) => Promise<void>;
  reset: () => void;
}

interface PendingNotificationSource<T> {
  /** Log label. */
  name: string;
  /** Lists the notifications, or null when the client cannot (demo, capability missing). */
  list: (client: IJMAPClient) => Promise<T[]> | null;
  destroy: (client: IJMAPClient, ids: string[]) => Promise<void> | undefined;
}

export function createPendingNotificationStore<T extends { id: string }>(
  source: PendingNotificationSource<T>,
): UseBoundStore<StoreApi<PendingNotificationStore<T>>> {
  // Ids already handed to the toaster; a fetch racing an acknowledge must not
  // re-queue them.
  let seen = new Set<string>();
  let inFlight: { done: Promise<void>; again: boolean } | null = null;

  return create<PendingNotificationStore<T>>((set, get) => ({
    pending: [],
    owner: null,

    fetch: (client) => {
      // Another login: what the last one left unshown waits on its server.
      if (get().owner !== client) {
        seen = new Set();
        inFlight = null;
        set({ pending: [], owner: client });
      }
      // A push may describe a change made after the server took its snapshot.
      // Read once more for the whole burst, without starting parallel reads.
      if (inFlight) {
        inFlight.again = true;
        return inFlight.done;
      }
      const listing = source.list(client);
      if (!listing) return Promise.resolve();
      const run = { again: false, done: Promise.resolve() };
      inFlight = run;
      run.done = (async () => {
        let next: Promise<T[]> | null = listing;
        try {
          while (next) {
            run.again = false;
            try {
              const list = await next;
              if (inFlight !== run) return;
              const fresh = list.filter((n) => !seen.has(n.id));
              for (const n of fresh) seen.add(n.id);
              if (fresh.length) set((state) => ({ pending: [...state.pending, ...fresh] }));
            } catch (error) {
              console.error(`Failed to fetch ${source.name}:`, error);
            }
            if (inFlight !== run || !run.again) return;
            next = source.list(client);
          }
        } finally {
          if (inFlight === run) inFlight = null;
        }
      })();
      return run.done;
    },

    acknowledge: async (client, ids) => {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      if (get().owner === client) set({ pending: get().pending.filter((n) => !idSet.has(n.id)) });
      try {
        await source.destroy(client, ids);
      } catch (error) {
        // Worst case the notification is shown again after a reload.
        console.error(`Failed to acknowledge ${source.name}:`, error);
      }
    },

    reset: () => {
      seen = new Set();
      inFlight = null;
      set({ pending: [], owner: null });
    },
  }));
}
