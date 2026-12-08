"use client";

import { useRef, useState } from "react";
import type React from "react";
import { TOAST_EASE, TOAST_LEAVE_MS } from "@/lib/toast-motion";

const SWIPE_SLOP = 8;
export const SWIPE_DISMISS_DISTANCE = 72;

export function useToastSwipe(axis: "x" | "down", onAway: () => boolean | void, enabled = true) {
  const startRef = useRef<{ id: number; x: number; y: number; ours: boolean | null } | null>(null);
  const movedRef = useRef(false);
  const [drag, setDrag] = useState(0);
  const [flung, setFlung] = useState<string | null>(null);

  const along = (e: React.PointerEvent, s: { x: number; y: number }) =>
    axis === "x" ? e.clientX - s.x : Math.max(0, e.clientY - s.y);
  const letGo = () => {
    startRef.current = null;
    setDrag(0);
  };

  const handlers = {
    onPointerDown: (e: React.PointerEvent) => {
      if (startRef.current) return;
      movedRef.current = false;
      if (e.pointerType !== "touch" || !enabled || flung) return;
      startRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, ours: null };
    },
    onPointerMove: (e: React.PointerEvent) => {
      const s = startRef.current;
      if (!s || s.id !== e.pointerId || s.ours === false) return;
      if (s.ours === null) {
        const dx = e.clientX - s.x;
        const dy = e.clientY - s.y;
        if (Math.abs(dx) < SWIPE_SLOP && Math.abs(dy) < SWIPE_SLOP) return;
        movedRef.current = true;
        s.ours = axis === "x" ? Math.abs(dx) > Math.abs(dy) : dy > Math.abs(dx);
        if (!s.ours) return;
      }
      setDrag(along(e, s));
    },
    onPointerUp: (e: React.PointerEvent) => {
      const s = startRef.current;
      if (!s || s.id !== e.pointerId) return;
      const distance = s.ours ? along(e, s) : 0;
      letGo();
      if (Math.abs(distance) < SWIPE_DISMISS_DISTANCE || onAway() === false) return;
      setFlung(axis === "x" ? `translateX(${Math.sign(distance) * window.innerWidth}px)` : "translateY(calc(100% + 4rem))");
    },
    onPointerCancel: (e: React.PointerEvent) => {
      if (startRef.current?.id === e.pointerId) letGo();
    },
    onClickCapture: (e: React.MouseEvent) => {
      if (!movedRef.current) return;
      movedRef.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };

  const move = axis === "x" ? "translateX" : "translateY";
  const style: React.CSSProperties | undefined = flung
    ? { transform: flung, opacity: 0, transition: `transform ${TOAST_LEAVE_MS}ms ${TOAST_EASE}, opacity ${TOAST_LEAVE_MS}ms ${TOAST_EASE}` }
    : drag !== 0
      ? { transform: `${move}(${drag}px)`, opacity: Math.max(0.3, 1 - Math.abs(drag) / 240) }
      : undefined;

  return { handlers, style, dragging: drag !== 0, flung: flung !== null };
}
