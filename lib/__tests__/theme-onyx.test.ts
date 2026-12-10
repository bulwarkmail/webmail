import { afterEach, describe, expect, it } from 'vitest';
import { BUILTIN_THEMES } from '../builtin-themes';
import { parseColor, getLuminance } from '../color-transform';

// Onyx raises unread mail and lets read mail recede, with colours of its own
// (--color-onyx-*). Its skin draws with them in both modes, so each has to be
// set in both, and text has to stay readable on them. Rows the skin must
// leave alone: a tinted row (tag or account colour), the open one, a ticked
// one, and every row under another theme.

const onyx = BUILTIN_THEMES.find((theme) => theme.id === 'builtin-onyx')!;

function block(selector: ':root' | '.dark'): Record<string, string> {
  const m = new RegExp(`(?:^|\\n)${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(onyx.css)!;
  const out: Record<string, string> = {};
  for (const [, k, v] of m[1].matchAll(/(--[\w-]+):\s*([^;]+);/g)) out[k] = v.trim();
  return out;
}

const modes = [['light', block(':root')], ['dark', block('.dark')]] as const;

function ratio(fg: string, bg: string): number {
  const lum = (hex: string) => {
    const c = parseColor(hex)!;
    return getLuminance(c.r, c.g, c.b);
  };
  const [a, b] = [lum(fg), lum(bg)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe('Onyx colours', () => {
  it('sets every colour its skin draws with, in both modes', () => {
    const used = new Set([...onyx.skin!.matchAll(/var\((--color-[\w-]+)/g)].map((m) => m[1]));
    expect([...used]).toEqual(expect.arrayContaining(['--color-onyx-raised', '--color-onyx-read', '--color-onyx-field']));
    for (const [mode, tokens] of modes) {
      for (const name of used) expect(tokens[name], `${name} in ${mode}`).toBeTruthy();
    }
  });

  it.each(modes)('keeps text readable on its own surfaces (%s)', (_mode, t) => {
    for (const ground of ['--color-onyx-raised', '--color-onyx-read', '--color-onyx-field']) {
      expect(ratio(t['--color-foreground'], t[ground]), `text on ${ground}`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(t['--color-muted-foreground'], t[ground]), `muted text on ${ground}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(modes)('keeps the row under the pointer apart from a read row (%s)', (_mode, t) => {
    expect(t['--color-muted']).not.toBe(t['--color-onyx-read']);
    expect(t['--color-muted']).not.toBe(t['--color-onyx-raised']);
  });
});

function mount(html: string, skin = 'builtin-onyx') {
  document.body.setAttribute('data-theme-skin', skin);
  const style = document.createElement('style');
  style.textContent = onyx.skin!;
  document.head.appendChild(style);
  document.body.innerHTML = html;
}

function rowColor({ unread, className, skin, attrs = '' }: { unread: boolean; className: string; skin?: string; attrs?: string }) {
  mount(`<div data-tour="email-list"><div id="row" data-menu-row="" data-unread="${unread}" class="${className}" ${attrs}></div></div>`, skin);
  return getComputedStyle(document.getElementById('row')!).backgroundColor;
}

const ROW = 'relative group cursor-pointer overflow-hidden';

afterEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  document.body.removeAttribute('data-theme-skin');
});

describe('Onyx message-list rows', () => {
  it('raises an unread row', () => {
    expect(rowColor({ unread: true, className: `${ROW} bg-background bg-accent/30` })).toContain('--color-onyx-raised');
  });

  it('lets a read row recede', () => {
    expect(rowColor({ unread: false, className: `${ROW} bg-background` })).toContain('--color-onyx-read');
  });

  it('leaves the open row and a ticked row their own colour', () => {
    expect(rowColor({ unread: true, className: `${ROW} bg-accent bg-accent/30`, attrs: 'aria-current="true"' })).not.toContain('onyx');
    expect(rowColor({ unread: true, className: `${ROW} bg-background bg-accent/30 bg-accent/40`, attrs: 'data-checked=""' })).not.toContain('onyx');
    expect(rowColor({ unread: false, className: `${ROW} bg-background bg-accent/40`, attrs: 'data-checked=""' })).not.toContain('onyx');
  });

  it('leaves tinted rows alone', () => {
    expect(rowColor({ unread: true, className: `${ROW} bg-red-50` })).not.toContain('onyx');
    expect(rowColor({ unread: false, className: `${ROW} bg-red-50` })).not.toContain('onyx');
  });

  it('leaves Mountain View rows to the layout', () => {
    expect(rowColor({ unread: false, className: `${ROW} bg-background`, attrs: 'data-mv-row=""' })).not.toContain('onyx');
    expect(rowColor({ unread: false, className: `${ROW} bg-background`, attrs: 'data-mv-mobile-row=""' })).not.toContain('onyx');
  });

  it('does nothing under another theme', () => {
    expect(rowColor({ unread: true, className: `${ROW} bg-background bg-accent/30`, skin: 'builtin-nord' })).not.toContain('onyx');
    expect(rowColor({ unread: false, className: `${ROW} bg-background`, skin: 'builtin-nord' })).not.toContain('onyx');
  });
});

describe('Onyx in Mountain View', () => {
  const surface = (name: string) => getComputedStyle(document.body).getPropertyValue(name).trim();

  it('names the surfaces the layout would tint from the primary colour', () => {
    mount('');
    expect(surface('--mv-canvas')).toBe('var(--color-sidebar)');
    expect(surface('--mv-search-bg')).toBe('var(--color-onyx-field)');
    expect(surface('--mv-nav-selected')).toBe('var(--color-sidebar-accent)');
    expect(surface('--mv-row-read')).toBe('var(--color-onyx-read)');
    expect(surface('--mv-row-unread')).toBe('var(--color-onyx-raised)');
  });

  it('sets none of them under another theme', () => {
    mount('', 'builtin-nord');
    expect(surface('--mv-canvas')).toBe('');
    expect(surface('--mv-row-unread')).toBe('');
  });

  it('raises the bars over the list', () => {
    mount('<div id="toolbar" data-mv-list-toolbar=""></div><div id="section" data-mv-list-section=""></div>');
    expect(getComputedStyle(document.getElementById('toolbar')!).backgroundColor).toContain('--color-onyx-raised');
    expect(getComputedStyle(document.getElementById('section')!).backgroundColor).toContain('--color-onyx-raised');
  });
});
