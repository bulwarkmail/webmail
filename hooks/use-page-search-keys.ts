"use client";

import { useCallback, useEffect, type RefObject } from "react";
import { useDesktopCommands } from "@/lib/desktop/commands";
import { isEditableEventTarget } from "@/lib/keyboard";

/**
 * "/" (the mail search's key) and Ctrl+F (Cmd+F) go to the search of a page list
 * (Settings, the admin console). "/" waits while someone types in a field; a second
 * Ctrl+F in the search field is the browser's own find. In the desktop app the menu's
 * Search and its Ctrl+F (edit.search) land here too.
 */
export function usePageSearchKeys(fieldRef: RefObject<HTMLInputElement | null>, active: boolean): void {
  const focusSearch = useCallback(() => {
    const field = fieldRef.current;
    if (!field) return false;
    field.focus();
    field.select();
    return true;
  }, [fieldRef]);
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const slash = event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey;
      const find = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f";
      if (!slash && !find) return;
      const field = fieldRef.current;
      if (!field || document.activeElement === field) return;
      if (slash && isEditableEventTarget(event)) return;
      // A dialog on top keeps its keys.
      if (document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]')) return;
      if (focusSearch()) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, fieldRef, focusSearch]);
  useDesktopCommands({ "edit.search": () => { focusSearch(); } }, { "edit.search": true }, active);
}
