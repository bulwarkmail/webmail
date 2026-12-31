import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import type { SieveCapabilities } from '@/lib/jmap/core/sieve';
import { getBrowserTimeZone } from '@/lib/timezone';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useFilterStore } from '@/stores/filter-store';
import { mockStalwartAccount } from '@/lib/filters/__tests__/sieve-mock';
import { generateScript } from '@/lib/sieve/generator';
import { parseScript } from '@/lib/sieve/parser';
import { useSettingsStore } from '@/stores/settings-store';
import { FilterSettings } from '../filter-settings';

// Editing a rule on the settings page: the real page, rule dialog, filter
// store and script generator; only the server write is caught. The dialog
// hands back the whole rule and the page merges it into the stored one, so
// whatever the dialog switches off has to come through that merge.

const ORIGINAL_TZ = vi.hoisted(() => {
  const original = process.env.TZ;
  process.env.TZ = 'UTC';
  return original;
});
beforeAll(() => {
  expect(getBrowserTimeZone()).toBe('UTC');
});
afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

const toastError = vi.hoisted(() => vi.fn());
const toastSuccess = vi.hoisted(() => vi.fn());
vi.mock('@/stores/toast-store', () => ({ toast: { error: toastError, success: toastSuccess, info: vi.fn() } }));

const CAPABILITIES: SieveCapabilities = {
  implementation: 'Stalwart',
  maxSizeScript: 102400,
  sieveExtensions: ['fileinto', 'mailbox', 'mailboxid', 'imap4flags', 'date', 'relational', 'spamtest', 'spamtestplus', 'comparator-i;ascii-numeric'],
  notificationMethods: [],
  externalLists: [],
  maxNumberRedirects: 1,
};

const rule = (extra: Partial<FilterRule> = {}): FilterRule => ({
  id: 'r1',
  name: 'ZRTEST',
  enabled: true,
  matchType: 'all',
  conditions: [{ field: 'from', comparator: 'contains', value: '@' }],
  actions: [{ type: 'star' }],
  stopProcessing: false,
  ...extra,
});

const initial = {
  auth: useAuthStore.getState(),
  email: useEmailStore.getState(),
  filter: useFilterStore.getState(),
  settings: useSettingsStore.getState(),
};

let updateSieveScript: ReturnType<typeof vi.fn>;

beforeEach(() => {
  toastError.mockClear();
  toastSuccess.mockClear();
  let stored = '';
  updateSieveScript = vi.fn(async (_id: string, content: string) => { stored = content; });
  useSettingsStore.setState({ timeZone: 'Europe/Berlin', dateLocale: 'en-GB', timeFormat: '24h' });
  useAuthStore.setState({ client: {
    updateSieveScript, getSieveAccountId: () => 'primary',
    getSieveScripts: async () => [{ id: 'script-1', name: 'filters', blobId: 'b1', isActive: true }],
    getSieveScriptContent: async () => stored,
  } as never });
  useEmailStore.setState({ fetchMailboxes: vi.fn(async () => {}) as never });
});

afterEach(() => {
  useAuthStore.setState(initial.auth, true);
  useEmailStore.setState(initial.email, true);
  useFilterStore.setState(initial.filter, true);
  useSettingsStore.setState(initial.settings, true);
});

function showSettings(stored: FilterRule) {
  useFilterStore.setState({
    rules: [stored],
    isSupported: true,
    isLoading: false,
    isOpaque: false,
    activeScriptId: 'script-1',
    selectedAccountId: 'primary',
    loadedFrom: { client: useAuthStore.getState().client!, accountId: 'primary' },
    sieveCapabilities: CAPABILITIES,
    selectAccount: vi.fn(async () => {}),
  });
  render(<FilterSettings />);
}

function openSettings(stored: FilterRule) {
  showSettings(stored);
  fireEvent.click(screen.getByText(stored.name));
  return within(screen.getByRole('dialog'));
}

async function saveAndReadBack(dialog: ReturnType<typeof within>) {
  fireEvent.click(dialog.getByText('save'));
  await waitFor(() => expect(updateSieveScript).toHaveBeenCalledTimes(1));
  expect(toastError).not.toHaveBeenCalled();
  return { stored: useFilterStore.getState().rules[0], script: updateSieveScript.mock.calls[0][1] as string };
}

