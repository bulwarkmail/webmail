import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { FilterAction, FilterRule } from '@/lib/jmap/sieve-types';
import type { SieveCapabilities } from '@/lib/jmap/core/sieve';
import { parseScript } from '@/lib/sieve/parser';
import { setKnownPlugins } from '@/lib/plugin-sandbox/known-plugins';
import type { PluginSection } from '@/lib/sieve/plugin-sections';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useFilterStore } from '@/stores/filter-store';
import { useSettingsStore } from '@/stores/settings-store';
import { FilterSettings } from '../filter-settings';
import { RuleEditor } from '@/components/filters/rule-editor';

// Settings > Filters, the real page, rule dialog, filter store and script
// generator; only the server write is caught.

vi.mock('@/stores/toast-store', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));


describe('the filters page while things happen in the background', () => {
  // The real settings page and its dialogs, against what happens in the
  // background while the user types: the connection check every 30 seconds,
  // a mailbox refresh, and a reload of the filters (another device changed
  // the script).

  const CAPABILITIES: SieveCapabilities = {
    implementation: 'Stalwart',
    maxSizeScript: 102400,
    sieveExtensions: ['fileinto', 'mailbox', 'imap4flags', 'copy'],
    notificationMethods: [],
    externalLists: [],
    maxNumberRedirects: 1,
  };

  const initial = {
    auth: useAuthStore.getState(),
    email: useEmailStore.getState(),
    filter: useFilterStore.getState(),
    settings: useSettingsStore.getState(),
  };

  beforeEach(() => {
    useAuthStore.setState({ client: { updateSieveScript: vi.fn(async () => {}), getSieveAccountId: () => 'primary' } as never });
    useEmailStore.setState({ fetchMailboxes: vi.fn(async () => {}) as never });
    useFilterStore.setState({
      rules: [],
      isSupported: true,
      isLoading: false,
      error: null,
      isOpaque: false,
      activeScriptId: 'script-1',
      selectedAccountId: 'primary',
      sieveCapabilities: CAPABILITIES,
      selectAccount: vi.fn(async () => {}),
    });
  });

  afterEach(() => {
    useAuthStore.setState(initial.auth, true);
    useEmailStore.setState(initial.email, true);
    useFilterStore.setState(initial.filter, true);
    useSettingsStore.setState(initial.settings, true);
  });

  function typeNewRule() {
    render(<FilterSettings />);
    fireEvent.click(screen.getByText('add_rule'));
    fireEvent.click(document.querySelector<HTMLElement>('[data-intent="star"]')!);
    const name = screen.getByLabelText('rule_name');
    name.focus();
    fireEvent.change(name, { target: { value: 'News' } });
    return name;
  }

  describe('typing in a dialog on the filter page while things happen in the background', () => {
    it('keeps the focus in the rule name through the connection check', () => {
      const name = typeNewRule();
      // What the ping every 30 seconds does: it sets the connection state again.
      act(() => useAuthStore.setState({ connectionLost: false }));
      expect(document.activeElement).toBe(name);
    });

    it('keeps the focus in the rule name through a mailbox refresh', () => {
      const name = typeNewRule();
      act(() => useEmailStore.setState({ mailboxes: [] }));
      expect(document.activeElement).toBe(name);
    });

    it('keeps the focus in the Sieve editor through the connection check', () => {
      // The raw editor is an advanced tool (settings-13).
      useSettingsStore.setState({ showAdvancedSettings: true });
      render(<FilterSettings />);
      fireEvent.click(screen.getByTestId('filter-raw-editor'));
      const script = screen.getByLabelText('script_content');
      script.focus();
      act(() => useAuthStore.setState({ connectionLost: false }));
      expect(document.activeElement).toBe(script);
    });

    it('keeps the rule dialog and what was typed through a reload of the filters', () => {
      typeNewRule();
      act(() => useFilterStore.setState({ isLoading: true }));
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      act(() => useFilterStore.setState({ isLoading: false }));
      expect(screen.getByLabelText('rule_name')).toHaveValue('News');
    });

    it('keeps the Sieve editor and what was typed through a reload of the filters', () => {
      useSettingsStore.setState({ showAdvancedSettings: true });
      render(<FilterSettings />);
      fireEvent.click(screen.getByTestId('filter-raw-editor'));
      fireEvent.change(screen.getByLabelText('script_content'), { target: { value: 'keep;' } });
      act(() => useFilterStore.setState({ isLoading: true }));
      act(() => useFilterStore.setState({ isLoading: false }));
      expect(screen.getByLabelText('script_content')).toHaveValue('keep;');
    });

    it('keeps the rule dialog through a reload that fails', () => {
      typeNewRule();
      act(() => useFilterStore.setState({ error: 'offline' }));
      expect(screen.getByLabelText('rule_name')).toHaveValue('News');
    });

    it('still shows the loading state when no dialog is open', () => {
      render(<FilterSettings />);
      act(() => useFilterStore.setState({ isLoading: true }));
      expect(screen.getByText('loading')).toBeInTheDocument();
    });
  });
});

