"use client";

import { useCallback } from "react";
import { useBrowserNavigation, type NavSnapshot } from "@/hooks/use-browser-navigation";
import { restoreProMailPlace, useProMailPlaceStore } from "@/stores/pro-mail-place-store";
import { useProTabStore } from "@/stores/pro-tab-store";

/**
 * Browser Back and Forward in the Pro shell: from tab to tab, and in the Mail tab from
 * folder to folder and message to message. One entry per place the user has been, with
 * the tab, its pane and, for Mail, what was open in it. Overlays keep their own entries
 * on top (hooks/use-close-on-back.ts), so Back closes one first.
 */
export function useProHistory(enabled: boolean): void {
  const front = useProTabStore((s) => {
    const id = s.focusedPaneId === "split" ? s.activeSplitTabId : s.activeTabId;
    return s.tabs.find((tab) => tab.id === id) ?? null;
  });
  const mailPlace = useProMailPlaceStore((s) => s.place);
  const isMail = front?.kind === "mail";
  const place = isMail ? mailPlace : null;

  const restore = useCallback((state: NavSnapshot) => {
    if (!state.tab) return;
    const { tabs, setActiveTab } = useProTabStore.getState();
    const tab = tabs.find((candidate) => candidate.id === state.tab!.id);
    // Closed since: the user stays where they are.
    if (!tab) return;
    setActiveTab(tab.id);
    if (tab.kind === "mail") return restoreProMailPlace(state);
  }, []);

  useBrowserNavigation({
    mailboxId: place?.mailboxId ?? null,
    emailId: place?.emailId ?? null,
    threadId: null,
    composerOpen: false,
    sidebarOpen: false,
    login: place?.login ?? null,
    emailKey: place?.emailKey ?? null,
    tab: front ? { id: front.id, pane: front.paneId } : null,
    onRestore: restore,
    // The Mail tab's folder is not known yet: an entry now would name no folder.
    enabled: enabled && !!front && (!isMail || !!mailPlace),
  });
}
