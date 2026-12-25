"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Copies text and shows it for a moment: `copied` is true for
 * `resetAfterMs` after a copy that worked (the icon turns into a tick).
 * `copy` resolves true when the text is on the clipboard; a refused copy
 * (insecure origin, permission policy) resolves false for the caller to
 * offer another way. `reset` ends the moment early, for a new text.
 */
export function useCopyToClipboard(resetAfterMs = 2000) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const copy = useCallback(async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return false;
    }
    // Gone while the clipboard answered: nothing left to show it on.
    if (!mounted.current) return true;
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), resetAfterMs);
    return true;
  }, [resetAfterMs]);

  const reset = useCallback(() => {
    setCopied(false);
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return { copied, copy, reset };
}
