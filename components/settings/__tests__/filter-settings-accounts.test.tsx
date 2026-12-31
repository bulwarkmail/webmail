import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import type { Mailbox, SharedAccount } from '@/lib/jmap/types';
import { mockSieveAccount, STALWART_VACATION_SCRIPT } from '@/lib/filters/__tests__/sieve-mock';
import { generateScript } from '@/lib/sieve/generator';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useFilterStore } from '@/stores/filter-store';
import { useManagedAccountStore } from '@/stores/managed-account-store';
import { useSettingsStore } from '@/stores/settings-store';
import { FilterSettings } from '../filter-settings';

// Settings > Filters with shared accounts, and removing a script (#2134): the
// real page, dialogs and filter store against an in-memory Sieve server.

const toastError = vi.hoisted(() => vi.fn());
vi.mock('@/stores/toast-store', () => ({ toast: { error: toastError, success: vi.fn(), info: vi.fn() } }));

const rule = (name: string): FilterRule => ({
  id: name,
  name,
  enabled: true,
  matchType: 'all',
  conditions: [{ field: 'from', comparator: 'contains', value: '@' }],
  actions: [{ type: 'star' }],
  stopProcessing: false,
});

const account = (id: string, name: string, sieve = true): SharedAccount => ({
  id, name, isPrimary: id === 'own', capabilities: { mail: true, sieve, calendars: false, contacts: false, filenode: false },
});

const initial = {
  auth: useAuthStore.getState(),
  email: useEmailStore.getState(),
  filter: useFilterStore.getState(),
  settings: useSettingsStore.getState(),
};

type Scripts = Parameters<typeof mockSieveAccount>[1];

/** One login that reaches the scripts of its own account and of a group's. */
function openPage(own: Scripts, group: Scripts = [], shared: SharedAccount[] = [], options: {
  billing?: Scripts;
  getMailboxes?: (id: string) => Promise<Mailbox[]>;
} = {}) {
  const servers = { own: mockSieveAccount('own', own), group: mockSieveAccount('group', group), billing: mockSieveAccount('billing', options.billing) };
  const accounts = [account('own', 'me@example.com'), ...shared];
  const serverOf = (id?: string) => servers[id as keyof typeof servers].client;
  const client = {
    getSieveAccountId: () => 'own',
    getSharedAccounts: () => accounts,
    getSieveAccounts: () => accounts.filter((a) => a.capabilities.sieve),
    getMailboxes: options.getMailboxes ?? (async () => []),
    getVacationResponse: async () => ({ isEnabled: false }),
    getSieveCapabilities: (id: string) => serverOf(id).getSieveCapabilities(id),
    getSieveScripts: (id: string) => serverOf(id).getSieveScripts(id),
    getSieveScriptContent: (blob: string, id: string) => serverOf(id).getSieveScriptContent(blob, id),
    updateSieveScript: (script: string, content: string, on: boolean, id: string) => serverOf(id).updateSieveScript(script, content, on, id),
    deleteSieveScript: (script: string, id: string) => serverOf(id).deleteSieveScript(script, id),
    activateSieveScript: (script: string, id: string) => serverOf(id).activateSieveScript(script, id),
    deactivateSieveScript: (id: string) => serverOf(id).deactivateSieveScript(id),
  };
  useAuthStore.setState({ client: client as never });
  render(<FilterSettings />);
  return servers;
}

beforeEach(() => {
  toastError.mockClear();
  useEmailStore.setState({ fetchMailboxes: vi.fn(async () => {}) as never });
  useFilterStore.getState().clearState();
  useFilterStore.setState({ isSupported: true });
  useSettingsStore.setState({ showAdvancedSettings: true });
});

afterEach(() => {
  cleanup();
  useManagedAccountStore.getState().setManagedAccount(null);
  useAuthStore.setState(initial.auth, true);
  useEmailStore.setState(initial.email, true);
  useFilterStore.setState(initial.filter, true);
  useSettingsStore.setState(initial.settings, true);
});

