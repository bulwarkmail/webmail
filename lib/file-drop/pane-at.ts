/**
 * The Pro pane at a place in the window, when two are on screen side by side. Files dropped
 * there are for what that pane shows, whichever pane was used last. Null with one pane and
 * outside the Pro shell: then the whole window is one place.
 */
export function shownPanes(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-pro-tab-body]:not([aria-hidden="true"])'));
}

/** By `x` alone: over a tab strip or the bar on top, the pane below it is meant. */
export function paneAt(x: number): HTMLElement | null {
  const panes = shownPanes();
  if (panes.length < 2) return null;
  return panes.find((pane) => {
    const rect = pane.getBoundingClientRect();
    return x >= rect.left && x < rect.right;
  }) ?? panes[0];
}

/** For files that come without a pointer (pasted, opened with the app): the pane in use. */
export function focusedPane(): HTMLElement | null {
  const panes = shownPanes();
  return panes.length < 2 ? null : panes.find((pane) => pane.hasAttribute('data-pro-tab-focused')) ?? null;
}
