"use client";

import { useEffect, useRef } from "react";

/** How long dragged mail rests on a closed folder before it opens (#1952). */
export const DRAG_HOVER_OPEN_MS = 700;

/**
 * Calls `open` once `active` has stayed true for DRAG_HOVER_OPEN_MS: a folder
 * or heading that dragged mail rests on opens, so a subfolder under it can
 * take the drop. Leaving earlier cancels it.
 */
export function useDragHoverOpen(active: boolean, open: () => void): void {
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => openRef.current(), DRAG_HOVER_OPEN_MS);
    return () => clearTimeout(timer);
  }, [active]);
}
