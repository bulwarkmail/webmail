import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useFilterStore } from '../filter-store';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { generateScript } from '@/lib/sieve/generator';
import { parseScript } from '@/lib/sieve/parser';
import { mockStalwartAccount } from '@/lib/filters/__tests__/sieve-mock';
import { updateAccountFilters, FiltersSaveVetoedError } from '@/lib/filters/account-filters';
import { clearAllHooks, filterHooks } from '@/lib/plugin-hooks';
import { setKnownPlugins } from '@/lib/plugin-sandbox/known-plugins';

// Minimal account plumbing every fetchFilters mock needs now that the store
// resolves a target Sieve account before fetching scripts.
const sieveAccountMock = {
  getSieveAccountId: () => 'primary',
  getSieveAccounts: () => [{ id: 'primary', name: 'Me', isPrimary: true }],
};

const makeRule = (overrides: Partial<FilterRule> = {}): FilterRule => ({
  id: 'rule-1',
  name: 'Test Rule',
  enabled: true,
  matchType: 'all',
  conditions: [{ field: 'from', comparator: 'contains', value: 'test@example.com' }],
  actions: [{ type: 'move', value: 'Archive' }],
  stopProcessing: false,
  ...overrides,
});

describe('filter-store', () => {
  beforeEach(() => {
    useFilterStore.getState().clearState();
  });

  describe('addRule', () => {
    it('should append a rule', () => {
      useFilterStore.getState().addRule(makeRule());
      expect(useFilterStore.getState().rules).toHaveLength(1);
      expect(useFilterStore.getState().rules[0].id).toBe('rule-1');
    });

  });

  describe('updateRule', () => {
    it('should update the matching rule only', () => {
      useFilterStore.getState().addRule(makeRule({ id: 'r1', name: 'Old' }));
      useFilterStore.getState().addRule(makeRule({ id: 'r2', name: 'B' }));
      useFilterStore.getState().updateRule('r1', { name: 'New' });
      expect(useFilterStore.getState().rules.map((r) => r.name)).toEqual(['New', 'B']);
    });

  });

  describe('deleteRule', () => {
    it('should remove rule by id', () => {
      useFilterStore.getState().addRule(makeRule({ id: 'r1' }));
      useFilterStore.getState().addRule(makeRule({ id: 'r2' }));
      useFilterStore.getState().deleteRule('r1');
      expect(useFilterStore.getState().rules).toHaveLength(1);
      expect(useFilterStore.getState().rules[0].id).toBe('r2');
    });

  });

  describe('toggleRule', () => {
    it('should toggle the matching rule only, both ways', () => {
      useFilterStore.getState().addRule(makeRule({ id: 'r1', enabled: true }));
      useFilterStore.getState().addRule(makeRule({ id: 'r2', enabled: true }));
      useFilterStore.getState().toggleRule('r1');
      expect(useFilterStore.getState().rules.map((r) => r.enabled)).toEqual([false, true]);
      useFilterStore.getState().toggleRule('r1');
      expect(useFilterStore.getState().rules[0].enabled).toBe(true);
    });

  });

  describe('reorderRules', () => {
    it('should reorder rules by id array', () => {
      useFilterStore.getState().addRule(makeRule({ id: 'r1', name: 'First' }));
      useFilterStore.getState().addRule(makeRule({ id: 'r2', name: 'Second' }));
      useFilterStore.getState().addRule(makeRule({ id: 'r3', name: 'Third' }));
      useFilterStore.getState().reorderRules(['r3', 'r1', 'r2']);
      const names = useFilterStore.getState().rules.map(r => r.name);
      expect(names).toEqual(['Third', 'First', 'Second']);
    });

    it('should filter out unknown ids', () => {
      useFilterStore.getState().addRule(makeRule({ id: 'r1' }));
      useFilterStore.getState().reorderRules(['r1', 'unknown']);
      expect(useFilterStore.getState().rules).toHaveLength(1);
    });
  });

  describe('fetchFilters', () => {
    it('parses external rules from scripts without metadata', async () => {
      const mockClient = {
        ...sieveAccountMock,
        getSieveCapabilities: () => null,
        getSieveScripts: async () => [{ id: 's1', name: 'main', blobId: 'b1', isActive: true }],
        getSieveScriptContent: async () => 'require ["fileinto"];\nif header :contains "From" "x" { fileinto "Y"; }',
      };
      await useFilterStore.getState().fetchFilters(mockClient as unknown as IJMAPClient);
      expect(useFilterStore.getState().isOpaque).toBe(false);
      expect(useFilterStore.getState().rules).toHaveLength(1);
      expect(useFilterStore.getState().rules[0].origin).toBe('external');
    });

    it('sets isOpaque for truly unparseable content', async () => {
      const mockClient = {
        ...sieveAccountMock,
        getSieveCapabilities: () => null,
        getSieveScripts: async () => [{ id: 's1', name: 'main', blobId: 'b1', isActive: true }],
        getSieveScriptContent: async () => '/* @metadata:begin\n{corrupt\n@metadata:end */',
      };
      await useFilterStore.getState().fetchFilters(mockClient as unknown as IJMAPClient);
      expect(useFilterStore.getState().isOpaque).toBe(true);
    });

    it('should parse rules from metadata-bearing script', async () => {
      const rules = [makeRule()];
      const { generateScript } = await import('@/lib/sieve/generator');
      const script = generateScript(rules);
      const mockClient = {
        ...sieveAccountMock,
        getSieveCapabilities: () => null,
        getSieveScripts: async () => [{ id: 's1', name: 'main', blobId: 'b1', isActive: true }],
        getSieveScriptContent: async () => script,
      };
      await useFilterStore.getState().fetchFilters(mockClient as unknown as IJMAPClient);
      expect(useFilterStore.getState().isOpaque).toBe(false);
      expect(useFilterStore.getState().rules).toEqual(rules);
    });

    it('should handle empty script list', async () => {
      const mockClient = {
        ...sieveAccountMock,
        getSieveCapabilities: () => null,
        getSieveScripts: async () => [],
        getSieveScriptContent: async () => '',
      };
      await useFilterStore.getState().fetchFilters(mockClient as unknown as IJMAPClient);
      expect(useFilterStore.getState().rules).toEqual([]);
      expect(useFilterStore.getState().activeScriptId).toBeNull();
    });

    it('keeps an active server vacation script by including it', async () => {
      const { generateScript } = await import('@/lib/sieve/generator');
      const script = generateScript([makeRule()]);
      const mockClient = {
        ...sieveAccountMock,
        getSieveCapabilities: () => ({ sieveExtensions: ['fileinto', 'include'] }),
        getSieveScripts: async () => [
          { id: 's1', name: 'filters', blobId: 'b1', isActive: false },
          { id: 'v1', name: 'vacation', blobId: 'bv', isActive: true },
        ],
        getSieveScriptContent: async () => script,
      };
      await useFilterStore.getState().fetchFilters(mockClient as unknown as IJMAPClient);
      expect(useFilterStore.getState().activeScriptId).toBe('s1');
      expect(useFilterStore.getState().includeVacation).toBe(true);
    });

    it('should set error on failure', async () => {
      const mockClient = {
        ...sieveAccountMock,
        getSieveCapabilities: () => null,
        getSieveScripts: async () => { throw new Error('Network error'); },
      };
      await useFilterStore.getState().fetchFilters(mockClient as unknown as IJMAPClient);
      expect(useFilterStore.getState().error).toBe('Network error');
      expect(useFilterStore.getState().isLoading).toBe(false);
    });
  });

  describe('saveFilters', () => {
    it('should call updateSieveScript with activate when activeScriptId exists', async () => {
      const calls: Array<{ method: string; args: unknown[] }> = [];
      const mockClient = {
        updateSieveScript: async (...args: unknown[]) => { calls.push({ method: 'updateSieveScript', args }); },
        createSieveScript: async (...args: unknown[]) => { calls.push({ method: 'createSieveScript', args }); return { id: 'new-id' }; },
      };
      useFilterStore.setState({
        activeScriptId: 'existing-id',
        rules: [makeRule()],
        isOpaque: false,
      });
      await useFilterStore.getState().saveFilters(mockClient as unknown as IJMAPClient);
      expect(calls).toHaveLength(1);
      expect(calls[0].method).toBe('updateSieveScript');
      expect(calls[0].args[0]).toBe('existing-id');
      expect(calls[0].args[2]).toBe(true); // activate flag
    });

    it('should call createSieveScript with activate when no activeScriptId', async () => {
      const calls: Array<{ method: string; args: unknown[] }> = [];
      const mockClient = {
        updateSieveScript: async (...args: unknown[]) => { calls.push({ method: 'updateSieveScript', args }); },
        createSieveScript: async (...args: unknown[]) => {
          calls.push({ method: 'createSieveScript', args });
          return { id: 'new-id', name: 'filters', blobId: 'b1', isActive: true };
        },
      };
      useFilterStore.setState({
        activeScriptId: null,
        rules: [makeRule()],
        isOpaque: false,
      });
      await useFilterStore.getState().saveFilters(mockClient as unknown as IJMAPClient);
      expect(calls).toHaveLength(1);
      expect(calls[0].method).toBe('createSieveScript');
      expect(calls[0].args[2]).toBe(true); // activate flag
      expect(useFilterStore.getState().activeScriptId).toBe('new-id');
    });

    it('should use rawScript when isOpaque', async () => {
      let savedContent = '';
      const mockClient = {
        updateSieveScript: async (_id: string, content: string) => { savedContent = content; },
      };
      useFilterStore.setState({
        activeScriptId: 'existing-id',
        rules: [],
        isOpaque: true,
        rawScript: 'require ["fileinto"];\nif header :contains "From" "x" { fileinto "Y"; }',
      });
      await useFilterStore.getState().saveFilters(mockClient as unknown as IJMAPClient);
      expect(savedContent).toContain('require ["fileinto"]');
    });

    it('throws on failure, without calling the loaded filters unavailable', async () => {
      const mockClient = {
        updateSieveScript: async () => { throw new Error('Server error'); },
      };
      useFilterStore.setState({ activeScriptId: 'existing-id', rules: [makeRule()] });
      await expect(useFilterStore.getState().saveFilters(mockClient as unknown as IJMAPClient)).rejects.toThrow('Server error');
      expect(useFilterStore.getState().error).toBeNull();
      expect(useFilterStore.getState().isSaving).toBe(false);
    });

    it('should generate script content from rules when not opaque', async () => {
      let savedContent = '';
      const mockClient = {
        updateSieveScript: async (_id: string, content: string) => { savedContent = content; },
      };
      const rules = [makeRule({ name: 'My Filter' })];
      useFilterStore.setState({ activeScriptId: 'existing-id', rules, isOpaque: false });
      await useFilterStore.getState().saveFilters(mockClient as unknown as IJMAPClient);
      expect(savedContent).toContain('@metadata:begin');
      expect(savedContent).toContain('My Filter');
      expect(savedContent).toContain('fileinto "Archive"');
    });

    it('should update rawScript after successful save', async () => {
      const mockClient = {
        updateSieveScript: async () => {},
      };
      useFilterStore.setState({ activeScriptId: 'existing-id', rules: [makeRule()], isOpaque: false, rawScript: '' });
      await useFilterStore.getState().saveFilters(mockClient as unknown as IJMAPClient);
      expect(useFilterStore.getState().rawScript).toContain('@metadata:begin');
    });
  });

  describe('fetchFilters', () => {
    it('should prefer the active script over the first script', async () => {
      const { generateScript } = await import('@/lib/sieve/generator');
      const activeRules = [makeRule({ name: 'Active' })];
      const inactiveRules = [makeRule({ name: 'Inactive' })];

      const mockClient = {
        ...sieveAccountMock,
        getSieveCapabilities: () => null,
        getSieveScripts: async () => [
          { id: 's1', name: 'old', blobId: 'b1', isActive: false },
          { id: 's2', name: 'main', blobId: 'b2', isActive: true },
        ],
        getSieveScriptContent: async (blobId: string) => {
          if (blobId === 'b2') return generateScript(activeRules);
          return generateScript(inactiveRules);
        },
      };
      await useFilterStore.getState().fetchFilters(mockClient as unknown as IJMAPClient);
      expect(useFilterStore.getState().activeScriptId).toBe('s2');
      expect(useFilterStore.getState().rules[0].name).toBe('Active');
    });

    it('should skip the server-managed vacation script', async () => {
      const { generateScript } = await import('@/lib/sieve/generator');
      const rules = [makeRule({ name: 'MyFilter' })];
      const script = generateScript(rules);

      const mockClient = {
        ...sieveAccountMock,
        getSieveCapabilities: () => null,
        getSieveScripts: async () => [
          { id: 'vac-1', name: 'vacation', blobId: 'bv', isActive: true },
          { id: 's1', name: 'filters', blobId: 'b1', isActive: false },
        ],
        getSieveScriptContent: async (blobId: string) => {
          if (blobId === 'b1') return script;
          return 'require "vacation"; vacation "I am away";';
        },
      };
      await useFilterStore.getState().fetchFilters(mockClient as unknown as IJMAPClient);
      // Should pick the 'filters' script, not the 'vacation' one
      expect(useFilterStore.getState().activeScriptId).toBe('s1');
      expect(useFilterStore.getState().rules[0].name).toBe('MyFilter');
    });

    it('should handle only vacation script present (no filter scripts)', async () => {
      const mockClient = {
        ...sieveAccountMock,
        getSieveCapabilities: () => null,
        getSieveScripts: async () => [
          { id: 'vac-1', name: 'vacation', blobId: 'bv', isActive: true },
        ],
      };
      await useFilterStore.getState().fetchFilters(mockClient as unknown as IJMAPClient);
      expect(useFilterStore.getState().activeScriptId).toBeNull();
      expect(useFilterStore.getState().rules).toEqual([]);
    });

    it('populates availableAccounts and defaults to the primary account', async () => {
      const mockClient = {
        getSieveAccountId: () => 'primary',
        getSieveAccounts: () => [
          { id: 'primary', name: 'Me', isPrimary: true },
          { id: 'group', name: 'Sales', isPrimary: false },
        ],
        getSieveCapabilities: () => null,
        getSieveScripts: async () => [],
      };
      await useFilterStore.getState().fetchFilters(mockClient as unknown as IJMAPClient);
      expect(useFilterStore.getState().availableAccounts).toHaveLength(2);
      expect(useFilterStore.getState().selectedAccountId).toBe('primary');
    });
  });

  describe('selectAccount', () => {
    it('re-fetches scripts for the chosen account id', async () => {
      const fetchedFor: (string | undefined)[] = [];
      const mockClient = {
        getSieveAccountId: () => 'primary',
        getSieveAccounts: () => [
          { id: 'primary', name: 'Me', isPrimary: true },
          { id: 'group', name: 'Sales', isPrimary: false },
        ],
        getSieveCapabilities: () => null,
        getSieveScripts: async (accountId?: string) => {
          fetchedFor.push(accountId);
          return [];
        },
      };
      // Seed some primary-account state to confirm it gets cleared on switch.
      useFilterStore.setState({ rules: [makeRule()], activeScriptId: 'old', isOpaque: true });

      await useFilterStore.getState().selectAccount(mockClient as unknown as IJMAPClient, 'group');

      expect(useFilterStore.getState().selectedAccountId).toBe('group');
      expect(fetchedFor).toContain('group');
      expect(useFilterStore.getState().rules).toEqual([]);
      expect(useFilterStore.getState().isOpaque).toBe(false);
    });
  });

  describe('account threading', () => {
    it('passes the selected account id to update and validate', async () => {
      const calls: Array<{ method: string; args: unknown[] }> = [];
      const mockClient = {
        updateSieveScript: async (...args: unknown[]) => { calls.push({ method: 'updateSieveScript', args }); },
        createSieveScript: async (...args: unknown[]) => { calls.push({ method: 'createSieveScript', args }); return { id: 'x' }; },
        validateSieveScript: async (...args: unknown[]) => { calls.push({ method: 'validateSieveScript', args }); return { isValid: true }; },
      };
      useFilterStore.setState({
        activeScriptId: 'existing-id',
        rules: [makeRule()],
        isOpaque: false,
        selectedAccountId: 'group',
      });

      await useFilterStore.getState().saveFilters(mockClient as unknown as IJMAPClient);
      await useFilterStore.getState().validateScript(mockClient as unknown as IJMAPClient, 'require "fileinto";');

      const update = calls.find(c => c.method === 'updateSieveScript');
      const validate = calls.find(c => c.method === 'validateSieveScript');
      expect(update?.args[3]).toBe('group');
      expect(validate?.args[1]).toBe('group');
    });
  });

  describe('syncVacationWithFilters', () => {
    const makeClient = async (vacationActive: boolean, filtersActive: boolean, includeVacation = false) => {
      const { generateScript } = await import('@/lib/sieve/generator');
      const updates: unknown[][] = [];
      const client = {
        ...sieveAccountMock,
        getSieveCapabilities: () => ({ sieveExtensions: ['fileinto', 'include'] }),
        getSieveScripts: async () => [
          { id: 's1', name: 'filters', blobId: 'b1', isActive: filtersActive },
          { id: 'v1', name: 'vacation', blobId: 'bv', isActive: vacationActive },
        ],
        getSieveScriptContent: async () => generateScript([makeRule()], undefined, { includeVacation }),
        updateSieveScript: async (...args: unknown[]) => { updates.push(args); },
      };
      return { client: client as unknown as IJMAPClient, updates };
    };

    it('re-activates the filters with an include when the vacation script took over', async () => {
      const { syncVacationWithFilters } = await import('../filter-store');
      const { client, updates } = await makeClient(true, false);
      await syncVacationWithFilters(client, true);
      expect(updates).toHaveLength(1);
      expect(updates[0][0]).toBe('s1');
      expect(updates[0][1]).toContain('include :personal :optional "vacation";');
      expect(updates[0][2]).toBe(true);
    });

    it('drops the include when the auto-reply is turned off', async () => {
      const { syncVacationWithFilters } = await import('../filter-store');
      const { client, updates } = await makeClient(false, true, true);
      await syncVacationWithFilters(client, false);
      expect(updates).toHaveLength(1);
      expect(updates[0][1]).not.toContain('include');
    });

    it('leaves the scripts alone when the filters are still active', async () => {
      const { syncVacationWithFilters } = await import('../filter-store');
      const { client, updates } = await makeClient(false, true);
      await syncVacationWithFilters(client, true);
      await syncVacationWithFilters(client, false);
      expect(updates).toHaveLength(0);
    });

    it('reports the auto-reply as on while the filters include it', async () => {
      const { readVacationFilters } = await import('../filter-store');
      expect((await readVacationFilters((await makeClient(false, true, true)).client)).includesVacation).toBe(true);
      expect((await readVacationFilters((await makeClient(false, true)).client)).includesVacation).toBe(false);
    });
  });
});

