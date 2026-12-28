import { readThemeLook } from '../theme-look';
import { describe, expect, it } from 'vitest';
import {
  compileCustomTokensCSS,
  countCustomTokens,
  cssColorToHex,
  mergeThemeWithCustomTokens,
  normalizeHexColor,
  pickContrastingForeground,
  sanitizeCustomTokensMap,
} from '../theme-custom-tokens';

describe('theme custom tokens', () => {
  it('normalizes 3-digit and 6-digit hex colours and rejects invalid values', () => {
    expect(normalizeHexColor('#ABC')).toBe('#aabbcc');
    expect(normalizeHexColor(' #1a2B3c ')).toBe('#1a2b3c');
    expect(normalizeHexColor('red')).toBeNull();
    expect(normalizeHexColor('#12345')).toBeNull();
    expect(normalizeHexColor('url(https://evil.example)')).toBeNull();
  });

  it('keeps a light-only edit out of the dark palette', () => {
    const css = mergeThemeWithCustomTokens('.dark { --color-primary: #abcdef; }', {
      light: { primary: '#17784a' },
    });
    const look = readThemeLook({ css, isDark: true, density: 'regular' });
    expect(look.tokens).toMatchObject({ '--color-primary': '#abcdef' });
  });

  it('derives contrasting foregrounds, ring and unread when primary is overridden', () => {
    const css = compileCustomTokensCSS({
      light: { primary: '#17784a' },
      dark: { primary: '#a7c080' },
    });
    expect(css).toContain(':root:not(.dark) {\n');
    expect(css).toContain('--color-primary: #17784a;');
    expect(css).toContain('--color-primary-foreground: #ffffff;');
    expect(css).toContain('--color-ring: #17784a;');
    expect(css).toContain('--color-unread: #17784a;');
    expect(css).toContain('.dark {\n');
    expect(css).toContain('--color-primary: #a7c080;');
    expect(css).toContain('--color-primary-foreground: #0f172a;');
  });

  it('keeps explicit foreground or unread overrides instead of overwriting them', () => {
    const css = compileCustomTokensCSS({
      light: { primary: '#17784a', 'primary-foreground': '#fdf6e3', unread: '#af3a03' },
    });
    expect(css).toContain('--color-primary-foreground: #fdf6e3;');
    expect(css).toContain('--color-unread: #af3a03;');
  });

  it('appends overrides after base theme CSS so they win cascade order', () => {
    const merged = mergeThemeWithCustomTokens(':root { --color-primary: #185aea; }', {
      light: { primary: '#644ac9' },
    });
    expect(merged.indexOf('#644ac9')).toBeGreaterThan(merged.indexOf('#185aea'));
  });

  it('sanitizes persisted maps by dropping invalid keys and unsafe values', () => {
    const clean = sanitizeCustomTokensMap({
      dracula: {
        light: { primary: '#644AC9', 'bad;key': '#ffffff', background: 'javascript:alert(1)' },
        dark: { background: '#282a36' },
      },
      empty: { light: { primary: 'not-a-color' } },
    });
    expect(clean).toEqual({
      dracula: {
        light: { primary: '#644ac9' },
        dark: { background: '#282a36' },
      },
    });
    expect(countCustomTokens(clean.dracula)).toBe(2);
    expect(countCustomTokens(clean.dracula, 'light')).toBe(1);
  });

  it('reads the same RGB channels after the CSS build shortens translucent colours to hex', () => {
    expect(cssColorToHex('#3b82f640')).toBe(cssColorToHex('rgba(59, 130, 246, 0.25)'));
    expect(cssColorToHex('#abc8')).toBe('#aabbcc');
  });

  it('converts rgb strings to hex for color inputs', () => {
    expect(cssColorToHex('rgb(40, 42, 54)')).toBe('#282a36');
    expect(pickContrastingForeground('#ffffff')).toBe('#0f172a');
    expect(pickContrastingForeground('#18181b')).toBe('#ffffff');
  });

  it('uses black on mid-tone fills where white and dark slate both fall below 4.5:1', () => {
    expect(pickContrastingForeground('#777777')).toBe('#000000');
  });
});
