"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import type { ContextMenuPosition } from "@/components/ui/context-menu";
import { useOutsidePress } from "@/hooks/use-dismiss";
import { isDocumentRTL } from "@/i18n/direction";

interface ContextMenuState<T> {
  isOpen: boolean;
  position: ContextMenuPosition;
  data: T | null;
}

export interface UseContextMenuReturn<T> {
  contextMenu: ContextMenuState<T>;
  /**
   * Open from a contextmenu or click event. Opened by keyboard (a click
   * from Enter/Space, or Shift+F10 / the Menu key) it anchors to the
   * element the handler sits on instead of the pointer. A right-click with
   * Shift held gets the browser's own menu.
   */
  openContextMenu: (e: React.MouseEvent, data: T) => void;
  /**
   * Open under an element, e.g. a ⋮ button: lined up with its start or end
   * edge. "beside" opens it next to the element instead, its top level with
   * the element's, as for an entry of the navigation rail.
   */
  openContextMenuFrom: (element: HTMLElement, data: T, align?: "start" | "end" | "beside") => void;
  closeContextMenu: () => void;
  menuRef: React.RefObject<HTMLDivElement | null>;
}

/** Shift+F10 or the Menu key: open the focused element's context menu. */
export function isContextMenuKey(e: { key: string; shiftKey: boolean }): boolean {
  return e.key === "ContextMenu" || (e.shiftKey && e.key === "F10");
}

/** Whether a mouse event came from the keyboard rather than a pointer. */
function openedByKeyboard(e: React.MouseEvent): boolean {
  if (e.type === "click") return e.detail === 0;
  // Shift+F10 and the Menu key fire contextmenu at 0,0 (or without a point).
  if (e.type === "contextmenu") return !e.clientX && !e.clientY;
  return false;
}

/**
 * Where the focus goes back to when the menu closes: the control inside the
 * opener that had it (a folder row's button, a message row's checkbox, where
 * Shift+F10 was pressed), else the opener itself.
 */
function focusReturnTarget(opener: HTMLElement): HTMLElement {
  const active = typeof document === "undefined" ? null : document.activeElement;
  return active instanceof HTMLElement && opener.contains(active) ? active : opener;
}

/** Between an element and a menu opened beside it (StorageQuotaCircle's 8px). */
const BESIDE_GAP = 8;

/** The position that opens a menu under an element, or beside it. */
export function anchorPosition(element: HTMLElement, align: "start" | "end" | "beside" = "start"): ContextMenuPosition {
  const rect = element.getBoundingClientRect();
  if (align === "beside") {
    // A line beside the element's far side, as the anchor, a gap away as the
    // rail's popovers keep it (or before its near side in RTL, where "start"
    // lines up with the anchor's right edge). Its top and bottom swapped: the
    // menu goes down from the element's top, or, with no room below, up from
    // its bottom.
    const edge = isDocumentRTL() ? rect.left - BESIDE_GAP : rect.right + BESIDE_GAP;
    return {
      x: edge,
      y: rect.top,
      anchor: { left: edge, top: rect.bottom, right: edge, bottom: rect.top, align: "start" },
      trigger: element,
    };
  }
  return {
    x: rect.left,
    y: rect.bottom,
    anchor: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, align },
    trigger: element,
  };
}

export function useContextMenu<T>(): UseContextMenuReturn<T> {
  const [contextMenu, setContextMenu] = useState<ContextMenuState<T>>({
    isOpen: false,
    position: { x: 0, y: 0 },
    data: null,
  });

  const menuRef = useRef<HTMLDivElement | null>(null);
  // Whether it is open, as last asked for: closing a closed menu sets nothing.
  const openRef = useRef(contextMenu.isOpen);
  openRef.current = contextMenu.isOpen;

  const openContextMenu = useCallback((e: React.MouseEvent, data: T) => {
    // Shift with the right button asks for the browser's own menu. Shift+F10 doesn't.
    if (e.type === "contextmenu" && e.shiftKey && !openedByKeyboard(e)) return;
    e.preventDefault();
    e.stopPropagation();

    const target = e.currentTarget instanceof HTMLElement ? e.currentTarget : null;
    const trigger = target ? focusReturnTarget(target) : null;
    const position: ContextMenuPosition = target && openedByKeyboard(e)
      ? { ...anchorPosition(target), trigger }
      // At the pointer as it is: the menu places itself once it knows its size,
      // opening up or to the side where there's no room (lib/menu-placement.ts).
      : { x: e.clientX, y: e.clientY, trigger, fromPointer: true };
    // The row it's for stays marked while it's open (a ⋮ inside the row counts as the row).
    if (target) position.opener = target.closest<HTMLElement>("[data-menu-row]") ?? target;

    openRef.current = true;
    setContextMenu({
      isOpen: true,
      position,
      data,
    });
  }, []);

  const openContextMenuFrom = useCallback((element: HTMLElement, data: T, align: "start" | "end" | "beside" = "start") => {
    const position = anchorPosition(element, align);
    // Focus goes back to it, and the row it's in stays marked while the menu is open.
    position.trigger = focusReturnTarget(element);
    position.opener = element.closest<HTMLElement>("[data-menu-row]") ?? element;
    openRef.current = true;
    setContextMenu({ isOpen: true, position, data });
  }, []);

  // A menu already closed is left alone: a new state, even an equal one,
  // draws the component again (the reader closes its menus on every open).
  const closeContextMenu = useCallback(() => {
    if (!openRef.current) return;
    openRef.current = false;
    setContextMenu((prev) => (prev.isOpen ? { ...prev, isOpen: false } : prev));
  }, []);

  // Close on escape key, click outside, and scroll. (ContextMenu answers
  // Escape itself and keeps it from the app; this one is a fallback.)
  // Listening starts a tick later, so the press that opened it doesn't close it.
  useOutsidePress(contextMenu.isOpen, [menuRef], closeContextMenu, { defer: true });
  useEffect(() => {
    if (!contextMenu.isOpen) return;

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeContextMenu();
      }
    };


    const handleScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      closeContextMenu();
    };

    const handleBlur = () => {
      // A focused control in the menu may have opened a system dialog that
      // took the focus from the window, such as a color input's (#1366).
      if (menuRef.current?.contains(document.activeElement)) return;
      closeContextMenu();
    };

    // Add listeners with a slight delay to prevent immediate closing
    const timeoutId = setTimeout(() => {
      document.addEventListener("keydown", handleEscape);
      document.addEventListener("scroll", handleScroll, true);
      window.addEventListener("blur", handleBlur);
    }, 0);

    return () => {
      clearTimeout(timeoutId);
      document.removeEventListener("keydown", handleEscape);
      document.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("blur", handleBlur);
    };
  }, [contextMenu.isOpen, closeContextMenu]);

  return {
    contextMenu,
    openContextMenu,
    openContextMenuFrom,
    closeContextMenu,
    menuRef,
  };
}
