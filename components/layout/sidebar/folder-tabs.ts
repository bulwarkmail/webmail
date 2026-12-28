"use client";

import { createContext } from "react";
import { droppedFolderTab } from "@/components/pro/pro-tab-address";
import { useProTabStore, type ProPaneId } from "@/stores/pro-tab-store";

/** A folder as its row names it. `accountId` is another login's; null means the active one. */
export interface FolderRef {
  mailboxId: string;
  name: string;
  accountId: string | null;
}

/** Tabs only: opens a folder in a tab of its own, or goes to the one it has. */
export function openFolderInTab(folder: FolderRef, pane: ProPaneId | null, where: "front" | "background" | "side" = "front"): void {
  const data = droppedFolderTab(folder);
  if (!data) return;
  const here = pane ?? "main";
  useProTabStore.getState().openFolderTab(data, {
    pane: where === "side" ? (here === "main" ? "split" : "main") : here,
    background: where === "background",
  });
}

/** Actions on a folder listed under a different login. */
export const FolderTabMenuContext = createContext<((event: React.MouseEvent, folder: FolderRef, canDelete: boolean) => void) | null>(null);
