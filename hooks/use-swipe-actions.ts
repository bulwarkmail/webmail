"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type SwipeSide = "left" | "right";

/** Horizontal travel before a touch is claimed as a swipe rather than a tap/scroll. */
const ACTIVATION = 12;
/** Release past this offset (px) fires the action. */
export const SWIPE_COMMIT_DISTANCE = 96;
/** The row stops following the finger past this distance. */
const MAX_OFFSET = 140;
const LEAN = 4;

let mountedRows = 0;
let blockThisMove = false;
let multiTouchGeneration = 0;

function holdScroll(e: TouchEvent) {
  if (blockThisMove && e.cancelable) e.preventDefault();
  blockThisMove = false;
}

function noteMultiTouch(e: TouchEvent) {
  if (e.touches.length > 1) {
    multiTouchGeneration++;
    blockThisMove = false;
  }
}

function useScrollHold(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    if (mountedRows++ === 0) {
      window.addEventListener("touchmove", holdScroll, { passive: false });
      window.addEventListener("touchstart", noteMultiTouch, { passive: true });
    }
    return () => {
      if (--mountedRows === 0) {
        window.removeEventListener("touchmove", holdScroll);
        window.removeEventListener("touchstart", noteMultiTouch);
      }
    };
  }, [enabled]);
}

function findTouch(list: React.TouchList | undefined, id: number | undefined): React.Touch | undefined {
  if (!list || list.length === 0) return undefined;
  if (id === undefined) return list[0];
  for (let i = 0; i < list.length; i++) {
    if (list[i].identifier === id) return list[i];
  }
  return undefined;
}

/**
 * Dampen travel past the commit distance so the row feels elastic instead of
 * sliding off under the finger.
 */
function resist(dx: number): number {
  const sign = Math.sign(dx);
  const abs = Math.abs(dx);
  if (abs <= SWIPE_COMMIT_DISTANCE) return dx;
  return sign * Math.min(MAX_OFFSET, SWIPE_COMMIT_DISTANCE + (abs - SWIPE_COMMIT_DISTANCE) * 0.3);
}

export interface UseSwipeActionsOptions {
  /** Off on desktop / when neither side has an action. */
  enabled?: boolean;
  /** Whether a left-swipe (finger moves left) has an action configured. */
  hasLeft: boolean;
  /** Whether a right-swipe (finger moves right) has an action configured. */
  hasRight: boolean;
  /** Fired once on release when the row is dragged past the commit distance. */
  onCommit: (side: SwipeSide) => void;
}

export interface UseSwipeActionsResult {
  swipeHandlers: {
    onTouchStart: (e: React.TouchEvent) => void;
    onTouchMove: (e: React.TouchEvent) => void;
    onTouchEnd: (e?: React.TouchEvent) => void;
    onTouchCancel: () => void;
  };
  /** Current horizontal offset of the row, in px. 0 when idle. */
  offsetX: number;
  /** The side currently being revealed, or null when idle. */
  side: SwipeSide | null;
  /** True once the finger is past the commit distance (release would fire). */
  willCommit: boolean;
  /** True for a beat after a committed swipe so the caller can suppress the tap. */
  consumeTap: () => boolean;
}

/**
 * Gmail-style horizontal swipe actions for a list row. Pair with
 * `touch-action: pan-y pinch-zoom` on the swiped element so vertical scrolling
 * and pinch zoom stay native while horizontal single-finger drags are handled here.
 *
 * A right-swipe (finger moves right, `offsetX > 0`) maps to the caller's
 * "right" action; a left-swipe maps to "left". A side with no configured
 * action resists hard so the row barely moves.
 */
export function useSwipeActions({
  enabled = true,
  hasLeft,
  hasRight,
  onCommit,
}: UseSwipeActionsOptions): UseSwipeActionsResult {
  const start = useRef<{ id: number | undefined; x: number; y: number; gen: number } | null>(null);
  const claimed = useRef(false);
  const multiTouch = useRef(false);
  const offsetRef = useRef(0);
  const justSwiped = useRef(false);
  const [offsetX, setOffsetX] = useState(0);
  useScrollHold(enabled);

  const canGo = useCallback(
    (dx: number) => (dx < 0 ? hasLeft : hasRight),
    [hasLeft, hasRight],
  );

  const setOffset = useCallback((next: number) => {
    offsetRef.current = next;
    setOffsetX(next);
  }, []);

  const reset = useCallback(() => {
    start.current = null;
    claimed.current = false;
    blockThisMove = false;
    setOffset(0);
  }, [setOffset]);

  const onTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (!enabled) return;
      if (e.touches.length !== 1) {
        // Another finger on the screen: a pinch or multi-touch gesture, never a swipe.
        multiTouch.current = true;
        reset();
        return;
      }
      multiTouch.current = false;
      const t = e.touches[0];
      start.current = { id: t.identifier, x: t.clientX, y: t.clientY, gen: multiTouchGeneration };
      claimed.current = false;
      blockThisMove = false;
    },
    [enabled, reset],
  );

  const onTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (!start.current) return;
      if (e.touches.length !== 1 || multiTouch.current || start.current.gen !== multiTouchGeneration) {
        multiTouch.current = true;
        reset();
        return;
      }
      const t = findTouch(e.touches, start.current.id);
      if (!t) {
        reset();
        return;
      }
      const dx = t.clientX - start.current.x;
      const dy = t.clientY - start.current.y;

      if (!claimed.current) {
        const ax = Math.abs(dx);
        const ay = Math.abs(dy);
        if (ax > ACTIVATION && ax > ay) {
          if (e.cancelable === false) {
            start.current = null;
            return;
          }
          claimed.current = true;
        } else if (ay > ACTIVATION) {
          // Vertical scroll — hand it back to the list.
          start.current = null;
          return;
        } else {
          if (ax >= LEAN && ax > ay * 2) blockThisMove = true;
          return;
        }
      }
      blockThisMove = true;
      // A swipe toward a side with no action resists to a token nudge.
      setOffset(canGo(dx) ? resist(dx) : dx * 0.15);
    },
    [canGo, reset, setOffset],
  );

  const onTouchEnd = useCallback((e?: React.TouchEvent) => {
    const remaining = e?.touches?.length ?? 0;
    const multi = multiTouch.current
      || remaining > 0
      || (start.current !== null && start.current.gen !== multiTouchGeneration);
    const endedTracked = !e?.changedTouches
      || !start.current
      || findTouch(e.changedTouches, start.current.id) !== undefined;
    const offset = offsetRef.current;
    if (
      !multi &&
      endedTracked &&
      claimed.current &&
      Math.abs(offset) >= SWIPE_COMMIT_DISTANCE &&
      canGo(offset)
    ) {
      justSwiped.current = true;
      onCommit(offset > 0 ? "right" : "left");
    } else if (!multi && endedTracked && claimed.current) {
      // A claimed-but-not-committed drag still swallows the tap that follows.
      justSwiped.current = true;
    }
    multiTouch.current = remaining > 0;
    reset();
  }, [canGo, onCommit, reset]);

  const onTouchCancel = useCallback(() => {
    multiTouch.current = false;
    reset();
  }, [reset]);

  const consumeTap = useCallback(() => {
    if (justSwiped.current) {
      justSwiped.current = false;
      return true;
    }
    return false;
  }, []);

  return {
    swipeHandlers: {
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onTouchCancel,
    },
    offsetX,
    side: offsetX === 0 ? null : offsetX > 0 ? "right" : "left",
    willCommit: Math.abs(offsetX) >= SWIPE_COMMIT_DISTANCE && canGo(offsetX),
    consumeTap,
  };
}
