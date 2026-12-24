"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import { MenuAim } from "@/lib/menu-aim";

/**
 * Hovering in a menu with submenus. An entry's `enter` runs what its hover does, at once,
 * unless the pointer is on its way to the open submenu (lib/menu-aim.ts): then it runs when
 * the pointer turns away or rests on that entry. Meanwhile the menu has `data-menu-aiming`,
 * and the entries crossed don't light up (app/globals.css).
 *
 * `panel` finds the open submenu's element; `open` is whether there is one.
 */
export function useMenuAim(open: boolean, panel: () => HTMLElement | null) {
  const latestPanel = useRef(panel);
  useEffect(() => { latestPanel.current = panel; });
  const waiting = useRef<{ entry: EventTarget; act: () => void } | null>(null);
  const marked = useRef<HTMLElement | null>(null);
  const aim = useRef<MenuAim | null>(null);

  const follow = useCallback((event: { clientX: number; clientY: number }) => {
    aim.current ??= new MenuAim((arrived) => {
      marked.current?.removeAttribute("data-menu-aiming");
      marked.current = null;
      const next = waiting.current;
      waiting.current = null;
      // In the submenu the entries on the way no longer matter.
      if (!arrived) next?.act();
    });
    const element = latestPanel.current();
    // Not placed yet: it is somewhere else for a moment.
    const box = element && element.style.visibility !== "hidden" ? element.getBoundingClientRect() : null;
    aim.current.move({ x: event.clientX, y: event.clientY }, box);
    if (aim.current.active && !marked.current) {
      marked.current = element!.parentElement?.closest<HTMLElement>('[role="menu"]') ?? element!.parentElement;
      marked.current?.setAttribute("data-menu-aiming", "");
    }
  }, []);

  const stop = useCallback(() => {
    aim.current?.stop();
    waiting.current = null;
    marked.current?.removeAttribute("data-menu-aiming");
    marked.current = null;
  }, []);

  useEffect(() => {
    if (!open) return;
    const doc = latestPanel.current()?.ownerDocument ?? document;
    const onMove = (event: PointerEvent) => { if (event.pointerType !== "touch") follow(event); };
    doc.addEventListener("pointermove", onMove, true);
    return () => {
      doc.removeEventListener("pointermove", onMove, true);
      stop();
    };
  }, [open, follow, stop]);

  return useMemo(() => ({
    /** The pointer came onto an entry: `act` is what hovering it does. */
    enter: (event: React.MouseEvent, act: () => void) => {
      follow(event);
      if (aim.current?.active) waiting.current = { entry: event.currentTarget, act };
      else act();
    },
    /** It left the entry before that ran. */
    leave: (event: React.MouseEvent) => {
      if (waiting.current?.entry === event.currentTarget) waiting.current = null;
    },
    /** A key or a click decided instead. */
    stop,
  }), [follow, stop]);
}
