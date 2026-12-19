import { afterEach, describe, expect, it } from 'vitest';
import { BUILTIN_THEMES } from '../builtin-themes';
import { parseColor, getLuminance } from '../color-transform';
import { flatFieldsCSS, flatFieldsSkin } from '../theme-flat-fields';

// The skins of the built-in themes, read through the page's own cascade.

const ROW = 'relative group cursor-pointer overflow-hidden';

afterEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  document.body.removeAttribute('data-theme-skin');
});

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

const lightTokens = block(':root');
const asRgb = (hex: string) => {
  const c = parseColor(hex)!;
  return `rgb(${c.r}, ${c.g}, ${c.b})`;
};
const ONYX_RAISED = asRgb(lightTokens['--color-onyx-raised']);
const ONYX_READ = asRgb(lightTokens['--color-onyx-read']);

function mount(html: string, skin = 'builtin-onyx') {
  document.body.setAttribute('data-theme-skin', skin);
  const style = document.createElement('style');
  style.textContent = `${onyx.css}\n${onyx.skin!}`;
  document.head.appendChild(style);
  document.body.innerHTML = html;
}

function rowColor({ unread, className, skin, attrs = '' }: { unread: boolean; className: string; skin?: string; attrs?: string }) {
  mount(`<div data-tour="email-list"><div id="row" data-menu-row="" data-unread="${unread}" class="${className}" ${attrs}></div></div>`, skin);
  return getComputedStyle(document.getElementById('row')!).backgroundColor;
}

describe('Onyx message-list rows', () => {
  it('raises an unread row', () => {
    expect(rowColor({ unread: true, className: `${ROW} bg-background bg-accent/30` })).toBe(ONYX_RAISED);
  });

  it('lets a read row recede', () => {
    expect(rowColor({ unread: false, className: `${ROW} bg-background` })).toBe(ONYX_READ);
  });

  it('leaves the open row and a ticked row their own colour', () => {
    for (const color of [
      rowColor({ unread: true, className: `${ROW} bg-accent bg-accent/30`, attrs: 'aria-current="true"' }),
      rowColor({ unread: true, className: `${ROW} bg-background bg-accent/30 bg-accent/40`, attrs: 'data-checked=""' }),
      rowColor({ unread: false, className: `${ROW} bg-background bg-accent/40`, attrs: 'data-checked=""' }),
    ]) {
      expect(color).not.toBe(ONYX_RAISED);
      expect(color).not.toBe(ONYX_READ);
    }
  });

  it('leaves tinted rows alone', () => {
    for (const color of [
      rowColor({ unread: true, className: `${ROW} bg-red-50` }),
      rowColor({ unread: false, className: `${ROW} bg-red-50` }),
    ]) {
      expect(color).not.toBe(ONYX_RAISED);
      expect(color).not.toBe(ONYX_READ);
    }
  });

  it('leaves Mountain View rows to the layout', () => {
    for (const color of [
      rowColor({ unread: false, className: `${ROW} bg-background`, attrs: 'data-mv-row=""' }),
      rowColor({ unread: false, className: `${ROW} bg-background`, attrs: 'data-mv-mobile-row=""' }),
    ]) {
      expect(color).not.toBe(ONYX_RAISED);
      expect(color).not.toBe(ONYX_READ);
    }
  });

  it('does nothing under another theme', () => {
    for (const color of [
      rowColor({ unread: true, className: `${ROW} bg-background bg-accent/30`, skin: 'builtin-nord' }),
      rowColor({ unread: false, className: `${ROW} bg-background`, skin: 'builtin-nord' }),
    ]) {
      expect(color).not.toBe(ONYX_RAISED);
      expect(color).not.toBe(ONYX_READ);
    }
  });
});

describe('Onyx in Mountain View', () => {
  const surface = (name: string) => getComputedStyle(document.body).getPropertyValue(name).trim();

  it('names the surfaces the layout would tint from the primary colour', () => {
    mount('');
    expect(surface('--mv-canvas')).toBe(lightTokens['--color-sidebar']);
    expect(surface('--mv-search-bg')).toBe(lightTokens['--color-onyx-field']);
    expect(surface('--mv-nav-selected')).toBe(lightTokens['--color-sidebar-accent']);
    expect(surface('--mv-row-read')).toBe(lightTokens['--color-onyx-read']);
    expect(surface('--mv-row-unread')).toBe(lightTokens['--color-onyx-raised']);
  });

  it('sets none of them under another theme', () => {
    mount('', 'builtin-nord');
    expect(surface('--mv-canvas')).toBe('');
    expect(surface('--mv-row-unread')).toBe('');
  });

  it('raises the bars over the list', () => {
    mount('<div id="toolbar" data-mv-list-toolbar=""></div><div id="section" data-mv-list-section=""></div>');
    expect(getComputedStyle(document.getElementById('toolbar')!).backgroundColor).toBe(ONYX_RAISED);
    expect(getComputedStyle(document.getElementById('section')!).backgroundColor).toBe(ONYX_RAISED);
  });
});

// Under Aurora Glass the read rows carried the glass mesh and looked brighter
// than the unread ones. The skin swaps them: unread rows get the mesh, read
// rows the accent tint. Rows the skin must leave alone: a tinted row (tag or
// account colour), a selected one, a hovered one, and every row under another
// theme.

const aurora = BUILTIN_THEMES.find((theme) => theme.id === 'builtin-aurora-glass')!;

function auroraRow({ unread, className, skin = 'builtin-aurora-glass', attrs = '' }: {
  unread: boolean;
  className: string;
  skin?: string;
  attrs?: string;
}) {
  document.body.setAttribute('data-theme-skin', skin);
  const style = document.createElement('style');
  style.textContent = `${aurora.css}\n${aurora.skin!}`;
  document.head.appendChild(style);
  document.body.innerHTML = `<div id="row" data-menu-row="" data-unread="${unread}" class="${className}" ${attrs}></div>`;
  const computed = getComputedStyle(document.getElementById('row')!);
  return { image: computed.backgroundImage, color: computed.backgroundColor };
}

