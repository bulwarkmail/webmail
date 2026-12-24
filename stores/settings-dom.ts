import { densityVarsFor, type Density } from '@/lib/density';
import { applyAccessibilityTo, type AccessibilitySettings, type FontSize } from '@/lib/accessibility-settings';
import type { InterfaceLayout } from './settings-state';

/** The settings applyAccessibilityTo() writes onto <html>. */
export const ACCESSIBILITY_DOM_KEYS: ReadonlySet<string> = new Set([
  'contrast', 'reduceTransparency', 'underlineLinks', 'appFont', 'lineSpacing', 'letterSpacing', 'wordSpacing',
  'paragraphSpacing', 'readingWidth', 'reduceMotion', 'focusRing', 'focusAlwaysVisible', 'largeTargets',
  'largeCursor', 'nativeScrollbars', 'simpleMode', 'unreadCountStyle', 'colorBlindPalette', 'showColorNames',
]);

export function applyAccessibility(state: { fontSize: FontSize; explicitSettings: readonly string[] } & AccessibilitySettings) {
  if (typeof document === 'undefined') return;
  applyAccessibilityTo(document.documentElement, state);
}

export function applyDensity(density: Density, layout: InterfaceLayout) {
  if (typeof document === 'undefined') return;

  const root = document.documentElement;
  // For a theme's stylesheet, which can't undo what is written here as a style.
  root.dataset.density = density;
  for (const [prop, val] of Object.entries(densityVarsFor(density, layout))) {
    root.style.setProperty(prop, val);
  }
}

/**
 * The interface layout is a single attribute on <html>; every geometry
 * override lives in the `[data-interface-layout="mountain-view"]` block in
 * globals.css, so nothing has to re-render for the shell to change shape.
 */
export function applyInterfaceLayout(layout: InterfaceLayout, density: Density) {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.interfaceLayout = layout;
  // The row rhythm depends on the layout as much as on the density, and it is
  // written as an inline custom property, which no stylesheet rule could
  // override. Re-applying it here is what keeps the two in step.
  applyDensity(density, layout);
}
