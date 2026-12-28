"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { debug } from "@/lib/debug";

/**
 * The folders or tags the sidebar shows unfolded, kept in localStorage under
 * `key`. Read for the first render, so a tree that is there from the start
 * (the folders a reload restores) is drawn unfolded at once, and again
 * whenever `source` (the folder or tag list) changes; with nothing saved,
 * `unfoldByDefault` names the ones that start unfolded.
 */
export function useExpandedSet(key: string, source: unknown, unfoldByDefault: () => string[]) {
  const read = (): Set<string> | null => {
    if (typeof window === "undefined") return null;
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(key);
    } catch { /* storage unavailable: the default */ }
    if (!stored) return new Set(unfoldByDefault());
    try {
      return new Set(JSON.parse(stored));
    } catch (e) {
      debug.error(`Failed to parse ${key}:`, e);
      return null;
    }
  };
  const [expanded, setExpanded] = useState<Set<string>>(() => read() ?? new Set());
  const readFor = useRef<{ key: string; source: unknown } | null>({ key, source });

  useEffect(() => {
    // The first render read it already.
    const first = readFor.current;
    readFor.current = null;
    if (first && first.key === key && first.source === source) return;
    const next = read();
    // The same folders as before: nothing to draw again.
    if (next) setExpanded((prev) => (prev.size === next.size && [...next].every((id) => prev.has(id)) ? prev : next));
    // Read again when the list changes, not when the default's closure does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, source]);

  const toggle = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      try {
        localStorage.setItem(key, JSON.stringify(Array.from(next)));
      } catch { /* storage full or unavailable */ }
      return next;
    });
  }, [key]);

  const expand = useCallback((id: string) => {
    setExpanded((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      try {
        localStorage.setItem(key, JSON.stringify(Array.from(next)));
      } catch { /* storage full or unavailable */ }
      return next;
    });
  }, [key]);

  return [expanded, toggle, expand] as const;
}
