"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { announce } from "@/lib/announce";
import { useDesktopCommands } from "@/lib/desktop/commands";
import { isKeyboardLayerOpen, shortcutKey } from "@/lib/keyboard";
import { proTabElementId } from "@/components/pro/pro-tab-bodies";
import { useProTabStore, type ProPaneId, type ProTab } from "@/stores/pro-tab-store";

function frontTab(): ProTab | undefined {
  const { tabs, focusedPaneId, activeTabId, activeSplitTabId } = useProTabStore.getState();
  const id = focusedPaneId === "split" ? activeSplitTabId : activeTabId;
  return tabs.find((tab) => tab.id === id);
}

const otherPane = (pane: ProPaneId): ProPaneId => (pane === "main" ? "split" : "main");

/** The front tab one place further along its strip. */
function moveFrontTab(by: 1 | -1): void {
  const front = frontTab();
  if (!front) return;
  const { tabs, reorderTab } = useProTabStore.getState();
  const strip = tabs.filter((tab) => tab.paneId === front.paneId);
  const next = strip[strip.findIndex((tab) => tab.id === front.id) + by];
  if (next) reorderTab(front.id, next.id, by > 0 ? "after" : "before");
}

function goToOtherPane(): void {
  const { focusedPaneId, activeTabId, activeSplitTabId, setFocusedPane } = useProTabStore.getState();
  const pane = otherPane(focusedPaneId);
  const id = pane === "split" ? activeSplitTabId : activeTabId;
  if (!id) return;
  setFocusedPane(pane);
  document.getElementById(proTabElementId(id))?.focus();
}

/**
 * The tabs' keys. In a browser only ones no browser keeps for itself: Alt+Page Down and
 * Alt+Page Up, and Alt+Shift with W, Z, M and O (Chrome has Alt+Shift+A, I, N and T, Edge
 * B, I and T). They work while typing too. The desktop app has the usual ones as well, as
 * menu lines (Ctrl+Tab, Ctrl+W, Ctrl+Shift+T), which come in as commands.
 */
export function useProTabKeys(enabled: boolean): void {
  const severalTabs = useProTabStore((s) => s.tabs.length > 1);
  const canReopen = useProTabStore((s) => s.closedTabs.length > 0);

  const closeFront = () => {
    const front = frontTab();
    // The fixed Mail tab stays.
    if (front?.closeable) useProTabStore.getState().requestCloseTab(front.id);
  };

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !event.altKey || event.ctrlKey || event.metaKey) return;
      if (isKeyboardLayerOpen()) return;
      const store = useProTabStore.getState();
      const by = event.key === "PageDown" ? 1 : event.key === "PageUp" ? -1 : 0;
      let run: (() => void) | undefined;
      if (by) run = event.shiftKey ? () => moveFrontTab(by) : () => store.activateNeighbor(by);
      else if (event.shiftKey) {
        const front = frontTab();
        switch (shortcutKey(event)) {
          case "w": run = closeFront; break;
          case "z": run = () => void store.reopenClosedTab(); break;
          case "m": run = front && store.tabs.length > 1 ? () => store.moveTabToPane(front.id, otherPane(front.paneId)) : undefined; break;
          case "o": run = goToOtherPane; break;
        }
      }
      if (!run) return;
      event.preventDefault();
      if (!event.repeat || (by && !event.shiftKey)) run();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);

  // Said only while there are other tabs: with Mail alone File > Close closes the window.
  useDesktopCommands({
    "file.close": closeFront,
    "tabs.next": () => useProTabStore.getState().activateNeighbor(1),
    "tabs.previous": () => useProTabStore.getState().activateNeighbor(-1),
  }, { "file.close": true, "tabs.next": true, "tabs.previous": true }, enabled && severalTabs);
  useDesktopCommands({
    "tabs.reopen": () => void useProTabStore.getState().reopenClosedTab(),
  }, { "tabs.reopen": canReopen }, enabled);
}

/** Says what a sighted user sees in the strip: a tab that opened, one that closed and what is in front now. */
export function useProTabAnnouncements(enabled: boolean): void {
  const t = useTranslations("pro_tabs");
  const tApp = useTranslations("sidebar");
  useEffect(() => {
    if (!enabled) return;
    const nameOf = (tab: ProTab) => tab.title ?? tApp(tab.labelKey);
    return useProTabStore.subscribe((state, prev) => {
      if (state.tabs === prev.tabs) return;
      const front = frontTab();
      const opened = state.tabs.filter((tab) => !prev.tabs.some((before) => before.id === tab.id));
      const closed = prev.tabs.filter((tab) => !state.tabs.some((now) => now.id === tab.id));
      // Several at once (a drop, "Close others") are not read out one by one.
      if (opened.length === 1) announce(t(opened[0].id === front?.id ? "opened" : "opened_behind", { title: nameOf(opened[0]) }));
      else if (closed.length > 0 && front) announce(t("closed", { title: nameOf(front) }));
    });
    // Both are stable per locale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
}
