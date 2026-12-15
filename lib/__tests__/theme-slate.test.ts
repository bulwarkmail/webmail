import { afterEach, describe, expect, it } from 'vitest';
import { BUILTIN_THEMES } from '../builtin-themes';
import { parseColor, getLuminance } from '../color-transform';
import { readThemeLook } from '@/lib/theme-look';

const slate = BUILTIN_THEMES.find((theme) => theme.id === 'builtin-slate')!;

function tokens(selector: ':root' | '.dark'): Record<string, string> {
  const m = new RegExp(`(?:^|\\n)${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(slate.css)!;
  const out: Record<string, string> = {};
  for (const [, k, v] of m[1].matchAll(/--color-([\w-]+):\s*([^;]+);/g)) {
    out[k] = v.trim().replace(/^var\(--brand-[\w-]+,\s*(.+)\)$/, '$1');
  }
  return out;
}

function chroma(hex: string): number {
  const c = parseColor(hex)!;
  return (Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b)) / 255;
}

function hsl(hex: string): { h: number; s: number; l: number } {
  const c = parseColor(hex)!;
  const r = c.r / 255, g = c.g / 255, b = c.b / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s, l };
}

function contrast(a: string, b: string): number {
  const x = parseColor(a)!, y = parseColor(b)!;
  const l1 = getLuminance(x.r, x.g, x.b), l2 = getLuminance(y.r, y.g, y.b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const SURFACES = ['background', 'card', 'popover', 'sidebar', 'muted', 'accent', 'border', 'slate-frame', 'slate-reader', 'slate-surround'];
const modes = [['light', tokens(':root')], ['dark', tokens('.dark')]] as const;

describe('Slate theme', () => {
  it('is offered as a built-in theme with light and dark variants', () => {
    expect(slate).toBeDefined();
    expect(slate.name).toBe('Slate');
    expect(slate.variants).toEqual(['light', 'dark']);
    expect(slate.skin).toBeTruthy();
  });

  it.each(modes)('draws every pane of the %s mode in one cool grey family', (_mode, t) => {
    for (const key of SURFACES) {
      if (chroma(t[key]) === 0) continue;
      const { h } = hsl(t[key]);
      expect(h, key).toBeGreaterThanOrEqual(190);
      expect(h, key).toBeLessThanOrEqual(225);
      expect(chroma(t[key]), key).toBeLessThanOrEqual(0.07);
    }
  });

  it('sets the panes on a darker frame in dark mode, the reading pane below the list', () => {
    const t = tokens('.dark');
    expect(hsl(t['slate-frame']).l).toBeLessThan(hsl(t.sidebar).l);
    expect(hsl(t['slate-frame']).l).toBeLessThan(hsl(t['slate-reader']).l);
    expect(hsl(t['slate-reader']).l).toBeLessThan(hsl(t.background).l);
    expect(hsl(t.background).l).toBeLessThan(hsl(t.popover).l);
  });

  it.each(modes)('keeps the frame apart from the panes in %s mode', (_mode, t) => {
    expect(contrast(t['slate-frame'], t.sidebar)).toBeGreaterThanOrEqual(1.1);
    expect(contrast(t['slate-frame'], t.background)).toBeGreaterThanOrEqual(1.1);
  });

  it('frames the panes only in the default layout, from tablet width up', () => {
    const media = /@media \(min-width: 37\.5rem\) \{([\s\S]*)\}\s*$/.exec(slate.skin!)!;
    expect(media).not.toBeNull();
    const selectors = media[1].replace(/\{[^}]*\}/g, '\n').split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
    for (const selector of selectors) expect(selector).toMatch(/^body\[data-theme-skin="builtin-slate"\]:not\(\[data-interface-layout="mountain-view"\] \*\)/);
  });

  it.each(modes)('marks a selected row apart from the list in %s mode, without the saturated blue', (_mode, t) => {
    expect(chroma(t.accent)).toBeLessThanOrEqual(0.07);
  });

  it.each(modes)('shows a folder under the pointer in %s mode', (_mode, t) => {
    expect(contrast(t['slate-hover'], t['sidebar-accent'])).toBeGreaterThanOrEqual(1.05);
  });

  it('marks the open folder in the same quiet grey as the open message, folded to icons too', () => {
    expect(slate.skin).toMatch(/\[data-folder-row\]\[data-selected\]:not\(\.justify-center\),[^{}]*\[data-folder-row\]\[data-selected\]\.justify-center > button \{\s*background-color: var\(--color-sidebar-accent\);/);
  });

  it.each(modes)('reads clearly in %s mode: main text at 13:1 or more, quiet text at 7:1 or more, on every pane', (_mode, t) => {
    for (const pane of ['sidebar', 'background', 'slate-reader', 'card']) {
      expect(contrast(t.foreground, t[pane]), pane).toBeGreaterThanOrEqual(13);
      expect(contrast(t['muted-foreground'], t[pane]), pane).toBeGreaterThanOrEqual(7);
    }
    expect(contrast(t['muted-foreground'], t.accent)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(modes)('shows the open folder, the pointer and the dividers without effort in %s mode', (_mode, t) => {
    expect(contrast(t.accent, t.sidebar)).toBeGreaterThanOrEqual(1.3);
    expect(contrast(t.accent, t.background)).toBeGreaterThanOrEqual(1.3);
    expect(contrast(t['slate-hover'], t.sidebar)).toBeGreaterThanOrEqual(1.12);
    expect(contrast(t.border, t.background)).toBeGreaterThanOrEqual(1.35);
  });

  it.each(modes)('lifts the centered message off the area around it in %s mode', (_mode, t) => {
    expect(contrast(t.card, t['slate-surround'])).toBeGreaterThanOrEqual(1.2);
    expect(slate.skin).toMatch(/:has\(> \[data-reading-card\]\)[^{]*\{\s*background-color: var\(--color-slate-surround\)/);
  });

  it.each([false, true])('shows its own open folder in the picture in Settings (dark: %s)', (isDark) => {
    const { parts } = readThemeLook({ ...slate, isDark, density: 'regular' });
    expect(parts.folders?.background).toBe('var(--color-sidebar)');
    expect(parts.folderOn?.background).toBe('var(--color-sidebar-accent)');
    expect(parts.rail?.background).toBe('var(--color-slate-frame)');
    expect(parts.open?.radius).toBe('0.5rem');
  });

  it('gives the sidebar of every app the colour of the folder pane', () => {
    expect(slate.skin).toMatch(/\[data-side-pane\] \{\s*background-color: var\(--color-sidebar\);/);
  });

  it('answers the pointer at once in the folder pane, the rail and the list', () => {
    const rule = /([^{}]*)\{\s*transition: none;\s*\}/.exec(slate.skin!)!;
    expect(rule).not.toBeNull();
    for (const part of ['[data-folder-row]', '[data-window-rail]', '[data-menu-row]']) expect(rule[1]).toContain(part);
    expect(slate.skin).not.toMatch(/transform|translate|scale\(/);
  });

  it('keeps an admin\'s brand colours', () => {
    expect(slate.css).toMatch(/--color-primary:\s*var\(--brand-primary,/);
    expect(slate.css).toMatch(/--color-primary:\s*var\(--brand-dark-primary,/);
    expect(slate.css).toMatch(/--color-unread:\s*var\(--brand-primary,/);
  });

  it('keeps every component rule inside the Slate skin', () => {
    const flat = slate.skin!.replace(/@media[^{]*\{/g, '').replace(/\}\s*\}/g, '}');
    const selectors = flat.replace(/\{[^}]*\}/g, '\n').split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) {
      expect(selector).toMatch(/^body\[data-theme-skin="builtin-slate"\]/);
    }
  });
});

describe('Slate message list rows', () => {
  const text = 'rgb(15, 18, 20)';
  const quieter = 'color(srgb 0.0588235 0.0705882 0.0784314 / 0.86)';

  afterEach(() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    document.body.removeAttribute('data-theme-skin');
    document.documentElement.removeAttribute('data-interface-layout');
  });

  function mount(unread: boolean, skin = 'builtin-slate', extra = '', layout = 'default') {
    document.documentElement.setAttribute('data-interface-layout', layout);
    document.body.setAttribute('data-theme-skin', skin);
    const style = document.createElement('style');
    style.textContent = `:root { --color-foreground: #0f1214; --color-background: #ffffff; }\n${slate.skin}`;
    document.head.appendChild(style);
    document.body.innerHTML = `
      <div data-tour="email-list">
        <div id="wrap" role="presentation" class="border-b border-border">
        <div id="row" role="row" data-menu-row="" data-unread="${unread}" class="border-b border-border ${extra}">
          <div data-row-text="">
            <span id="sender" class="flex-1 min-w-0 truncate text-sm ${unread ? 'font-bold text-foreground' : 'font-medium text-muted-foreground'}">Ada</span>
            <span id="subject" class="flex-1 min-w-0 truncate text-sm"><bdi>Hello</bdi></span>
            <span id="oneline" class="w-32 text-sm ${unread ? 'font-semibold text-foreground' : 'font-medium text-foreground/80'}">Ada</span>
            <span id="badge" data-plugin-row-badge="x" class="text-xs font-medium text-muted-foreground">CRM</span>
            <p id="preview" class="text-sm leading-relaxed line-clamp-1 text-muted-foreground">Preview</p>
          </div>
        </div>
        </div>
      </div>`;
    const style$ = (id: string) => getComputedStyle(document.getElementById(id)!);
    return { wrap: style$('wrap'), row: style$('row'), sender: style$('sender'), subject: style$('subject'), preview: style$('preview'), oneline: style$('oneline'), badge: style$('badge') };
  }

  it('leads a read row with the sender in the text colour, and the subject a step quieter', () => {
    const { sender, subject } = mount(false);
    expect(sender.color).toBe(text);
    expect(subject.color).toBe(quieter);
  });

  it('leads with the sender on one-line rows too, and leaves plugin badges quiet', () => {
    const { oneline, badge } = mount(false);
    expect(oneline.color).toBe(text);
    expect(badge.color).not.toBe(text);
  });

  it('leaves the rows of Mountain View as that layout draws them', () => {
    const { sender, row } = mount(false, 'builtin-slate', '', 'mountain-view');
    expect(sender.color).not.toBe(text);
    expect(row.borderRadius).not.toBe('8px');
  });

  it('leaves an unread row as the app draws it', () => {
    const { sender, subject } = mount(true);
    expect(sender.color).not.toBe(text);
    expect(subject.color).not.toBe(quieter);
  });

  it('separates rows by space instead of lines', () => {
    const { row, wrap } = mount(false);
    expect(row.borderBottomColor).toBe('rgba(0, 0, 0, 0)');
    expect(wrap.borderBottomColor).toBe('rgba(0, 0, 0, 0)');
  });

  it('sets the preview a size below the subject', () => {
    expect(mount(false).preview.fontSize).toBe('13px');
  });

  it('draws rows as rounded pills inset from the list edge', () => {
    const { row } = mount(false);
    expect(row.borderRadius).toBe('8px');
    expect(row.getPropertyValue('margin-inline')).toBe('6px');
  });

  it('drops the tint behind unread rows, which the bold text and the dot already mark', () => {
    const { row } = mount(true, 'builtin-slate', 'bg-accent/30');
    expect(row.backgroundColor).toBe('rgb(255, 255, 255)');
  });

  it('does nothing under another theme', () => {
    const { sender, subject, row } = mount(false, 'builtin-onyx');
    expect(sender.color).not.toBe(text);
    expect(subject.color).not.toBe(quieter);
    expect(row.borderBottomColor).not.toBe('rgba(0, 0, 0, 0)');
  });
});
