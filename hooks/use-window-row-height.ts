"use client";

import { useLayoutEffect, useState } from "react";
import { rowHeightIn, useWindowRow } from "@/lib/desktop/window-row";
import { useSettingsStore } from "@/stores/settings-store";
import { useThemeStore } from "@/stores/theme-store";

/**
 * Says how tall the shell's own top row wants to be, for the desktop app's window buttons.
 * `row`: which one it is, null while there is none. Returns the ref for the shell.
 */
export function useWindowRowHeight(row: "bar" | "tabs" | null): (el: HTMLElement | null) => void {
  const [shell, setShell] = useState<HTMLElement | null>(null);
  const density = useSettingsStore((s) => s.density);
  const fontSize = useSettingsStore((s) => s.fontSize);
  const themeId = useThemeStore((s) => s.activeThemeId);
  useLayoutEffect(() => {
    if (!shell) return;
    const read = () => useWindowRow.setState({ height: row ? rowHeightIn(shell) : 0 });
    read();
    if (!row || typeof ResizeObserver === "undefined") return;
    // The theme's stylesheet may come after its id: its sizes count once it is there.
    const observer = new ResizeObserver(read);
    const el = shell.querySelector(row === "bar" ? "[data-top-bar]" : "[data-pane-strip]");
    if (el) observer.observe(el);
    return () => observer.disconnect();
  }, [shell, row, density, fontSize, themeId]);
  useLayoutEffect(() => {
    if (!shell) return;
    return () => useWindowRow.setState({ height: 0 });
  }, [shell]);
  return setShell;
}
