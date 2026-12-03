"use client";

import { useLayoutEffect, useRef, useState } from "react";

/** On a window this short the whole rail scrolls instead (navigation-rail.tsx). */
const SHORT_WINDOW = "(max-height: 32rem)";

/**
 * How many of the rail's entries stay on it when they don't all fit in
 * `room`: the rest go into More, which takes a place of its own at the end.
 * null when all of them fit, and there is no More.
 */
export function railFit(heights: number[], room: number, gap: number, moreHeight: number): number | null {
  const total = heights.reduce((sum, h) => sum + h, 0) + gap * Math.max(0, heights.length - 1);
  if (total <= room) return null;
  let used = moreHeight;
  let count = 0;
  for (const h of heights) {
    if (used + gap + h > room) break;
    used += gap + h;
    count++;
  }
  return count;
}

/** An element's height with its margins: a separator is mostly margin. */
function outerHeight(el: HTMLElement): number {
  const style = getComputedStyle(el);
  return el.offsetHeight + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
}

/**
 * Which of the rail's entries fit its `nav`, by their measured heights.
 * Each entry carries `data-rail-entry` with its key, entries that never move
 * (Compose, Search) `data-rail-fixed`, and More `data-rail-more`. An entry
 * that went into More keeps the height it was last drawn with; one never
 * drawn counts as tall as the first that was. `resetOn` drops the heights,
 * for when every entry changes size (the rail collapsed or expanded); so does
 * an entry drawn at another height than measured (density, text size, a
 * touch screen's taller rows), when the `nav` itself may keep its size.
 *
 * Returns the `nav`'s ref and how many entries stay, null for all of them.
 */
export function useRailOverflow(keys: string[], enabled: boolean, resetOn: unknown) {
  const navRef = useRef<HTMLElement>(null);
  const heights = useRef(new Map<string, number>());
  const measuredFor = useRef(resetOn);
  const observer = useRef<ResizeObserver | null>(null);
  const observed = useRef(new Set<Element>());
  const [shown, setShown] = useState<number | null>(null);
  const [resized, setResized] = useState(0);
  const keyList = keys.join("\n");

  // One observer for the nav and every entry drawn: a new size measures again.
  useLayoutEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const seen = observed.current;
    observer.current = new ResizeObserver((records) => {
      for (const { target } of records) {
        const key = target instanceof HTMLElement ? target.dataset.railEntry : undefined;
        const known = key !== undefined ? heights.current.get(key) : undefined;
        if (known !== undefined && known !== outerHeight(target as HTMLElement)) heights.current.clear();
      }
      setResized((n) => n + 1);
    });
    // The nav from the start: from a short window to a taller one, it grows.
    if (navRef.current) {
      seen.add(navRef.current);
      observer.current.observe(navRef.current);
    }
    return () => {
      observer.current?.disconnect();
      observer.current = null;
      seen.clear();
    };
  }, []);

  useLayoutEffect(() => {
    if (measuredFor.current !== resetOn) {
      heights.current.clear();
      measuredFor.current = resetOn;
    }
    const nav = navRef.current;
    const short = typeof window !== "undefined" && window.matchMedia?.(SHORT_WINDOW).matches;
    // Not laid out yet (or not at all, as in a test without layout): nothing to cut.
    if (!nav || !enabled || short || nav.clientHeight <= 0) {
      setShown(null);
      return;
    }
    const entries = [...nav.querySelectorAll<HTMLElement>("[data-rail-entry]")];
    for (const el of entries) heights.current.set(el.dataset.railEntry!, outerHeight(el));
    for (const el of observed.current) {
      if (el.isConnected) continue;
      observer.current?.unobserve(el);
      observed.current.delete(el);
    }
    for (const el of [nav, ...entries]) {
      if (observer.current && !observed.current.has(el)) {
        observed.current.add(el);
        observer.current.observe(el);
      }
    }
    const style = getComputedStyle(nav);
    const gap = parseFloat(style.rowGap) || 0;
    let room = nav.clientHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0);
    for (const el of nav.querySelectorAll<HTMLElement>("[data-rail-fixed]")) room -= outerHeight(el) + gap;
    const list = keyList ? keyList.split("\n") : [];
    const typical = list.map((key) => heights.current.get(key)).find((h) => !!h) ?? 0;
    const more = nav.querySelector<HTMLElement>("[data-rail-more]");
    const moreHeight = more ? outerHeight(more) : typical;
    setShown(railFit(list.map((key) => heights.current.get(key) ?? typical), room, gap, moreHeight));
  }, [keyList, enabled, resetOn, resized, shown]);

  return { navRef, shown };
}
