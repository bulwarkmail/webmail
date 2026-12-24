"use client";

import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** The children take more than the box has. By their boxes: scrollWidth also counts the hit areas around small buttons. */
function overflows(el: HTMLElement | null): boolean {
  if (!el) return false;
  const boxes = Array.from(el.children, (child) => child.getBoundingClientRect()).filter((box) => box.width > 0);
  if (boxes.length === 0) return false;
  return Math.max(...boxes.map((box) => box.right)) - Math.min(...boxes.map((box) => box.left)) > el.clientWidth + 1;
}

/**
 * How far a header row has to fold so that nothing in it overlaps: 0 with
 * everything shown, up to `max`. The caller drops something at each level
 * (words, then a field, then buttons that move to a menu).
 *
 * It measures instead of asking for the width, as the words' length depends on
 * the language and the text size, and which buttons there are on the state of
 * the app. `tools` is the part of the row that may shrink (`min-w-0`) while its
 * buttons don't, so it overflows when there is too little room. Each level
 * remembers the width it was too wide at and is tried again only above it, so
 * the row never flips between two levels. Measured before paint.
 *
 * `content` names what is in the row; when it changes, folding starts over.
 */
export function useFoldLevel(row: RefObject<HTMLElement | null>, tools: RefObject<HTMLElement | null>, max: number, content: string): number {
  const [state, setState] = useState({ level: 0, content });
  const tooWideAt = useRef<number[]>([]);
  // Another content: from the start, before the row is drawn.
  if (state.content !== content) setState({ level: 0, content });
  const level = Math.min(state.content === content ? state.level : 0, max);

  useLayoutEffect(() => { tooWideAt.current = []; }, [content]);

  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const check = () => {
      const width = el.clientWidth;
      if (width === 0) return;
      if (overflows(tools.current)) {
        if (level >= max) return;
        tooWideAt.current[level] = width;
        setState({ level: level + 1, content });
      } else if (level > 0 && width > (tooWideAt.current[level - 1] ?? 0)) {
        setState({ level: level - 1, content });
      }
    };
    check();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(check);
    observer.observe(el);
    if (tools.current) observer.observe(tools.current);
    return () => observer.disconnect();
  }, [row, tools, max, content, level]);

  return level;
}
