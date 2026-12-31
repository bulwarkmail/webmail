import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';

// Tailwind's own hover: asks for (hover: hover), the primary pointer alone,
// which stays the touch screen on Android with a mouse attached. The variant
// in theme-inline.css asks for any pointer that can hover.

async function mediaQueries(file: string): Promise<string[]> {
  const postcss = (await import('postcss')).default;
  const tailwind = (await import('@tailwindcss/postcss')).default;
  const from = path.join(process.cwd(), file);
  const base = mkdtempSync(path.join(os.tmpdir(), 'hover-any-pointer-'));
  try {
    writeFileSync(path.join(base, 'page.html'), '<p class="hover:underline group-hover:flex"></p>');
    const { root } = await postcss([tailwind({ base })]).process(readFileSync(from, 'utf8'), { from });
    const queries: string[] = [];
    root.walkAtRules('media', (at) => { queries.push(at.params); });
    return queries;
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

describe.each(['app/globals.css', 'app/(sandbox)/plugin-kit.css'])('hover styles in %s', (file) => {
  it('apply when any pointer can hover, not only the primary one', async () => {
    const queries = await mediaQueries(file);
    expect(queries).toContain('(any-hover: hover)');
    expect(queries.filter((query) => query.includes('(hover: hover)'))).toEqual([]);
  }, 60_000);
});
