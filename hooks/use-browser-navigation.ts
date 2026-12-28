"use client";

import { useEffect, useRef } from "react";
import { isCustomView } from "@/lib/jmap/types";
import { generateUUID } from "@/lib/uuid";
import { pushPageEntry, restorableLayer, skipClosedLayer } from "@/hooks/use-close-on-back";
import type { ProPaneId } from "@/stores/pro-tab-store";

export interface NavSnapshot {
  mailboxId: string | null;
  emailId: string | null;
  threadId: string | null;
  composerOpen: boolean;
  sidebarOpen: boolean;
  /** Resume the reader when Pro takes over a reloaded message link. */
  fullscreen?: boolean;
  /**
   * The login the snapshot was taken in. Folder, message and conversation
   * ids name other things in any other login, so the page restores them only
   * while that login is the one on screen. Absent in entries written before
   * snapshots named it.
   */
  login?: string | null;
  /**
   * The open message's key in the list: in a list that mixes accounts
   * several rows can share an id.
   */
  emailKey?: string | null;
  /** The Pro tab in front of the focused pane. The shell writes these entries, not the page in the tab. */
  tab?: { id: string; pane: ProPaneId } | null;
}

interface StoredNavState extends NavSnapshot {
  navId: number;
  privateViewKey?: string;
}

interface UseBrowserNavigationOptions extends NavSnapshot {
  onRestore: (state: NavSnapshot) => void | Promise<void>;
  enabled?: boolean;
  /**
   * Whether this page has the browser's history at all. Off for a page in a Pro tab: the
   * shell around it has it, and Back must not move a page nobody sees.
   */
  owner?: boolean;
  /**
   * Permalink for a snapshot (#733). When supplied, the URL is rewritten
   * along with the history entry so the address bar is always a shareable
   * link to what the user is looking at. Return null to leave the URL alone
   * for that snapshot. Omit the option entirely for state-only history.
   */
  buildUrl?: (state: NavSnapshot) => string | null | undefined;
}

const STATE_KEY = "__mailNav";
let navIdCounter = 0;

function snapshotsEqual(
  a: NavSnapshot | undefined | null,
  b: NavSnapshot,
): boolean {
  if (!a) return false;
  return (
    a.mailboxId === b.mailboxId &&
    a.emailId === b.emailId &&
    a.threadId === b.threadId &&
    a.composerOpen === b.composerOpen &&
    a.sidebarOpen === b.sidebarOpen &&
    // The same ids in another login are another view.
    (a.login ?? null) === (b.login ?? null) &&
    (a.emailKey ?? null) === (b.emailKey ?? null) &&
    (a.tab?.id ?? null) === (b.tab?.id ?? null) &&
    (a.tab?.pane ?? null) === (b.tab?.pane ?? null)
  );
}

// Keep custom labels out of the browser's persisted history.state too.
function storeSnapshot(snapshot: NavSnapshot, views: Map<string, string>): StoredNavState {
  const stored: StoredNavState = { ...snapshot, navId: ++navIdCounter };
  if (snapshot.mailboxId && isCustomView(snapshot.mailboxId)) {
    // Reuse one key per view even when navigating many messages.
    const key = views.get(snapshot.mailboxId) ?? generateUUID();
    views.set(snapshot.mailboxId, key);
    stored.privateViewKey = key;
    stored.mailboxId = null;
  }
  return stored;
}

function restoreSnapshot(stored: StoredNavState | undefined, views: Map<string, string>) {
  if (!stored?.privateViewKey) return stored;
  for (const [mailboxId, key] of views) {
    if (key === stored.privateViewKey) return { ...stored, mailboxId };
  }
  return undefined;
}

function readStoredState(): StoredNavState | undefined {
  if (typeof window === "undefined") return undefined;
  const raw = window.history.state as Record<string, unknown> | null;
  if (!raw) return undefined;
  return raw[STATE_KEY] as StoredNavState | undefined;
}

