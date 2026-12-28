import { create } from 'zustand';

/**
 * The height in CSS pixels of the page's own row at the top of the window, 0 where the page
 * has none of a fixed height, null until a shell has said (hooks/use-window-row-height.ts).
 * The desktop app makes its window buttons as tall (components/layout/window-menu-bar.tsx
 * reports it); one that can't leaves them as they are, and the row takes their height
 * (app/globals.css).
 */
export const useWindowRow = create<{ height: number | null; covers: number }>(() => ({ height: null, covers: 0 }));

/** A view over the whole window has a top row of its own, with buttons of the usual height. Returns what takes it away again. */
export function coverWindowRow(): () => void {
  useWindowRow.setState((s) => ({ covers: s.covers + 1 }));
  return () => useWindowRow.setState((s) => ({ covers: s.covers - 1 }));
}

/** The least height of that row in `shell`: it grows with buttons that don't follow it. */
export function rowHeightIn(shell: ParentNode | null | undefined): number {
  const rows = shell?.querySelectorAll<HTMLElement>('[data-top-bar], [data-tab-strips] [data-pane-strip]') ?? [];
  const row = Array.from(rows).find((el) => el.getClientRects().length > 0);
  return row ? Math.round(parseFloat(getComputedStyle(row).minHeight) || 0) : 0;
}

/** What the page's skeleton draws before the shell is there, so that the buttons don't change twice. */
export function drawnRowHeight(): number {
  const frame = Array.from(document.querySelectorAll<HTMLElement>('[data-window-frame]')).find((el) => el.getClientRects().length > 0);
  return rowHeightIn(frame);
}
