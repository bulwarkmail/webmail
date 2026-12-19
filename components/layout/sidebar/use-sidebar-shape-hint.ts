"use client";

import { useEffect, type RefObject } from "react";
import { SIDEBAR_SHAPE_ROWS, writeSidebarShape, type SidebarShapeRow } from "@/lib/boot-skeleton/hints";

/** Lines further down than this are below any window. */
const MAX_TOP = 4000;

/**
 * Where the folder column draws its section headings and rows, measured from
 * the column's top with the list scrolled to its start: what the next page
 * load's skeleton draws in their place (lib/boot-skeleton/hints.ts).
 */
export function measureSidebarShape(root: HTMLElement, nav: HTMLElement): SidebarShapeRow[] {
  const rows: SidebarShapeRow[] = [];
  const rootTop = root.getBoundingClientRect().top;
  const scrolled = nav.scrollTop;
  for (const el of nav.querySelectorAll<HTMLElement>("[data-mv-nav-row], [data-section-name]")) {
    // A heading is the box around its toggle (SidebarSectionHeader).
    const heading = el.hasAttribute("data-section-name");
    const box = heading ? el.parentElement : el;
    if (!box) continue;
    const rect = box.getBoundingClientRect();
    if (rect.height < 8) continue;
    const top = rect.top - rootTop + scrolled;
    if (top > MAX_TOP) break;
    let kind: SidebarShapeRow[0];
    if (heading) {
      // A section under a rule, an account's smaller heading, or the first one.
      const style = getComputedStyle(box);
      kind = parseFloat(style.borderTopWidth) > 0 ? "h" : parseFloat(style.paddingTop) < 10 ? "s" : "f";
    } else {
      kind = el.getAttribute("data-selected") === "true" ? "R" : "r";
    }
    const depth = heading ? 0 : Math.min(12, Math.max(0, Number(el.getAttribute("data-depth")) || 0));
    rows.push([kind, Math.round(top), Math.round(rect.height), depth]);
    if (rows.length >= SIDEBAR_SHAPE_ROWS) break;
  }
  return rows;
}

/**
 * Leaves the next page load the shape of the folder column, and keeps it
 * current as folders, sections and the selection change. `shapeKey` names the
 * interface layout and density it is measured under; null while the column is
 * not the one a page load starts with (folded, a drawer, still loading).
 */
export function useSidebarShapeHint(
  rootRef: RefObject<HTMLElement | null>,
  navRef: RefObject<HTMLElement | null>,
  shapeKey: string | null,
): void {
  useEffect(() => {
    const root = rootRef.current;
    const nav = navRef.current;
    if (!shapeKey || !root || !nav) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const measure = () => {
      timer = null;
      const rows = measureSidebarShape(root, nav);
      if (rows.length > 0) writeSidebarShape({ k: shapeKey, rows });
    };
    // After the column has settled: one measurement for a burst of changes.
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(measure, 300);
    };
    schedule();
    if (typeof MutationObserver === "undefined") return () => { if (timer) clearTimeout(timer); };
    const observer = new MutationObserver(schedule);
    observer.observe(nav, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-selected"] });
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [rootRef, navRef, shapeKey]);
}
