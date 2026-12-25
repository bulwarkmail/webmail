// @vitest-environment node
/**
 * The Chromium check of a mail's CSS (scripts/perf-guard/css-chrome.spec.ts)
 * takes minutes, so its workflow starts only when a file the spec bundles
 * changes. That list is written out in the workflow; this test bundles the
 * spec's entry the way the spec does and fails when the bundle takes in a
 * repo file the workflow doesn't name.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const WORKFLOW = '.github/workflows/css-chrome.yml';

async function bundledRepoFiles(): Promise<string[]> {
  const result = await build({
    entryPoints: [join(ROOT, 'scripts/perf-guard/css-chrome.entry.ts')],
    bundle: true,
    write: false,
    metafile: true,
    format: 'iife',
    platform: 'browser',
    absWorkingDir: ROOT,
    tsconfig: join(ROOT, 'tsconfig.json'),
    logLevel: 'silent',
  });
  return Object.keys(result.metafile.inputs)
    .map((file) => file.replace(/\\/g, '/'))
    .filter((file) => !file.includes('node_modules/'))
    .sort();
}

/** The `paths:` entries under each trigger of the workflow, in file order. */
function pathFilters(): Record<string, string[]> {
  const filters: Record<string, string[]> = {};
  let trigger = '';
  let inPaths = false;
  for (const line of readFileSync(join(ROOT, WORKFLOW), 'utf8').split(/\r?\n/)) {
    const top = /^ {2}([a-z_]+):\s*$/.exec(line);
    if (top) {
      trigger = top[1];
      inPaths = false;
      continue;
    }
    if (/^ {4}paths: \*paths\s*$/.test(line)) {
      filters[trigger] = filters.push;
      continue;
    }
    if (/^ {4}paths: &paths\s*$/.test(line)) {
      inPaths = true;
      filters[trigger] = [];
      continue;
    }
    const entry = /^ {6}- (\S+)\s*$/.exec(line);
    if (inPaths && entry) filters[trigger].push(entry[1]);
    else if (inPaths && !/^ {6}#/.test(line)) inPaths = false;
  }
  return filters;
}

const covers = (filter: string, file: string) => (
  filter.endsWith('*') ? file.startsWith(filter.slice(0, -1)) : filter === file
);

describe('the path filter of the Chromium check of a mail\'s CSS', () => {
  it('names every repo file the spec bundles, for pushes and pull requests alike', async () => {
    const files = await bundledRepoFiles();
    expect(files).toContain('lib/email-sanitization.ts');
    const filters = pathFilters();
    expect(Object.keys(filters).sort()).toEqual(['pull_request', 'push']);
    expect(filters.push).toEqual(filters.pull_request);
    const missing = files.filter((file) => !filters.push.some((filter) => covers(filter, file)));
    expect(missing).toEqual([]);
  });

  it('names no lib file the spec does not bundle', async () => {
    const files = await bundledRepoFiles();
    const extra = pathFilters().push.filter((filter) => filter.startsWith('lib/') && !files.includes(filter));
    expect(extra).toEqual([]);
  });
});
