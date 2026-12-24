"use client";

import { useCallback, useLayoutEffect, useState, type CSSProperties, type RefObject } from "react";
import { isDocumentRTL } from "@/i18n/direction";

/**
 * Where a popover opens from its button:
 * - `beside`: next to it, 8px away on its far side, bottoms level (the
 *   navigation rail's popovers), kept 8px above the window's bottom edge.
 * - `below-start`: under it, 4px down, lined up with its start edge.
 * - `below-end`: under it, lined up with its end edge, kept 8px inside the
 *   window (a top bar's menus at the window's end).
 * - `above-end`: over it, 4px up, lined up with its end edge (the status bar's).
 */
export type AnchorPlacement = "beside" | "below-start" | "below-end" | "above-end";

/** The fixed position of a popover opened from an element with this rect. */
export function anchoredStyle(rect: DOMRect, placement: AnchorPlacement, rtl: boolean): CSSProperties {
  switch (placement) {
    case "beside": {
      const bottom = Math.max(8, window.innerHeight - rect.bottom);
      return rtl
        ? { position: "fixed", right: window.innerWidth - rect.left + 8, bottom }
        : { position: "fixed", left: rect.right + 8, bottom };
    }
    case "below-start":
      return rtl
        ? { position: "fixed", right: window.innerWidth - rect.right, top: rect.bottom + 4 }
        : { position: "fixed", left: rect.left, top: rect.bottom + 4 };
    case "above-end": {
      const bottom = window.innerHeight - rect.top + 4;
      return rtl
        ? { position: "fixed", left: Math.max(8, rect.left), bottom }
        : { position: "fixed", right: Math.max(8, window.innerWidth - rect.right), bottom };
    }
    case "below-end":
      return rtl
        ? { position: "fixed", left: Math.max(8, rect.left), top: rect.bottom + 4 }
        : { position: "fixed", right: Math.max(8, window.innerWidth - rect.right), top: rect.bottom + 4 };
  }
}

/**
 * The position of a portalled popover opened from `anchorRef`, set before
 * the first paint whenever it opens: the popover would otherwise render one
 * frame as an unpositioned block at the end of <body>, shifting the page for
 * a split second. `update` places it again (on a resize).
 */
export function useAnchoredPosition(open: boolean, anchorRef: RefObject<HTMLElement | null>, placement: AnchorPlacement) {
  const [style, setStyle] = useState<CSSProperties>({});
  const update = useCallback(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    setStyle(anchoredStyle(anchor.getBoundingClientRect(), placement, isDocumentRTL()));
  }, [anchorRef, placement]);

  useLayoutEffect(() => {
    if (open) update();
  }, [open, update]);

  return { style, update };
}
