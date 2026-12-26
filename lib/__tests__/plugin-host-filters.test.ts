import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';
import type { IJMAPClient } from '../jmap/client-interface';
import type { Mailbox } from '../jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useFilterStore } from '@/stores/filter-store';
import { filterHooks, removeAllPluginHooks } from '../plugin-hooks';
import { generateScript } from '../sieve/generator';
import { parseScript } from '../sieve/parser';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { dispatchApiCall } from '../plugin-sandbox/host-api';
import { makePlugin } from './helpers/plugin';

const ASSISTANT = makePlugin('assistant', ['filters:read', 'filters:write']);
const call = (p: InstalledPlugin, method: string, ...args: unknown[]) => dispatchApiCall(p, method, args);

const mailboxes = [
  { id: 'inbox', name: 'Inbox', role: 'inbox' },
  { id: 'news', name: 'Newsletters', role: null },
  { id: 'trash', name: 'Trash', role: 'trash' },
  // As the client lists folders: without their share maps.
  { id: 'team', name: 'Team', role: null },
  { id: 'team-sub', name: 'Projects', role: null, parentId: 'team' },
  { id: 'flaky', name: 'Flaky', role: null },
  { id: 'acc2:box', name: 'Theirs', role: null, isShared: true, accountId: 'acc2' },
] as unknown as Mailbox[];

/** A server with one filters script, in memory. */
function server(initial: string) {
  const state = { content: initial, active: 's1' as string | null };
  const client = {
    supportsSieve: () => true,
    getAccountId: () => 'acc1',
    getSieveAccountId: () => 'acc1',
    getSieveCapabilities: () => ({ sieveExtensions: ['fileinto', 'imap4flags', 'mailbox', 'mailboxid'] }),
    getSieveScripts: vi.fn(async () => [{ id: 's1', name: 'filters', blobId: 'b1', isActive: state.active === 's1' }]),
    getSieveScriptContent: vi.fn(async () => state.content),
    updateSieveScript: vi.fn(async (_id: string, content: string) => { state.content = content; }),
    createSieveScript: vi.fn(),
    activateSieveScript: vi.fn(),
    deactivateSieveScript: vi.fn(),
    deleteSieveScript: vi.fn(),
    getMailboxes: vi.fn(async () => mailboxes),
    supportsMailboxSharing: () => true,
    getMailboxShareWith: vi.fn(async (id: string) => {
      if (id === 'flaky') throw new Error('Mailbox/get failed');
      return id === 'team' ? { u2: { mayReadItems: true } } : null;
    }),
  } as unknown as IJMAPClient;
  return { client, state };
}

const RULE = {
  name: 'Newsletters',
  conditions: [{ field: 'from', op: 'contains', value: 'newsletter@shop.example' }],
  actions: [{ type: 'move', mailboxId: 'news' }, { type: 'mark_read' }],
};

let srv: ReturnType<typeof server>;
beforeEach(() => {
  srv = server(generateScript([], undefined, {}));
  useAuthStore.setState({ client: srv.client });
  useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] } as never);
  useFilterStore.setState({ selectedAccountId: null } as never);
});
afterEach(() => {
  useAuthStore.setState({ client: null });
});

