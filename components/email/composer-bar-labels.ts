"use client";

import { createContext, useContext, useLayoutEffect, useRef, useState, type RefObject } from "react";

// The words on the composer's tools row under the fields (Attach, Templates,
// Options, proofreading) show while they fit on one row next to Formatting;
// where they don't, only the icons do. How long the words are depends on the language,
// so the bar measures instead of guessing from its width (useBarLabelsFit).
// The menus' arrows only show once there is room to spare. A reply docked
// under its message keeps to icons up to a wider bar, so the bar stays one
// row next to Send (inline-reply). The class names are written out whole
// for Tailwind to find them.
const WIDE = { label: "hidden @[40rem]/composer-bar:inline", chevron: "hidden @[48rem]/composer-bar:block", count: "@[40rem]/composer-bar:hidden" };
const FITS = { label: "inline", chevron: "hidden @[48rem]/composer-bar:block", count: "hidden" };
const ICONS = { label: "hidden", chevron: "hidden", count: "" };
const COMPACT = { label: "hidden @[64rem]/composer-bar:inline", chevron: "hidden @[64rem]/composer-bar:block", count: "@[64rem]/composer-bar:hidden" };

export type ComposerBarLabelClasses = typeof WIDE;

/** True inside a docked reply's tools row. */
export const ComposerBarCompactContext = createContext(false);

/** Whether the words fit on the bar, as measured; null where nobody measures. */
export const ComposerBarLabelsFitContext = createContext<boolean | null>(null);

export function barLabelClasses(compact: boolean, fits: boolean | null): ComposerBarLabelClasses {
  if (compact) return COMPACT;
  if (fits === null) return WIDE;
  return fits ? FITS : ICONS;
}

export function useComposerBarLabels(): ComposerBarLabelClasses {
  return barLabelClasses(useContext(ComposerBarCompactContext), useContext(ComposerBarLabelsFitContext));
}

/** The group's items no longer sit on one row. */
function wraps(group: HTMLElement): boolean {
  const items = Array.from(group.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el.getClientRects().length > 0);
  if (items.length < 2) return false;
  const top = items[0].offsetTop;
  return items.some((el) => el.offsetTop > top + 4);
}

/**
 * Measures whether the bar's tools fit on one row with their words. It starts
 * with the words; when they push the tools onto a second row it drops them,
 * and tries them again only once the bar is wider than where they wrapped,
 * so it never flips back and forth at one width. Measured before paint.
 */
export function useBarLabelsFit(group: RefObject<HTMLElement | null>, enabled: boolean): boolean | null {
  const [fits, setFits] = useState(true);
  const wrappedAt = useRef(Infinity);

  useLayoutEffect(() => {
    const el = group.current;
    const bar = el?.parentElement;
    if (!enabled || !el || !bar) return;
    const check = () => {
      const width = bar.clientWidth;
      setFits((prev) => {
        if (prev && wraps(el)) {
          wrappedAt.current = width;
          return false;
        }
        if (!prev && width > wrappedAt.current) return true;
        return prev;
      });
    };
    check();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(check);
    observer.observe(bar);
    observer.observe(el);
    return () => observer.disconnect();
  }, [group, enabled, fits]);

  return enabled ? fits : null;
}
