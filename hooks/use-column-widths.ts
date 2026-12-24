"use client";

import { useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { PaneSizes } from "@/stores/settings-state";
import { useSettingsStore } from "@/stores/settings-store";
import { clampPaneSize, useUIStore } from "@/stores/ui-store";

/**
 * The widths of the folders and the list, and the list's height above a reading pane.
 * They are the user's own (stores/ui-store.ts), except under a theme that sets them: then
 * a size dragged there is that theme's, and the user's own come back with the next one.
 */
export function useColumnWidths() {
  const own = useUIStore(useShallow((state) => ({
    sidebarWidth: state.sidebarWidth, emailListWidth: state.emailListWidth, emailListHeight: state.emailListHeight,
    setSidebarWidth: state.setSidebarWidth, setEmailListWidth: state.setEmailListWidth, setEmailListHeight: state.setEmailListHeight,
    persistColumnWidths: state.persistColumnWidths, resetSidebarWidth: state.resetSidebarWidth,
    resetEmailListWidth: state.resetEmailListWidth, resetEmailListHeight: state.resetEmailListHeight,
  })));
  const themed = useSettingsStore((state) => state.paneSizes);
  const [dragged, setDragged] = useState<PaneSizes | null>(null);
  if (!themed) return own;
  const now = { ...themed, ...dragged };
  const set = (key: keyof PaneSizes) => (size: number) => setDragged((sizes) => ({ ...sizes, [key]: clampPaneSize(key, size) }));
  const reset = () => {
    setDragged(null);
    useSettingsStore.getState().resetSettings(["paneSizes"]);
  };
  return {
    sidebarWidth: now.folders ?? own.sidebarWidth,
    emailListWidth: now.list ?? own.emailListWidth,
    emailListHeight: now.listHeight ?? own.emailListHeight,
    setSidebarWidth: set("folders"), setEmailListWidth: set("list"), setEmailListHeight: set("listHeight"),
    persistColumnWidths: () => {
      if (dragged) useSettingsStore.getState().updateSetting("paneSizes", now);
      setDragged(null);
    },
    resetSidebarWidth: reset, resetEmailListWidth: reset, resetEmailListHeight: reset,
  };
}
