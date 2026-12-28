import type { CSSProperties } from 'react';

/**
 * How a theme looks, read from its stylesheets for the drawings in Settings: its tokens,
 * and what its skin does to the parts of the window. The skin's own selectors are matched
 * against a small copy of the window with the app's hooks and classes, so a theme says
 * how it looks and nothing here knows a theme by name.
 */

/** The app's own tokens (app/globals.css) and the ones Tailwind brings: what a theme leaves out. */
const LIGHT = {
  '--color-background': '#ffffff',
  '--color-foreground': '#0f172a',
  '--color-primary': 'var(--brand-primary, #185aea)',
  '--color-primary-foreground': 'var(--brand-primary-foreground, #ffffff)',
  '--color-secondary': '#f8fafc',
  '--color-muted': '#f1f5f9',
  '--color-muted-foreground': '#59687c',
  '--color-accent': 'var(--brand-accent, #dbeafe)',
  '--color-border': '#e2e8f0',
  '--color-selection': 'var(--brand-accent, #dbeafe)',
  '--color-sidebar': '#f8fafc',
  '--color-card': '#ffffff',
  '--color-input': '#e2e8f0',
  '--color-destructive': '#dc2626',
  '--color-success': '#22c55e',
  '--color-warning': '#eab308',
  '--color-info': '#3b82f6',
  '--color-unread': 'var(--brand-primary, #3b82f6)',
};
const DARK: typeof LIGHT = {
  '--color-background': '#0a0a0a',
  '--color-foreground': '#fafafa',
  '--color-primary': 'var(--brand-dark-primary, #fafafa)',
  '--color-primary-foreground': 'var(--brand-dark-primary-foreground, #171717)',
  '--color-secondary': '#262626',
  '--color-muted': '#262626',
  '--color-muted-foreground': '#adadad',
  '--color-accent': 'var(--brand-dark-accent, #1e3a8a)',
  '--color-border': 'rgba(128, 128, 128, 0.3)',
  '--color-selection': 'rgba(59, 130, 246, 0.25)',
  '--color-sidebar': '#0a0a0a',
  '--color-card': '#141414',
  '--color-input': '#262626',
  '--color-destructive': '#ef4444',
  '--color-success': '#16a34a',
  '--color-warning': '#ca8a04',
  '--color-info': '#60a5fa',
  '--color-unread': 'var(--brand-dark-primary, #60a5fa)',
};
const SHARED = {
  '--radius-md': '0.375rem',
  '--radius-lg': '0.5rem',
  '--mv-canvas': 'color-mix(in oklab, var(--color-primary) 4%, var(--color-background))',
  '--mv-search-bg': 'color-mix(in oklab, var(--color-primary) 9%, var(--color-background))',
  '--mv-nav-selected': 'color-mix(in oklab, var(--color-primary) 18%, var(--color-background))',
  '--mv-compose-bg': 'color-mix(in oklab, var(--color-primary) 24%, var(--color-background))',
  '--mv-row-read': 'color-mix(in oklab, var(--color-primary) 3%, var(--color-background))',
  '--mv-row-unread': 'var(--color-background)',
};

/** The parts a skin is asked about, with the hooks and classes they carry in the app. */
const WINDOW = `
<header data-top-bar class="bg-secondary border-b border-border" data-look="topBar"><button data-top-bar-search class="rounded-md bg-background" data-look="topSearch"></button></header>
<div data-pro-rail class="w-14 bg-secondary flex flex-col flex-shrink-0 border-e" data-look="rail"><div data-window-rail><a data-tour="nav-mail" data-rail-entry="app:mail" aria-current="page" class="rounded-md bg-primary/10 text-primary" data-look="railOn"></a></div></div>
<div data-tab-strips class="bg-secondary" data-look="strip"><div data-pane-strip><div data-pro-tab data-active class="bg-background" data-look="tabOn"></div></div></div>
<div data-side-pane class="relative flex flex-col h-full border-e bg-secondary border-border" data-look="folders"><div data-folder-header><button data-button="default" data-folder-header-new class="rounded-md bg-primary text-primary-foreground" data-look="button"></button></div>
<div data-tour="sidebar"><div data-testid="folder-row" data-folder-row data-mv-nav-row data-depth="0" data-selected="true" class="rounded-lg bg-primary/12" data-look="folderOn"></div></div></div>
<div data-tour="email-list" class="bg-background"><div data-list-header class="bg-background border-b border-border" data-look="listHeader"></div><input data-field data-tour="search-input" class="rounded-md border border-input bg-background" data-look="search">
<div role="row" data-menu-row data-unread="true" class="bg-accent/30" data-look="unread"><div data-card="3" data-look="cardUnread"></div><div data-avatar class="rounded-full overflow-hidden text-white" title="A" data-look="avatar"></div></div>
<div role="row" data-menu-row data-unread="false" class="bg-background" data-look="read"><div data-card="3" data-look="card"></div></div>
<div role="row" data-menu-row data-unread="false" aria-current="true" aria-selected="true" class="bg-accent" data-look="open"><div data-card="3" data-look="cardOpen"></div></div>
<div data-table-header class="border-b border-border bg-muted/40" data-look="tableHeader"></div></div>
<div data-tour="email-viewer"><div data-reader-subject class="bg-background border-b border-border" data-look="readerHead"></div><div data-reader-scroll class="overflow-auto bg-muted/30" data-look="readerBody"></div></div>
<footer data-status-bar class="bg-secondary border-t border-border" data-look="statusBar"></footer>`;

