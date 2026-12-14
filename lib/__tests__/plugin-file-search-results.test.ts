// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkFileSearchResults, fileNodeIdOnDrive, fileSearchHook } from '../plugin-file-search-results';
import { provideAppSearchResults } from '../plugin-app-search-results';
import { MAX_RESULTS_PER_PLUGIN } from '../plugin-search-results';
import { clearAllHooks, fileHooks } from '../plugin-hooks';
import type { IJMAPClient } from '../jmap/client-interface';

// onProvideFileSearchResults: plugins' results for what is typed in the
// Files search bar, checked as the mail search's (plugin-search-results.ts),
// with the file node an entry may name for Files to open.

afterEach(() => {
  clearAllHooks();
  vi.useRealTimers();
});

const FOLDER = { id: 'F1', path: '/Leases' };

describe('checkFileSearchResults', () => {
  it('keeps entries with a key and a title, their location, as plain text, with the plugin', () => {
    expect(checkFileSearchResults('p', [
      { key: 'a', title: ' lease.pdf ', snippet: 'The <mark>rent</mark> is due', source: 'Example', location: ' My files ›\n Leases ', onClick: 'x' },
    ])).toEqual([{
      pluginId: 'p', key: 'a', title: 'lease.pdf', snippet: 'The <mark>rent</mark> is due', source: 'Example', location: 'My files › Leases',
    }]);
  });

  it('drops what a mail result carries and a file result does not', () => {
    const [entry] = checkFileSearchResults('p', [
      { key: 'a', title: 'A', email: { id: 'M1' }, from: 'someone', date: '2026-01-01T00:00:00Z', score: 0.5 },
    ]);
    expect(entry).toEqual({ pluginId: 'p', key: 'a', title: 'A', snippet: '' });
  });

  it('drops a location that is not text and cuts a long one', () => {
    const checked = checkFileSearchResults('p', [
      { key: 'a', title: 'A', location: 7 },
      { key: 'b', title: 'B', location: 'x'.repeat(500) },
    ]);
    expect('location' in checked[0]).toBe(false);
    expect(checked[1].location?.length).toBe(200);
    expect(checked[1].location?.endsWith('…')).toBe(true);
  });

  it('keeps the file node an entry names, with or without its account', () => {
    const checked = checkFileSearchResults('p', [
      { key: 'a', title: 'A', file: { id: 'n1', accountId: 'acc-2' } },
      { key: 'b', title: 'B', file: { id: 'n2', name: 'ignored' } },
    ]);
    expect(checked.map((r) => r.file)).toEqual([{ id: 'n1', accountId: 'acc-2' }, { id: 'n2' }]);
  });

  it('drops a file node with a bad id or account, and keeps the entry', () => {
    const checked = checkFileSearchResults('p', [
      { key: 'a', title: 'A', file: { id: '' } },
      { key: 'b', title: 'B', file: { id: 7 } },
      { key: 'c', title: 'C', file: { id: 'n1', accountId: 7 } },
      { key: 'd', title: 'D', file: { id: 'n1', accountId: '' } },
      { key: 'e', title: 'E', file: { id: 'x'.repeat(256) } },
      { key: 'f', title: 'F', file: 'n1' },
    ]);
    expect(checked.map((r) => r.key)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(checked.every((r) => !('file' in r))).toBe(true);
  });

  it('drops what is not an entry, a key given twice, and takes at most the limit per plugin', () => {
    expect(checkFileSearchResults('p', [null, 'x', { title: 'no key' }, { key: 'b', title: 'B' }, { key: 'b', title: 'again' }])
      .map((r) => r.key)).toEqual(['b']);
    const many = Array.from({ length: MAX_RESULTS_PER_PLUGIN + 5 }, (_, i) => ({ key: `k${i}`, title: 'T' }));
    expect(checkFileSearchResults('p', many)).toHaveLength(MAX_RESULTS_PER_PLUGIN);
    expect(checkFileSearchResults('p', { key: 'a', title: 'A' })).toEqual([]);
  });
});

/** Asks the plugins, collecting each answer in the order it came. */
function ask(query = 'q', folder = FOLDER) {
  const answers: { pluginId: string; keys: string[] }[] = [];
  const asked = provideAppSearchResults(fileSearchHook, { query, folder }, (pluginId, results) => {
    answers.push({ pluginId, keys: results.map((r) => r.key) });
  });
  return { asked, answers };
}

describe('asking onProvideFileSearchResults', () => {
  it('asks no one without handlers', () => {
    expect(ask().asked).toEqual([]);
  });

  it('asks each plugin with an empty list, the query and the open folder, and hands over each answer as it comes', async () => {
    const seen: unknown[] = [];
    fileHooks.onProvideFileSearchResults.register('slow', async (initial: unknown[], context: unknown) => {
      seen.push(['slow', initial, context]);
      await new Promise((r) => setTimeout(r, 20));
      return [{ key: 's', title: 'S' }];
    });
    fileHooks.onProvideFileSearchResults.register('fast', (initial: unknown[], context: unknown) => {
      seen.push(['fast', initial, context]);
      return [{ key: 'f', title: 'F' }];
    });

    const { asked, answers } = ask('rent', FOLDER);

    expect(asked).toEqual(['slow', 'fast']);
    expect(seen).toEqual([
      ['slow', [], { query: 'rent', folder: FOLDER }],
      ['fast', [], { query: 'rent', folder: FOLDER }],
    ]);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    expect(answers).toEqual([{ pluginId: 'fast', keys: ['f'] }, { pluginId: 'slow', keys: ['s'] }]);
  });

  it('answers nothing for a plugin that throws, and checks the others', async () => {
    fileHooks.onProvideFileSearchResults.register('broken', () => { throw new Error('down'); });
    fileHooks.onProvideFileSearchResults.register('ok', () => [{ key: 'a', title: 'A' }, { key: 'a', title: 'twice' }]);

    const { answers } = ask();

    await vi.waitFor(() => expect(answers).toHaveLength(2));
    expect(answers).toContainEqual({ pluginId: 'broken', keys: [] });
    expect(answers).toContainEqual({ pluginId: 'ok', keys: ['a'] });
  });
});

describe('fileNodeIdOnDrive', () => {
  const NONE = { mail: false, sieve: false, calendars: false, contacts: false, filenode: false };
  const drive = {
    getFilesAccountId: () => 'acc-1',
    getSharedAccounts: () => [
      { id: 'acc-1', name: 'me', isPrimary: true, capabilities: { ...NONE, mail: true, filenode: true } },
      { id: 'team-drive', name: 'Team', isPrimary: false, capabilities: { ...NONE, filenode: true } },
      { id: 'team-mail', name: 'Team mail', isPrimary: false, capabilities: { ...NONE, mail: true } },
    ],
  } as unknown as IJMAPClient;

  it('lists a node of the drive\'s own files account under its id, also when the entry names no account', () => {
    expect(fileNodeIdOnDrive({ id: 'n1' }, drive)).toBe('n1');
    expect(fileNodeIdOnDrive({ id: 'n1', accountId: 'acc-1' }, drive)).toBe('n1');
  });

  it('lists a node of a shared account read with the filenode capability under its account', () => {
    expect(fileNodeIdOnDrive({ id: 'n1', accountId: 'team-drive' }, drive)).toBe('team-drive:n1');
  });

  it('reaches no node of an account the drive does not read for files', () => {
    expect(fileNodeIdOnDrive({ id: 'n1', accountId: 'team-mail' }, drive)).toBeNull();
    expect(fileNodeIdOnDrive({ id: 'n1', accountId: 'elsewhere' }, drive)).toBeNull();
  });
});
