"use client";

import { useRef, useState } from "react";
import { storedWidth } from "@/lib/boot-skeleton/stored-width";

export interface PaneWidthLimits {
  /** The width before the user drags, and after a double-click on the handle. */
  initial: number;
  min: number;
  max: number;
}

function clampWidth(width: number, { min, max }: PaneWidthLimits): number {
  return Math.max(min, Math.min(max, width));
}

/**
 * The stored width, inside the limits; the initial one when nothing usable is
 * stored. Read as the boot skeleton reads it (storedWidth), so the skeleton
 * draws the pane at this width.
 */
export function readPaneWidth(storageKey: string, limits: PaneWidthLimits): number {
  try {
    return storedWidth(localStorage.getItem(storageKey), limits.initial, limits.min, limits.max);
  } catch {
    return limits.initial;
  }
}

function writePaneWidth(storageKey: string, width: number): void {
  try {
    localStorage.setItem(storageKey, String(width));
  } catch {
    // Storage blocked or full: the width lasts this visit.
  }
}

/**
 * The width of a pane at the start of an app's row (a sidebar, a list),
 * dragged with a ResizeHandle and remembered in this browser under
 * `storageKey`. A double-click on the handle puts back the initial width.
 *
 * ```tsx
 * const sidebar = usePaneWidth("calendar-sidebar-width", { initial: 256, min: 180, max: 400 });
 * <div style={{ width: `${sidebar.width}px` }} />
 * <ResizeHandle pane="sidebar" {...sidebar.handleProps} />
 * ```
 */
export function usePaneWidth(storageKey: string, limits: PaneWidthLimits) {
  const [width, setWidth] = useState(() => readPaneWidth(storageKey, limits));
  const [isResizing, setIsResizing] = useState(false);
  const dragStartWidth = useRef(width);

  return {
    width,
    /** True while the handle is dragged: the pane's width transition is off then. */
    isResizing,
    /** The ResizeHandle's value, limits and handlers. */
    handleProps: {
      value: width,
      min: limits.min,
      max: limits.max,
      onResizeStart: () => {
        dragStartWidth.current = width;
        setIsResizing(true);
      },
      onResize: (delta: number) => setWidth(clampWidth(dragStartWidth.current + delta, limits)),
      onResizeEnd: () => {
        setIsResizing(false);
        writePaneWidth(storageKey, width);
      },
      onDoubleClick: () => {
        setWidth(limits.initial);
        writePaneWidth(storageKey, limits.initial);
      },
    },
  };
}
