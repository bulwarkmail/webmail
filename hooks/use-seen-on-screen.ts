"use client";

import { useEffect, useState, type RefObject } from "react";

/**
 * Whether the element has come on screen (or near it) since it mounted.
 * Watches only while `watch` is set, so an element nothing waits for costs
 * no observer and no render. Without IntersectionObserver it counts as seen.
 */
export function useSeenOnScreen(ref: RefObject<Element | null>, watch: boolean): boolean {
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = ref.current;
    if (!watch || seen || !el) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        setSeen(true);
      }
    }, { rootMargin: "200px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, watch, seen]);
  return seen;
}