describe('renaming a tag in the filters', () => {
  const makeRule = (overrides: Partial<FilterRule> = {}): FilterRule => ({
    id: 'rule-1',
    name: 'ISO',
    enabled: true,
    matchType: 'all',
    conditions: [{ field: 'from', comparator: 'contains', value: 'iso.org' }],
    actions: [{ type: 'add_label', value: 'red' }],
    stopProcessing: false,
    ...overrides,
  });

  /** A client serving one active script, recording what gets written back. */
  function makeClient(content: string, scriptsOverride?: { id: string; name: string; blobId: string; isActive: boolean }[]) {
    const updateSieveScript = vi.fn(
      async (_scriptId: string, _content: string, _activate?: boolean, _accountId?: string) => {},
    );
    const client = {
      supportsSieve: () => true,
      getSieveAccountId: () => 'primary',
      getSieveAccounts: () => [{ id: 'primary', name: 'Me', isPrimary: true }],
      getSieveCapabilities: () => null,
      getSieveScripts: async () => scriptsOverride ?? [
        { id: 'vac', name: 'vacation', blobId: 'bv', isActive: false },
        { id: 's1', name: 'filters', blobId: 'b1', isActive: true },
      ],
      getSieveScriptContent: async () => content,
      updateSieveScript,
    };
    return { client: client as unknown as IJMAPClient, updateSieveScript };
  }

  describe('filter-store renameKeywordInFilters', () => {
    beforeEach(() => {
      useFilterStore.getState().clearState();
    });

    it('rewrites the tag in the active script and uploads it', async () => {
      const { client, updateSieveScript } = makeClient(generateScript([makeRule()]));

      const outcome = await useFilterStore.getState().renameKeywordInFilters(client, 'red', 'iso');

      expect(outcome).toEqual({ changed: 1, unhandled: 0 });
      expect(updateSieveScript).toHaveBeenCalledTimes(1);
      const [scriptId, uploaded, activate, accountId] = updateSieveScript.mock.calls[0];
      expect(scriptId).toBe('s1');
      expect(activate).toBe(true);
      expect(accountId).toBe('primary');
      expect(uploaded).toContain('addflag "$label:iso";');
      expect(uploaded).not.toContain('$label:red');
    });

    it('rewrites the metadata block the visual editor reads back', async () => {
      const { client, updateSieveScript } = makeClient(generateScript([makeRule()]));

      await useFilterStore.getState().renameKeywordInFilters(client, 'red', 'iso');

      const uploaded = updateSieveScript.mock.calls[0][1];
      const metadata = uploaded.match(/@metadata:begin\n([\s\S]*)\n@metadata:end/)?.[1];
      expect(metadata).toBeDefined();
      const parsed = JSON.parse(metadata as string) as { rules: FilterRule[] };
      expect(parsed.rules[0].actions[0]).toEqual({ type: 'add_label', value: 'iso' });
    });

    it('writes nothing when no rule names the tag', async () => {
      const script = generateScript([makeRule({ actions: [{ type: 'add_label', value: 'blue' }] })]);
      const { client, updateSieveScript } = makeClient(script);

      const outcome = await useFilterStore.getState().renameKeywordInFilters(client, 'red', 'iso');

      expect(outcome).toEqual({ changed: 0, unhandled: 0 });
      expect(updateSieveScript).not.toHaveBeenCalled();
    });

    it('leaves a hand-edited script alone and reports what it could not rewrite', async () => {
      const { client, updateSieveScript } = makeClient(
        '/* @metadata:begin\n{corrupt\n@metadata:end */\naddflag "$label:red";',
      );

      const outcome = await useFilterStore.getState().renameKeywordInFilters(client, 'red', 'iso');

      expect(outcome).toEqual({ changed: 0, unhandled: 1 });
      expect(updateSieveScript).not.toHaveBeenCalled();
    });

    it('keeps an open filter view in step when it shows the same account', async () => {
      const { client } = makeClient(generateScript([makeRule()]));
      await useFilterStore.getState().fetchFilters(client);
      expect(useFilterStore.getState().rules[0].actions[0].value).toBe('red');

      await useFilterStore.getState().renameKeywordInFilters(client, 'red', 'iso');

      expect(useFilterStore.getState().rules[0].actions[0].value).toBe('iso');
      expect(useFilterStore.getState().rawScript).toContain('$label:iso');
    });

    it('does not touch loaded state belonging to another account', async () => {
      const { client } = makeClient(generateScript([makeRule()]));
      useFilterStore.setState({ selectedAccountId: 'shared', rules: [makeRule({ id: 'other' })] });

      await useFilterStore.getState().renameKeywordInFilters(client, 'red', 'iso');

      expect(useFilterStore.getState().rules[0].id).toBe('other');
      expect(useFilterStore.getState().rules[0].actions[0].value).toBe('red');
    });

    it('does nothing when the account has no script at all', async () => {
      const client = {
        supportsSieve: () => true,
        getSieveAccountId: () => 'primary',
        getSieveCapabilities: () => null,
        getSieveScripts: async () => [],
      } as unknown as IJMAPClient;

      const outcome = await useFilterStore.getState().renameKeywordInFilters(client, 'red', 'iso');

      expect(outcome).toEqual({ changed: 0, unhandled: 0 });
    });

    it('leaves an inactive script alone rather than activating it by writing to it', async () => {
      const { client, updateSieveScript } = makeClient(generateScript([makeRule()]), [
        { id: 's1', name: 'filters', blobId: 'b1', isActive: false },
      ]);

      const outcome = await useFilterStore.getState().renameKeywordInFilters(client, 'red', 'iso');

      expect(outcome).toEqual({ changed: 0, unhandled: 0 });
      expect(updateSieveScript).not.toHaveBeenCalled();
    });

    it('does nothing on a server without Sieve', async () => {
      const client = {
        supportsSieve: () => false,
        getSieveAccountId: () => 'primary',
        getSieveScripts: async () => {
          throw new Error('should not be called');
        },
      } as unknown as IJMAPClient;

      await expect(
        useFilterStore.getState().renameKeywordInFilters(client, 'red', 'iso'),
      ).resolves.toEqual({ changed: 0, unhandled: 0 });
    });

    it('reports a reference it could not rewrite alongside the ones it did', async () => {
      const script = `${generateScript([makeRule()])}\n# unmanaged\nif header :contains "X-Tag" "$label:red" {\n    keep;\n}\n`;
      const { client, updateSieveScript } = makeClient(script);

      const outcome = await useFilterStore.getState().renameKeywordInFilters(client, 'red', 'iso');

      expect(outcome.changed).toBe(1);
      expect(outcome.unhandled).toBe(1);
      expect(updateSieveScript).toHaveBeenCalledTimes(1);
    });

    it('counts what a plugin grafted back on as unhandled, since that is what gets written', async () => {
      const { client } = makeClient(generateScript([makeRule()]));
      const registration = filterHooks.onSieveScriptGenerate.register(
        'test-plugin',
        (script: string) => `# plugin section\nif true {\n    addflag "$label:red";\n}\n${script}`,
      );

      try {
        const outcome = await useFilterStore.getState().renameKeywordInFilters(client, 'red', 'iso');
        expect(outcome).toEqual({ changed: 1, unhandled: 1 });
      } finally {
        registration.dispose();
      }
    });

    it('runs the uploaded script through the plugin generate hook', async () => {
      const { client, updateSieveScript } = makeClient(generateScript([makeRule()]));
      const registration = filterHooks.onSieveScriptGenerate.register(
        'test-plugin',
        (script: string) => `# plugin section\n${script}`,
      );

      try {
        await useFilterStore.getState().renameKeywordInFilters(client, 'red', 'iso');
      } finally {
        registration.dispose();
      }

      expect(updateSieveScript.mock.calls[0][1]).toContain('# plugin section');
    });

    it('propagates a failed upload so the caller can warn', async () => {
      const { client } = makeClient(generateScript([makeRule()]));
      (client as unknown as { updateSieveScript: unknown }).updateSieveScript = vi.fn(async () => {
        throw new Error('over quota');
      });

      await expect(
        useFilterStore.getState().renameKeywordInFilters(client, 'red', 'iso'),
      ).rejects.toThrow('over quota');
    });
    it('keeps the forwarding set up in the vacation card', async () => {
      const forward = { enabled: true, to: 'kollege@example.com', keepCopy: false };
      const { client, updateSieveScript } = makeClient(generateScript([makeRule()], undefined, { vacationForward: forward }));
      expect(parseScript(generateScript([makeRule()], undefined, { vacationForward: forward })).vacationForward).toEqual(forward);

      await useFilterStore.getState().renameKeywordInFilters(client, 'red', 'iso');

      const uploaded = updateSieveScript.mock.calls[0][1];
      expect(uploaded).toContain('$label:iso');
      expect(parseScript(uploaded).vacationForward).toEqual(forward);
    });

    it('writes nothing when a plugin stops filter saves', async () => {
      filterHooks.onBeforeFiltersSave.register('test-veto', () => false);
      try {
        const { client, updateSieveScript } = makeClient(generateScript([makeRule()]));
        await expect(useFilterStore.getState().renameKeywordInFilters(client, 'red', 'iso')).rejects.toThrow();
        expect(updateSieveScript).not.toHaveBeenCalled();
      } finally {
        filterHooks.onBeforeFiltersSave.clear();
      }
    });
  });
});

