// Pack glyphs as markup, for the few places that build DOM by hand instead of
// rendering React (editor widgets, the reader's sandboxed iframe). The paths
// are Tabler's own (@tabler/icons 3.52.0, icons/outline); a test compares
// them with the pack so they stay the pack's.

const DOTS_PATHS = ['M4 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0', 'M11 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0', 'M18 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0'];

const X_PATHS = ['M18 6l-12 12', 'M6 6l12 12'];

function svg(paths: readonly string[], size: number): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" ` +
    'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' +
    'style="display:block" focusable="false">' +
    paths.map((d) => `<path d="${d}"/>`).join('') +
    '</svg>'
  );
}

/** Tabler `dots` at `size` px, stroke 2, drawn in the current text colour. */
export const dotsSvg = (size: number) => svg(DOTS_PATHS, size);

/** Tabler `x`, drawn like dotsSvg. */
export const closeSvg = (size: number) => svg(X_PATHS, size);

/** For the test that keeps the paths equal to the pack's. */
export const MARKUP_PATHS: Readonly<Record<string, readonly string[]>> = { dots: DOTS_PATHS, x: X_PATHS };
