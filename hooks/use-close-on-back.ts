"use client";

import { useEffect, useRef, useState } from "react";
import { generateUUID } from "@/lib/uuid";
import { useOwnsKeyboard } from "@/hooks/use-pane-context";

const STATE_KEY = "__closeOnBack";
/** On an entry the page pushed above an open layer's: it carries the layer's mark, but isn't the layer's to take off. */
const ABOVE_KEY = "__aboveCloseOnBack";

// Closing one layer can leave an asynchronous Back traversal in flight. The
// next layer must not push its entry until that completes, or the traversal
// would pop it and close the layer at once.
let pendingHistoryBack: Promise<void> | null = null;

/**
 * Resolves once the Back a closed layer took to remove its history entry has
 * landed. A navigation started before then would be undone by it.
 */
export function historySettled(): Promise<void> {
  return pendingHistoryBack ?? Promise.resolve();
}

const currentState = () => (window.history.state ?? {}) as Record<string, unknown>;
const currentEntry = () => currentState()[STATE_KEY];
const isOwnEntry = (id: string) => currentEntry() === id && !currentState()[ABOVE_KEY];

// The layer whose entry is about to be taken off, until this commit's effects have run.
let closingEntry: string | null = null;

/**
 * Pushes the entry of a navigation within the page. Its state goes on from the current
 * entry's, and so would the mark of a layer on it: the layer then took the new entry for
 * its own and went back over the navigation.
 * - The layer closes in the same commit (another tab opened over a form): the entry takes
 *   the place of the layer's, which nothing would take off any more.
 * - The layer stays open (the next message in full screen): the entry goes above it.
 */
export function pushPageEntry(state: Record<string, unknown>, url?: string): void {
  const { [STATE_KEY]: layer, [ABOVE_KEY]: above, ...rest } = state;
  if (!layer) window.history.pushState(rest, "", url);
  else if (layer !== closingEntry) window.history.pushState({ ...state, [ABOVE_KEY]: true }, "", url);
  else if (above) window.history.pushState(rest, "", url);
  else window.history.replaceState(rest, "", url);
}

interface UseCloseOnBackOptions {
  /** Called when browser Back (or the phone's back gesture) leaves the entry. */
  onBack: () => void;
  /** Whether the layer is open: it holds a history entry while it is. */
  active?: boolean;
  /**
   * Whether Back should stay on the layer for now, e.g. an editor with
   * unsaved changes that asks first. Checked as Back lands: the entry is put
   * back at once, so another Back while `onBack` asks is caught too, and
   * `onBack` decides whether to close.
   */
  shouldHold?: () => boolean;
}

export interface CloseOnBack {
  /** Holds an entry again after `onBack` decided to stay open. */
  rearm: () => void;
  /** Whether the entry is there now, e.g. before a `router.back()` that must leave for real. */
  armed: () => boolean;
}

/**
 * Lets the browser's Back close an overlay, panel or editor instead of
 * leaving the page (R5). While `active`, the layer holds a history entry of
 * its own and Back calls `onBack`. Closed any other way, the entry is taken
 * back off, so no stray steps are left for Back to walk through:
 * - not when a navigation in the same commit (leaving through the rail)
 *   has pushed its own entry by then, which must not be undone;
 * - and once the clean-up Back has landed, the address bar shows the URL
 *   the page wrote for the closed state, not the older one of the entry
 *   below;
 * - not when the layer only lost the focus of its Pro tab: going back would bring the tab
 *   back to the front. The entry stays, as one of the page's own.
 * The entry copies the current state, Next's router state included.
 *
 * In a Pro tab the layer holds its entry while the tab has the focus: behind another tab
 * Back is not for it, and it gets a new one when the tab is back in front.
 */
export function useCloseOnBack({ onBack, active: open = true, shouldHold }: UseCloseOnBackOptions): CloseOnBack {
  const inFront = useOwnsKeyboard();
  const active = open && inFront;
  const inFrontRef = useRef(inFront);
  inFrontRef.current = inFront;
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const shouldHoldRef = useRef(shouldHold);
  shouldHoldRef.current = shouldHold;
  const rearmRef = useRef<() => void>(() => {});
  const armedRef = useRef(false);

  useEffect(() => {
    if (!active || typeof window === "undefined") return;
    let cancelled = false;
    let entryId: string | null = null;

    const onPop = (event: PopStateEvent) => {
      // Forward into our own entry is not a Back.
      if (!entryId || (event.state as Record<string, unknown> | null)?.[STATE_KEY] === entryId) return;
      entryId = null;
      armedRef.current = false;
      window.removeEventListener("popstate", onPop);
      if (shouldHoldRef.current?.()) push();
      onBackRef.current();
    };
    function push() {
      if (cancelled || entryId) return;
      entryId = generateUUID();
      armedRef.current = true;
      window.history.pushState({ ...window.history.state, [STATE_KEY]: entryId, [ABOVE_KEY]: undefined }, "");
      window.addEventListener("popstate", onPop);
    }
    rearmRef.current = push;

    // Deferred, so Strict Mode's setup/cleanup/setup replay can cancel the
    // first setup without scheduling a browser Back traversal.
    const timer = window.setTimeout(async () => {
      if (pendingHistoryBack) await pendingHistoryBack;
      push();
    }, 0);

    return () => {
      cancelled = true;
      rearmRef.current = () => {};
      armedRef.current = false;
      window.clearTimeout(timer);
      window.removeEventListener("popstate", onPop);
      const ours = entryId;
      if (!ours || currentEntry() !== ours) return;
      closingEntry = ours;
      // After this commit's effects: by then a navigation in the same commit
      // has pushed its entry, and the page has written the URL for the
      // closed state.
      queueMicrotask(() => {
        if (closingEntry === ours) closingEntry = null;
        if (!isOwnEntry(ours)) return;
        // Another tab is in front, and its entry isn't written yet (Mail still loading) or
        // was written over this one (the first after a reload).
        if (!inFrontRef.current) {
          const { [STATE_KEY]: _mark, ...rest } = currentState();
          window.history.replaceState(rest, "");
          return;
        }
        const url = window.location.href;
        pendingHistoryBack = new Promise<void>((resolve) => {
          // Tidying up, not a navigation, so Next.js must not hear of it. To
          // its router this Back is a route change when the page has written
          // the URL by hand: under the Pro shell, whose one route is /pro, it
          // sent the whole shell through its takeover whenever a dialog closed.
          window.addEventListener("popstate", (event) => {
            event.stopImmediatePropagation();
            if (window.location.href !== url) window.history.replaceState(window.history.state, "", url);
            pendingHistoryBack = null;
            resolve();
          }, { once: true, capture: true });
        });
        window.history.back();
      });
    };
  }, [active]);

  // The same object every render, so callers can list it as a dependency.
  const [api] = useState<CloseOnBack>(() => ({ rearm: () => rearmRef.current(), armed: () => armedRef.current }));
  return api;
}