describe('the note that the auto-reply is on', () => {
  it('goes by an included "vacation" script, not by an included "managed"', () => {
    const noteFor = (state: Record<string, unknown>) => {
      useFilterStore.setState(state);
      showSettings(rule());
      const shown = screen.queryByText('vacation_active') !== null;
      cleanup();
      return shown;
    };
    // Up to Stalwart 1.1 the filters include "vacation" only while it is on.
    expect(noteFor({ includeVacation: true, vacationScriptName: 'vacation' })).toBe(true);
    expect(noteFor({ includeVacation: false, vacationScriptName: 'vacation' })).toBe(false);
    // An include of Stalwart 1.2's "managed" stays while it is off.
    expect(noteFor({ includeVacation: true, vacationScriptName: 'managed' })).toBe(false);
  });
});

describe('saving an edited rule on the settings page', () => {
  it('drops an end that was cleared, along with a moved start', async () => {
    // 1 Oct 05:14 - 07:14 in Berlin; then the start goes to 2 Oct 05:14 and
    // the end is cleared in the picker.
    const dialog = openSettings(rule({ activeFrom: '2026-10-01T03:14:00.000Z', activeUntil: '2026-10-01T05:14:00.000Z' }));
    const part = (field: string, which: string) => within(dialog.getByRole('group', { name: field })).getByLabelText(which);
    fireEvent.change(part('period_start', 'date_of'), { target: { value: '2026-10-02' } });
    fireEvent.change(part('period_end', 'date_of'), { target: { value: '' } });
    const { stored, script } = await saveAndReadBack(dialog);

    expect(stored.activeFrom).toBe('2026-10-02T03:14:00.000Z');
    expect(stored.activeUntil).toBeUndefined();
    expect(script).toContain('currentdate :zone "+0000" :value "ge" "time" "03:14:00"');
    expect(script).not.toContain('"le" "time"');
    expect(script).not.toContain('activeUntil');
    expect(screen.getByText(/2 Oct 2026, 05:14 – …/)).toBeInTheDocument();
  });

  it('removes the period when it is switched off', async () => {
    const dialog = openSettings(rule({ activeFrom: '2026-10-01T03:14:00.000Z', activeUntil: '2026-10-01T05:14:00.000Z' }));
    fireEvent.click(dialog.getByLabelText('period_toggle'));
    const { stored, script } = await saveAndReadBack(dialog);

    expect(stored.activeFrom).toBeUndefined();
    expect(stored.activeUntil).toBeUndefined();
    expect(script).not.toContain('currentdate');
    expect(script).not.toContain('"date"');
  });

  it('lets a folder rule stop taking spam out of Junk again', async () => {
    const dialog = openSettings(rule({
      actions: [{ type: 'move', value: 'News', mailboxId: 'mb-news' }],
      includeSpam: true,
    }));
    fireEvent.click(dialog.getByLabelText('include_spam'));
    const { stored, script } = await saveAndReadBack(dialog);

    expect(stored.includeSpam).toBeUndefined();
    expect(script).toContain('not spamtest :percent :value "ge"');
    expect(script).not.toContain('includeSpam');
  });

  it('counts the vacation forwarding that keeps a copy against the redirect limit', () => {
    const forwarding = rule({ actions: [{ type: 'forward', value: 'chef@example.com' }] });
    const vacationForward = { enabled: true, to: 'kollege@example.com', keepCopy: true };
    // CAPABILITIES allows one redirect per message.
    const warningFor = (state: Record<string, unknown>) => {
      useFilterStore.setState(state);
      const dialog = openSettings(forwarding);
      const shown = dialog.queryByText('forward_limit') !== null;
      cleanup();
      return shown;
    };
    // With the auto-reply or without: forwarding runs either way.
    expect(warningFor({ includeVacation: true, vacationForward })).toBe(true);
    expect(warningFor({ includeVacation: false, vacationForward })).toBe(true);
    // Not when only forwarded (the rules do not run then), nor while it is off.
    expect(warningFor({ includeVacation: true, vacationForward: { ...vacationForward, keepCopy: false } })).toBe(false);
    expect(warningFor({ includeVacation: true, vacationForward: { ...vacationForward, enabled: false } })).toBe(false);
  });

  it('counts the vacation forwarding that keeps a copy in the list of rules too', () => {
    const forwarding = rule({ actions: [{ type: 'forward', value: 'chef@example.com' }] });
    const vacationForward = { enabled: true, to: 'kollege@example.com', keepCopy: true };
    const listWarns = (state: Record<string, unknown>) => {
      useFilterStore.setState(state);
      showSettings(forwarding);
      const shown = screen.queryByText('forward_limit') !== null;
      cleanup();
      return shown;
    };
    expect(listWarns({ vacationForward })).toBe(true);
    // Only forwarded, a message never reaches the rules.
    expect(listWarns({ vacationForward: { ...vacationForward, keepCopy: false } })).toBe(false);
    expect(listWarns({ vacationForward: { ...vacationForward, enabled: false } })).toBe(false);
  });

  it('keeps what the dialog left alone', async () => {
    const period = { activeFrom: '2026-10-01T03:14:30.000Z', activeUntil: '2026-10-01T05:14:00.000Z' };
    const dialog = openSettings(rule({ ...period, actions: [{ type: 'move', value: 'News', mailboxId: 'mb-news' }], includeSpam: true }));
    const { stored } = await saveAndReadBack(dialog);

    expect(stored).toMatchObject({ ...period, includeSpam: true, name: 'ZRTEST', enabled: true });
  });
});

