import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { BUILTIN_THEMES } from '../builtin-themes';
import { parseColor, getLuminance } from '../color-transform';

type Tokens = Record<string, string>;
type Rgb = [number, number, number];

function block(css: string, selector: string): Tokens {
  const m = new RegExp(`(?:^|\\n)${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css);
  const out: Tokens = {};
  if (!m) return out;
  for (const [, k, v] of m[1].matchAll(/--color-([\w-]+):\s*([^;]+);/g)) {
    out[k] = v.trim().replace(/^var\(--brand-[\w-]+,\s*(.+)\)$/, '$1');
  }
  return out;
}

function over(color: string, under: Rgb): Rgb {
  const c = parseColor(color)!;
  const a = c.a ?? 1;
  return [c.r * a + under[0] * (1 - a), c.g * a + under[1] * (1 - a), c.b * a + under[2] * (1 - a)];
}

function contrast(a: Rgb, b: Rgb): number {
  const [l1, l2] = [getLuminance(...a), getLuminance(...b)];
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const root = process.cwd();
const globals = readFileSync(path.join(root, 'app', 'globals.css'), 'utf8');
const defaults = { light: block(globals, ':root'), dark: block(globals, '.dark') };
const share = /--color-pane-hover:\s*color-mix\(in srgb, var\(--color-foreground\) (\d+)%, transparent\);/.exec(globals);

const themes: [string, string, Tokens][] = [
  ['default', 'light', defaults.light],
  ['default', 'dark', { ...defaults.light, ...defaults.dark }],
  ...BUILTIN_THEMES.flatMap((theme): [string, string, Tokens][] => [
    [theme.id, 'light', { ...defaults.light, ...block(theme.css, ':root') }],
    [theme.id, 'dark', { ...defaults.light, ...defaults.dark, ...block(theme.css, '.dark') }],
  ]),
];

describe('pane hover', () => {
  it('is a share of the text colour, so every theme gets one', () => {
    expect(share).not.toBeNull();
  });

  it.each(themes)('shows on the folder pane and the rail of %s (%s)', (_id, _mode, t) => {
    const page = over(t.background, [255, 255, 255]);
    const pane = over(t.secondary, page);
    const fg = over(t.foreground, pane);
    const p = Number(share![1]) / 100;
    const hovered = pane.map((v, i) => v * (1 - p) + fg[i] * p) as Rgb;
    expect(contrast(hovered, pane)).toBeGreaterThanOrEqual(1.1);
  });

  it.each([
    'components/layout/sidebar/sidebar-row.tsx',
    'components/layout/sidebar/section-header.tsx',
    'components/layout/navigation-rail/rail-entries.tsx',
    'components/layout/navigation-rail/rail-footer.tsx',
    'components/plugins/plugin-sidebar-sections.tsx',
  ])('is what %s hovers with', (file) => {
    const source = readFileSync(path.join(root, file), 'utf8');
    expect(source).toContain('hover:bg-pane-hover');
    expect(source).not.toMatch(/hover:bg-muted\b/);
  });

  it.each([
    ['components/layout/navigation-rail/rail-footer.tsx', '<NotificationBell'],
    ['components/layout/navigation-rail/rail-footer.tsx', '<AccountSwitcher'],
    ['components/layout/sidebar.tsx', '<AccountSwitcher variant="expanded"'],
  ])('reaches the shared buttons %s draws: %s', (file, tag) => {
    const source = readFileSync(path.join(root, file), 'utf8');
    const at = source.indexOf(tag);
    expect(at).toBeGreaterThan(-1);
    expect(source.slice(at, source.indexOf('/>', at))).toContain('hover:bg-pane-hover');
  });
});
