"use client";

import { useDeviceDetection } from "@/hooks/use-media-query";
import { useUIStore, sidebarFolded } from "@/stores/ui-store";
import { useShallow } from "zustand/react/shallow";
import { useState, useRef, useCallback, useEffect, useLayoutEffect } from "react";
import { ignoreNextMenuCloseScroll, useContextMenu } from "@/hooks/use-context-menu";
import { type MailboxContextTarget } from "@/components/layout/mailbox-context-menu";
import { hoverOpens } from "@/lib/open-on-hover";
import { type Mailbox } from "@/lib/jmap/types";

/** How long the pointer rests on the folded column before its names show. */
const RAIL_HOVER_DELAY_MS = 350;

export interface SidebarRailInput {
  mailboxes: Mailbox[];
  mvShell: boolean;
  onDrawerChange: ((close: (() => void) | null) => void) | undefined;
}

/**
 * The folded column and the drawer: the names a hover or the keyboard shows,
 * Mountain View's hover peek, All folders, the phone drawer, the folder menu
 * that holds them open, and the focus and scroll they keep.
 */
export function useSidebarRail({ mailboxes, mvShell, onDrawerChange }: SidebarRailInput) {
  // The rail is a desktop thing. Below that the sidebar is a drawer, opened to
  // read the folder names, whatever the collapse button last said on a wider
  // window. A compact desktop (or Pro pane) starts with the rail.
  const { isMobile: isDrawer, isCompact } = useDeviceDetection();
  const { sidebarCollapsed, toggleSidebarCollapsed } = useUIStore(useShallow((state) => ({ sidebarCollapsed: sidebarFolded(state, isCompact), toggleSidebarCollapsed: state.toggleSidebarCollapsed })));
  // Mountain View's collapsed rail is a peek, not a commitment: putting the pointer on
  // it slides the full list back out over the message list and takes it away
  // again on leaving, so a folder two clicks deep costs no clicks at all. It
  // floats rather than widening the column, or every hover would reflow the
  // list behind it.
  const [railHovered, setRailHovered] = useState(false);
  // The default layout's folded column shows its names on a hover instead,
  // as VS Code's and Outlook's folded panes do: the column widens to the
  // right from its own edge, over the list, and every item stays where it
  // was, so the one under the pointer is still the one under the pointer.
  // The whole tree (account, section headings, subfolders) floated out on a
  // hover before, from the window's edge over the app rail, and pushed the
  // hovered rows down by the rows it added above them. The tree is "All
  // folders" now, by click, tap or keyboard. A hover waits a moment, so
  // passing over the column on the way to the list shows nothing, and the
  // keyboard in the column shows the names too.
  const [railFocused, setRailFocused] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const railHoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const railLeaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Escape hid the names: they stay hidden until the pointer and the focus have left.
  const railLabelsDismissed = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const allFoldersRef = useRef<HTMLButtonElement>(null);
  // Mountain View's peek floats its whole list out on a hover, as Gmail's
  // does; elsewhere only All folders opens the tree.
  const hoverExpanded = sidebarCollapsed && !isDrawer && (railOpen || (mvShell && railHovered));
  const isCollapsed = sidebarCollapsed && !hoverExpanded && !isDrawer;
  const railLabels = isCollapsed && !mvShell && (railHovered || railFocused);
  // The names come and go at once, without the width transition: while the
  // width moved, the folded items centred in the wider rows and the named
  // ones were padded from a width that wasn't final yet, so the icons slid.
  // Folding and unfolding with » keep their transition.
  const [railLabelsBefore, setRailLabelsBefore] = useState(railLabels);
  const [railSnap, setRailSnap] = useState(false);
  if (railLabelsBefore !== railLabels) {
    setRailLabelsBefore(railLabels);
    setRailSnap(true);
  }
  const [collapsedBefore, setCollapsedBefore] = useState(sidebarCollapsed);
  if (collapsedBefore !== sidebarCollapsed) {
    setCollapsedBefore(sidebarCollapsed);
    setRailSnap(false);
  }
  // Outside Mountain View the tree All folders opens is a drawer, as in
  // Outlook and Thunderbird: from the window's start edge, over the app rail
  // and the folded column, with the page dimmed behind it (the caller draws
  // that). Floating beside the rail with nothing behind it, it looked like a
  // second sidebar cut into the list. Mountain View keeps Gmail's peek beside
  // its rail.
  const isFolderDrawer = hoverExpanded && !mvShell;
  const closeRailPeek = useCallback(() => {
    if (railHoverTimer.current) clearTimeout(railHoverTimer.current);
    railHoverTimer.current = null;
    if (railLeaveTimer.current) clearTimeout(railLeaveTimer.current);
    railLeaveTimer.current = null;
    setRailHovered(false);
    setRailFocused(false);
    setRailOpen(false);
  }, []);
  useEffect(() => () => {
    if (railHoverTimer.current) clearTimeout(railHoverTimer.current);
    if (railLeaveTimer.current) clearTimeout(railLeaveTimer.current);
  }, []);
  const {
    contextMenu: mailboxContextMenu,
    openContextMenu: openMailboxContextMenu,
    closeContextMenu: closeMailboxContextMenu,
    menuRef: mailboxMenuRef,
  } = useContextMenu<MailboxContextTarget>();
  // A folder's menu opened from the folded column or the tree floated out of
  // it holds the column as it is until the menu closes. The pointer crossing
  // the page on its way into the menu or a submenu (Rules ›) closed the tree,
  // and the scroll that put the column back closed the menu with it; a hover
  // that floated the tree out under a menu opened on the column did the same.
  const menuOpen = mailboxContextMenu.isOpen;
  const menuOpenRef = useRef(false);
  useLayoutEffect(() => { menuOpenRef.current = menuOpen; }, [menuOpen]);
  // A subfolder's item to give the focus back to once the tree has folded.
  const refocusAfterFold = useRef<string | null>(null);
  // Mountain View's tree floated out by the hover alone: it folds when the
  // pointer has gone. The default layout's names fold too, but every item
  // stays, so the focus has nowhere to move.
  const foldsOnLeave = useRef(false);
  useLayoutEffect(() => { foldsOnLeave.current = railHovered && !railOpen && mvShell; }, [railHovered, railOpen, mvShell]);
  useEffect(() => {
    if (!menuOpen) return;
    if (railHoverTimer.current) clearTimeout(railHoverTimer.current);
    railHoverTimer.current = null;
    // Where the pointer went meanwhile: off the sidebar, a hovered tree folds
    // away once the menu has closed, as it would have when the pointer left.
    let pointerOutside = false;
    const root = rootRef.current;
    const onMove = (e: PointerEvent) => {
      const box = root?.getBoundingClientRect();
      pointerOutside = !box || e.clientX < box.left || e.clientX >= box.right || e.clientY < box.top || e.clientY >= box.bottom;
    };
    document.addEventListener('pointermove', onMove, true);
    return () => {
      document.removeEventListener('pointermove', onMove, true);
      if (!pointerOutside) return;
      // The menu has given the focus back to its folder (its cleanup ran
      // first). A subfolder isn't in the column: the focus then goes to the
      // item it sits under once the tree has folded.
      const active = document.activeElement;
      const row = foldsOnLeave.current && active instanceof HTMLElement && root?.contains(active)
        ? active.closest<HTMLElement>('[data-rail-key]')
        : null;
      refocusAfterFold.current = row?.dataset.railKey ?? null;
      setRailHovered(false);
    };
  }, [menuOpen]);
  // Unfolded or turned into the phone drawer meanwhile: nothing floats any more.
  useEffect(() => {
    if (!sidebarCollapsed || isDrawer) closeRailPeek();
  }, [sidebarCollapsed, isDrawer, closeRailPeek]);
  const onDrawerChangeRef = useRef(onDrawerChange);
  useEffect(() => { onDrawerChangeRef.current = onDrawerChange; });
  useEffect(() => {
    if (!isFolderDrawer) return;
    onDrawerChangeRef.current?.(closeRailPeek);
    return () => onDrawerChangeRef.current?.(null);
  }, [isFolderDrawer, closeRailPeek]);
  // Opened from All folders, the drawer gives the focus back there however it
  // closes: Escape, the collapse button, a pick, a press on the dimmed page.
  const railWasOpen = useRef(false);
  useEffect(() => {
    if (railOpen) { railWasOpen.current = true; return; }
    if (!railWasOpen.current) return;
    railWasOpen.current = false;
    // A frame later: a press on the scrim closes it on pointerdown, and the
    // press itself then drops the focus to the page.
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && !rootRef.current?.contains(active)) return;
      allFoldersRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [railOpen]);
  // The pointer resting on the folders floats the tree out; on the header
  // (expand, compose) it doesn't, so the expand button can still be clicked.
  const navRef = useRef<HTMLElement>(null);
  // The item the pointer rests on in the folded column, and where on screen.
  const hoveredRailItem = useRef<{ key: string; top: number } | null>(null);
  const lastPointer = useRef<{ x: number; y: number; target: EventTarget | null }>({ x: 0, y: 0, target: null });
  // Read when the tree floats out, not when the pointer arrived: the column
  // may have been scrolled under a resting pointer in between.
  const noteHoveredRailItem = useCallback(() => {
    const { x, y, target } = lastPointer.current;
    const under = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null;
    const from = under ?? (target instanceof Element ? target : null);
    const item = from?.closest<HTMLElement>('[data-rail-key]');
    hoveredRailItem.current = item?.dataset.railKey && navRef.current?.contains(item)
      ? { key: item.dataset.railKey, top: item.getBoundingClientRect().top }
      : null;
  }, []);
  const armRailHover = useCallback((e: React.MouseEvent) => {
    // Back within the grace after leaving: the names stay.
    if (railLeaveTimer.current) clearTimeout(railLeaveTimer.current);
    railLeaveTimer.current = null;
    if (!hoverOpens() || menuOpenRef.current || railLabelsDismissed.current) return;
    const target = e.target;
    lastPointer.current = { x: e.clientX, y: e.clientY, target };
    if (mvShell) { noteHoveredRailItem(); setRailHovered(true); return; }
    if (target instanceof Element && target.closest('[data-sidebar-head]')) {
      if (railHoverTimer.current) clearTimeout(railHoverTimer.current);
      railHoverTimer.current = null;
      return;
    }
    if (railHoverTimer.current) return;
    railHoverTimer.current = setTimeout(() => {
      railHoverTimer.current = null;
      noteHoveredRailItem();
      setRailHovered(true);
    }, RAIL_HOVER_DELAY_MS);
  }, [mvShell, noteHoveredRailItem]);
  // The folded column and the tree floated out of it share one scrolling
  // list. Scrolled down the column, the tree opened at that same offset, which
  // in the longer tree was somewhere else: a hover now puts the hovered item
  // back under the pointer, All folders starts at the top (and the focus
  // brings the open folder into view), and folding back returns the column
  // to where it was.
  const railScrollTop = useRef<number | null>(null);
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    if (hoverExpanded) {
      if (railScrollTop.current !== null) return;
      railScrollTop.current = nav.scrollTop;
      const hovered = railOpen ? null : hoveredRailItem.current;
      const item = hovered
        ? Array.from(nav.querySelectorAll<HTMLElement>('[data-rail-key]')).find((el) => el.dataset.railKey === hovered.key)
        : null;
      const nextTop = item && hovered ? nav.scrollTop + item.getBoundingClientRect().top - hovered.top : 0;
      if (nav.scrollTop !== nextTop) {
        ignoreNextMenuCloseScroll(nav);
        nav.scrollTop = nextTop;
      }
      return;
    }
    if (railScrollTop.current === null) return;
    const railTop = railScrollTop.current;
    railScrollTop.current = null;
    // Unfolded meanwhile: the full list keeps its own place.
    if (!isCollapsed) return;
    nav.scrollTop = railTop;
    // A folder picked in the tree is shown in the column too.
    const current = nav.querySelector<HTMLElement>('[aria-current="page"]');
    if (!current) return;
    const view = nav.getBoundingClientRect();
    const box = current.getBoundingClientRect();
    if (box.top < view.top) nav.scrollTop += box.top - view.top;
    else if (box.bottom > view.bottom) nav.scrollTop += box.bottom - view.bottom;
  }, [hoverExpanded, railOpen, isCollapsed]);
  // Folded, the arrows, Home and End go from item to item, Enter opens.
  const moveInRail = useCallback((e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-testid="folder-row"] > button:not(:disabled)'));
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'Home' ? 0
      : e.key === 'End' ? items.length - 1
      : at < 0 ? 0
      : e.key === 'ArrowDown' ? Math.min(at + 1, items.length - 1) : Math.max(at - 1, 0);
    e.preventDefault();
    e.stopPropagation();
    items[next].focus();
  }, []);
  const mailboxesRef = useRef(mailboxes);
  useEffect(() => { mailboxesRef.current = mailboxes; });
  useEffect(() => {
    const key = refocusAfterFold.current;
    if (!key || !isCollapsed) return;
    refocusAfterFold.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const nav = navRef.current;
    if (!nav) return;
    const items = Array.from(nav.querySelectorAll<HTMLElement>('[data-rail-key]'));
    for (let id: string | undefined = key, hops = 0; id && hops < 50; hops++) {
      const button = items.find((el) => el.dataset.railKey === id)?.querySelector<HTMLElement>(':scope > button');
      if (button) {
        button.focus();
        return;
      }
      id = mailboxesRef.current.find((m) => m.id === id)?.parentId ?? undefined;
    }
    nav.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
  }, [isCollapsed]);
  return { isDrawer, sidebarCollapsed, toggleSidebarCollapsed, railHovered, setRailHovered, railFocused, setRailFocused, railOpen, setRailOpen, railHoverTimer, railLeaveTimer, railLabelsDismissed, rootRef, allFoldersRef, hoverExpanded, isCollapsed, railLabels, railSnap, isFolderDrawer, closeRailPeek, mailboxContextMenu, openMailboxContextMenu, closeMailboxContextMenu, mailboxMenuRef, menuOpenRef, navRef, armRailHover, moveInRail };
}