// The redirect to Pro replaces the browser entry. Keep only the reader
// step and its identity until the linked message has loaded in the shell.
let reloadedReader: { nav: StoredNavState; layer: NonNullable<ReturnType<typeof restorableLayer>> } | null = null;

export function rememberReaderForRedirect(): void {
  const nav = readStoredState();
  const layer = restorableLayer();
  reloadedReader = nav?.tab && nav.emailId && layer ? { nav, layer } : null;
}

/** The Pro tab the current history entry was written for, if the Pro shell wrote it. */
export function historyEntryTab(): { id: string; pane: ProPaneId } | null {
  const tab = readStoredState()?.tab;
  return tab && typeof tab.id === "string" ? tab : null;
}

/**
 * Syncs in-app navigation state to the browser history stack so the browser
 * back / forward buttons (mouse buttons on desktop, gesture / hardware button
 * on mobile) navigate within the mail UI.
 *
 * - Pushes a new history entry whenever the captured snapshot changes from
 *   user action.
 * - Listens for popstate and calls onRestore so the page can apply the
 *   previous snapshot (mailbox, email, view, sidebar, conversation thread).
 *
 * Without `buildUrl` the URL is left untouched and only history state moves.
 * With it, each entry also carries a permalink, written through
 * history.push/replaceState - shallow routing that Next.js supports natively,
 * so the route tree is not re-rendered on every message the user opens.
 */
