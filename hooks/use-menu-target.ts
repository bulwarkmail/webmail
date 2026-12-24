"use client";

import { useRef } from "react";
import type { UseContextMenuReturn } from "@/hooks/use-context-menu";
import { useLongPress } from "@/hooks/use-long-press";

/** Text fields and text somebody selected keep the browser's own menu, for copy, paste and spelling. */
function keepsBrowserMenu(e: React.MouseEvent): boolean {
  if (!(e.target instanceof Element)) return false;
  if (e.target.closest('input:not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable="true"]')) return true;
  const selection = window.getSelection();
  return !!selection && !selection.isCollapsed && selection.toString().trim() !== "" && selection.getRangeAt(0).intersectsNode(e.target);
}

/**
 * The handlers that open a useContextMenu menu from an element: a right-click, the menu
 * key or Shift+F10 on what has the focus in it, and a long press on touch.
 *
 *   const target = useMenuTarget(menu);
 *   <button {...target(row)}>
 *
 * `target.area(data)` is for the empty space around rows: rows with a menu of their own
 * keep theirs, and a long press there does nothing.
 */
export function useMenuTarget<T>({ openContextMenu, openContextMenuFrom }: Pick<UseContextMenuReturn<T>, "openContextMenu" | "openContextMenuFrom">) {
  const pressed = useRef<{ element: HTMLElement; data: T } | null>(null);
  const { handlers } = useLongPress(() => {
    if (pressed.current) openContextMenuFrom(pressed.current.element, pressed.current.data);
  });
  const area = (data: T) => ({
    onContextMenu: (e: React.MouseEvent) => { if (!keepsBrowserMenu(e)) openContextMenu(e, data); },
  });
  const target = (data: T) => ({
    ...area(data),
    ...handlers,
    onTouchStart: (e: React.TouchEvent<HTMLElement>) => {
      pressed.current = { element: e.currentTarget, data };
      handlers.onTouchStart(e);
    },
  });
  return Object.assign(target, { area });
}
