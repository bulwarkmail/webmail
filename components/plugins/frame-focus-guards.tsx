'use client';

import type { RefObject } from 'react';

// Tab out of a plugin's frame is the browser's: the key never reaches the
// page, so a focus trap can't see it, and the focus lands on whatever comes
// after the frame in the page, behind the dialog. Two guards around the
// dialog's content catch it there: the one at the end sends the focus to the
// first control, the one at the start (Shift+Tab out of a frame at the top)
// to the last.

const TABBABLE = 'button:not(:disabled), [href], input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), iframe, [tabindex]:not([tabindex="-1"])';

/** The controls Tab reaches in `container`, without the guards and what is hidden or inert. */
export function tabbablesIn(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(TABBABLE)].filter((el) => {
    if (el.hasAttribute('data-focus-guard')) return false;
    if (el.closest('[inert]') || el.closest('[aria-hidden="true"]')) return false;
    // An auto frame that has drawn nothing yet is 0 px tall and inert; a hidden control has no box.
    return el.getClientRects().length > 0;
  });
}

function Guard({ containerRef, to }: { containerRef: RefObject<HTMLElement | null>; to: 'first' | 'last' }) {
  return (
    <span
      tabIndex={0}
      aria-hidden="true"
      data-focus-guard={to}
      className="fixed h-px w-px overflow-hidden opacity-0"
      onFocus={(e) => {
        const container = containerRef.current;
        if (!container) return;
        const all = tabbablesIn(container);
        // A focus trap that wraps Shift+Tab from the container itself sends
        // the focus to the last tab stop, which is this guard: the last control then.
        const fromContainer = e.relatedTarget === container;
        const target = to === 'first' && !fromContainer ? all[0] : all[all.length - 1];
        (target ?? container).focus({ preventScroll: true });
      }}
    />
  );
}

/** Put first in the dialog's container: Shift+Tab out of its first control comes back at its last. */
export function FocusGuardStart({ containerRef }: { containerRef: RefObject<HTMLElement | null> }) {
  return <Guard containerRef={containerRef} to="last" />;
}

/** Put last in the dialog's container: Tab out of its last control (a frame) comes back at its first. */
export function FocusGuardEnd({ containerRef }: { containerRef: RefObject<HTMLElement | null> }) {
  return <Guard containerRef={containerRef} to="first" />;
}
