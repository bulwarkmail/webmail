import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';

// jsdom does not resolve the cascade of these attribute rules, so these lock
// the stylesheet rules of Mountain View's rows themselves.
const css = readFileSync(path.join(process.cwd(), 'app', 'globals.css'), 'utf8').replace(/\r\n/g, '\n');

const MV = '[data-interface-layout="mountain-view"]';

/** The declaration block of the rule with exactly this selector, and where it starts; null when there is none. */
function rule(selector: string): { body: string; index: number } | null {
  const index = css.indexOf(`${selector} {`);
  if (index === -1) return null;
  const open = css.indexOf('{', index);
  return { body: css.slice(open + 1, css.indexOf('}', open)), index };
}

/**
 * The folder rows used bold for two things: the open folder and a folder with
 * unread mail. A selected folder without unread mail then looked exactly like
 * an unread one. Bold now means unread only; the pill marks the open folder.
 */
describe('Mountain View folder row weight (#1469)', () => {
  const NAV_ROW = `${MV} [data-mv-nav-row]`;
  const weightOf = (body: string) => body.match(/font-weight:\s*(\d+)/)?.[1];

  it('does not bold the open folder', () => {
    // Set explicitly: without it the row's own `font-semibold` for the
    // selected state would still apply.
    const weight = weightOf(rule(`${NAV_ROW}[data-selected="true"]`)!.body);
    expect(weight).toBeDefined();
    expect(Number(weight)).toBeLessThanOrEqual(400);
  });

  it('still bolds a folder with unread mail, also when it is open', () => {
    const selected = rule(`${NAV_ROW}[data-selected="true"]`)!;
    const unread = rule(`${NAV_ROW}[data-has-unread]`)!;
    expect(Number(weightOf(unread.body))).toBeGreaterThanOrEqual(700);
    // Same specificity, so the unread rule has to come later to win on a
    // selected folder that has unread mail.
    expect(unread.index).toBeGreaterThan(selected.index);
  });
});

/**
 * The j / k cursor filled its row with the accent colour. In the light theme
 * that is the same pale blue as a ticked row, so the cursor could not be told
 * from the selection. The dark theme keeps the fill (its selection colour is
 * grey there); the light theme marks the cursor with a bar on the row's
 * leading edge and leaves the row its own colour.
 */
describe('Mountain View cursor row (#1702)', () => {
  const CURSOR = '[data-mv-row][aria-current="true"]';

  it('fills the cursor row with the accent in the dark theme only', () => {
    expect(rule(`${MV} ${CURSOR}`)).toBeNull();
    expect(rule(`${MV}.dark ${CURSOR}`)?.body).toMatch(/background-color:\s*var\(--color-accent\)/);
  });

  it('marks it with a bar on the leading edge in the light theme', () => {
    const bar = rule(`${MV}:not(.dark) ${CURSOR}::before`)?.body;
    expect(bar).toMatch(/inset-inline-start:\s*0/);
    expect(bar).toMatch(/width:\s*\d+px/);
    expect(bar).toMatch(/background-color:\s*var\(--color-primary\)/);
  });

  it('still gives a ticked row the selection colour', () => {
    expect(rule(`${MV} [data-mv-row][data-checked]`)?.body).toMatch(/background-color:\s*var\(--mv-nav-selected\)/);
  });
});
