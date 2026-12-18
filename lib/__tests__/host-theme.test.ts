import { describe, it, expect, afterEach } from 'vitest';
import { applyThemeAttributes, snapshotHostTheme, themeSnapshotToCSS, type ThemeSnapshot } from '../plugin-sandbox/host-theme';

describe('host-theme', () => {
  describe('themeSnapshotToCSS', () => {
    it('emits the token values, font, and color-scheme', () => {
      const snapshot: ThemeSnapshot = {
        dark: false,
        fontFamily: 'Inter, sans-serif',
        vars: { '--color-background': '#ffffff', '--color-foreground': '#0f172a' },
      };
      const css = themeSnapshotToCSS(snapshot);
      expect(css).toContain('--color-background: #ffffff;');
      expect(css).toContain('--color-foreground: #0f172a;');
      expect(css).toContain('font-family: Inter, sans-serif;');
      expect(css).toContain('color-scheme: light;');
      // Body inherits the theme foreground so unstyled plugin text adapts.
      expect(css).toContain('color: var(--color-foreground, inherit);');
      expect(css).toContain('background: transparent;');
    });

    it("applies the user's font size so rem units in a slot match the app", () => {
      const css = themeSnapshotToCSS({ dark: false, fontFamily: 'x', vars: { '--font-size-base': '17px' } });
      expect(css).toMatch(/:root \{[^}]*font-size: var\(--font-size-base\);/);
    });

    it('reports a dark color-scheme when dark', () => {
      const css = themeSnapshotToCSS({ dark: true, fontFamily: 'sans-serif', vars: {} });
      expect(css).toContain('color-scheme: dark;');
    });
  });

  describe('snapshotHostTheme', () => {
    afterEach(() => {
      document.documentElement.classList.remove('dark');
      document.documentElement.removeAttribute('style');
    });

    it('carries Large targets, the layout, motion and contrast, and a frame copies them', () => {
      const root = document.documentElement;
      root.setAttribute('data-large-targets', 'on');
      root.setAttribute('data-interface-layout', 'mountain-view');
      root.setAttribute('data-motion', 'reduce');
      root.setAttribute('data-unrelated', 'x');
      const snapshot = snapshotHostTheme();
      expect(snapshot.attrs).toEqual({ 'data-large-targets': 'on', 'data-interface-layout': 'mountain-view', 'data-motion': 'reduce' });

      const frameRoot = document.createElement('html');
      frameRoot.setAttribute('data-contrast', 'more');
      applyThemeAttributes(frameRoot, snapshot);
      expect(frameRoot.getAttribute('data-large-targets')).toBe('on');
      expect(frameRoot.getAttribute('data-interface-layout')).toBe('mountain-view');
      expect(frameRoot.hasAttribute('data-unrelated')).toBe(false);
      // The page dropped it: so does the frame.
      expect(frameRoot.hasAttribute('data-contrast')).toBe(false);
      // Turned off on the page: off in the frame, at once.
      applyThemeAttributes(frameRoot, { ...snapshot, attrs: { 'data-large-targets': 'off' } });
      expect(frameRoot.getAttribute('data-large-targets')).toBe('off');
      expect(frameRoot.hasAttribute('data-interface-layout')).toBe(false);
      // Only short words cross.
      applyThemeAttributes(frameRoot, { ...snapshot, attrs: { 'data-large-targets': 'on" onload="x' } });
      expect(frameRoot.hasAttribute('data-large-targets')).toBe(false);
      for (const a of ['data-large-targets', 'data-interface-layout', 'data-motion', 'data-unrelated']) root.removeAttribute(a);
    });

    it('reads the dark flag and declared tokens off <html>', () => {
      document.documentElement.classList.add('dark');
      document.documentElement.style.setProperty('--color-background', '#0a0a0a');
      const snapshot = snapshotHostTheme();
      expect(snapshot.dark).toBe(true);
      expect(snapshot.vars['--color-background']).toBe('#0a0a0a');
      expect(snapshot.fontFamily).toBeTruthy();
    });
  });
});
