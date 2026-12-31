import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// #2192: the admin and settings page lists scroll on their own next to the
// page. On a long page, such as Features and settings, both scrollbars showed
// side by side. The list's scrollbar now shows only while the list is hovered
// or focused.

const root = path.resolve(__dirname, '../../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const css = read('app/globals.css').replace(/\/\*[\s\S]*?\*\//g, '');

/**
 * The scrollbar-color the page list gets from the last matching rule. The
 * rules come in order of rising specificity, so the last match is the one
 * that applies.
 */
function pageListScrollbarColor(): string | undefined {
  const list = document.querySelector('[data-page-list]')!;
  let color: string | undefined;
  for (const match of css.matchAll(/([^{}]*\[data-page-list\][^{}]*)\{([^}]*)\}/g)) {
    const value = /scrollbar-color\s*:\s*([^;]+)/.exec(match[2])?.[1].trim();
    if (value && list.matches(match[1].trim())) color = value;
  }
  return color;
}

function renderPageList(nativeScrollbars = false): HTMLElement {
  if (nativeScrollbars) document.documentElement.setAttribute('data-native-scrollbars', 'on');
  document.body.innerHTML = '<div data-page-list=""><button>Server</button></div>';
  return document.querySelector('[data-page-list]')!;
}

describe('page list scrollbar', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-native-scrollbars');
    document.body.innerHTML = '';
  });

  it('hides the scrollbar while the list is neither hovered nor focused', () => {
    renderPageList();
    expect(pageListScrollbarColor()).toBe('transparent transparent');
  });

  it('shows the scrollbar while focus is in the list', () => {
    renderPageList().querySelector('button')!.focus();
    expect(pageListScrollbarColor()).toBe('var(--color-border) transparent');
  });

  it('keeps the browser scrollbar when the user asked for it', () => {
    renderPageList(true);
    expect(pageListScrollbarColor()).toBeUndefined();
  });

  it('leaves touch screens, which have no hover, alone', () => {
    // Every page list rule sits in one @media (any-hover: hover) block.
    const start = css.lastIndexOf('@media (any-hover: hover)', css.indexOf('[data-page-list]'));
    expect(start).toBeGreaterThan(-1);
    let depth = 0;
    let end = css.indexOf('{', start);
    do {
      if (css[end] === '{') depth++;
      if (css[end] === '}') depth--;
      end++;
    } while (depth > 0);
    const outside = css.slice(0, start) + css.slice(end);
    expect(css.slice(start, end)).toContain('[data-page-list]');
    expect(outside).not.toContain('[data-page-list]');
  });

  it('marks the list the admin console and Settings share', () => {
    expect(read('components/layout/page-list.tsx')).toMatch(/className="flex-1 overflow-y-auto pb-2"[^>]* data-page-list=""/);
    for (const app of ['components/admin/admin-shell.tsx', 'components/settings/settings-app.tsx']) expect(read(app)).toContain('<PageListPane');
  });
});
