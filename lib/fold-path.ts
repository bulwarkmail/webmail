/** Which parts of a path go into its "…" menu: those from `from` up to, but not including, `to`. */
export interface FoldedPath {
  from: number;
  to: number;
}

interface PathRoom {
  /** What each part needs, from the root to the folder on screen. */
  widths: number[];
  /** The width of the arrow between two parts. */
  separator: number;
  /** The width of the "…" button. */
  more: number;
  /** The width there is; null while it isn't known. */
  room: number | null;
}

function pathWidth({ from, to }: FoldedPath, { widths, separator, more }: PathRoom): number {
  const shown = widths.filter((_, index) => index < from || index >= to);
  const items = shown.length + (to > from ? 1 : 0);
  return shown.reduce((sum, width) => sum + width, 0) + (to > from ? more : 0) + Math.max(0, items - 1) * separator;
}

/**
 * Folds as few parts as the room asks for, starting from what is folded anyway
 * (`start`): first the folders nearest to the root, then the parts before
 * them, the root last. The folder on screen always stays.
 */
export function foldPath(start: FoldedPath, path: PathRoom): FoldedPath {
  const { room, widths } = path;
  if (room === null) return start;
  const last = widths.length - 1;
  let { from, to } = start;
  while (pathWidth({ from, to }, path) > room) {
    if (to < last) to += 1;
    else if (from > 0) from -= 1;
    else break;
  }
  return { from, to };
}
