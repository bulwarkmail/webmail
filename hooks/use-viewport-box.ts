'use client';

import { useLayoutEffect, useState } from 'react';

export interface ViewportBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

/**
 * Follows an element's place in the viewport while there is one. For a frame that is laid
 * over a pane from a fixed place in the page: one that moves in the page loads again.
 */
export function useViewportBox(el: HTMLElement | null): ViewportBox | null {
  const [box, setBox] = useState<ViewportBox | null>(null);
  useLayoutEffect(() => {
    if (!el) {
      setBox(null);
      return;
    }
    const measure = () => {
      const r = el.getBoundingClientRect();
      setBox((prev) =>
        prev && prev.top === r.top && prev.left === r.left && prev.width === r.width && prev.height === r.height
          ? prev
          : { top: r.top, left: r.left, width: r.width, height: r.height }
      );
    };
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    observer?.observe(document.documentElement);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [el]);
  return box;
}