describe('the redirect limit on the filters page', () => {
  // The redirect limit on the settings page: the real page and rule dialog,
  // with a server that allows one redirect per message, as Stalwart does.

  const CAPABILITIES: SieveCapabilities = {
    implementation: 'Stalwart',
    maxSizeScript: 102400,
    sieveExtensions: ['fileinto', 'mailbox', 'imap4flags', 'copy'],
    notificationMethods: [],
    externalLists: [],
    maxNumberRedirects: 1,
  };

  const forward: FilterAction = { type: 'forward', value: 'colleague@example.com' };
  const rule = (id: string, name: string, actions: FilterAction[], stopProcessing: boolean): FilterRule => ({
    id,
    name,
    enabled: true,
    matchType: 'all',
    conditions: [{ field: 'from', comparator: 'contains', value: 'reports@vendor.example' }],
    actions,
    stopProcessing,
  });
  // Forwards to a colleague, deletes silently, and stops processing.
  const vendor = (stops = true) => rule('vendor', 'Vendor reports', [forward, { type: 'discard' }], stops);
  const everyoneElse = rule('rest', 'Everyone else', [{ type: 'forward', value: 'office@example.com' }], false);

  const initial = {
    auth: useAuthStore.getState(),
    email: useEmailStore.getState(),
    filter: useFilterStore.getState(),
  };

  beforeEach(() => {
    useAuthStore.setState({ client: { updateSieveScript: vi.fn(async () => {}), getSieveAccountId: () => 'primary' } as never });
    useEmailStore.setState({ fetchMailboxes: vi.fn(async () => {}) as never });
  });

  afterEach(() => {
    useAuthStore.setState(initial.auth, true);
    useEmailStore.setState(initial.email, true);
    useFilterStore.setState(initial.filter, true);
  });

  function openSettings(rules: FilterRule[]) {
    useFilterStore.setState({
      rules,
      isSupported: true,
      isLoading: false,
      isOpaque: false,
      activeScriptId: 'script-1',
      selectedAccountId: 'primary',
      sieveCapabilities: CAPABILITIES,
      selectAccount: vi.fn(async () => {}),
    });
    render(<FilterSettings />);
  }

  /** Forwarding among what a new rule can start from. */
  const forwardOffered = () => !!document.querySelector('[data-intent="forward"]');
  /** Forwarding under "Add an action" in the editor. */
  const forwardOption = (dialog: ReturnType<typeof within>) =>
    [...(dialog.getByLabelText('add_action') as HTMLSelectElement).options].find((o) => o.value === 'forward')!;
  const moreOptions = (dialog: ReturnType<typeof within>) => fireEvent.click(dialog.getByRole('button', { name: 'more_options' }));

  describe('the redirect limit on the settings page', () => {
    it('offers forwarding in a new rule below one that forwards and stops', () => {
      openSettings([vendor()]);
      fireEvent.click(screen.getByText('add_rule'));
      expect(forwardOffered()).toBe(true);
      expect(screen.queryByText('forward_limit')).toBeNull();
    });

    it('keeps forwarding locked below a rule that forwards and lets messages go on', () => {
      openSettings([vendor(false)]);
      fireEvent.click(screen.getByText('add_rule'));
      expect(forwardOffered()).toBe(false);
      fireEvent.click(document.querySelector<HTMLElement>('[data-intent="other"]')!);
      expect(forwardOption(within(screen.getByRole('dialog'))).disabled).toBe(true);
    });

    it('says so in the list when the order lets one message collect too many', () => {
      openSettings([everyoneElse, vendor()]);
      expect(screen.getByText('forward_limit')).toBeInTheDocument();
    });

    it('says nothing in the list when the rule that stops comes first', () => {
      openSettings([vendor(), everyoneElse]);
      expect(screen.queryByText('forward_limit')).toBeNull();
    });

    it('says so in the list once a rule is switched on that lets one message collect too many', async () => {
      openSettings([{ ...everyoneElse, enabled: false }, vendor()]);
      expect(screen.queryByText('forward_limit')).toBeNull();
      fireEvent.click(within(screen.getByRole('list', { name: 'rule_list' })).getAllByRole('switch')[0]);
      // Saved, not put back.
      await waitFor(() => expect(useFilterStore.getState().rawScript).toContain('redirect "office@example.com"'));
      expect(screen.getByText('forward_limit')).toBeInTheDocument();
    });

    it('says so in the list once a rule is moved where one message collects too many', async () => {
      openSettings([vendor(), everyoneElse]);
      expect(screen.queryByText('forward_limit')).toBeNull();
      const [vendorRow, restRow] = within(screen.getByRole('list', { name: 'rule_list' })).getAllByRole('listitem');
      const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
      fireEvent.dragStart(restRow, { dataTransfer });
      fireEvent.dragOver(vendorRow, { dataTransfer });
      fireEvent.drop(vendorRow, { dataTransfer });
      await waitFor(() => expect(useFilterStore.getState().rawScript).toMatch(/# Rule: Everyone else[\s\S]*# Rule: Vendor reports/));
      expect(screen.getByText('forward_limit')).toBeInTheDocument();
    });

    it('counts the forward of an edited rule once', () => {
      openSettings([vendor(), everyoneElse]);
      fireEvent.click(screen.getByText('Everyone else'));
      const dialog = within(screen.getByRole('dialog'));
      expect(dialog.queryByText('forward_limit')).toBeNull();
    });

    it('does not count a forward behind a Stop action', () => {
      const office: FilterAction = { type: 'forward', value: 'office@example.com' };
      openSettings([rule('cut', 'Cut short', [forward, { type: 'stop' }, office], false)]);
      fireEvent.click(screen.getByText('Cut short'));
      expect(within(screen.getByRole('dialog')).queryByText('forward_limit')).toBeNull();
    });

    it('puts a new rule above the rules managed elsewhere', () => {
      const archive: FilterAction = { type: 'forward', value: 'archive@example.org' };
      openSettings([{ ...rule('ext', 'Managed elsewhere', [archive], true), origin: 'external' }]);
      fireEvent.click(screen.getByText('add_rule'));
      // A message the new rule matches still reaches the one below it ...
      expect(forwardOffered()).toBe(false);
      fireEvent.click(document.querySelector<HTMLElement>('[data-intent="other"]')!);
      const dialog = within(screen.getByRole('dialog'));
      expect(forwardOption(dialog).disabled).toBe(true);
      // ... unless the new rule stops.
      moreOptions(dialog);
      fireEvent.click(dialog.getByLabelText('continue_rules'));
      expect(forwardOption(dialog).disabled).toBe(false);
    });

    it('warns in the dialog once the rule above stops no more', () => {
      openSettings([vendor(), everyoneElse]);
      fireEvent.click(screen.getByText('Vendor reports'));
      const dialog = within(screen.getByRole('dialog'));
      expect(dialog.queryByText('forward_limit')).toBeNull();
      // Without its stop, a vendor report also reaches the rule below.
      moreOptions(dialog);
      fireEvent.click(dialog.getByLabelText('continue_rules'));
      expect(dialog.getByText('forward_limit')).toBeInTheDocument();
    });
  });

  describe('a long list of rules (#2132)', () => {
    const settings = useSettingsStore.getState();
    // The raw editor is an advanced tool (settings-13).
    beforeEach(() => useSettingsStore.setState({ showAdvancedSettings: true }));
    afterEach(() => useSettingsStore.setState(settings, true));

    it('has the Sieve editor above the rules, not below them', () => {
      openSettings([vendor(), everyoneElse]);
      const list = screen.getByRole('list', { name: 'rule_list' });
      expect(screen.getByTestId('filter-raw-editor').compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('moves a rule to the bottom in one step and saves the new order', async () => {
      openSettings([vendor(), rule('news', 'Newsletters', [{ type: 'discard' }], false), everyoneElse]);
      const [vendorRow] = within(screen.getByRole('list', { name: 'rule_list' })).getAllByRole('listitem');
      fireEvent.click(within(vendorRow).getByTestId('move-bottom'));
      await waitFor(() => expect(useFilterStore.getState().rawScript).toMatch(/# Rule: Newsletters[\s\S]*# Rule: Everyone else[\s\S]*# Rule: Vendor reports/));
    });
  });
});

describe('plugin sections in the filters script', () => {
  // A plugin section is kept in the filters script on every save, out of the
  // rule list. One whose plugin isn't installed in this browser has nobody to
  // update or remove it, and it still runs on the user's mail: the filters page
  // shows it as one row that can be removed.

  const SECTION: PluginSection = {
    id: 'nextcloud-sync',
    text: ['# BEGIN nextcloud-sync (managed by someone)', 'redirect "x@example.org";', '# END nextcloud-sync'].join('\n'),
    requires: [],
  };

  const initial = {
    auth: useAuthStore.getState(),
    email: useEmailStore.getState(),
    filter: useFilterStore.getState(),
  };

  let saved: PluginSection[][] = [];

  beforeEach(() => {
    saved = [];
    useAuthStore.setState({ client: { getSieveAccountId: () => 'primary' } as never });
    useEmailStore.setState({ fetchMailboxes: vi.fn(async () => {}) as never });
  });

  afterEach(() => {
    useAuthStore.setState(initial.auth, true);
    useEmailStore.setState(initial.email, true);
    useFilterStore.setState(initial.filter, true);
    setKnownPlugins([], false);
  });

  function openSettings(sections: PluginSection[]) {
    useFilterStore.setState({
      rules: [],
      serverRules: '',
      pluginSections: sections,
      isSupported: true,
      isLoading: false,
      isOpaque: false,
      activeScriptId: 'script-1',
      selectedAccountId: 'primary',
      selectAccount: vi.fn(async () => {}),
      saveFilters: vi.fn(async () => { saved.push(useFilterStore.getState().pluginSections); }),
    });
    render(<FilterSettings />);
  }

  describe('plugin sections on the filters page', () => {
    it('shows a section whose plugin is not installed here, with its script', () => {
      setKnownPlugins([], true);
      openSettings([SECTION]);
      const row = screen.getByTestId('plugin-section');
      expect(row).toHaveAttribute('data-section-id', 'nextcloud-sync');
      expect(screen.queryByText('no_rules')).toBeNull();
      fireEvent.click(within(row).getByText('section_description'));
      expect(screen.getByTestId('filter-script-view')).toHaveTextContent('redirect "x@example.org";');
    });

    it('removes it with the next save', async () => {
      setKnownPlugins([], true);
      openSettings([SECTION]);
      fireEvent.click(within(screen.getByTestId('plugin-section')).getByRole('button', { name: 'section_remove' }));
      await waitFor(() => expect(saved).toHaveLength(1));
      expect(saved[0]).toEqual([]);
      await waitFor(() => expect(screen.queryByTestId('plugin-section')).toBeNull());
    });

    it('leaves the section of an installed plugin to that plugin', () => {
      setKnownPlugins([{ id: 'nextcloud-sync' } as never], true);
      openSettings([SECTION]);
      expect(screen.queryByTestId('plugin-section')).toBeNull();
    });

    it('waits for the complete plugin list before calling a section a stray', () => {
      setKnownPlugins([], false);
      openSettings([SECTION]);
      expect(screen.queryByTestId('plugin-section')).toBeNull();
    });
  });
});

describe('server rules in the filters script', () => {
  // The server rules region is kept out of the rule list, but whatever it holds
  // runs on the user's mail: the filters page shows it, read-only.

  const SCRIPT = [
    'require ["include", "copy"];',
    '',
    '# --- Server rules (managed outside Bulwark) ---',
    'include :personal :optional "host-rules";',
    'redirect :copy "archive@host.example";',
    '# --- End of server rules ---',
    '',
  ].join('\n');

  const initial = {
    auth: useAuthStore.getState(),
    email: useEmailStore.getState(),
    filter: useFilterStore.getState(),
  };

  beforeEach(() => {
    useAuthStore.setState({ client: { updateSieveScript: vi.fn(async () => {}), getSieveAccountId: () => 'primary' } as never });
    useEmailStore.setState({ fetchMailboxes: vi.fn(async () => {}) as never });
  });

  afterEach(() => {
    useAuthStore.setState(initial.auth, true);
    useEmailStore.setState(initial.email, true);
    useFilterStore.setState(initial.filter, true);
  });

  function openSettings(serverRules: string) {
    useFilterStore.setState({
      rules: [],
      serverRules,
      isSupported: true,
      isLoading: false,
      isOpaque: false,
      activeScriptId: 'script-1',
      selectedAccountId: 'primary',
      selectAccount: vi.fn(async () => {}),
    });
    render(<FilterSettings />);
  }

  describe('server rules on the filters page', () => {
    it('shows what the region runs, including a forward', () => {
      const parsed = parseScript(SCRIPT);
      expect(parsed.rules).toEqual([]);
      openSettings(parsed.serverRules ?? '');
      const row = screen.getByTestId('server-rules');
      expect(row).toHaveTextContent('server_rules');
      // The script itself opens on demand, read-only.
      fireEvent.click(within(row).getByRole('button', { name: 'show_script' }));
      const view = screen.getByTestId('filter-script-view');
      expect(view).toHaveTextContent('redirect :copy "archive@host.example";');
      expect(view).toHaveTextContent('include :personal :optional "host-rules";');
      expect(within(view).queryByRole('button', { name: 'open_sieve_editor' })).toBeNull();
    });

    it('shows nothing without a region', () => {
      openSettings('');
      expect(screen.queryByTestId('server-rules')).toBeNull();
    });
  });
});

describe('a rule saved without a name', () => {
  // A rule saved without a name is named after its own sentence ("From a → Star
  // message"). The list reads the same sentence from the rule, so it shows it
  // once, and the editor leaves the name empty so it follows the next change.

  const initial = {
    auth: useAuthStore.getState(),
    email: useEmailStore.getState(),
    filter: useFilterStore.getState(),
  };

  const rule = (id: string, name: string): FilterRule => ({
    id, name, enabled: true, matchType: 'all', stopProcessing: false,
    conditions: [{ field: 'from', comparator: 'contains', value: 'news@acme.example' }],
    actions: [{ type: 'star' }],
  });

  beforeEach(() => {
    useAuthStore.setState({ client: { updateSieveScript: vi.fn(async () => {}), getSieveAccountId: () => 'primary' } as never });
    useEmailStore.setState({ fetchMailboxes: vi.fn(async () => {}) as never });
  });

  afterEach(() => {
    useAuthStore.setState(initial.auth, true);
    useEmailStore.setState(initial.email, true);
    useFilterStore.setState(initial.filter, true);
  });

  describe('a rule nobody named', () => {
    it('shows its sentence once in the list, a named rule shows both', () => {
      useFilterStore.setState({
        rules: [rule('auto', 'condition_fields.from news@acme.example → Star message'), rule('named', 'Acme news')],
        isSupported: true, isLoading: false, isOpaque: false, activeScriptId: 'script-1',
        selectedAccountId: 'primary', selectAccount: vi.fn(async () => {}),
      });
      render(<FilterSettings />);
      const [auto, named] = screen.getAllByTestId('filter-rule');
      expect(within(auto).queryByText('condition_fields.from news@acme.example → Star message')).toBeNull();
      expect(within(auto).getByTestId('rule-summary')).toHaveClass('text-foreground');
      expect(within(named).getByText('Acme news')).toBeInTheDocument();
      expect(within(named).getByTestId('rule-summary')).toHaveClass('text-muted-foreground');
    });

    it('opens with an empty name, a named rule with its name', () => {
      const { unmount } = render(<RuleEditor mailboxes={[]} rule={rule('auto', 'condition_fields.from news@acme.example → Star message')} onSave={vi.fn()} onClose={vi.fn()} />);
      expect(document.getElementById('rule-name')).toHaveValue('');
      unmount();
      render(<RuleEditor mailboxes={[]} rule={rule('named', 'Acme news')} onSave={vi.fn()} onClose={vi.fn()} />);
      expect(document.getElementById('rule-name')).toHaveValue('Acme news');
    });

    it('keeps a typed name with an arrow, and knows its sentence after the folder was renamed', () => {
      const { unmount } = render(<RuleEditor mailboxes={[]} rule={rule('typed', 'Work → Archive')} onSave={vi.fn()} onClose={vi.fn()} />);
      expect(document.getElementById('rule-name')).toHaveValue('Work → Archive');
      unmount();
      render(<RuleEditor mailboxes={[]} rule={rule('auto', 'condition_fields.from news@acme.example → Old folder')} onSave={vi.fn()} onClose={vi.fn()} />);
      expect(document.getElementById('rule-name')).toHaveValue('');
      cleanup();
      // Saved while the app was in German.
      render(<RuleEditor mailboxes={[]} rule={rule('german', 'Von news@acme.example → Archiv')} onSave={vi.fn()} onClose={vi.fn()} />);
      expect(document.getElementById('rule-name')).toHaveValue('');
    });
  });
});
