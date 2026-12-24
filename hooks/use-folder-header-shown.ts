"use client";

import { useDeviceDetection } from "@/hooks/use-media-query";
import { useIsFolderTab } from "@/hooks/use-email-store-api";
import { useSettingsStore } from "@/stores/settings-store";
import { sidebarFolded, useUIStore } from "@/stores/ui-store";

/** Whether the folder pane beside the mail has its bar with New message: other buttons for it stay away then. */
export function useFolderHeaderShown(): boolean {
  const { isMobile, isCompact } = useDeviceDetection();
  const folded = useUIStore((s) => sidebarFolded(s, isCompact));
  const folderHeader = useSettingsStore((s) => s.folderHeader);
  return !useIsFolderTab() && folderHeader && !isMobile && !folded;
}
