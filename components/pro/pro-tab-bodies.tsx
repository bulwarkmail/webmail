"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { focusTemporarily } from "@/lib/keyboard";
import { PaneIdContext, ProTabFocusContext, ProTabIdContext, ProTabInFrontContext } from "@/hooks/use-pane-context";
import { PaneSizeContext } from "@/hooks/use-pane-size";
import type { ProPaneId, ProSplitSide, ProTab } from "@/stores/pro-tab-store";

/** A composer focuses its first field a moment after it opened. */
const FOCUS_AFTER_MS = 150;

interface ProTabBodiesProps {
  tabs: ProTab[];
  activeTabId: string;
  activeSplitTabId: string | null;
  focusedPaneId: ProPaneId;
  splitSide: ProSplitSide;
  /** The left side's share of the width (stores/pro-tab-store.ts). */
  splitRatio: number;
  loadedTabIds: string[];
  /** There is a strip with their tabs. Without one a body is no tab panel. */
  hasStrip?: boolean;
  onPaneFocus: (paneId: ProPaneId) => void;
  renderBody: (tab: ProTab) => ReactNode;
}

/**
 * Where a pane lies in the body area. Physical sides on purpose: the split's
 * side is one, and the drop zones resolve against it, in RTL too.
 */
export function paneStyle(paneId: ProPaneId, isSplit: boolean, splitSide: ProSplitSide, ratio: number): CSSProperties {
  if (!isSplit) return { left: 0, width: "100%" };
  const onLeft = (paneId === "split") === (splitSide === "left");
  return onLeft ? { left: 0, width: `${ratio * 100}%` } : { left: `${ratio * 100}%`, width: `${(1 - ratio) * 100}%` };
}

/** Ids that tie a tab in the strip to its body, for screen readers. */
export const proTabElementId = (id: string) => `pro-tab-${id}`;
export const proPanelElementId = (id: string) => `pro-panel-${id}`;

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
  tabs, activeTabId, activeSplitTabId, focusedPaneId, splitSide, splitRatio, loadedTabIds, hasStrip = true, onPaneFocus, renderBody,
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

  // A tab that comes to the front takes the focus along when what had it is gone or behind
  // it now: else the next key would go to the page, and a screen reader start at its top.
  // A body that puts the focus somewhere itself (a composer) comes first.
  const frontId = focusedPaneId === "split" ? activeSplitTabId : activeTabId;
  const shownBefore = useRef(frontId);
  useEffect(() => {
    if (shownBefore.current === frontId) return;
    shownBefore.current = frontId;
    if (!frontId) return;
    const timer = window.setTimeout(() => {
      const active = document.activeElement;
      if (active && active !== document.body && !active.closest('[aria-hidden="true"]')) return;
      const panel = document.getElementById(proPanelElementId(frontId));
      if (panel) focusTemporarily(panel, { preventScroll: true });
    }, FOCUS_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [frontId]);

  return (
    <div data-tab-bodies="" className="relative flex-1 min-h-0 min-w-0 overflow-hidden">
      {/* The panes' places, measured: a page in a narrow pane uses its narrow layout. */}
      <div ref={mainFrame} aria-hidden="true" className="absolute inset-y-0 pointer-events-none" style={paneStyle("main", isSplit, splitSide, splitRatio)} />
      {isSplit && (
        <div ref={splitFrame} aria-hidden="true" className="absolute inset-y-0 pointer-events-none" style={paneStyle("split", isSplit, splitSide, splitRatio)} />
      )}
      {bodies.map((tab) => {
        const inFront = tab.id === (tab.paneId === "split" ? activeSplitTabId : activeTabId);
        const paneFocused = focusedPaneId === tab.paneId;
        const takeFocus = () => { if (!paneFocused) onPaneFocus(tab.paneId); };
        return (
          <div
            key={tab.id}
            data-pro-tab-body={tab.id}
            data-pro-tab-focused={inFront && paneFocused ? "" : undefined}
            className={cn("absolute inset-y-0 overflow-hidden outline-none", !inFront && "hidden")}
            style={paneStyle(tab.paneId, isSplit, splitSide, splitRatio)}
            aria-hidden={!inFront}
            role={hasStrip ? "tabpanel" : undefined}
            id={proPanelElementId(tab.id)}
            aria-labelledby={hasStrip ? proTabElementId(tab.id) : undefined}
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
                    <ProTabIdContext.Provider value={tab.id}>{renderBody(tab)}</ProTabIdContext.Provider>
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