const PART_NAMES = ['topBar', 'topSearch', 'rail', 'railOn', 'strip', 'tabOn', 'folders', 'button', 'folderOn', 'listHeader', 'search', 'unread', 'avatar', 'read', 'open', 'card', 'cardUnread', 'cardOpen', 'tableHeader', 'readerHead', 'readerBody', 'statusBar'] as const;
export type LookPart = (typeof PART_NAMES)[number];

/** What a skin says about a part. Nothing: the part looks as the app draws it. */
export interface PartLook {
  background?: string;
  radius?: string;
  line?: string;
  /** The colour of the bar at the part's start. */
  edge?: string;
}

export interface ThemeLook {
  /** Every token, to be set on the drawing. */
  tokens: CSSProperties;
  parts: Partial<Record<LookPart, PartLook>>;
}

interface Rule {
  selectors: string[];
  declarations: [property: string, value: string, important: boolean][];
}

function splitOutside(text: string, separator: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === separator && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out.map((part) => part.trim()).filter(Boolean);
}

/** The plain rules of a stylesheet. What stands in an at-rule (a narrow window, print) is left out. */
function readRules(css: string): Rule[] {
  const rules: Rule[] = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let start = 0;
  for (let open = text.indexOf('{'); open !== -1; open = text.indexOf('{', start)) {
    let end = open + 1;
    for (let depth = 1; end < text.length && depth > 0; end++) depth += text[end] === '{' ? 1 : text[end] === '}' ? -1 : 0;
    const prelude = text.slice(start, open).trim();
    if (!prelude.startsWith('@')) {
      rules.push({
        selectors: splitOutside(prelude, ','),
        declarations: splitOutside(text.slice(open + 1, end - 1), ';').flatMap((line) => {
          const colon = line.indexOf(':');
          if (colon < 1) return [];
          const value = line.slice(colon + 1).trim();
          const plain = value.replace(/\s*!important$/, '');
          return [[line.slice(0, colon).trim(), plain, plain !== value] as [string, string, boolean]];
        }),
      });
    }
    start = end;
  }
  return rules;
}

/** Enough of the cascade: `!important`, then how much a selector names, then the order. */
function cascade(rules: Rule[], element: Element, pseudo = ''): Map<string, string> {
  const won = new Map<string, { value: string; weight: number }>();
  for (const { selectors, declarations } of rules) {
    let weight = -1;
    for (const selector of selectors) {
      if (pseudo ? !selector.endsWith(pseudo) : selector.includes('::')) continue;
      const plain = pseudo ? selector.slice(0, -pseudo.length) : selector;
      try {
        if (element.matches(plain)) weight = Math.max(weight, (plain.match(/\[|\.|:/g) ?? []).length);
      } catch {
        // A selector this browser doesn't know: it wouldn't use the rule either.
      }
    }
    if (weight < 0) continue;
    for (const [property, value, important] of declarations) {
      const own = weight + (important ? 1000 : 0);
      if (own >= (won.get(property)?.weight ?? -1)) won.set(property, { value, weight: own });
    }
  }
  return new Map([...won].map(([property, { value }]) => [property, value]));
}

const colourOf = (value: string | undefined) => (value && !/gradient|url\(|^(none|inherit|initial|unset)$/i.test(value) ? value : undefined);

function partLook(rules: Rule[], element: Element): PartLook {
  const styles = cascade(rules, element);
  const before = cascade(rules, element, '::before');
  const inset = styles.get('box-shadow')?.match(/^inset [1-9][\d.]*px 0 0 (.+)$/)?.[1];
  const wide = parseFloat(styles.get('border-inline-start-width') ?? '') > 1 ? styles.get('border-inline-start-color') : undefined;
  const drawn = /^[1-9][\d.]*px$/.test(before.get('width') ?? '') ? colourOf(before.get('background-color')) : undefined;
  return {
    background: colourOf(styles.get('background-color') ?? styles.get('background')),
    radius: styles.get('border-radius')?.replace(/^0$/, '0px'),
    line: colourOf(styles.get('border-color')) ?? styles.get('border')?.match(/^\S+ solid (.+)$/)?.[1],
    edge: wide ?? inset ?? drawn,
  };
}

/** `isDark` is the page's mode: a theme with one variant is shown in the one it has. */
export function readThemeLook({ id, css, skin, variants, isDark, density }: {
  id?: string;
  css?: string;
  skin?: string;
  variants?: readonly ('light' | 'dark')[];
  isDark: boolean;
  density: string;
}): ThemeLook {
  const dark = (isDark && (!variants || variants.includes('dark'))) || !(!variants || variants.includes('light'));
  const tokens: Record<string, string> = { ...(dark ? DARK : LIGHT), ...SHARED };
  const parts: ThemeLook['parts'] = {};
  if ((css || skin) && typeof document !== 'undefined') {
    const page = document.implementation.createHTMLDocument('');
    page.documentElement.className = dark ? 'dark' : 'light';
    page.documentElement.dataset.density = density;
    if (id) page.body.setAttribute('data-theme-skin', id);
    page.body.innerHTML = WINDOW;
    const skinRules = readRules(skin ?? '');
    for (const styles of [cascade(readRules(css ?? ''), page.documentElement), cascade(skinRules, page.documentElement), cascade(skinRules, page.body)]) {
      for (const [property, value] of styles) if (property.startsWith('--')) tokens[property] = value;
    }
    for (const name of PART_NAMES) {
      const element = page.querySelector(`[data-look="${name}"]`);
      if (element) parts[name] = partLook(skinRules, element);
    }
  }
  return { tokens: tokens as CSSProperties, parts };
}
