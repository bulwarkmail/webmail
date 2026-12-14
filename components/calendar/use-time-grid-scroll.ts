"use client";

import { useEffect, useLayoutEffect, useRef, useState, useCallback } from "react";
import { useScrollWindow, useHiddenScrollKeeper, getScrollStart, setScrollStart, scrollToStart } from "@/hooks/use-scroll-window";
import { dayKey, type ScrollWindowViewProps } from "@/lib/calendar-scroll-window";

export function useTimeGridWidth(
  rootRef: React.RefObject<HTMLDivElement | null>,
  initialWidth: number,
  gutterWidth: number,
  measureColWidth: (root: HTMLElement | null) => number,
) {
  const [colWidth, setColWidth] = useState(initialWidth);
  const [viewportWidth, setViewportWidth] = useState(0);
  // An inactive Pro tab is hidden, not unmounted (#1762).
  const keeper = useHiddenScrollKeeper(rootRef);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => {
      if (keeper.isHidden()) return;
      setColWidth(measureColWidth(root));
      setViewportWidth(Math.max(0, root.clientWidth - gutterWidth));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [measureColWidth, gutterWidth, keeper, rootRef]);

  // Every scroll offset is computed with the column width that is rendered.
  // When that width changes (first measurement, resize) keep the same day at
  // the start.
  const renderedColWidthRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const prev = renderedColWidthRef.current;
    renderedColWidthRef.current = colWidth;
    if (!root || prev === null || prev === colWidth) return;
    setScrollStart(root, "horizontal", Math.round(getScrollStart(root, "horizontal") / prev) * colWidth);
  }, [colWidth, rootRef]);
  return { colWidth, viewportWidth, keeper };
}

interface GridScroll extends ScrollWindowViewProps {
  rootRef: React.RefObject<HTMLDivElement | null>;
  keeper: ReturnType<typeof useHiddenScrollKeeper>;
  days: Date[];
  colWidth: number;
  focusIndex: number;
  onVisibleKey: (key: string) => void;
}

export function useTimeGridScroll({
  rootRef, keeper, days, colWidth, focusIndex, onVisibleKey,
  isLoading = false, windowKey, focus, onExtendStart, onExtendEnd, onVisibleDateChange,
}: GridScroll) {
  const startSentinelRef = useRef<HTMLDivElement>(null);
  const endSentinelRef = useRef<HTMLDivElement>(null);
  const colCount = days.length;
  const scrollToFocus = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const align = () => setScrollStart(root, "horizontal", focusIndex * colWidth);
    if (keeper.isHidden()) keeper.whenShown(align);
    else align();
  }, [focusIndex, colWidth, keeper, rootRef]);

  useScrollWindow({
    scrollRef: rootRef,
    axis: "horizontal",
    isLoading,
    windowKey,
    focusNonce: focus.nonce,
    scrollToFocus,
    onExtendStart,
    onExtendEnd,
    startSentinelRef,
    endSentinelRef,
    contentKey: days,
    anchorSelector: "[data-day]",
  });

  // Report the day in view so the title and mini calendar follow, and settle
  // on a whole day once the scrolling has stopped. (CSS scroll snapping is
  // not used: browsers re-snap on their own when columns are prepended,
  // which would double the scroll correction.)
  const visibleKeyRef = useRef<string | null>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const snapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleStripScroll = useCallback(() => {
    if (snapTimerRef.current !== null) clearTimeout(snapTimerRef.current);
    // Hidden, the position reads 0: that is no day the user scrolled to.
    if (keeper.isHidden()) return;
    snapTimerRef.current = setTimeout(() => {
      snapTimerRef.current = null;
      const root = rootRef.current;
      if (!root || colWidth <= 0 || keeper.isHidden()) return;
      const start = getScrollStart(root, "horizontal");
      const snapped = Math.round(start / colWidth) * colWidth;
      if (Math.abs(snapped - start) > 1) scrollToStart(root, "horizontal", snapped);
    }, 150);
    if (scrollFrameRef.current !== null) return;
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      const root = rootRef.current;
      if (!root || colWidth <= 0 || keeper.isHidden()) return;
      const index = Math.max(0, Math.min(colCount - 1, Math.round(getScrollStart(root, "horizontal") / colWidth)));
      const day = days[index];
      if (!day) return;
      const key = dayKey(day);
      if (key === visibleKeyRef.current) return;
      visibleKeyRef.current = key;
      onVisibleKey(key);
      onVisibleDateChange?.(day);
    });
  }, [rootRef, colWidth, colCount, days, onVisibleDateChange, onVisibleKey, keeper]);
  useEffect(() => () => {
    if (snapTimerRef.current !== null) clearTimeout(snapTimerRef.current);
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
  }, []);
  return { handleStripScroll, startSentinelRef, endSentinelRef };
}
