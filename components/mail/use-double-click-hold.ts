"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent, type RefObject } from "react";

/** The time a system usually gives a second click. */
const DOUBLE_CLICK_MS = 500;
/** Further than this and the next press is meant for the message. */
const MOVED_PX = 4;

export interface DoubleClickHold {
  /** The list still takes the mouse, unseen, over the message that was just clicked. */
  held: boolean;
  release: () => void;
  /** For the pane the rows are in. */
  onClickCapture: (event: MouseEvent<HTMLElement>) => void;
}

/**
 * Where a message opens in the list's place, the list is gone when the second click of a
 * double click arrives. So the message shows at once, and the list stays over it, unseen,
 * until the second click has come, the mouse moves on or the time for it is over. The
 * rows then see a double click as they do beside a reading pane.
 */
export function useDoubleClickHold(listRef: RefObject<HTMLElement | null>): DoubleClickHold {
  const [held, setHeld] = useState(false);
  const from = useRef({ x: 0, y: 0 });
  const release = useCallback(() => setHeld(false), []);

  useEffect(() => {
    if (!held) return;
    const timer = window.setTimeout(release, DOUBLE_CLICK_MS);
    const onMove = (event: PointerEvent) => {
      if (Math.hypot(event.clientX - from.current.x, event.clientY - from.current.y) > MOVED_PX) release();
    };
    // Turned over the message: not the hidden list's to scroll.
    const onWheel = (event: WheelEvent) => {
      if (event.target instanceof Node && listRef.current?.contains(event.target)) event.preventDefault();
      release();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("wheel", onWheel);
    };
  }, [held, release, listRef]);

  const onClickCapture = (event: MouseEvent<HTMLElement>) => {
    if (event.detail !== 1 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const { pointerType } = event.nativeEvent as PointerEvent;
    if (pointerType === "touch" || pointerType === "pen") return;
    if (!(event.target instanceof Element) || !event.target.closest('[role="row"]')) return;
    from.current = { x: event.clientX, y: event.clientY };
    setHeld(true);
  };

  return { held, release, onClickCapture };
}
