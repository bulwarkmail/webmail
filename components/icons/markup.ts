// Pack glyphs as markup, for the few places that build DOM by hand instead of
// rendering React (editor widgets, the reader's sandboxed iframe). The paths
// are Tabler's own (@tabler/icons 3.52.0, icons/outline); a test compares
// them with the pack so they stay the pack's.

const DOTS_PATHS = ['M4 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0', 'M11 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0', 'M18 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0'];

/** Tabler `dots` at `size` px, stroke 2, drawn in the current text colour. */
export function dotsSvg(size: number): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" ` +
    'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' +
    'style="display:block" focusable="false">' +
    DOTS_PATHS.map((d) => `<path d="${d}"/>`).join('') +
    '</svg>'
  );
}

/** For the test that keeps the paths equal to the pack's. */
export const MARKUP_PATHS: Readonly<Record<string, readonly string[]>> = { dots: DOTS_PATHS };
