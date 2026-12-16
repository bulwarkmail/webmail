'use client';

import { type RefObject, useEffect, useRef } from 'react';
import { FRAME_ESCAPE_EVENT } from '@/lib/plugin-sandbox/frame-escape';

/**
 * Escape in a plugin's frame inside `ref` (a panel): keys in a frame never
 * reach the page, so the frame's runtime reports it (host-bridge.ts) and this
 * runs `onEscape`, as Escape closes a dialog.
 */
export function useFrameEscape(ref: RefObject<HTMLElement | null>, onEscape: () => void): void {
  const latest = useRef(onEscape);
  useEffect(() => { latest.current = onEscape; }, [onEscape]);
  useEffect(() => {
    const listener = (event: Event) => {
      const el = ref.current;
      if (event.defaultPrevented || !el || !(event.target instanceof Node) || !el.contains(event.target)) return;
      event.preventDefault();
      latest.current();
    };
    document.addEventListener(FRAME_ESCAPE_EVENT, listener);
    return () => document.removeEventListener(FRAME_ESCAPE_EVENT, listener);
  }, [ref]);
}