describe('the account on the Filters page', () => {
  const accountSelect = () => screen.queryByRole('combobox', { name: 'tabs.account' });

  it('switches to the rules of a shared account and back, and keeps the focus', async () => {
    openPage(
      [{ name: 'filters', content: generateScript([rule('Mine')]), isActive: true }],
      [{ name: 'filters', content: generateScript([rule('Theirs')]), isActive: true }],
      [account('group', 'team@example.com'), account('files', 'files@example.com', false)],
    );
    expect(await screen.findByText('Mine')).toBeInTheDocument();
    const select = accountSelect()!;
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['me@example.com', 'team@example.com']);

    select.focus();
    fireEvent.change(select, { target: { value: 'group' } });
    expect(await screen.findByText('Theirs')).toBeInTheDocument();
    expect(screen.queryByText('Mine')).toBeNull();
    expect(useManagedAccountStore.getState().managedAccount?.name).toBe('team@example.com');
    expect(select).toHaveFocus();

    fireEvent.change(select, { target: { value: 'own' } });
    expect(await screen.findByText('Mine')).toBeInTheDocument();
    expect(useManagedAccountStore.getState().managedAccountId).toBeNull();
  });

  it('closes the reset question when another account is selected', async () => {
    const script = { name: 'custom', content: '/* @metadata:begin\n{corrupt\n@metadata:end */\nkeep;', isActive: true };
    const { own, group } = openPage([script], [script], [account('group', 'Team')]);
    fireEvent.click(await screen.findByText('reset_to_visual'));
    await screen.findByText('confirm_reset');
    fireEvent.change(accountSelect()!, { target: { value: 'group' } });
    await waitFor(() => expect(useFilterStore.getState().loadedFrom?.accountId).toBe('group'));
    expect(screen.queryByText('confirm_reset')).toBeNull();
    expect(screen.getByText('reset_to_visual')).toBeInTheDocument();
    expect(own.writes() + group.writes()).toBe(0);
  });

  it('offers only the selected folders while switching between shared accounts', async () => {
    const team = [{ name: 'filters', content: generateScript([rule('Team rule')]), isActive: true }];
    const billing = [{ name: 'filters', content: generateScript([rule('Billing rule')]), isActive: true }];
    const folder = (id: string) => ({ id, name: id, sortOrder: 1, myRights: { mayAddItems: true } }) as Mailbox;
    let loaded!: (folders: Mailbox[]) => void;
    const pending = new Promise<Mailbox[]>(resolve => { loaded = resolve; });
    const servers = openPage([], team, [account('group', 'Team'), account('billing', 'Billing')], {
      billing, getMailboxes: async id => id === 'group' ? [folder('TeamFolder')] : pending,
    });
    fireEvent.change(accountSelect()!, { target: { value: 'group' } });
    await screen.findByText('Team rule');
    fireEvent.change(accountSelect()!, { target: { value: 'billing' } });
    await screen.findByText('Billing rule');
    fireEvent.click(screen.getByTestId('filter-new-rule'));
    fireEvent.click(document.querySelector<HTMLElement>('[data-intent="move"]')!);
    fireEvent.change(screen.getByPlaceholderText('filter_value_placeholder'), { target: { value: 'invoice' } });
    fireEvent.click(screen.getByRole('button', { name: 'move_to_folder' }));
    expect(screen.queryByTestId('rule-folder:TeamFolder')).toBeNull();
    await act(async () => loaded([folder('Invoices')]));
    fireEvent.click(await screen.findByTestId('rule-folder:Invoices'));
    fireEvent.click(screen.getByRole('button', { name: 'save' }));
    await waitFor(() => expect(servers.billing.content()).toContain('fileinto :mailboxid "Invoices"'));
    expect(servers.group.writes()).toBe(0);
  });

  it.each([
    ['missing', []],
    ['owned by another account', [{ id: 'old', name: 'Other', accountId: 'billing' } as Mailbox]],
  ] as const)('refuses a shared rule when the target folder is %s', async (_reason, folders) => {
    const stale = { ...rule('Moved'), actions: [{ type: 'copy' as const, mailboxId: 'old', value: 'Other' }] };
    const team = [{ name: 'filters', content: generateScript([stale]), isActive: true }];
    const { group } = openPage([], team, [account('group', 'Team')], { getMailboxes: async () => [...folders] });
    fireEvent.change(accountSelect()!, { target: { value: 'group' } });
    fireEvent.click(await screen.findByText('Moved'));
    fireEvent.click(screen.getByRole('button', { name: 'save' }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('filters_save_failed', 'validation_action_folder'));
    expect(group.writes()).toBe(0);
  });

  it('is not shown without a shared account that has filters', async () => {
    openPage([{ name: 'filters', content: generateScript([rule('Mine')]), isActive: true }], [], [account('files', 'files@example.com', false)]);
    expect(await screen.findByText('Mine')).toBeInTheDocument();
    expect(accountSelect()).toBeNull();
  });
});

