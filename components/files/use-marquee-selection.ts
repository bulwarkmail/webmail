"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from "react";

/** The rubber band drawn while dragging over empty space in the scroll area, in its content coordinates. */
export interface Marquee {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
}

/**
 * Rubber-band selection in a file list: dragging over empty space selects
 * every item (`[data-resource]`) the band touches; Ctrl or Cmd adds to the
 * selection. Off on touch screens.
 */
export function useMarqueeSelection({ scrollAreaRef, touch, selectedResources, onClearSelection, onSetSelection }: {
  scrollAreaRef: RefObject<HTMLDivElement | null>;
  touch: boolean;
  selectedResources: Set<string>;
  onClearSelection: () => void;
  onSetSelection: (names: Set<string>) => void;
}): { marquee: Marquee | null; handleMarqueeMouseDown: (e: ReactMouseEvent) => void } {
  const [marquee, setMarquee] = useState<Marquee | null>(null);
  const marqueeInfo = useRef<{ initialSelection: Set<string> } | null>(null);

  const handleMarqueeMouseDown = useCallback((e: ReactMouseEvent) => {
    if (e.button !== 0 || touch) return;
    const target = e.target as HTMLElement;
    if (target.closest("[data-resource], [data-inline-name], [data-inline-question], button, input, [role=columnheader], a")) return;
    // A name is being typed in the list: this press only takes the focus away, which saves it.
    if (document.activeElement?.closest("[data-inline-name]")) return;
    const area = scrollAreaRef.current;
    if (!area) return;
    const rect = area.getBoundingClientRect();
    const x = e.clientX - rect.left + area.scrollLeft;
    const y = e.clientY - rect.top + area.scrollTop;
    const additive = e.ctrlKey || e.metaKey;
    marqueeInfo.current = { initialSelection: additive ? new Set(selectedResources) : new Set() };
    setMarquee({ startX: x, startY: y, currentX: x, currentY: y });
    if (!additive) onClearSelection();
    e.preventDefault();
  }, [scrollAreaRef, touch, selectedResources, onClearSelection]);

  useEffect(() => {
    if (!marquee) return;
    const handleMove = (e: MouseEvent) => {
      const area = scrollAreaRef.current;
      const info = marqueeInfo.current;
      if (!area || !info) return;
      const rect = area.getBoundingClientRect();
      const x = e.clientX - rect.left + area.scrollLeft;
      const y = e.clientY - rect.top + area.scrollTop;
      setMarquee((prev) => (prev ? { ...prev, currentX: x, currentY: y } : null));
      const mx = Math.min(marquee.startX, x);
      const my = Math.min(marquee.startY, y);
      const mw = Math.abs(x - marquee.startX);
      const mh = Math.abs(y - marquee.startY);
      if (mw < 4 && mh < 4) return;
      const next = new Set(info.initialSelection);
      area.querySelectorAll("[data-resource]").forEach((el) => {
        const name = el.getAttribute("data-resource");
        if (!name) return;
        const r = el.getBoundingClientRect();
        const ex = r.left - rect.left + area.scrollLeft;
        const ey = r.top - rect.top + area.scrollTop;
        if (mx < ex + r.width && mx + mw > ex && my < ey + r.height && my + mh > ey) next.add(name);
      });
      onSetSelection(next);
    };
    const handleUp = () => {
      setMarquee(null);
      marqueeInfo.current = null;
    };
    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    return () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
    };
  }, [scrollAreaRef, marquee, onSetSelection]);

  return { marquee, handleMarqueeMouseDown };
}