export function useBrowserNavigation({
  mailboxId,
  emailId,
  threadId,
  composerOpen,
  sidebarOpen,
  login,
  emailKey,
  tab,
  onRestore,
  enabled = true,
  owner = true,
  buildUrl,
}: UseBrowserNavigationOptions) {
  // Counter so overlapping restores don't accidentally clear the flag
  // belonging to a later restore.
  const popDepthRef = useRef(0);
  const isApplyingPopRef = useRef(false);
  const restoreRef = useRef(onRestore);
  const buildUrlRef = useRef(buildUrl);
  const lastNavId = useRef<number | undefined>(undefined);
  const initializedRef = useRef(false);
  const privateViews = useRef(new Map<string, string>());

  // Always keep the latest restore callback in a ref so the popstate
  // listener never sees a stale closure.
  restoreRef.current = onRestore;
  // Same for the URL builder: it closes over the mailbox list, which arrives
  // after the first render, and the effect below must not re-run for it.
  buildUrlRef.current = buildUrl;

  // Install the popstate listener once.
  useEffect(() => {
    if (typeof window === "undefined" || !owner) return;

    const handlePop = (event: PopStateEvent) => {
      reloadedReader = null;
      const raw = event.state as Record<string, unknown> | null;
      const state = restoreSnapshot(raw?.[STATE_KEY] as StoredNavState | undefined, privateViews.current);
      if (!state) return;
      // The layer copied the page's navId. Coming from that page means
      // Forward, coming from a later message means Back.
      if (raw && skipClosedLayer(raw, state.navId === lastNavId.current)) return;
      lastNavId.current = state.navId;

      // Hold the "applying pop" flag for the entire restore - including any
      // async work like fetching email content - so the resulting state
      // updates don't trigger a fresh history push that would undo the
      // user's back / forward navigation.
      popDepthRef.current += 1;
      isApplyingPopRef.current = true;

      const settle = () => {
        popDepthRef.current -= 1;
        if (popDepthRef.current === 0) {
          // One extra macrotask so React has flushed any state updates
          // dispatched at the very end of the restore.
          setTimeout(() => {
            if (popDepthRef.current === 0) {
              isApplyingPopRef.current = false;
            }
          }, 0);
        }
      };

      let result: void | Promise<void>;
      try {
        result = restoreRef.current(state);
      } catch (error) {
        settle();
        throw error;
      }

      if (result && typeof (result as Promise<void>).then === "function") {
        (result as Promise<void>).finally(settle);
      } else {
        settle();
      }
    };

    window.addEventListener("popstate", handlePop);
    return () => window.removeEventListener("popstate", handlePop);
  }, [owner]);

  // Push a new history entry whenever the navigation snapshot changes.
  const tabId = tab?.id;
  const tabPane = tab?.pane;
  useEffect(() => {
    if (!enabled || !owner) return;
    if (typeof window === "undefined") return;
    if (isApplyingPopRef.current) return;
    const shownTab = tabId && tabPane ? { tab: { id: tabId, pane: tabPane } } : {};

    const snapshot: NavSnapshot = {
      mailboxId,
      emailId,
      threadId,
      composerOpen,
      sidebarOpen,
      // Only when the page names them: a page that does not keeps its entries as they were.
      ...(login !== undefined ? { login } : {}),
      ...(emailKey !== undefined ? { emailKey } : {}),
      ...shownTab,
    };

    // While the linked message loads, the shell may publish its folder
    // first. A different tab or login cancels the handoff.
    if (reloadedReader && snapshot.tab && (snapshot.emailId ||
      snapshot.tab.id !== reloadedReader.nav.tab?.id || snapshot.login !== reloadedReader.nav.login)) {
      const { nav, layer } = reloadedReader;
      reloadedReader = null;
      if (snapshotsEqual(nav, snapshot)) {
        window.history.replaceState({ ...window.history.state, [STATE_KEY]: nav, ...layer }, "");
        navIdCounter = Math.max(navIdCounter, nav.navId);
        lastNavId.current = nav.navId;
        initializedRef.current = true;
        void restoreRef.current({ ...snapshot, fullscreen: true });
        return;
      }
    }

    const existing = restoreSnapshot(readStoredState(), privateViews.current);
    if (snapshotsEqual(existing, snapshot)) {
      lastNavId.current = existing?.navId;
      // A reload already has its initial entry. The next tab needs its own.
      initializedRef.current = true;
      return;
    }

    const stored = storeSnapshot(snapshot, privateViews.current);
    lastNavId.current = stored.navId;
    const baseState = (window.history.state ?? {}) as Record<string, unknown>;
    const newState = { ...baseState, [STATE_KEY]: stored };
    // `history.pushState(state, "", undefined)` keeps the current URL, which is
    // exactly the old state-only behaviour when no builder is supplied.
    const newUrl = buildUrlRef.current?.(snapshot) ?? undefined;

    if (!initializedRef.current) {
      initializedRef.current = true;

      if (emailId || threadId) {
        // The app is initializing directly on an email/thread view (e.g. the
        // user navigated here from /settings or an external link).  Seed a
        // "list" history entry first so that the toolbar back button returns
        // to the list instead of leaving the app entirely.
        const listSnapshot: NavSnapshot = {
          mailboxId,
          emailId: null,
          threadId: null,
          composerOpen: false,
          sidebarOpen,
          ...(login !== undefined ? { login } : {}),
          ...(emailKey !== undefined ? { emailKey: null } : {}),
          ...shownTab,
        };
        const listStored = storeSnapshot(listSnapshot, privateViews.current);
        const baseState = (window.history.state ?? {}) as Record<
          string,
          unknown
        >;
        window.history.replaceState(
          { ...baseState, [STATE_KEY]: listStored },
          "",
          buildUrlRef.current?.(listSnapshot) ?? undefined,
        );
        // Now push the actual email state on top of the synthetic list entry.
        pushPageEntry(newState, newUrl);
      } else {
        // Replace the current entry on the very first run so we don't
        // create an extra step the user has to back through to leave the app.
        window.history.replaceState(newState, "", newUrl);
      }
    } else {
      pushPageEntry(newState, newUrl);
    }
  }, [enabled, owner, mailboxId, emailId, threadId, composerOpen, sidebarOpen, login, emailKey, tabId, tabPane]);
}
