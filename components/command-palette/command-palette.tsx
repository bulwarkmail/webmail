"use client";

import { useEffect, useState } from "react";
import { usePathname } from "@/i18n/navigation";
import { useAuthStore } from "@/stores/auth-store";
import { useGlobalSearchStore } from "@/stores/global-search-store";
import { LazyKeyboardShortcutsModal } from "@/components/lazy-keyboard-shortcuts-modal";
import { lazyComponent } from "@/lib/lazy-component";
import { isContextMenuOpen } from "@/components/ui/context-menu";
import { COMMAND_PALETTE_OPEN_EVENT, KEYBOARD_SHORTCUTS_OPEN_EVENT } from "@/lib/app-commands";
import { isEditableEventTarget, isKeyboardLayerOpen, shortcutKey } from "@/lib/keyboard";
import { isSingleKeyShortcutOff } from "@/lib/single-key-shortcuts";

// Neither modal draws anything until opened; their code stays out of the initial mail chunk.
const CommandPalette = lazyComponent(() => import("./command-palette-modal").then((m) => m.CommandPalette));
const GlobalSearchPalette = lazyComponent(() => import("@/components/global-search/global-search-palette").then((m) => m.GlobalSearchPalette));

/** Surfaces where the palette does not take Ctrl+K: the Pro shell uses it for global search. */
const isProShell = (pathname: string) => pathname === "/pro" || pathname.startsWith("/pro/");

/**
 * The command palette (Ctrl+K / ⌘K): a searchable list of the app's own
 * commands and of the entries plugins declare for `command-palette`.
 * Mounted once in the locale layout; it only listens while signed in.
 */
export function CommandPaletteHost() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const searchOpen = useGlobalSearchStore((s) => s.isOpen);
  const proShell = isProShell(pathname);
  const enabled = isAuthenticated && !proShell;

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (shortcutKey(event) !== "k") return;
      if (isEditableEventTarget(event)) return;
      event.preventDefault();
      setOpen((v) => !v);
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(COMMAND_PALETTE_OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(COMMAND_PALETTE_OPEN_EVENT, onOpen);
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) setOpen(false);
  }, [enabled]);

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
      {open && <CommandPalette onClose={() => setOpen(false)} onShowShortcuts={() => setShowShortcuts(true)} />}
      {/* "Search everything" in the standard shell; the Pro shell mounts its own. */}
      {enabled && searchOpen && <GlobalSearchPalette proShell={false} />}
      <LazyKeyboardShortcutsModal isOpen={showShortcuts} onClose={() => setShowShortcuts(false)} />
    </>
  );
}
