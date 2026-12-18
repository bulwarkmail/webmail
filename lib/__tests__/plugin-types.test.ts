import { describe, it, expect } from 'vitest';
import { ALL_PERMISSIONS, ALLOWED_PLUGIN_FILES, DISALLOWED_CSS_PATTERNS } from '../plugin-types';

describe('plugin-types constants', () => {
  describe('ALL_PERMISSIONS', () => {
    it('has no duplicates', () => {
      const unique = new Set(ALL_PERMISSIONS);
      expect(unique.size).toBe(ALL_PERMISSIONS.length);
    });

    it('all permissions follow domain:action format', () => {
      // `keystore` and `translate` are bare names: single capabilities with no
      // actions to split. The S/MIME plugin's manifest declares `keystore` by
      // this name; `translate` is the name the product decided on.
      const bareNames = ['keystore', 'translate'];
      for (const perm of ALL_PERMISSIONS) {
        if (!bareNames.includes(perm)) expect(perm).toMatch(/^[a-z]+:[a-z-]+$/);
      }
      for (const name of bareNames) expect(ALL_PERMISSIONS).toContain(name);
    });
  });

  describe('ALLOWED_PLUGIN_FILES', () => {
    it('does not allow executable types', () => {
      expect(ALLOWED_PLUGIN_FILES.has('.exe')).toBe(false);
      expect(ALLOWED_PLUGIN_FILES.has('.sh')).toBe(false);
      expect(ALLOWED_PLUGIN_FILES.has('.bat')).toBe(false);
      expect(ALLOWED_PLUGIN_FILES.has('.html')).toBe(false);
    });
  });

  describe('DISALLOWED_CSS_PATTERNS', () => {
    it('blocks @import', () => {
      const match = DISALLOWED_CSS_PATTERNS.some(p => p.test('@import url("evil.css")'));
      expect(match).toBe(true);
    });

    it('blocks external URLs', () => {
      const match = DISALLOWED_CSS_PATTERNS.some(p => p.test('background: url("https://evil.com/track.png")'));
      expect(match).toBe(true);
    });

    it('blocks javascript: in CSS', () => {
      const match = DISALLOWED_CSS_PATTERNS.some(p => p.test('background: javascript:alert(1)'));
      expect(match).toBe(true);
    });

    it('blocks expression()', () => {
      const match = DISALLOWED_CSS_PATTERNS.some(p => p.test('width: expression(document.body.clientWidth)'));
      expect(match).toBe(true);
    });

    it('blocks -moz-binding', () => {
      const match = DISALLOWED_CSS_PATTERNS.some(p => p.test('-moz-binding: url("evil.xml#xbl")'));
      expect(match).toBe(true);
    });

    it('blocks behavior:', () => {
      const match = DISALLOWED_CSS_PATTERNS.some(p => p.test('behavior: url(evil.htc)'));
      expect(match).toBe(true);
    });

    it('allows safe CSS', () => {
      const safeCSS = ':root { --color-primary: #3b82f6; }';
      const match = DISALLOWED_CSS_PATTERNS.some(p => p.test(safeCSS));
      expect(match).toBe(false);
    });
  });
});
