import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFilterStore } from '../filter-store';
import { updateAccountFilters } from '@/lib/filters/account-filters';
import { generateScript } from '@/lib/sieve/generator';
import { clearAllHooks, filterHooks } from '@/lib/plugin-hooks';
import { setKnownPlugins } from '@/lib/plugin-sandbox/known-plugins';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { InstalledPlugin } from '@/lib/plugin-types';

// A filters save made while category-tabs is not running (off, starting,
// failed, or installed in another browser) used to take its section off the
// server script, and the category rules stopped working at delivery.

const SECTION = [
  '# BEGIN category-tabs (managed by the Inbox Category Tabs plugin)',
  'if header :contains "from" ["friendbook.example"] {',
  '    setflag "$category-social";',
  '}',
  '# END category-tabs',
].join('\n');

const rule = (overrides: Partial<FilterRule> = {}): FilterRule => ({
  id: 'r1',
  name: 'Receipts',
  enabled: true,
  matchType: 'all',
  conditions: [{ field: 'from', comparator: 'contains', value: 'shop@example.com' }],
  actions: [{ type: 'move', value: 'Receipts' }],
  stopProcessing: false,
  ...overrides,
});

const SCRIPT = `require ["imap4flags"];\n${generateScript([rule()])}\n${SECTION}\n`;

function mockClient(script: string) {
  return {
    getSieveAccountId: () => 'primary',
    getSieveAccounts: () => [{ id: 'primary', name: 'Me', isPrimary: true }],
    getSieveCapabilities: () => ({ sieveExtensions: ['fileinto', 'mailbox'] }),
    getSieveScripts: vi.fn(async () => [{ id: 's1', name: 'filters', blobId: 'b1', isActive: true }]),
    getSieveScriptContent: vi.fn(async () => script),
    updateSieveScript: vi.fn(async (_id: string, _content: string) => {}),
    createSieveScript: vi.fn(async () => ({ id: 's2' })),
  };
}

const uploaded = (client: ReturnType<typeof mockClient>) => client.updateSieveScript.mock.calls.at(-1)?.[1] ?? '';

describe('filters save with a plugin section on the server', () => {
  beforeEach(() => {
    useFilterStore.getState().clearState();
    setKnownPlugins([{ id: 'category-tabs', name: 'Inbox Category Tabs', enabled: true, status: 'installed' } as unknown as InstalledPlugin]);
  });
  afterEach(() => {
    clearAllHooks();
    setKnownPlugins([]);
    localStorage.clear();
  });

  it('leaves the section on the server script when its plugin is not running', async () => {
    const client = mockClient(SCRIPT);
    await useFilterStore.getState().fetchFilters(client as unknown as IJMAPClient);
    expect(useFilterStore.getState().rules.map((r) => r.name)).toEqual(['Receipts']);

    useFilterStore.getState().addRule(rule({ id: 'r2', name: 'News' }));
    await useFilterStore.getState().saveFilters(client as unknown as IJMAPClient);

    const content = uploaded(client);
    expect(content).toContain(`\n${SECTION}\n`);
    expect(content).toMatch(/^require \[[^\]]*"imap4flags"/m);
    expect(content).toContain('# Rule: News');
    expect(content).not.toContain('External rules');
    // The next save keeps it as well.
    await useFilterStore.getState().saveFilters(client as unknown as IJMAPClient);
    expect(uploaded(client)).toContain(SECTION);
  });

  it('takes the section the running plugin writes, once', async () => {
    const client = mockClient(SCRIPT);
    const fresh = SECTION.replace('friendbook', 'photobook');
    filterHooks.onSieveScriptGenerate.register('category-tabs', (script: string) => `${script.trimEnd()}\n\n${fresh}\n`);
    await useFilterStore.getState().fetchFilters(client as unknown as IJMAPClient);
    await useFilterStore.getState().saveFilters(client as unknown as IJMAPClient);

    const content = uploaded(client);
    expect(content).toContain(fresh);
    expect(content).not.toContain('friendbook');
    expect(useFilterStore.getState().pluginSections.map((s) => s.text)).toEqual([fresh]);
  });

  it('leaves the section in place when a rule made from a message is saved', async () => {
    const client = mockClient(SCRIPT);
    await updateAccountFilters(client as unknown as IJMAPClient, 'primary', (rules) => [...rules, rule({ id: 'r2', name: 'News' })]);
    expect(uploaded(client)).toContain(`\n${SECTION}\n`);
    expect(uploaded(client)).toMatch(/^require \[[^\]]*"imap4flags"/m);
  });
});
