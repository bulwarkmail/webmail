/**
 * A pane width as stored, made usable: a number or numeric text, kept
 * inside `min`..`max` (a limit of 0 is none) and rounded; anything else
 * (missing, not a number, zero or less, infinite) gives `initial`.
 *
 * The app's panes (hooks/use-pane-width.ts) and the boot skeleton read the
 * stored widths with this one function, so the skeleton draws a pane at the
 * width the app then gives it. The boot script inlines it as text
 * (boot-script.ts): it must stay self-contained, no imports, no helpers.
 */
export function storedWidth(raw: unknown, initial: number, min: number, max: number): number {
  var n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw !== '' ? Number(raw) : NaN;
  if (!isFinite(n) || n <= 0) n = initial;
  if (min > 0 && n < min) n = min;
  if (max > 0 && n > max) n = max;
  return Math.round(n);
}