describe('api.filters', () => {
  it('adds a rule at the top of the account\'s filters and takes it back', async () => {
    const { id, undoToken } = await call(ASSISTANT, 'filters.create', RULE) as { id: string; undoToken: string };
    const rules = parseScript(srv.state.content).rules;
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({
      id, name: 'Newsletters', matchType: 'all',
      conditions: [{ field: 'from', comparator: 'contains', value: 'newsletter@shop.example' }],
      actions: [{ type: 'move', mailboxId: 'news', value: 'Newsletters' }, { type: 'mark_read' }],
    });
    const listed = await call(ASSISTANT, 'filters.list') as { editable: boolean; rules: { name: string; actions: unknown[] }[] };
    expect(listed.editable).toBe(true);
    expect(listed.rules[0].actions[0]).toEqual({ type: 'move', mailboxId: 'news', folder: 'Newsletters' });

    await call(ASSISTANT, 'filters.undo', undoToken);
    expect(parseScript(srv.state.content).rules).toHaveLength(0);
  });

  it('refuses forward, redirect, reject, discard and keep, whatever else the rule does', async () => {
    for (const type of ['forward', 'redirect', 'reject', 'discard', 'keep']) {
      const rule = { ...RULE, actions: [{ type: 'mark_read' }, { type, value: 'x@example.com' }] };
      await expect(call(ASSISTANT, 'filters.create', rule)).rejects.toThrow(new RegExp(`"${type}" is not allowed`));
    }
    expect(srv.client.updateSieveScript).not.toHaveBeenCalled();
  });

  it('files mail only into folders of the account that nobody else reads, never the trash', async () => {
    for (const mailboxId of ['acc2:box', 'nope']) {
      await expect(call(ASSISTANT, 'filters.create', { ...RULE, actions: [{ type: 'copy', mailboxId }] })).rejects.toThrow(/only the user reads/);
    }
    // Shared with someone, inside a shared folder, or the server didn't say.
    for (const mailboxId of ['team', 'team-sub', 'flaky']) {
      await expect(call(ASSISTANT, 'filters.create', { ...RULE, actions: [{ type: 'copy', mailboxId }] })).rejects.toThrow(/shared with other people/);
    }
    await expect(call(ASSISTANT, 'filters.create', { ...RULE, actions: [{ type: 'move', mailboxId: 'trash' }] })).rejects.toThrow(/trash/);
    expect(srv.client.updateSieveScript).not.toHaveBeenCalled();
  });

  it('checks the rule like the rule editor does', async () => {
    await expect(call(ASSISTANT, 'filters.create', { ...RULE, name: ' ' })).rejects.toThrow(/name/);
    await expect(call(ASSISTANT, 'filters.create', { ...RULE, conditions: [] })).rejects.toThrow(/conditions/);
    await expect(call(ASSISTANT, 'filters.create', { ...RULE, conditions: [{ field: 'all', op: 'any' }] })).rejects.toThrow(/field must be/);
    for (const field of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      await expect(call(ASSISTANT, 'filters.create', { ...RULE, conditions: [{ field, op: 'contains', value: 'x' }] })).rejects.toThrow(/field must be/);
    }
    await expect(call(ASSISTANT, 'filters.create', { ...RULE, conditions: [{ field: 'header', op: 'contains', value: 'x', headerName: 'bad name' }] })).rejects.toThrow(/header name/);
    await expect(call(ASSISTANT, 'filters.create', { ...RULE, actions: [{ type: 'stop' }] })).rejects.toThrow(/besides stop/);
    await expect(call(ASSISTANT, 'filters.create', { ...RULE, actions: [{ type: 'add_label', tagId: 'nope' }] })).rejects.toThrow(/tags/);
  });

  it('leaves a hand-edited script alone', async () => {
    // Metadata that doesn't parse makes the whole script opaque.
    srv.state.content = '/* @metadata:begin\n{ not json\n@metadata:end */\nkeep;\n';
    const listed = await call(ASSISTANT, 'filters.list') as { editable: boolean };
    expect(listed.editable).toBe(false);
    await expect(call(ASSISTANT, 'filters.create', RULE)).rejects.toThrow(/edited by hand/);
  });

  it('needs filters:write to add and keeps the undo to its plugin', async () => {
    await expect(call(makePlugin('reader', ['filters:read']), 'filters.create', RULE)).rejects.toThrow(/lacks permission "filters:write"/);
    const { undoToken } = await call(ASSISTANT, 'filters.create', RULE) as { undoToken: string };
    await expect(call(makePlugin('other', ['filters:write']), 'filters.undo', undoToken)).rejects.toThrow(/can't be undone/);
    expect(parseScript(srv.state.content).rules).toHaveLength(1);
  });
});

describe('api.sieve.regenerate', () => {
  const SECTION = '# BEGIN tabs (managed by Tabs)\nkeep;\n# END tabs';
  const TABS = makePlugin('tabs', ['filters:read', 'filters:write']);
  const regenerate = () => call(TABS, 'sieve.regenerate');
  const own = generateScript([{
    id: 'a', name: 'Invoices', enabled: true, matchType: 'all', stopProcessing: false,
    conditions: [{ field: 'subject', comparator: 'contains', value: 'invoice' }],
    actions: [{ type: 'star' }],
  }]);

  beforeEach(() => {
    useFilterStore.getState().clearState();
    srv = server(own);
    useAuthStore.setState({ client: srv.client });
    filterHooks.onSieveScriptGenerate.register('tabs', (script: string) => `${script.trimEnd()}\n\n${SECTION}\n`);
  });
  afterEach(() => {
    removeAllPluginHooks('tabs');
    useFilterStore.getState().clearState();
  });

  it('writes nothing when the filters cannot be read, says so, and works at the next try', async () => {
    vi.mocked(srv.client.getSieveScriptContent).mockRejectedValueOnce(new Error('Failed to download script: 503'));
    await expect(regenerate()).rejects.toThrow(/could not be read.*nothing was changed/);
    expect(srv.state.content).toBe(own);

    await regenerate();
    expect(srv.state.content).toContain('# Rule: Invoices');
    expect(srv.state.content).toContain(SECTION);
  });

  it('keeps the rules when Settings reads the filters at the same time', async () => {
    let letGo = () => {};
    vi.mocked(srv.client.getSieveScriptContent).mockImplementationOnce(() => new Promise((resolve) => { letGo = () => resolve(own); }));
    const running = regenerate();
    await vi.waitFor(() => expect(srv.client.getSieveScriptContent).toHaveBeenCalledTimes(1));
    // The page opens: its read overtakes the one before and is not done yet.
    let finishPage = () => {};
    vi.mocked(srv.client.getSieveScriptContent).mockImplementationOnce(() => new Promise((resolve) => { finishPage = () => resolve(own); }));
    const page = useFilterStore.getState().selectAccount(srv.client, 'acc1');
    letGo();
    await running;
    finishPage();
    await page;

    expect(srv.state.content).toContain('# Rule: Invoices');
    expect(srv.state.content).toContain(SECTION);
  });

  it('writes a first script on an account that has none', async () => {
    vi.mocked(srv.client.getSieveScripts).mockResolvedValue([]);
    vi.mocked(srv.client.createSieveScript).mockResolvedValue({ id: 's1', name: 'filters', blobId: 'b1', isActive: true });
    await regenerate();
    expect(srv.client.createSieveScript).toHaveBeenCalledWith('filters', expect.stringContaining(SECTION), true, 'acc1');
  });

  describe('with a plugin that stops every save until it heard which filters are there', () => {
    let heard: string[][];
    beforeEach(() => {
      heard = [];
      filterHooks.onFiltersLoaded.register('tabs', (rules: { name: string }[]) => { heard.push(rules.map((r) => r.name)); });
      filterHooks.onBeforeFiltersSave.register('tabs', () => heard.length > 0);
    });

    it('writes its section, a rule from a message and a renamed tag', async () => {
      await regenerate();
      expect(srv.state.content).toContain(SECTION);
      expect(heard).toEqual([['Invoices']]);

      heard = [];
      await call(ASSISTANT, 'filters.create', { ...RULE, actions: [{ type: 'add_label', tagId: 'work' }] });
      // As they were read, without the rule that is about to be written.
      expect(heard).toEqual([['Invoices']]);

      heard = [];
      const outcome = await useFilterStore.getState().renameKeywordInFilters(srv.client, 'work', 'job');
      expect(outcome.changed).toBe(1);
      expect(heard).toEqual([['Newsletters', 'Invoices']]);
    });

    it('tells it of no filters that could not be read', async () => {
      vi.mocked(srv.client.getSieveScriptContent).mockRejectedValueOnce(new Error('503'));
      await expect(regenerate()).rejects.toThrow(/could not be read/);
      expect(heard).toEqual([]);
      expect(srv.state.content).toBe(own);
    });
  });

  it('ends for a plugin that regenerates whenever it hears of filters, and keeps the rule being saved', async () => {
    let calls = 0;
    filterHooks.onFiltersLoaded.register('tabs', async () => {
      // A plugin's call comes a moment later than the event.
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (++calls < 20) await regenerate();
    });
    // The page holds these filters, so it reads them again after a write.
    await useFilterStore.getState().fetchFilters(srv.client, 'acc1');
    await vi.waitFor(() => expect(srv.state.content).toContain(SECTION));
    await call(ASSISTANT, 'filters.create', RULE);
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(calls).toBeLessThan(10);
    expect(parseScript(srv.state.content).rules.map((r) => r.name)).toEqual(['Newsletters', 'Invoices']);
    expect(srv.state.content).toContain(SECTION);
  });

  it('leaves a script alone that another client changed while the plugin was asked', async () => {
    const theirs = `${own}\n# theirs\nkeep;\n`;
    filterHooks.onBeforeFiltersSave.register('tabs', () => { srv.state.content = theirs; return true; });
    await expect(regenerate()).rejects.toThrow(/changed since/);
    expect(srv.state.content).toBe(theirs);
  });

  it('keeps every line of a script with rules written above Bulwark\'s', async () => {
    const mixed = `require ["copy"];\n\nredirect :copy "archive@corp.example";\n\n${own}`;
    srv.state.content = mixed;
    await regenerate();
    expect(srv.state.content).toContain(mixed.trimEnd());
    expect(srv.state.content).toContain(SECTION);
  });
});
