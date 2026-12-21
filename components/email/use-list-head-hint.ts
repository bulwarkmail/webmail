"use client";

import { useEffect, type RefObject } from "react";
import { writeMailViewShape } from "@/lib/boot-skeleton/hints";

/**
 * Leaves the next load of this address the height of what stands between the
 * list's toolbar and its rows (a team mailbox's filters, plugin filters,
 * column headings), so the page skeleton starts its rows where the list
 * does (lib/boot-skeleton/hints.ts, MailViewShape). `listRef` is the scrolling
 * list, a child of the list's root. Not measured while `enabled` is false:
 * a selection's toolbar or a search is not what a reload starts with.
 */
export function useListHeadHint(listRef: RefObject<HTMLElement | null>, enabled: boolean): void {
  useEffect(() => {
    const list = listRef.current;
    const root = list?.parentElement;
    if (!enabled || !list || !root || typeof ResizeObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const measure = () => {
      timer = null;
      const listBox = list.getBoundingClientRect();
      // Not laid out (a hidden pane, a test's DOM): nothing to note.
      if (listBox.height <= 0) return;
      writeMailViewShape({ list: Math.max(0, Math.round(listBox.top - root.getBoundingClientRect().top)) });
    };
    // The list changes size when something above it comes or goes.
    const observer = new ResizeObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(measure, 300);
    });
    observer.observe(list);
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [listRef, enabled]);
}
