"use client";

import { createContext, useCallback, useContext, useMemo, useRef } from "react";
import { useQuietState } from "@/hooks/use-quiet-state";

export interface SourceView {
  /** The message of this reader that shows its source. */
  shownId: string | null;
  /** "View source" on a message; on the one that shows it, back to the message. */
  toggle: (emailId: string) => void;
  close: () => void;
}

/**
 * Which message of a reader or conversation shows its source: one at a time. `onLeave` runs
 * before a source takes a body's place.
 */
export function useSourceViewState(onLeave?: () => void): SourceView {
  const [shownId, setShownId] = useQuietState<string | null>(null);
  const leave = useRef(onLeave);
  leave.current = onLeave;
  const toggle = useCallback((emailId: string) => setShownId((shown) => {
    if (shown === emailId) return null;
    if (shown === null) leave.current?.();
    return emailId;
  }), [setShownId]);
  const close = useCallback(() => setShownId(null), [setShownId]);
  return useMemo(() => ({ shownId, toggle, close }), [shownId, toggle, close]);
}

const NONE: SourceView = { shownId: null, toggle: () => {}, close: () => {} };

/** For the messages of a conversation and their menus, below the reader that holds the state. */
export const SourceViewContext = createContext<SourceView>(NONE);
export const useSourceView = () => useContext(SourceViewContext);
