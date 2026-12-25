"use client";

import { useEffect, useLayoutEffect, useState } from "react";
import { SidebarAppStateLine } from "@/components/layout/sidebar-app-badge";
import { useIsTabInFront, usePaneId } from "@/hooks/use-pane-context";
import { useResolvedSidebarApps } from "@/hooks/use-resolved-sidebar-apps";
import { sidebarAppHooks } from "@/lib/plugin-hooks";
import { usePolicyStore } from "@/stores/policy-store";
import { useProTabStore } from "@/stores/pro-tab-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useSidebarAppFramesStore } from "@/stores/sidebar-app-frames-store";

/**
 * An app from the rail in a tab of its own. Its frame lives in the layout
 * (SidebarAppFramesHost) and is laid over this tab while it is in front, so
 * the app stays as it is behind other tabs and in the other pane.
 */
export function ProSidebarAppTabBody({ tabId, appId }: { tabId: string; appId: string }) {
  const app = useResolvedSidebarApps().find((candidate) => candidate.id === appId && candidate.openMode === "inline");
  const policyLoaded = usePolicyStore((s) => s.loaded);
  const inFront = useIsTabInFront();
  const paneId = usePaneId();
  const setFocusedPane = useProTabStore((s) => s.setFocusedPane);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const url = app?.url;
  const name = app?.name;

  // The frame stays for as long as the tab does. The shell going away (a narrow window)
  // is no reason to end the app.
  useEffect(() => {
    if (!url) return;
    const store = useSidebarAppFramesStore.getState();
    store.hold(appId, true);
    if (!store.frames.some((frame) => frame.id === appId && frame.url === url)) store.open({ id: appId, url, name: name ?? "" }, true);
    return () => {
      const { hold, close } = useSidebarAppFramesStore.getState();
      hold(appId, false);
      if (!useProTabStore.getState().tabs.some((tab) => tab.id === tabId)) close(appId, useSettingsStore.getState().keepAppsLoaded);
    };
    // A new name is no new frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appId, url, tabId]);

  // Plugins hear when an app opens and closes, as in the standard layout.
  useEffect(() => {
    void sidebarAppHooks.onSidebarAppOpen.emit({ appId });
    return () => { void sidebarAppHooks.onSidebarAppClose.emit({ appId }); };
  }, [appId]);

  // Taken off the rail, or it opens in a browser tab now.
  const gone = policyLoaded && !app;
  useEffect(() => {
    if (gone) useProTabStore.getState().closeTab(tabId);
  }, [gone, tabId]);

  useLayoutEffect(() => {
    if (!slot || !inFront || !url) return;
    useSidebarAppFramesStore.getState().show(appId, slot);
    return () => useSidebarAppFramesStore.getState().hide(slot);
  }, [appId, slot, inFront, url]);

  // A click in the app reaches only its frame: the page sees the focus leave for it.
  useEffect(() => {
    if (!inFront || !paneId) return;
    let check: ReturnType<typeof setTimeout> | undefined;
    const onBlur = () => {
      check = setTimeout(() => {
        const place = document.activeElement?.closest("[data-app-frame]");
        if (place?.getAttribute("data-app-frame") === appId) setFocusedPane(paneId);
      }, 0);
    };
    window.addEventListener("blur", onBlur);
    return () => {
      clearTimeout(check);
      window.removeEventListener("blur", onBlur);
    };
  }, [appId, inFront, paneId, setFocusedPane]);

  return (
    <div className="flex h-full flex-col bg-background">
      {app && <SidebarAppStateLine app={app} />}
      <div ref={setSlot} data-inline-app-slot={appId} className="relative flex-1" />
    </div>
  );
}
