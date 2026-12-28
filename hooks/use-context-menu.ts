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
   * Shift held gets the browser's own menu. A click on the element it is open
   * from closes it, as with openContextMenuFrom.
   */
  openContextMenu: (e: React.MouseEvent, data: T) => void;
  /**
   * Open under an element, e.g. a ⋮ button: lined up with its start or end
   * edge. "beside" opens it next to the element instead, its top level with
   * the element's, as for an entry of the navigation rail.
   *
   * Asked again by the element it is open from, it closes: a second click, Enter
   * or Space on a menu's button. So a button only ever has to call this.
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
  // The element it is open from, where it sat when the menu opened, and the
  // one whose press has just closed it: the click that press ends in would
  // open the menu again.
  const openedFromRef = useRef<HTMLElement | null>(null);
  const openerPosRef = useRef<{ top: number; left: number } | null>(null);
  const pressedShutRef = useRef<HTMLElement | null>(null);

  const noteOpener = (opener: HTMLElement | null) => {
    if (!opener) {
      openerPosRef.current = null;
      return;
    }
    const rect = opener.getBoundingClientRect();
    openerPosRef.current = { top: rect.top, left: rect.left };
  };

  /** Whether opening from this element means closing: it is open from there, or this click's press closed it. */
  const closesFrom = useCallback((element: HTMLElement): boolean => {
    const pressedShut = pressedShutRef.current === element;
    pressedShutRef.current = null;
    return pressedShut || (openRef.current && openedFromRef.current === element);
  }, []);

  // A menu already closed is left alone: a new state, even an equal one,
  // draws the component again (the reader closes its menus on every open).
  const closeContextMenu = useCallback(() => {
    if (!openRef.current) return;
    openRef.current = false;
    setContextMenu((prev) => (prev.isOpen ? { ...prev, isOpen: false } : prev));
  }, []);

  const openContextMenu = useCallback((e: React.MouseEvent, data: T) => {
    // Shift with the right button asks for the browser's own menu. Shift+F10 doesn't.
    if (e.type === "contextmenu" && e.shiftKey && !openedByKeyboard(e)) return;
    e.preventDefault();
    e.stopPropagation();

    const target = e.currentTarget instanceof HTMLElement ? e.currentTarget : null;
    if (target && e.type === "click" && closesFrom(target)) {
      closeContextMenu();
      return;
    }
    openedFromRef.current = target;
    const trigger = target ? focusReturnTarget(target) : null;
    const position: ContextMenuPosition = target && openedByKeyboard(e)
      ? { ...anchorPosition(target), trigger }
      // At the pointer as it is: the menu places itself once it knows its size,
      // opening up or to the side where there's no room (lib/menu-placement.ts).
      : { x: e.clientX, y: e.clientY, trigger, fromPointer: true };
    // The row it's for stays marked while it's open (a ⋮ inside the row counts as the row).
    if (target) position.opener = target.closest<HTMLElement>("[data-menu-row]") ?? target;
    noteOpener(position.opener ?? target);

    openRef.current = true;
    setContextMenu({
      isOpen: true,
      position,
      data,
    });
  }, [closeContextMenu, closesFrom]);

  const openContextMenuFrom = useCallback((element: HTMLElement, data: T, align: "start" | "end" | "beside" = "start") => {
    if (closesFrom(element)) {
      closeContextMenu();
      return;
    }
    openedFromRef.current = element;
    const position = anchorPosition(element, align);
    // Focus goes back to it, and the row it's in stays marked while the menu is open.
    position.trigger = focusReturnTarget(element);
    position.opener = element.closest<HTMLElement>("[data-menu-row]") ?? element;
    noteOpener(position.opener);
    openRef.current = true;
    setContextMenu({ isOpen: true, position, data });
  }, [closeContextMenu, closesFrom]);

  // Close on escape key, click outside, and scroll. (ContextMenu answers
  // Escape itself and keeps it from the app; this one is a fallback.)
  // Listening starts a tick later, so the press that opened it doesn't close it.
  useOutsidePress(contextMenu.isOpen, [menuRef], (e) => {
    const from = openedFromRef.current;
    if (e.button === 0 && from?.contains(e.target as Node)) {
      pressedShutRef.current = from;
      // The click comes with the release. Let go elsewhere, there is none.
      from.ownerDocument.addEventListener("mouseup", () => setTimeout(() => { pressedShutRef.current = null; }, 0), { once: true, capture: true });
    }
    closeContextMenu();
  }, { defer: true });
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
      // Unfolding a folded sidebar adjusts scrollTop so the hovered row stays
      // under the pointer; that scroll event arrives a frame later and must not
      // close a menu opened on that row while the row itself has not moved.
      const opener = openedFromRef.current;
      const start = openerPosRef.current;
      if (opener && start && opener.isConnected && e.target instanceof Element && e.target.contains(opener)) {
        const rect = opener.getBoundingClientRect();
        if ((rect.width > 0 || rect.height > 0) && Math.abs(rect.top - start.top) < 1 && Math.abs(rect.left - start.left) < 1) {
          return;
        }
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
