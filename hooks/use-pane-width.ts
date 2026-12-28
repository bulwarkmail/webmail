"use client";

import { useRef, useState } from "react";
import { storedWidth } from "@/lib/boot-skeleton/stored-width";
import { readText, writeText } from "@/lib/browser-storage";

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
  return storedWidth(readText(storageKey), limits.initial, limits.min, limits.max);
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
        writeText(storageKey, String(width));
      },
      onDoubleClick: () => {
        setWidth(limits.initial);
        writeText(storageKey, String(limits.initial));
      },
    },
  };
}
