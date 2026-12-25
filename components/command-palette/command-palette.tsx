"use client";

import { useEffect, useState } from "react";
import { useSelectedLayoutSegment } from "next/navigation";
import { useAuthStore } from "@/stores/auth-store";
import { useGlobalSearchStore } from "@/stores/global-search-store";
import { LazyKeyboardShortcutsModal } from "@/components/lazy-keyboard-shortcuts-modal";
import { lazyComponent } from "@/lib/lazy-component";
import { isContextMenuOpen } from "@/components/ui/context-menu";
import { COMMAND_PALETTE_OPEN_EVENT, KEYBOARD_SHORTCUTS_OPEN_EVENT } from "@/lib/app-commands";
import { isEditableEventTarget, isKeyboardLayerOpen, shortcutKey } from "@/lib/keyboard";
import { isSingleKeyShortcutOff } from "@/lib/single-key-shortcuts";
import { useSettingsStore } from "@/stores/settings-store";

// Draws nothing until opened; its code stays out of the initial mail chunk.
const CommandPalette = lazyComponent(() => import("./command-palette-modal").then((m) => m.CommandPalette));

/**
 * The palette (Ctrl+K / ⌘K, in Pro also Ctrl+Shift+F,
 * which is the search filters under Thunderbird's keys): the app's own commands, the
 * entries plugins declare for `command-palette`, and a search across every account.
 * Mounted once in the locale layout, for both layouts; it only listens while signed in.
 */
export function CommandPaletteHost() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const open = useGlobalSearchStore((s) => s.isOpen);
  const { openPalette, closePalette, togglePalette } = useGlobalSearchStore.getState();
  const proShell = useSelectedLayoutSegment() === "pro";

  // From inside a field as well, but not when something closer took the key: Ctrl+K in
  // the composer's text is Insert link.
  useEffect(() => {
    if (!isAuthenticated) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = shortcutKey(event);
      if (key === "k" && !event.shiftKey) {
        event.preventDefault();
        togglePalette();
      } else if (proShell && key === "f" && event.shiftKey && useSettingsStore.getState().keySet !== "thunderbird") {
        event.preventDefault();
        openPalette();
      }
    };
    const onOpen = () => openPalette();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(COMMAND_PALETTE_OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(COMMAND_PALETTE_OPEN_EVENT, onOpen);
    };
  }, [isAuthenticated, proShell, openPalette, togglePalette]);

  useEffect(() => {
    if (!isAuthenticated) closePalette();
    return closePalette;
  }, [isAuthenticated, closePalette]);

  // `?` opens the keyboard shortcuts in every app (R8), on the app's own
  // section. Captured before the apps' own key handlers, so Mail's doesn't
  // open a second copy.
  useEffect(() => {
    if (!isAuthenticated) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const question = shortcutKey(event) === "?";
      if (!question || isEditableEventTarget(event) || isContextMenuOpen()) return;
      // Another dialog, a menu or a popup is open: the key belongs to it.
      if (event.defaultPrevented || isKeyboardLayerOpen()) return;
      // Single-key shortcuts turned off: `Shift+/` still works (`?` is shifted), `?` without Shift doesn't apply.
      if (isSingleKeyShortcutOff(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setShowShortcuts(true);
    };
    const onOpen = () => setShowShortcuts(true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener(KEYBOARD_SHORTCUTS_OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener(KEYBOARD_SHORTCUTS_OPEN_EVENT, onOpen);
    };
  }, [isAuthenticated]);

  return (
    <>
      {isAuthenticated && open && <CommandPalette proShell={proShell} onClose={closePalette} onShowShortcuts={() => setShowShortcuts(true)} />}
      <LazyKeyboardShortcutsModal isOpen={showShortcuts} onClose={() => setShowShortcuts(false)} />
    </>
  );
}
