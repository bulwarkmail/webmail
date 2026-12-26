"use client";

import { useCallback, useLayoutEffect, useState, type RefObject } from "react";

interface PaneBox {
  /** From the window's edge on the reading side's start to the panes, which is the rail's width. */
  start: number;
  width: number;
}

/** The rail's own width (w-14), until the panes are measured. */
const RAIL_WIDTH = 56;

/**
 * Where the Pro shell's panes begin and how wide they are, for what stands in the row above
 * them and the rail. Measured, as a theme has a rail and a side panel of its own width.
 */
export function usePaneBox(area: RefObject<HTMLElement | null>, railFolded: boolean): [(el: HTMLElement | null) => void, PaneBox] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [box, setBox] = useState<PaneBox>({ start: railFolded ? 0 : RAIL_WIDTH, width: 0 });
  const attach = useCallback((next: HTMLElement | null) => {
    area.current = next;
    setEl(next);
  }, [area]);
  useLayoutEffect(() => {
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0) return;
      const rtl = getComputedStyle(el).direction === "rtl";
      const next = { start: Math.round(rtl ? document.documentElement.clientWidth - rect.right : rect.left), width: rect.width };
      setBox((prev) => (prev.start === next.start && Math.abs(prev.width - next.width) < 0.5 ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return [attach, box];
}
