"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Email } from "@/lib/jmap/types";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useMenuTarget } from "@/hooks/use-menu-target";
import { useMenuNavigation } from "@/hooks/use-menu-navigation";
import type { MessageActionKey, MessageSubmenuKey } from "./message-actions";
import { useRulesAvailability } from "./rules-menu";

const NO_ACTION_KEYS: ReadonlySet<MessageActionKey> = new Set();
const NO_PLUGIN_KEYS: ReadonlySet<string> = new Set();
/** Whatever a sub-view offers to act on, in the order it is read out. */
const SUB_MENU_ITEM_SELECTOR = '[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"]';

/**
 * The state of the reader's menus: the toolbar's Move, Tag and ⋮ menus,
 * and the phone's More panel with its sub-views, their focus and keys.
 */
export function useReaderMenus({ email, isMobile, moreMenuOpen, setMoreMenuOpen }: {
  email: Email | null;
  isMobile: boolean;
  moreMenuOpen: boolean;
  setMoreMenuOpen: (open: boolean) => void;
}) {
  // The mobile More panel sits off-canvas with a slide transition. Until
  // the user opens it once, that transition must stay off: on the first
  // paint after the viewer mounts WebKit transitions `translate` from its
  // registered initial value (0) to 100%, so the panel flashed on screen
  // and slid out every time a message was opened on a phone.
  const [moreMenuSlideEnabled, setMoreMenuSlideEnabled] = useState(false);
  const [moreMenuSub, setMoreMenuSub] = useState<MessageSubmenuKey | null>(null);
  // The toolbar's Move and Tag menus and, on a desktop, the ⋮ menu: the
  // ContextMenu, as every menu (R6). The phone keeps its More panel.
  const moveMenu = useContextMenu<null>();
  const tagMenu = useContextMenu<null>();
  const readerMenu = useContextMenu<null>();
  // A right-click on the subject: the menu the message's row in the list has.
  const headMenu = useContextMenu<null>();
  const headMenuTarget = useMenuTarget(headMenu).area(null);
  const moveMenuOpen = moveMenu.contextMenu.isOpen;
  const tagMenuOpen = tagMenu.contextMenu.isOpen;
  // What the toolbar shows when the ⋮ opens; the menu leaves those out.
  const [readerMenuOmit, setReaderMenuOmit] = useState<ReadonlySet<MessageActionKey>>(NO_ACTION_KEYS);
  // The plugin buttons that had no room on the toolbar when the ⋮ opened.
  const [readerMenuPluginKeys, setReaderMenuPluginKeys] = useState<ReadonlySet<string>>(NO_PLUGIN_KEYS);
  // The ⋮ opened while the message's text still loads: the entries that need it are there
  // from the start, greyed until it has loaded, so the open menu keeps its rows.
  const [menuBeforeBody, setMenuBeforeBody] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  // The rows that open a sub-view, and the pieces of the mobile panel a
  // sub-view replaces. Desktop and mobile never render their More menu at the
  // same time, so one map serves both.
  const moreEntryRefs = useRef<Record<MessageSubmenuKey, HTMLButtonElement | null>>({ move: null, copy_to_account: null, tag: null, rules: null });
  // Filter rules made from the open message; none for a shared account or
  // one without Sieve.
  const rulesEmails = useMemo(() => (email ? [email] : []), [email]);
  const { availability: rulesAvailability, target: rulesTarget } = useRulesAvailability(rulesEmails);
  const mobileSubBackRef = useRef<HTMLButtonElement>(null);
  const mobileSubListRef = useRef<HTMLDivElement>(null);
  // Pro can mount two reading panes side by side, so the menu id has to be
  // per-instance for aria-controls to point at the right one.
  const moreMenuId = useId();
  const toolbarRef = useRef<HTMLDivElement>(null);
  const closeMoreMenu = useCallback(() => { setMoreMenuOpen(false); setMoreMenuSub(null); }, [setMoreMenuOpen]);
  // The phone panel renders away from its trigger (an off-canvas panel), so
  // focus has to be driven explicitly (#720).
  const { menuRef: mobileMoreRef, onKeyDown: onMobileMoreKeyDown } = useMenuNavigation<HTMLDivElement>({
    open: moreMenuOpen && isMobile,
    onClose: closeMoreMenu,
    triggerRef: moreButtonRef,
  });
  // Leaving a sub-view unmounts the row that opened it, so focus has to be put
  // back by hand or it falls to <body> and a screen reader is left with nothing
  // to read (#779).
  const leaveMoreMenuSub = useCallback(() => {
    const sub = moreMenuSub;
    setMoreMenuSub(null);
    if (!sub) return;
    // The mobile panel unmounts the entry while its sub-view is on screen, so
    // the ref only points at a button again once the top level is back.
    requestAnimationFrame(() => moreEntryRefs.current[sub]?.focus());
  }, [moreMenuSub]);
  // Escape inside a sub-view backs out of it; only an Escape on the top level
  // dismisses the whole menu.
  const withSubMenuEscape = useCallback(
    (next: (e: React.KeyboardEvent) => void) => (e: React.KeyboardEvent) => {
      if (e.key === 'Escape' && moreMenuSub) {
        e.preventDefault();
        e.stopPropagation();
        leaveMoreMenuSub();
        return;
      }
      next(e);
    },
    [moreMenuSub, leaveMoreMenuSub],
  );
  const handleMobileMoreKeyDown = useMemo(
    () => withSubMenuEscape(onMobileMoreKeyDown),
    [withSubMenuEscape, onMobileMoreKeyDown],
  );
  // The mobile panel swaps its whole body for the sub-view, so entering one
  // leaves the user nowhere unless focus follows it in. Desktop keeps the entry
  // button mounted beside its flyout and needs no help.
  const previousMoreMenuSub = useRef<MessageSubmenuKey | null>(null);
  useEffect(() => {
    const previous = previousMoreMenuSub.current;
    previousMoreMenuSub.current = moreMenuSub;
    if (!isMobile || !moreMenuOpen || !moreMenuSub || previous === moreMenuSub) return;
    // A frame of slack lets the sub-view render before we look for its items.
    const frame = requestAnimationFrame(() => {
      const first = mobileSubListRef.current?.querySelector<HTMLElement>(SUB_MENU_ITEM_SELECTOR);
      (first ?? mobileSubBackRef.current)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [moreMenuSub, moreMenuOpen, isMobile]);
  return { moreMenuSlideEnabled, setMoreMenuSlideEnabled, moreMenuSub, setMoreMenuSub, moveMenu, tagMenu, readerMenu, headMenu, headMenuTarget, moveMenuOpen, tagMenuOpen, readerMenuOmit, setReaderMenuOmit, menuBeforeBody, setMenuBeforeBody, readerMenuPluginKeys, setReaderMenuPluginKeys, moreMenuRef, moreButtonRef, moreEntryRefs, rulesAvailability, rulesTarget, mobileSubBackRef, mobileSubListRef, moreMenuId, toolbarRef, closeMoreMenu, mobileMoreRef, leaveMoreMenuSub, handleMobileMoreKeyDown };
}
