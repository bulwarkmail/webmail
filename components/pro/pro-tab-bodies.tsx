"use client";

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { PaneIdContext, ProTabFocusContext, ProTabInFrontContext } from "@/hooks/use-pane-context";
import { PaneSizeContext } from "@/hooks/use-pane-size";
import type { ProPaneId, ProSplitSide, ProTab } from "@/stores/pro-tab-store";

interface ProTabBodiesProps {
  tabs: ProTab[];
  activeTabId: string;
  activeSplitTabId: string | null;
  focusedPaneId: ProPaneId;
  splitSide: ProSplitSide;
  loadedTabIds: string[];
  /** Something else is shown over all of them (a sidebar app): none is in front. */
  covered?: boolean;
  onPaneFocus: (paneId: ProPaneId) => void;
  renderBody: (tab: ProTab) => ReactNode;
}

/**
 * Where a pane lies in the body area. Physical sides on purpose: the split's
 * side is one, and the drop zones resolve against it, in RTL too.
 */
function paneStyle(paneId: ProPaneId, isSplit: boolean, splitSide: ProSplitSide): CSSProperties {
  if (!isSplit) return { left: 0, width: "100%" };
  const onLeft = (paneId === "split") === (splitSide === "left");
  return onLeft ? { left: 0, width: "50%" } : { left: "50%", width: "50%" };
}

/** The width of an element, kept up to date. Null until it is measured. */
function useMeasuredWidth(): [(el: HTMLDivElement | null) => void, number | null] {
  // Held in state (not a ref) so the effect re-runs once the element exists.
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    if (!el || typeof ResizeObserver === "undefined") {
      setWidth(null);
      return;
    }
    const measured = el.getBoundingClientRect().width;
    if (measured > 0) setWidth(measured);
    const ro = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width;
      if (next === undefined) return;
      setWidth((prev) => (prev !== null && Math.abs(prev - next) < 0.5 ? prev : next));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, width];
}

/**
 * The bodies of every open tab, of both panes, in one list. A body is laid
 * over its pane with CSS and never changes its parent or its place in the
 * list, so moving a tab to the other pane or along the strip keeps its
 * component and its DOM nodes: a composer keeps its text, a list its scroll
 * position, and a frame its document (one that moves in the page loads again).
 */
export function ProTabBodies({
  tabs, activeTabId, activeSplitTabId, focusedPaneId, splitSide, loadedTabIds, covered = false, onPaneFocus, renderBody,
}: ProTabBodiesProps) {
  const isSplit = tabs.some((tab) => tab.paneId === "split");
  const [mainFrame, mainWidth] = useMeasuredWidth();
  const [splitFrame, splitWidth] = useMeasuredWidth();

  // By id, not by strip order: React moves DOM nodes to follow the list's
  // order, and a new tab goes in between without moving the others.
  const bodies = useMemo(
    () => tabs.filter((tab) => loadedTabIds.includes(tab.id)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    [tabs, loadedTabIds],
  );

  return (
    <div className="relative flex-1 min-h-0 min-w-0 overflow-hidden">
      {/* The panes' places, measured: a page in a narrow pane uses its narrow layout. */}
      <div ref={mainFrame} aria-hidden="true" className="absolute inset-y-0 pointer-events-none" style={paneStyle("main", isSplit, splitSide)} />
      {isSplit && (
        <div ref={splitFrame} aria-hidden="true" className="absolute inset-y-0 pointer-events-none" style={paneStyle("split", isSplit, splitSide)} />
      )}
      {bodies.map((tab) => {
        const inFront = !covered && tab.id === (tab.paneId === "split" ? activeSplitTabId : activeTabId);
        const paneFocused = focusedPaneId === tab.paneId;
        const takeFocus = () => { if (!paneFocused) onPaneFocus(tab.paneId); };
        return (
          <div
            key={tab.id}
            data-pro-tab-body={tab.id}
            data-pro-tab-focused={inFront && paneFocused ? "" : undefined}
            className={cn("absolute inset-y-0 overflow-hidden", !inFront && "hidden")}
            style={paneStyle(tab.paneId, isSplit, splitSide)}
            aria-hidden={!inFront}
            onMouseDownCapture={takeFocus}
            // The keyboard too: Tab into the other pane makes it the active one.
            onFocusCapture={takeFocus}
          >
            <PaneIdContext.Provider value={tab.paneId}>
              <PaneSizeContext.Provider value={tab.paneId === "split" ? splitWidth : mainWidth}>
                <ProTabInFrontContext.Provider value={inFront}>
                  {/* Exactly one tab across both panes is "focused": it has the
                      keys, the menu commands and the address bar. */}
                  <ProTabFocusContext.Provider value={inFront && paneFocused}>
                    {renderBody(tab)}
                  </ProTabFocusContext.Provider>
                </ProTabInFrontContext.Provider>
              </PaneSizeContext.Provider>
            </PaneIdContext.Provider>
          </div>
        );
      })}
    </div>
  );
}