describe('Aurora Glass message-list rows', () => {
  it('gives an unread row the glass mesh', () => {
    expect(auroraRow({ unread: true, className: `${ROW} bg-accent/30` }).image).toContain('radial-gradient');
  });

  it('gives a read row the accent tint instead of the mesh', () => {
    const read = auroraRow({ unread: false, className: `${ROW} bg-background` });
    expect(read.image).not.toContain('radial-gradient');
    expect(read.color).toMatch(/^color\(srgb .+\/ 0\.3\)$/);
  });

  it('leaves a selected unread row its selection colour', () => {
    expect(auroraRow({ unread: true, className: `${ROW} bg-accent shadow-sm`, attrs: 'aria-current="true"' }).image)
      .not.toContain('radial-gradient');
  });

  it('leaves tinted rows alone', () => {
    expect(auroraRow({ unread: true, className: `${ROW} bg-red-50` }).image).not.toContain('radial-gradient');
    expect(auroraRow({ unread: false, className: `${ROW} bg-red-50` }).color).toBe('rgba(0, 0, 0, 0)');
  });

  it('does nothing under another theme', () => {
    expect(auroraRow({ unread: true, className: `${ROW} bg-accent/30`, skin: 'builtin-elastic' }).image).not.toContain('radial-gradient');
    expect(auroraRow({ unread: false, className: `${ROW} bg-background`, skin: 'builtin-elastic' }).color).toBe('rgba(0, 0, 0, 0)');
  });
});

// The skin has to beat the app's own utilities, so each test loads the
// utility it competes with before the skin and reads the computed style.
function flatFields(appCss: string, html: string, id: string) {
  document.body.setAttribute('data-theme-skin', 'builtin-flat-fields');
  const style = document.createElement('style');
  style.textContent = appCss + flatFieldsCSS + flatFieldsSkin;
  document.head.appendChild(style);
  document.body.innerHTML = html;
  return getComputedStyle(document.getElementById(id)!);
}

// The sidebar's Compose button is the one always-full-round element in the
// default skin (rounded-full). Flat fields is a square system, and its
// `.rounded-full:not(.animate-spin)` rule must square the pill too, so the one
// main action doesn't float as a lone circle over an otherwise square UI.
describe('Flat fields squares the Compose pill', () => {
  const ROUND = '.rounded-full { border-radius: 9999px; }';

  it('flattens the sidebar button with rounded-full (2px, not 9999px)', () => {
    // The Button default plus the pill class, as sidebar.tsx renders it.
    // --radius-md resolves to 2px in flatFieldsCSS.
    const { borderRadius } = flatFields(ROUND, `
      <div data-tour="sidebar">
        <button id="compose" data-tour="compose-button" class="inline-flex items-center justify-center rounded-full h-9 px-3 font-medium bg-primary">写邮件</button>
      </div>`, 'compose');
    expect(borderRadius).toBe('2px');
  });

  it('leaves spinners round', () => {
    expect(flatFields(ROUND, '<div id="spin" class="rounded-full animate-spin"></div>', 'spin').borderRadius).toBe('9999px');
  });
});

// Flat fields gives every field the control border with an unlayered rule,
// which also beat the red border of a field holding an error. A field that
// says it is invalid keeps the error colour.
describe('Flat fields error borders', () => {
  // jsdom computes no border colours, so this reads the rules: the error
  // rule comes after the control-border rule and adds the error condition to
  // the same selector list, so it wins on order and on specificity.
  it('colours an invalid field with the destructive colour, after the control-border rule', () => {
    const controlRule = flatFieldsSkin.indexOf('border-color: var(--color-input)');
    const errorRule = flatFieldsSkin.split('}').find((block) => block.includes('[aria-invalid="true"]') && block.includes('border-color: var(--color-destructive)'));
    expect(errorRule).toBeTruthy();
    expect(flatFieldsSkin.indexOf(errorRule!)).toBeGreaterThan(controlRule);
    expect(errorRule).toContain(':is(input:not([type="checkbox"]):not([type="radio"]):not([type="range"]), select, textarea, .border-input):is(');
    expect(errorRule).toContain('.border-destructive');
  });
});

// Under Flat fields an unread sender (600) and a read one (500) looked the
// same in Hanken Grotesk, so nobody could tell which mail was unread. The
// skin pushes unread to 700 and read senders to 400.
describe('Flat fields unread weight', () => {
  const WEIGHTS = `
    .font-medium { font-weight: 500; }
    .font-semibold { font-weight: 600; }
    .font-bold { font-weight: 700; }
  `;
  const weight = (unread: boolean, nameClass: string) => flatFields(WEIGHTS, `
    <div data-tour="email-list">
      <div data-unread="${unread}">
        <span id="name" class="${nameClass}">Ada</span>
      </div>
    </div>`, 'name').fontWeight;

  it('sets unread senders and subjects in 700', () => {
    expect(weight(true, 'truncate text-sm font-semibold text-foreground')).toBe('700');
    expect(weight(true, 'truncate text-sm font-bold text-foreground')).toBe('700');
  });

  it('sets read senders in 400', () => {
    expect(weight(false, 'w-32 shrink-0 truncate text-sm font-medium text-foreground/80')).toBe('400');
    expect(weight(false, 'truncate text-sm font-medium text-muted-foreground')).toBe('400');
  });

  it('leaves other medium text in read rows alone', () => {
    expect(weight(false, 'inline-flex text-xs font-medium text-sky-700')).toBe('500');
  });
});
