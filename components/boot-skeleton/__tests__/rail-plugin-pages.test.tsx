import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { BottomBarSkeleton, RailSkeleton } from '../shell';

// The rail's plugin pages arrive with the plugins, after the skeleton is
// drawn. The skeleton draws as many entries as the last rail listed
// (bulwark-boot-hints pluginPages, data-boot-rail-plugins), where the rail has
// them: after the built-in apps. The real entries then take their places.

function html(element: React.ReactElement) {
  const container = document.createElement('div');
  container.innerHTML = renderToString(element);
  return container;
}

const CSS = readFileSync(resolve(__dirname, '../../../app/boot-skeleton.css'), 'utf8');

describe('plugin page entries in the skeleton rail', () => {
  it('come after the built-in apps and before the add-app button, hidden until a hint says how many', () => {
    const rail = html(<RailSkeleton active="mail" />);
    const entries = [...rail.querySelectorAll('[data-sk-rail-plugin]')];
    expect(entries).toHaveLength(12);
    for (const entry of entries) {
      expect(entry.getAttribute('class')?.split(/\s+/)).toContain('hidden');
      // The same box as a real collapsed rail entry (navigation-rail.tsx).
      expect(entry.getAttribute('class')?.split(/\s+/)).toEqual(expect.arrayContaining(['w-10', 'h-10', 'tap:min-h-[44px]']));
    }
    const order = [...rail.querySelectorAll('[data-sk-rail], [data-sk-rail-plugin], .boot-rail-add-app\\:flex')]
      .map((el) => el.getAttribute('data-sk-rail') ?? (el.hasAttribute('data-sk-rail-plugin') ? 'plugin' : 'add-app'));
    expect(order.indexOf('files')).toBeLessThan(order.indexOf('plugin'));
    expect(order.lastIndexOf('plugin')).toBeLessThan(order.indexOf('add-app'));
  });

  it('are not drawn on the admin panel rail, which lists no plugin pages', () => {
    expect(html(<RailSkeleton active="admin" />).querySelectorAll('[data-sk-rail-plugin]')).toHaveLength(0);
  });

  it('are in the phone bottom bar too, after the apps, in the part that scrolls, with Settings outside it', () => {
    const bar = html(<BottomBarSkeleton active="mail" />).firstElementChild!;
    const entries = [...bar.querySelectorAll('[data-sk-rail-plugin]')];
    expect(entries).toHaveLength(12);
    // As the real bar (navigation-rail.tsx): the apps and plugin pages share a part of the bar that may overflow;
    // Settings stays outside it, so it is never pushed off the screen.
    const scroll = bar.querySelector('[data-sk-tab-scroll]')!;
    expect(scroll).not.toBeNull();
    expect(scroll.querySelectorAll('[data-sk-rail-plugin]')).toHaveLength(12);
    expect(scroll.nextElementSibling).toBe(bar.lastElementChild);
    expect(scroll.contains(bar.lastElementChild)).toBe(false);
    const group = entries[0].parentElement!;
    expect(group.parentElement).toBe(scroll);
    expect(group.previousElementSibling).not.toBeNull();
    expect(group.nextElementSibling).toBeNull();
    // The entries are the real bar's width (52px), not wider.
    for (const entry of [...scroll.children].filter((el) => el !== group)) {
      expect(entry.getAttribute('class')?.split(/\s+/)).toContain('basis-[52px]');
    }
    expect(html(<BottomBarSkeleton active="admin" />).querySelectorAll('[data-sk-rail-plugin]')).toHaveLength(0);
  });

  it('let the phone bar part with the plugin entries take the free width, as the real bar does', () => {
    expect(CSS).toMatch(/:root\[data-boot-rail-plugins\] \[data-sk-tab-scroll\]\s*\{\s*flex-grow:/);
  });

  it('show as many as the hint says, from the stylesheet', () => {
    for (let n = 1; n <= 12; n += 1) {
      expect(CSS).toContain(`:root[data-boot-rail-plugins="${n}"] [data-sk-rail-plugin]:nth-child(-n+${n})`);
    }
  });
});
