// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { checkAppSearchResults, provideAppSearchResults, type ProvidedAppSearchResult } from '../plugin-app-search-results';
import { checkSearchResults, MAX_RESULTS_PER_PLUGIN } from '../plugin-search-results';
import { HookBus } from '../plugin-hook-bus';

// The app search core: the checker every app's entries go through, what an
// app reads beside it, and asking the plugins on any app's hook bus.

const bus = new HookBus();
const hook = {
  get size() { return bus.size; },
  ask: (context: object) => bus.collect([], context),
  check: (pluginId: string, value: unknown) => checkAppSearchResults(pluginId, value, (entry) => (
    typeof entry.ref === 'string' ? { ref: entry.ref } : {}
  )),
};

afterEach(() => {
  bus.clear();
});

describe('checkAppSearchResults', () => {
  it('checks an entry as the mail search does, from the same checker, with a one-line location', () => {
    const raw = [{ key: 'a', title: '  A\n title ', snippet: '<b>x</b> <mark>y</mark>', source: 'S', location: ' Docs ›\n Leases ' }];
    const [app] = checkAppSearchResults('p', raw);
    const [mail] = checkSearchResults('p', raw);
    expect(app).toEqual({ pluginId: 'p', key: 'a', title: 'A title', snippet: mail.snippet, source: 'S', location: 'Docs › Leases' });
  });

  it('keeps the first valid entry of a key given twice, with its own location and extra', () => {
    const checked = checkAppSearchResults('p', [
      { key: 'a', title: '', location: 'skipped' },
      { key: 'a', title: 'A', location: 'kept', ref: 'r1' },
      { key: 'a', title: 'again', location: 'dropped', ref: 'r2' },
    ], (entry) => ({ ref: entry.ref }));
    expect(checked).toEqual([{ pluginId: 'p', key: 'a', title: 'A', snippet: '', location: 'kept', ref: 'r1' }]);
  });

  it('takes at most the limit per plugin', () => {
    const many = Array.from({ length: MAX_RESULTS_PER_PLUGIN + 5 }, (_, i) => ({ key: `k${i}`, title: 'T' }));
    expect(checkAppSearchResults('p', many)).toHaveLength(MAX_RESULTS_PER_PLUGIN);
  });
});

describe('provideAppSearchResults', () => {
  it('asks each plugin on the hook with an empty list and the context, and checks the answer with the hook\'s checker', async () => {
    const seen: unknown[] = [];
    bus.register('p', (initial: unknown, context: unknown) => {
      seen.push([initial, context]);
      return [{ key: 'a', title: 'A', ref: 'r1' }, { key: 'b', title: 'B', ref: 7 }];
    });
    const answers: ProvidedAppSearchResult[][] = [];
    const asked = provideAppSearchResults(hook, { query: 'q' }, (_, results) => answers.push(results));
    expect(asked).toEqual(['p']);
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([[[], { query: 'q' }]]);
    expect(answers).toEqual([[
      { pluginId: 'p', key: 'a', title: 'A', snippet: '', ref: 'r1' },
      { pluginId: 'p', key: 'b', title: 'B', snippet: '' },
    ]]);
  });
});