describe('the raw Sieve editor', () => {
  // After a save from the raw Sieve editor the page reads the script the way
  // a page load does: a script the builder understands shows its rules again,
  // rather than "edited outside the visual builder" until the next visit.

  const EXTENSIONS = ['fileinto', 'mailbox', 'imap4flags'];

  const rule: FilterRule = {
    id: 'r1',
    name: 'Newsletters',
    enabled: true,
    matchType: 'all',
    conditions: [{ field: 'from', comparator: 'contains', value: 'news@example.com' }],
    actions: [{ type: 'mark_read' }],
    stopProcessing: false,
  };

  /** What the settings page does when the raw editor saves. */
  async function saveRaw(client: never, content: string) {
    useFilterStore.getState().setRawScript(content);
    useFilterStore.setState({ isOpaque: true, rules: [] });
    await useFilterStore.getState().saveFilters(client);
  }

  afterEach(() => useFilterStore.getState().clearState());

  describe('saving from the raw Sieve editor', () => {
    it('shows the rules of a script the builder understands, as a fresh load does', async () => {
      const script = generateScript([rule], undefined, { extensions: EXTENSIONS });
      const server = mockStalwartAccount('a', [{ name: 'filters', content: script, isActive: true }], EXTENSIONS);
      await useFilterStore.getState().fetchFilters(server.client as never, 'a');
      expect(useFilterStore.getState().rules).toHaveLength(1);

      await saveRaw(server.client as never, script);

      const after = useFilterStore.getState();
      expect(after.isOpaque).toBe(false);
      expect(after.rules.map((r) => r.name)).toEqual(['Newsletters']);

      // The same as a fresh visit to the page.
      await useFilterStore.getState().fetchFilters(server.client as never, 'a');
      expect(useFilterStore.getState().isOpaque).toBe(after.isOpaque);
      expect(useFilterStore.getState().rules.map((r) => r.name)).toEqual(['Newsletters']);
    });

    it('stays in raw mode for a script the builder cannot read', async () => {
      const server = mockStalwartAccount('a', [{ name: 'filters', content: 'keep;', isActive: true }], EXTENSIONS);
      await useFilterStore.getState().fetchFilters(server.client as never, 'a');

      await saveRaw(server.client as never, '/* @metadata:begin\n{corrupt\n@metadata:end */');

      expect(useFilterStore.getState().isOpaque).toBe(true);
      expect(useFilterStore.getState().rules).toEqual([]);
    });
  });
});

