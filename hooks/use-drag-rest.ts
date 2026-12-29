"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";

/**
 * How long the pointer rests on a message before its file is fetched for a
 * drag to the desktop. The browser wants the file's address the moment the
 * drag starts, so the bytes have to come first. Crossing a row, or moving onto
 * one to click it, takes less than this; taking hold of a row to drag it
 * mostly takes more. A press is no better sign: every click starts with one.
 */
export const DRAG_REST_MS = 400;

/**
 * Pointer handlers that call `start` once the pointer rests on the element,
 * and `stop` when it leaves or a press ends without a drag (a click). While a
 * drag runs the browser sends no pointerup, only a leave.
 */
export function useDragRest(start: () => void, stop: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clear = useCallback(() => clearTimeout(timer.current), []);
  useEffect(() => clear, [clear]);

  const onPointerEnter = useCallback(() => {
    clear();
    timer.current = setTimeout(start, DRAG_REST_MS);
  }, [clear, start]);
  const end = useCallback(() => {
    clear();
    stop();
  }, [clear, stop]);

  return useMemo(() => ({ onPointerEnter, onPointerLeave: end, onPointerUp: end }), [onPointerEnter, end]);
}
