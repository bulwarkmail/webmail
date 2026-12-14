"use client";

import { useCallback, useEffect, useState } from "react";
import { debug } from "@/lib/debug";

/**
 * The folders or tags the sidebar shows unfolded, kept in localStorage under
 * `key`. Read again whenever `source` (the folder or tag list) changes; with
 * nothing saved, `unfoldByDefault` names the ones that start unfolded.
 */
export function useExpandedSet(key: string, source: unknown, unfoldByDefault: () => string[]) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  useEffect(() => {
    const stored = localStorage.getItem(key);
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        setExpanded(new Set(parsed));
      } catch (e) {
        debug.error(`Failed to parse ${key}:`, e);
      }
    } else {
      setExpanded(new Set(unfoldByDefault()));
    }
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

  return [expanded, toggle] as const;
}