describe('undo of a deleted rule', () => {
  it('brings that rule back to its place and keeps what changed since', async () => {
    showSettings(rule());
    act(() => useFilterStore.setState({ rules: ['a', 'b', 'c'].map((id) => rule({ id, name: id })) }));
    fireEvent.click(screen.getByText('b'));
    fireEvent.click(within(screen.getByRole('dialog')).getByText('delete_rule'));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('filters_deleted', expect.anything()));
    fireEvent.click(screen.getByRole('switch', { name: 'c' }));
    await waitFor(() => expect(updateSieveScript).toHaveBeenCalledTimes(2));

    await act(async () => { toastSuccess.mock.calls[0][1].action.onClick(); });
    await waitFor(() => expect(updateSieveScript).toHaveBeenCalledTimes(3));
    expect(useFilterStore.getState().rules.map((r) => [r.id, r.enabled])).toEqual([['a', true], ['b', true], ['c', false]]);
  });
});

describe('a script from the raw editor the server refuses', () => {
  it('keeps the rules listed, and what was typed in the editor', async () => {
    useSettingsStore.setState({ showAdvancedSettings: true });
    showSettings(rule());
    act(() => useFilterStore.setState({ rawScript: '# stored' }));
    updateSieveScript.mockRejectedValue(new Error('invalid script'));
    fireEvent.click(screen.getByTestId('filter-raw-editor'));
    fireEvent.change(screen.getByDisplayValue('# stored'), { target: { value: 'broken {' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByText('save'));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('filters_save_failed'));

    expect(screen.getByDisplayValue('broken {')).toBeInTheDocument();
    expect(useFilterStore.getState()).toMatchObject({ isOpaque: false, rawScript: '# stored', error: null });
    expect(screen.getByText('ZRTEST')).toBeInTheDocument();
  });
});

describe('a rule saved while the filters are not read', () => {
  it('stays in the dialog, and the server keeps its script', async () => {
    const dialog = openSettings(rule({ id: 'a', name: 'ZRTEST' }));
    act(() => useFilterStore.setState({ loadedFrom: null, error: 'offline' }));
    fireEvent.click(dialog.getByText('save'));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('filters_save_failed', 'fetch_error'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(updateSieveScript).not.toHaveBeenCalled();
  });
});

describe('a change made while the filters are read again', () => {
  const script = (...rules: FilterRule[]) => generateScript(rules, undefined, { extensions: CAPABILITIES.sieveExtensions });
  const [a, b, c] = ['a', 'b', 'c'].map((id) => rule({ id, name: `Rule ${id}` }));
  let server: ReturnType<typeof mockStalwartAccount>;
  const stored = () => parseScript(server.content()).rules.map((r) => r.name);

  async function openPage() {
    useSettingsStore.setState({ showAdvancedSettings: true });
    server = mockStalwartAccount('primary', [{ name: 'filters', content: script(a, b), isActive: true }], CAPABILITIES.sieveExtensions);
    useAuthStore.setState({ client: server.client });
    useFilterStore.setState({ isSupported: true });
    render(<FilterSettings />);
    await screen.findByText('Rule a');
  }

  /** The read the server's push starts; it ends with the script the server has then. */
  async function startRead(outcome: 'answer' | 'fail' = 'answer') {
    let letGo = () => {};
    const gate = new Promise<void>((resolve) => { letGo = resolve; });
    const download = server.client.getSieveScriptContent.getMockImplementation()!;
    server.client.getSieveScriptContent.mockImplementationOnce(async (...args) => {
      await gate;
      if (outcome === 'fail') throw new Error('offline');
      return download(...args);
    });
    const calls = server.client.getSieveScriptContent.mock.calls.length;
    act(() => { void useFilterStore.getState().fetchFilters(server.client, 'primary', { background: true }); });
    await waitFor(() => expect(server.client.getSieveScriptContent.mock.calls.length).toBe(calls + 1));
    return () => act(async () => letGo());
  }

  async function deleteRuleB() {
    fireEvent.click(screen.getByText('Rule b'));
    fireEvent.click(within(screen.getByRole('dialog')).getByText('delete_rule'));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('filters_deleted', expect.anything()));
    expect(stored()).toEqual(['Rule a']);
    return () => act(async () => { toastSuccess.mock.calls[0][1].action.onClick(); });
  }

  function rename(from: string, to: string) {
    fireEvent.click(screen.getByText(from));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('rule_name'), { target: { value: to } });
    return () => fireEvent.click(dialog.getByText('save'));
  }

  it('takes Undo right after the deletion was saved', async () => {
    await openPage();
    const undo = await deleteRuleB();
    const endRead = await startRead();
    await undo();
    await endRead();

    await waitFor(() => expect(stored()).toEqual(['Rule a', 'Rule b']));
    expect(toastError).not.toHaveBeenCalled();
  });

  it('puts the rule back among those another device saved meanwhile', async () => {
    await openPage();
    const undo = await deleteRuleB();
    server.put('filters', script(a, c));
    const endRead = await startRead();
    await undo();
    await endRead();

    await waitFor(() => expect(stored()).toEqual(['Rule a', 'Rule b', 'Rule c']));
  });

  it('says why Undo did not happen: the script is written by hand now, or cannot be read', async () => {
    await openPage();
    const undo = await deleteRuleB();
    const byHand = '/* @metadata:begin\n{corrupt\n@metadata:end */';
    server.put('filters', byHand);
    const endRead = await startRead();
    await undo();
    await endRead();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('filters_save_failed', 'rule_undo_conflict'));
    expect(server.content()).toBe(byHand);

    const endFailing = await startRead('fail');
    await undo();
    await endFailing();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('filters_save_failed', 'fetch_error'));
    expect(server.content()).toBe(byHand);
  });

  it('saves an edited rule from its dialog, once, next to rules from another device', async () => {
    await openPage();
    const save = rename('Rule b', 'Bills');
    server.put('filters', script(a, b, c));
    const endRead = await startRead();
    save();
    save();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await endRead();

    await waitFor(() => expect(stored()).toEqual(['Rule a', 'Bills', 'Rule c']));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(server.client.updateSieveScript).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('saves an edited rule next to one from another device the page has not heard of', async () => {
    await openPage();
    const save = rename('Rule b', 'Bills');
    server.put('filters', script(a, b, c));
    save();

    await waitFor(() => expect(stored()).toEqual(['Rule a', 'Bills', 'Rule c']));
    expect(toastError).not.toHaveBeenCalled();
  });

  it('drops the save when the dialog is closed before the read is done', async () => {
    await openPage();
    const save = rename('Rule b', 'Rule b');
    const endRead = await startRead();
    save();
    fireEvent.click(within(screen.getByRole('dialog')).getByText('cancel'));
    await endRead();

    await waitFor(() => expect(useFilterStore.getState().isLoading).toBe(false));
    await act(async () => {});
    expect(server.writes()).toBe(0);
  });

  it('leaves a rule another device edited or removed, and what was typed', async () => {
    await openPage();
    const save = rename('Rule b', 'Bills');
    for (const elsewhere of [script(a, { ...b, name: 'Theirs' }), script(a)]) {
      toastError.mockClear();
      server.put('filters', elsewhere);
      const endRead = await startRead();
      save();
      await endRead();
      await waitFor(() => expect(toastError).toHaveBeenCalledWith('filters_save_failed', 'changed'));
      expect(server.content()).toBe(elsewhere);
      expect(screen.getByLabelText('rule_name')).toHaveValue('Bills');
    }
    // The user was told: once more puts it in all the same.
    save();
    await waitFor(() => expect(stored()).toEqual(['Rule a', 'Bills']));
  });

  describe('a rule opened while its own save is still running', () => {
    /** Holds the next write; it ends as told. */
    function holdWrite() {
      let end = (_outcome: 'done' | 'fail') => {};
      const gate = new Promise<'done' | 'fail'>((resolve) => { end = resolve; });
      const write = server.client.updateSieveScript.getMockImplementation()!;
      server.client.updateSieveScript.mockImplementationOnce(async (...args) => {
        if (await gate === 'fail') throw new Error('offline');
        return write(...args);
      });
      return (outcome: 'done' | 'fail') => act(async () => end(outcome));
    }

    const toggleRuleB = () => fireEvent.click(within(screen.getByText('Rule b').closest('li')!).getByRole('switch'));

    function addRuleNew() {
      fireEvent.click(screen.getByTestId('filter-new-rule'));
      const dialog = within(screen.getByRole('dialog'));
      fireEvent.click(dialog.getByText('intent_star'));
      fireEvent.change(dialog.getByLabelText('rule_name'), { target: { value: 'New' } });
      fireEvent.change(dialog.getByLabelText('condition_value'), { target: { value: 'x@example.org' } });
      fireEvent.click(dialog.getByText('save'));
    }

    it.each([
      ['switched off', 'done', toggleRuleB, 'Rule b', ['Rule a', 'Typed']],
      ['switched off, which fails', 'fail', toggleRuleB, 'Rule b', ['Rule a', 'Typed']],
      ['added', 'done', addRuleNew, 'New', ['Rule a', 'Rule b', 'Typed']],
      ['added, which fails', 'fail', addRuleNew, 'New', ['Rule a', 'Rule b', 'Typed']],
    ] as const)('is saved with what was typed: %s', async (_name, outcome, change, name, expected) => {
      await openPage();
      const endWrite = holdWrite();
      change();
      await waitFor(() => expect(server.client.updateSieveScript).toHaveBeenCalledTimes(1));
      const save = rename(name, 'Typed');
      await endWrite(outcome);
      toastError.mockClear();
      save();

      await waitFor(() => expect(stored()).toEqual(expected));
      expect(toastError).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('is refused when another device changed it after that save', async () => {
      await openPage();
      const endWrite = holdWrite();
      toggleRuleB();
      await waitFor(() => expect(server.client.updateSieveScript).toHaveBeenCalledTimes(1));
      const save = rename('Rule b', 'Typed');
      await endWrite('done');
      const elsewhere = script(a, { ...b, enabled: false, name: 'Theirs' });
      server.put('filters', elsewhere);
      const endRead = await startRead();
      save();
      await endRead();

      await waitFor(() => expect(toastError).toHaveBeenCalledWith('filters_save_failed', 'changed'));
      expect(server.content()).toBe(elsewhere);
      expect(screen.getByLabelText('rule_name')).toHaveValue('Typed');
    });
  });

  it('saves the raw script over the one it was opened with, never over another', async () => {
    await openPage();
    const typed = `${script(a, b)}\n# mine\n`;
    const saveTyped = () => {
      fireEvent.change(screen.getByLabelText('script_content'), { target: { value: typed } });
      fireEvent.click(within(screen.getByRole('dialog')).getByText('save'));
    };
    fireEvent.click(screen.getByTestId('filter-raw-editor'));
    const elsewhere = script(a, b, c);
    const opened = server.content();
    server.put('filters', elsewhere);
    let endRead = await startRead();
    saveTyped();
    await endRead();
    expect(await screen.findByText('changed')).toBeInTheDocument();
    expect(server.content()).toBe(elsewhere);
    expect(screen.getByLabelText('script_content')).toHaveValue(typed);

    server.put('filters', opened);
    endRead = await startRead();
    saveTyped();
    await endRead();
    await waitFor(() => expect(server.content()).toBe(typed));
  });

  it.each([
    ['the raw editor', () => fireEvent.click(screen.getByTestId('filter-raw-editor'))],
    ['the rule dialog', () => fireEvent.click(screen.getByText('Rule b'))],
  ])('closes %s when another account comes on screen', async (_name, open) => {
    await openPage();
    open();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    const theirs = mockStalwartAccount('other', [{ name: 'filters', content: script(c), isActive: true }], CAPABILITIES.sieveExtensions);
    act(() => {
      useFilterStore.getState().clearState();
      useFilterStore.setState({ isSupported: true });
      useAuthStore.setState({ client: theirs.client, activeAccountId: 'other' });
    });
    await screen.findByText('Rule c');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(theirs.writes()).toBe(0);
  });

  it('refuses a raw script typed for filters that are gone, though the dialog is still open', async () => {
    await openPage();
    fireEvent.click(screen.getByTestId('filter-raw-editor'));
    fireEvent.change(screen.getByLabelText('script_content'), { target: { value: `${script(a, b)}\n# mine\n` } });
    const theirs = mockStalwartAccount('other', [{ name: 'filters', content: script(c), isActive: true }], CAPABILITIES.sieveExtensions);
    await act(async () => {
      useFilterStore.getState().clearState();
      useFilterStore.setState({ isSupported: true });
      useAuthStore.setState({ client: theirs.client });
    });
    fireEvent.click(within(screen.getByRole('dialog')).getByText('save'));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(theirs.writes()).toBe(0);
    expect(screen.queryByRole('button', { name: 'show_current' })).toBeNull();
  });

  it('saves the raw script after a refusal once the current one was shown', async () => {
    await openPage();
    const typed = `${script(a, b)}\n# mine\n`;
    const save = () => fireEvent.click(within(screen.getByRole('dialog')).getByText('save'));
    fireEvent.click(screen.getByTestId('filter-raw-editor'));
    fireEvent.change(screen.getByLabelText('script_content'), { target: { value: typed } });
    const elsewhere = script(a, b, c);
    server.put('filters', elsewhere);
    save();
    const show = await screen.findByRole('button', { name: 'show_current' });
    save();
    await act(async () => {});
    expect(server.content()).toBe(elsewhere);

    fireEvent.click(show);
    expect(screen.getByLabelText('script_content')).toHaveValue(elsewhere);
    fireEvent.click(screen.getByRole('button', { name: 'show_mine' }));
    save();
    await waitFor(() => expect(server.content()).toBe(typed));
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe('filter scripts beside an automatic reply', () => {
  async function openScripts(scripts: Parameters<typeof mockStalwartAccount>[1], extensions = ['include', 'vacation']) {
    const server = mockStalwartAccount('primary', scripts, extensions);
    useSettingsStore.setState({ showAdvancedSettings: true });
    useAuthStore.setState({ client: server.client });
    useFilterStore.setState({ isSupported: true });
    render(<FilterSettings />);
    await screen.findByText('open_sieve_editor');
    return server;
  }

  const reply = { name: 'vacation', content: 'vacation "Away";', isActive: true };
  const old = { name: 'Old', content: 'require "fileinto";', isActive: false };

  it.each([false, true])('keeps the exception ahead of discard on activation, reply active: %s', async (active) => {
    const exception = 'if header :is "From" "boss@example.org" { keep; stop; }';
    const content = generateScript([rule({ actions: [{ type: 'discard' }], stopProcessing: true })],
      undefined, { externalRequires: ['fileinto'] }).replace('# Rule:', exception + '\n# Rule:');
    const work = { name: 'Work', content, isActive: false };
    const server = await openScripts(active ? [reply, work, old] : [work, old]);
    fireEvent.click(screen.getByText('switch_on'));
    await waitFor(() => expect(server.active()).toBe('Work'));
    expect(server.content()).toContain(exception);
    expect(server.content().indexOf(exception)).toBeLessThan(server.content().indexOf('discard;'));
    expect(server.content()).toContain('require ["fileinto"];');
    if (active) expect(parseScript(server.content()).includeVacation).toBe(true);
    else expect(server.writes()).toBe(0);
  });

  it('replaces an old vacation include in place with managed and avoids duplicating case variants', async () => {
    const exception = 'if header :is "From" "boss@example.org" { keep; stop; }';
    const content = generateScript([rule({ actions: [{ type: 'discard' }], stopProcessing: true })],
      undefined, { includeVacation: true, vacationScriptName: 'vacation', externalRequires: ['fileinto'] })
      .replace('# Rule:', exception + '\n# Rule:');
    const managed = { name: 'managed', content: 'vacation "Away";', isActive: true };
    const stale = { name: 'vacation', content: 'vacation "Old";', isActive: false };
    const work = { name: 'Work', content, isActive: false };
    const server = await openScripts([managed, stale, work, old]);
    fireEvent.click(screen.getByText('switch_on'));
    await waitFor(() => expect(server.active()).toBe('Work'));
    expect(server.content()).toContain('include :personal :optional "managed";');
    expect(server.content()).not.toContain('"vacation"');
    expect(server.content().match(/include :personal :optional/g)).toHaveLength(1);
    expect(server.content().indexOf(exception)).toBeLessThan(server.content().indexOf('discard;'));
  });

  it('does not add a second managed include when a case variant is already there', async () => {
    const content = generateScript([rule()], undefined, { includeVacation: true, vacationScriptName: 'Managed' });
    const managed = { name: 'managed', content: 'vacation "Away";', isActive: true };
    const work = { name: 'Work', content, isActive: false };
    const server = await openScripts([managed, work, old]);
    fireEvent.click(screen.getByText('switch_on'));
    await waitFor(() => expect(server.active()).toBe('Work'));
    expect(server.writes()).toBe(0);
    expect(server.content().match(/include :personal :optional/g)).toHaveLength(1);
  });

  it('does not add an unconditional managed include to a script with a conditional vacation include', async () => {
    const content = [
      'require ["include", "envelope", "fileinto"];',
      'if envelope :domain :is "from" "example.org" {',
      '    include :personal :optional "vacation";',
      '}',
      'if header :contains "Subject" "receipts" {',
      '    fileinto "Receipts";',
      '}',
    ].join('\n');
    const managed = { name: 'managed', content: 'vacation "Away";', isActive: true };
    const work = { name: 'Work', content, isActive: false };
    const server = await openScripts([managed, work, old], ['include', 'vacation', 'envelope', 'fileinto']);
    server.client.getVacationResponse.mockResolvedValue({
      fromDate: null, toDate: null, subject: '', textBody: 'Away', htmlBody: null, isEnabled: true,
    });
    fireEvent.click(screen.getByText('switch_on'));
    const question = await screen.findByRole('group', { name: /sieve_editor\.reply_off/ });
    expect(server.writes()).toBe(0);
    expect(server.active()).toBe('managed');
    fireEvent.click(within(question).getByText('switch_on'));
    await waitFor(() => expect(server.active()).toBe('Work'));
    expect(server.writes()).toBe(0);
    expect(server.content()).toBe(content);
  });

  it('does not add an unconditional managed include to a script with a conditional vacation command', async () => {
    const content = [
      'require ["vacation", "envelope", "fileinto"];',
      'if envelope :domain :is "from" "example.org" {',
      '    vacation "Away";',
      '}',
      'if header :contains "Subject" "receipts" {',
      '    fileinto "Receipts";',
      '}',
    ].join('\n');
    const managed = { name: 'managed', content: 'vacation "Away";', isActive: true };
    const work = { name: 'Work', content, isActive: false };
    const server = await openScripts([managed, work, old], ['include', 'vacation', 'envelope', 'fileinto']);
    fireEvent.click(screen.getByText('switch_on'));
    await waitFor(() => expect(server.active()).toBe('Work'));
    expect(server.writes()).toBe(0);
    expect(server.content()).toBe(content);
  });

  it('lets me look at an idle script before switching it on alongside the reply', async () => {
    const server = await openScripts([reply, old, { id: 'new', name: 'Work', content: generateScript([rule()]), isActive: false }]);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'new' } });
    await screen.findByText('ZRTEST');
    expect(server.writes()).toBe(0);
    fireEvent.click(screen.getByText('switch_on'));
    await waitFor(() => expect(server.active()).toBe('Work'));
    expect(parseScript(server.content()).includeVacation).toBe(true);
    expect(screen.queryByText('scripts_off')).toBeNull();
  });

  it('requires switching on an idle script before changing its rules', async () => {
    const work = { name: 'Work', content: generateScript([rule()]), isActive: false };
    const server = await openScripts([reply, work, old], ['vacation']);
    expect(screen.getByText('ZRTEST')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'ZRTEST' })).toBeNull();
    expect(screen.queryByTestId('filter-new-rule')).toBeNull();
    expect(screen.getByText('ZRTEST').closest('button')).toBeNull();
    fireEvent.click(screen.getByText('switch_on'));
    const question = await screen.findByRole('group', { name: /reply_off/ });
    expect(server.writes()).toBe(0);
    expect(server.active()).toBe('vacation');
    fireEvent.click(within(question).getByText('switch_on'));
    expect(await screen.findByRole('switch', { name: 'ZRTEST' })).toBeEnabled();
    expect(server.active()).toBe('Work');
  });

  it('asks before switching on a hand-written script that leaves the reply out', async () => {
    const server = await openScripts([reply, old, { ...old, name: 'Work' }]);
    fireEvent.click(screen.getByText('switch_on'));
    await screen.findByText(/sieve_editor.reply_off/);
    expect(server.active()).toBe('vacation');
    fireEvent.click(within(screen.getByRole('group', { name: /reply_off/ })).getByText('switch_on'));
    await waitFor(() => expect(server.active()).toBe('Old'));
  });

  it('keeps the reply on until a raw save without it is confirmed', async () => {
    const server = await openScripts([reply, old]);
    fireEvent.click(screen.getByText('open_sieve_editor'));
    fireEvent.change(screen.getByLabelText('script_content'), { target: { value: 'keep;' } });
    fireEvent.click(screen.getByText('save'));
    await screen.findByText('reply_off');
    expect(server.writes()).toBe(0);
    fireEvent.click(screen.getAllByRole('button', { name: 'save' }).at(-1)!);
    await waitFor(() => expect(server.content()).toBe('keep;'));
    expect(useFilterStore.getState().includeVacation).toBe(false);
  });

  it('asks before removing an inline reply in the raw editor', async () => {
    const server = await openScripts([{ ...old, content: 'require "vacation";\nvacation :days 2 "Away";', isActive: true }]);
    fireEvent.click(screen.getByText('open_sieve_editor'));
    fireEvent.change(screen.getByLabelText('script_content'), { target: { value: 'keep;' } });
    fireEvent.click(screen.getByText('save'));
    fireEvent.click(await screen.findByText('keep_editing'));
    expect(server.writes()).toBe(0);
  });

  it.each([
    ['unsupported metadata', '/* @metadata:begin\n{"version":99}\n@metadata:end */\nrequire ["include","envelope"];\n' +
      'if envelope :domain :is "from" "example.org" { include "vacation"; }'],
    ['supported metadata with a wrapped include', generateScript([], undefined, { includeVacation: true, extensions: ['include'] })
      .replace('require ["include"];', 'require ["include", "envelope"];')
      .replace('include :personal :optional "vacation";', 'if envelope :domain :is "from" "example.org" { include :personal :optional "vacation"; }')],
  ])('warns before removing a conditional reply instead of sending it to everyone (%s)', async (_label, content) => {
    const server = await openScripts([{ ...reply, isActive: false }, { ...old, content, isActive: true }]);
    fireEvent.click(screen.getByText('reset_to_visual'));
    await screen.findByText(/reset_reply_off/);
    expect(server.writes()).toBe(0);
    fireEvent.click(screen.getByText('confirm_reset'));
    await waitFor(() => expect(server.writes()).toBe(1));
    expect(server.content()).not.toContain('include');
  });

  it('keeps the server reply through a reset', async () => {
    const server = await openScripts([{ ...reply, isActive: false },
      { ...old, content: 'require "include";\ninclude "vacation";\n/* @metadata:begin\n{corrupt\n@metadata:end */', isActive: true }]);
    fireEvent.click(screen.getByText('reset_to_visual'));
    fireEvent.click(await screen.findByText('confirm_reset'));
    await waitFor(() => expect(server.writes()).toBe(1));
    expect(parseScript(server.content()).includeVacation).toBe(true);
  });

  it.each(['vacation "Away";', 'include "vacation";'])('warns before a reset drops a personal script running %s', async (content) => {
    const server = await openScripts([
      { ...reply, isActive: false },
      { ...old, name: 'my-ooo', content },
      { ...old, content: 'include :personal "my-ooo";\n/* @metadata:begin\n{corrupt\n@metadata:end */', isActive: true },
    ]);
    fireEvent.click(screen.getByText('reset_to_visual'));
    await screen.findByText(/reset_reply_off/);
    expect(server.writes()).toBe(0);
  });

  it('mentions a reply in the script itself before resetting it', async () => {
    const server = await openScripts([{ ...old, content: 'require "vacation";\nvacation "Away";\n/* @metadata:begin\n{corrupt\n@metadata:end */', isActive: true }]);
    fireEvent.click(screen.getByText('reset_to_visual'));
    await screen.findByText(/reset_reply_off/);
    expect(server.writes()).toBe(0);
  });
});