describe('plugin sections of the script', () => {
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
});

describe('plugin hooks', () => {
  const rule = (overrides: Partial<FilterRule> = {}): FilterRule => ({
    id: 'r1',
    name: 'Receipts',
    enabled: true,
    matchType: 'all',
    conditions: [{ field: 'from', comparator: 'contains', value: 'shop@example.com' }],
    actions: [{ type: 'move', value: 'Receipts', mailboxId: 'mb-receipts' }],
    stopProcessing: false,
    ...overrides,
  });

  const VIEW = {
    id: 'r1',
    name: 'Receipts',
    isActive: true,
    conditions: [{ field: 'from', comparator: 'contains', value: 'shop@example.com' }],
    actions: [{ type: 'move', value: 'Receipts', mailboxId: 'mb-receipts' }],
  };

  function mockClient(script: string) {
    return {
      getSieveAccountId: () => 'primary',
      getSieveAccounts: () => [{ id: 'primary', name: 'Me', isPrimary: true }],
      getSieveCapabilities: () => null,
      getSieveScripts: vi.fn(async () => [{ id: 's1', name: 'filters', blobId: 'b1', isActive: true }]),
      getSieveScriptContent: vi.fn(async () => script),
      updateSieveScript: vi.fn(async () => {}),
      createSieveScript: vi.fn(async () => ({ id: 's2' })),
    };
  }

  describe('filter plugin hooks', () => {
    beforeEach(() => useFilterStore.getState().clearState());
    afterEach(() => clearAllHooks());

    it('hands plugins the loaded rules as plain views', async () => {
      const loaded = vi.fn();
      filterHooks.onFiltersLoaded.register('test', loaded);
      const client = mockClient(generateScript([rule({ rawBlock: 'secret' })]));

      await useFilterStore.getState().fetchFilters(client as unknown as IJMAPClient);

      expect(loaded).toHaveBeenCalledTimes(1);
      expect(loaded).toHaveBeenCalledWith([VIEW]);
    });

    it('does not report a load that failed', async () => {
      const loaded = vi.fn();
      filterHooks.onFiltersLoaded.register('test', loaded);
      const client = mockClient('');
      client.getSieveScripts.mockRejectedValueOnce(new Error('down'));
      await useFilterStore.getState().fetchFilters(client as unknown as IJMAPClient);
      expect(loaded).not.toHaveBeenCalled();
    });

    it('reports each kind of rule edit, and none for read-only rules', () => {
      const changed = vi.fn();
      filterHooks.onFilterRuleChange.register('test', changed);
      const store = useFilterStore.getState();

      store.addRule(rule());
      store.addRule(rule({ id: 'r2' }));
      store.updateRule('r1', { name: 'Shop' });
      store.toggleRule('r1');
      store.reorderRules(['r2', 'r1']);
      store.deleteRule('r2');
      useFilterStore.setState({ rules: [...useFilterStore.getState().rules, rule({ id: 'ext', origin: 'external' })] });
      store.toggleRule('ext');
      store.deleteRule('missing');

      expect(changed.mock.calls.map((c) => c[0])).toEqual([
        { ruleId: 'r1', change: 'added' },
        { ruleId: 'r2', change: 'added' },
        { ruleId: 'r1', change: 'updated' },
        { ruleId: 'r1', change: 'toggled' },
        { ruleId: 'r2', change: 'reordered' },
        { ruleId: 'r2', change: 'deleted' },
      ]);
    });

    it('asks before saving and saves when allowed', async () => {
      const client = mockClient('');
      const before = vi.fn(() => {
        expect(client.updateSieveScript).not.toHaveBeenCalled();
        expect(client.createSieveScript).not.toHaveBeenCalled();
        return true;
      });
      filterHooks.onBeforeFiltersSave.register('test', before);
      useFilterStore.getState().addRule(rule());

      await useFilterStore.getState().saveFilters(client as unknown as IJMAPClient);

      expect(before).toHaveBeenCalledWith({ rules: [VIEW] });
      expect(client.createSieveScript).toHaveBeenCalledTimes(1);
    });

    it('writes nothing when a plugin stops the save', async () => {
      const client = mockClient('');
      const saved = vi.fn();
      filterHooks.onBeforeFiltersSave.register('test', () => false);
      filterHooks.onFiltersSave.register('test', saved);
      useFilterStore.getState().addRule(rule());

      await expect(useFilterStore.getState().saveFilters(client as unknown as IJMAPClient)).rejects.toBeInstanceOf(FiltersSaveVetoedError);

      expect(client.createSieveScript).not.toHaveBeenCalled();
      expect(client.updateSieveScript).not.toHaveBeenCalled();
      expect(saved).not.toHaveBeenCalled();
      expect(useFilterStore.getState().isSaving).toBe(false);
    });

    it('asks before a rule made from a message is saved', async () => {
      const client = mockClient(generateScript([]));
      const before = vi.fn(() => false);
      filterHooks.onBeforeFiltersSave.register('test', before);

      await expect(updateAccountFilters(client as unknown as IJMAPClient, 'primary', () => [rule()]))
        .rejects.toBeInstanceOf(FiltersSaveVetoedError);

      expect(before).toHaveBeenCalledWith({ rules: [VIEW] });
      expect(client.updateSieveScript).not.toHaveBeenCalled();
    });
  });
});