describe('saving an empty script in the raw editor', () => {
  const handWritten = '/* @metadata:begin\n{corrupt\n@metadata:end */\nkeep;\n';

  async function emptyEditor() {
    fireEvent.click(await screen.findByText('open_sieve_editor'));
    fireEvent.change(screen.getByLabelText('script_content'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'save' }));
  }

  async function saveEmpty() {
    await emptyEditor();
    fireEvent.click(await screen.findByText('filters.confirm_reset'));
  }

  it('asks before deleting a hand-written script and lets me keep editing', async () => {
    const { own } = openPage([{ name: 'custom', content: handWritten, isActive: true }]);
    await emptyEditor();
    fireEvent.click(await screen.findByText('keep_editing'));
    expect(own.active()).toBe('custom');
    expect(own.writes()).toBe(0);
    expect(screen.getByLabelText('script_content')).toHaveValue('');
  });

  it('refuses to delete a script edited elsewhere while the question is open', async () => {
    const { own } = openPage([{ name: 'custom', content: handWritten, isActive: true }]);
    await emptyEditor();
    own.put('custom', 'discard;');
    fireEvent.click(await screen.findByText('filters.confirm_reset'));
    await screen.findByText('changed');
    expect(own.content()).toBe('discard;');
    expect(own.writes()).toBe(0);
  });

  it('refuses to delete a different active script with the same content', async () => {
    const { own } = openPage([{ name: 'custom', content: handWritten, isActive: true }]);
    await emptyEditor();
    const next = own.put('other', handWritten);
    await own.client.activateSieveScript(next.id, 'own');
    fireEvent.click(await screen.findByText('filters.confirm_reset'));
    await screen.findByText('changed');
    expect(own.active()).toBe('other');
    expect(own.writes()).toBe(0);
  });

  it('leaves a newly activated script alone when a deletion fails', async () => {
    const { own } = openPage([{ name: 'custom', content: handWritten, isActive: true }]);
    own.client.deleteSieveScript.mockImplementationOnce(async () => {
      const next = own.put('other', 'keep;');
      await own.client.activateSieveScript(next.id, 'own');
      throw new Error('forbidden');
    });
    await saveEmpty();
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(own.active()).toBe('other');
  });

  it('warns when removing a vacation command written by hand', async () => {
    const content = handWritten + 'vacation "Away";';
    openPage([{ name: 'custom', content, isActive: true }]);
    await emptyEditor();
    expect(await screen.findByText(/filters.reset_reply_off/)).toBeInTheDocument();
  });

  it('warns when removing an include that runs a hand-written reply', async () => {
    openPage([
      { name: 'custom', content: handWritten + 'include "away";', isActive: true },
      { name: 'away', content: 'vacation "Away";', isActive: false },
    ]);
    await emptyEditor();
    expect(await screen.findByText(/filters.reset_reply_off/)).toBeInTheDocument();
  });

  it.each(['vacation "Manual away";', 'include :personal "my-ooo";'])('warns about %s alongside an idle managed include', async command => {
    const content = handWritten + 'include :personal :optional "managed";\n' + command;
    const { own } = openPage([
      { name: 'custom', content, isActive: true },
      { name: 'managed', content: '# Server rules', isActive: false },
      { name: 'my-ooo', content: 'vacation "Away";', isActive: false },
    ]);
    await emptyEditor();
    expect(await screen.findByText(/filters.reset_reply_off/)).toBeInTheDocument();
    expect(own.writes()).toBe(0);
  });

  it('keeps the extensions needed by the server rules after removing the user rules', async () => {
    const serverRules = 'redirect :copy "archive@example.org";';
    const content = generateScript([rule('Mine')], undefined, { serverRules, externalRequires: ['copy'] });
    const { own } = openPage([{ name: 'filters', content, isActive: true }]);
    await screen.findByText('Mine');
    await act(async () => useFilterStore.getState().removeScript(useAuthStore.getState().client!));
    expect(own.content()).toContain(serverRules);
    expect(own.content()).toMatch(/require .*"copy"/);
    expect(own.content()).not.toContain('Mine');
  });

  it('deletes an idle reply without starting it', async () => {
    const { own } = openPage([{ name: 'work', content: 'require "vacation";\nvacation "Away";', isActive: false }]);
    await saveEmpty();
    await waitFor(() => expect(own.writes()).toBe(1));
    expect(own.active()).toBeNull();
    expect(own.scripts).toHaveLength(0);
  });

  it('refuses to delete an idle script that became active', async () => {
    const { own } = openPage([{ name: 'work', content: handWritten, isActive: false }]);
    await screen.findByText('open_sieve_editor');
    await emptyEditor();
    own.scripts[0].isActive = true;
    fireEvent.click(await screen.findByText('filters.confirm_reset'));
    await screen.findByText('changed');
    expect(own.active()).toBe('work');
    expect(own.writes()).toBe(0);
  });

  it('leaves a separate automatic reply active when deleting an idle script', async () => {
    const { own } = openPage([
      { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: true },
      { name: 'custom', content: handWritten, isActive: false },
    ]);
    await screen.findByText('open_sieve_editor');
    await act(async () => useFilterStore.getState().removeScript(useAuthStore.getState().client!));
    expect(own.scripts.map(s => s.name)).toEqual(['vacation']);
    expect(own.active()).toBe('vacation');
  });

  it('refuses a change between reading the script and deleting it', async () => {
    const { own } = openPage([{ name: 'custom', content: handWritten, isActive: true }]);
    await screen.findByText('open_sieve_editor');
    own.put('custom', 'discard;');
    await act(async () => {
      await expect(useFilterStore.getState().removeScript(useAuthStore.getState().client!)).rejects.toMatchObject({ name: 'FiltersChangedError' });
    });
    expect(own.active()).toBe('custom');
    expect(own.writes()).toBe(0);
  });

  it('removes the active script', async () => {
    const { own } = openPage([{ name: 'custom', content: handWritten, isActive: true }]);
    await saveEmpty();
    await waitFor(() => expect(own.scripts).toHaveLength(0));
    expect(await screen.findByText('no_rules')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(toastError).not.toHaveBeenCalled();
  });

  it('switches the script on again when the server refuses to delete it', async () => {
    const { own } = openPage([{ name: 'custom', content: handWritten, isActive: true }]);
    own.client.deleteSieveScript.mockRejectedValueOnce(new Error('forbidden'));
    await saveEmpty();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('filters_save_failed'));
    expect(own.active()).toBe('custom');
    // What was typed stays open.
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('keeps the auto-reply that the script includes, without the rules', async () => {
    const { own } = openPage([
      { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
      { name: 'filters', content: generateScript([rule('Mine')], undefined, { includeVacation: true, extensions: ['include'] }), isActive: true },
    ]);
    await screen.findByText('Mine');
    await saveEmpty();
    await waitFor(() => expect(own.content('filters')).not.toContain('Mine'));
    expect(own.active()).toBe('filters');
    expect(own.content('filters')).toMatch(/include[^;]*"vacation"/);
  });

  it('keeps the auto-reply written in the script itself, without the rules', async () => {
    const { own } = openPage([
      { name: 'filters', content: generateScript([rule('Mine')], { isEnabled: true, subject: 'Away', textBody: 'Back on Monday' }), isActive: true },
    ]);
    await screen.findByText('Mine');
    await saveEmpty();
    await waitFor(() => expect(own.content('filters')).not.toContain('Mine'));
    expect(own.active()).toBe('filters');
    expect(own.content('filters')).toContain('vacation :subject "Away" "Back on Monday";');
  });

  describe('when another account is picked before the server answers', () => {
    const team = [{ name: 'filters', content: generateScript([rule('Theirs')]), isActive: true }];

    async function pickTeam() {
      fireEvent.change(screen.getByLabelText('tabs.account'), { target: { value: 'group' } });
      expect(await screen.findByText('Theirs')).toBeInTheDocument();
    }

    it('stays on that account once the script is removed', async () => {
      const { own } = openPage([{ name: 'custom', content: handWritten, isActive: true }], team, [account('group', 'team@example.com')]);
      let answer!: () => void;
      const remove = own.client.deleteSieveScript.getMockImplementation()!;
      own.client.deleteSieveScript.mockImplementationOnce(async (...args) => {
        await new Promise<void>((resolve) => { answer = resolve; });
        return remove(...args);
      });
      await saveEmpty();
      await waitFor(() => expect(own.client.deleteSieveScript).toHaveBeenCalled());
      await pickTeam();
      answer();
      await waitFor(() => expect(useFilterStore.getState().isSaving).toBe(false));
      expect(own.scripts).toHaveLength(0);
      expect(useFilterStore.getState().selectedAccountId).toBe('group');
      expect(screen.getByText('Theirs')).toBeInTheDocument();
    });

    it('does not show the old rules there when the server refuses', async () => {
      const { own } = openPage([
        { name: 'filters', content: generateScript([rule('Mine')], { isEnabled: true, subject: 'Away', textBody: 'Back on Monday' }), isActive: true },
      ], team, [account('group', 'team@example.com')]);
      await screen.findByText('Mine');
      let refuse!: (error: Error) => void;
      own.client.updateSieveScript.mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
      await saveEmpty();
      await waitFor(() => expect(own.client.updateSieveScript).toHaveBeenCalled());
      await pickTeam();
      refuse(new Error('forbidden'));
      await waitFor(() => expect(toastError).toHaveBeenCalledWith('filters_save_failed'));
      expect(useFilterStore.getState().rules.map((r) => r.name)).toEqual(['Theirs']);
    });
  });

  it('cannot save when there was no script to begin with', async () => {
    openPage([]);
    fireEvent.click(await screen.findByText('open_sieve_editor'));
    expect(screen.getByRole('button', { name: 'save' })).toBeDisabled();
  });
});
