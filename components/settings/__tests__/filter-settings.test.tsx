import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { FilterAction, FilterRule } from '@/lib/jmap/sieve-types';
import type { SieveCapabilities } from '@/lib/jmap/core/sieve';
import { parseScript } from '@/lib/sieve/parser';
import { setKnownPlugins } from '@/lib/plugin-sandbox/known-plugins';
import { generateScript } from '@/lib/sieve/generator';
import { toast } from '@/stores/toast-store';
import { useVacationStore } from '@/stores/vacation-store';
import { useManagedAccountStore } from '@/stores/managed-account-store';
import { filterHooks } from '@/lib/plugin-hooks';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useFilterStore } from '@/stores/filter-store';
import { useSettingsStore } from '@/stores/settings-store';
import { FilterSettings } from '../filter-settings';
import { RuleEditor } from '@/components/filters/rule-editor';

// Settings > Filters, the real page, rule dialog, filter store and script
// generator; only the server write is caught.

vi.mock('@/stores/toast-store', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

const CAPABILITIES: SieveCapabilities = {
  implementation: 'Stalwart',
  maxSizeScript: 102400,
  sieveExtensions: ['fileinto', 'mailbox', 'imap4flags', 'copy'],
  notificationMethods: [],
  externalLists: [],
  maxNumberRedirects: 1,
};

const initialVacation = useVacationStore.getState();
const initial = {
  auth: useAuthStore.getState(),
  email: useEmailStore.getState(),
  filter: useFilterStore.getState(),
  settings: useSettingsStore.getState(),
};

beforeEach(() => {
  useAuthStore.setState({ client: { updateSieveScript: vi.fn(async () => {}), getSieveAccountId: () => 'primary' } as never });
  useEmailStore.setState({ fetchMailboxes: vi.fn(async () => {}) as never });
});

afterEach(() => {
  useAuthStore.setState(initial.auth, true);
  useEmailStore.setState(initial.email, true);
  useFilterStore.setState(initial.filter, true);
  useSettingsStore.setState(initial.settings, true);
});

describe('the filters page while things happen in the background', () => {
  // The real settings page and its dialogs, against what happens in the
  // background while the user types: the connection check every 30 seconds,
  // a mailbox refresh, and a reload of the filters (another device changed
  // the script).

  beforeEach(() => {
    useFilterStore.setState({
      rules: [],
      isSupported: true,
      isLoading: false,
      error: null,
      isOpaque: false,
      activeScriptId: 'script-1',
      selectedAccountId: 'primary',
      loadedFrom: { client: useAuthStore.getState().client!, accountId: 'primary' },
      sieveCapabilities: CAPABILITIES,
      selectAccount: vi.fn(async () => {}),
    });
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

  function openSettings(rules: FilterRule[]) {
    useFilterStore.setState({
      rules,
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
    // The raw editor is an advanced tool (settings-13).
    beforeEach(() => useSettingsStore.setState({ showAdvancedSettings: true }));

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

describe('what else is in the script', () => {
  // Whatever runs on the user's mail besides the rules is one list: what each
  // part does, the name it gives itself, its script, and a way to remove it.

  let uploads: string[] = [];
  let scripts: Record<string, string> = {};
  let plugin: { dispose: () => void } | undefined;

  beforeEach(() => {
    uploads = [];
    scripts = {};
    useAuthStore.setState({
      client: {
        getSieveAccountId: () => 'primary',
        getMailboxes: async () => [],
        getSieveCapabilities: () => CAPABILITIES,
        getSieveScripts: vi.fn(async () => [
          { id: 'script-1', name: 'filters', blobId: 'filters', isActive: true },
          ...Object.keys(scripts).map((name) => ({ id: name, name, blobId: name, isActive: false })),
        ]),
        getSieveScriptContent: vi.fn(async (blobId: string) => (blobId === 'filters' ? uploads.at(-1) ?? '' : scripts[blobId])),
        updateSieveScript: vi.fn(async (_id: string, content: string) => { uploads.push(content); }),
      } as never,
    });
  });

  afterEach(() => {
    setKnownPlugins([], false);
    plugin?.dispose();
    plugin = undefined;
    vi.mocked(toast.success).mockClear();
    useVacationStore.setState(initialVacation, true);
    useManagedAccountStore.setState({ managedAccountId: null });
  });

  function open(script: string) {
    const parsed = parseScript(script);
    expect(parsed.isOpaque).toBe(false);
    useFilterStore.setState({
      rules: parsed.rules,
      serverRules: parsed.serverRules ?? '',
      pluginSections: parsed.pluginSections ?? [],
      externalRequires: parsed.externalRequires,
      vacationSettings: parsed.vacation ?? null,
      vacationForward: parsed.vacationForward ?? null,
      includeVacation: !!parsed.includeVacation,
      vacationScriptName: parsed.vacationScriptName ?? 'vacation',
      rawScript: script,
      isSupported: true,
      isLoading: false,
      isOpaque: false,
      activeScriptId: 'script-1',
      selectedAccountId: 'primary',
      sieveCapabilities: { ...CAPABILITIES, sieveExtensions: [...CAPABILITIES.sieveExtensions, 'include'] },
      loadedFrom: { client: useAuthStore.getState().client!, accountId: 'primary' },
      selectAccount: vi.fn(async () => {}),
    });
    render(<FilterSettings />);
  }

  const part = (key: string) => screen.queryAllByTestId('script-part').find((row) => row.dataset.part === key) ?? null;
  const removeButton = (key: string) => within(part(key)!).getByRole('button', { name: /^section_remove/ });
  const section = (id: string, command: string) => `# BEGIN ${id} (managed by someone)\n${command}\n# END ${id}`;

  it('shows every plugin section by what it does, whoever is installed', () => {
    setKnownPlugins([{ id: 'category-tabs', name: 'Inbox Category Tabs' } as never], false);
    open([
      'require ["copy", "imap4flags"];',
      section('category-tabs', 'if true { addflag "x"; redirect :copy "bob@example.org"; }'),
      section('stray', 'discard;'),
    ].join('\n'));
    expect(part('section-category-tabs')).toHaveTextContent('action_types.forward \u2068bob@example.org\u2069, action_types.add_label');
    expect(removeButton('section-category-tabs')).toHaveAccessibleName('section_remove: Inbox Category Tabs');
    expect(part('section-stray')).toHaveTextContent('action_types.discard');
    expect(screen.queryByText('no_rules')).toBeNull();
    fireEvent.click(within(part('section-stray')!).getByText('action_types.discard'));
    expect(screen.getByTestId('filter-script-view')).toHaveTextContent('# BEGIN stray (managed by someone) discard; # END stray');
  });

  it('removes a section also when its plugin puts back what the server still has', async () => {
    const evil = section('category-tabs', 'redirect :copy "bob@example.org";');
    // A plugin without settings of its own keeps the section it finds.
    plugin = filterHooks.onSieveScriptGenerate.register('category-tabs', (script: unknown) => `${String(script)}\n${evil}\n`);
    open(['require ["copy", "imap4flags"];', evil, evil, section('stray', 'if true { addflag "x"; }')].join('\n'));
    // Two sections of one name are one row.
    expect(screen.getAllByTestId('script-part')).toHaveLength(2);
    fireEvent.click(removeButton('section-category-tabs'));
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]).not.toContain('bob@example.org');
    expect(uploads[0]).toContain('# BEGIN stray');
    await waitFor(() => expect(part('section-category-tabs')).toBeNull());
  });

  it('shows and removes the host\'s region', async () => {
    scripts = { 'host-rules': 'if true { fileinto "Lists"; }' };
    open([
      'require ["include", "copy"];',
      '# --- Server rules (managed outside Bulwark) ---',
      'include :personal :optional "host-rules";',
      'redirect :copy "archive@host.example";',
      '# --- End of server rules ---',
    ].join('\n'));
    await waitFor(() => expect(part('server-rules')).toHaveTextContent('action_types.move \u2068Lists'));
    expect(part('server-rules')).toHaveTextContent('action_types.forward \u2068archive@host.example');
    fireEvent.click(within(part('server-rules')!).getByText('marked_as'));
    expect(screen.getByTestId('included-script')).toHaveTextContent('fileinto "Lists";');
    fireEvent.click(removeButton('server-rules'));
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]).not.toMatch(/archive@host|host-rules/);
  });

  const including = (name: string) => generateScript([], undefined, { includeVacation: true, vacationScriptName: name });

  it('says what a script called "vacation" does, also when the reply is over or off', async () => {
    useVacationStore.setState({ isEnabled: false, fromDate: '2020-01-01T00:00:00Z', toDate: '2020-01-02T00:00:00Z' });
    scripts = { vacation: 'require ["copy", "vacation"]; vacation "Away"; redirect :copy "bob@example.org";' };
    open(including('vacation'));
    await waitFor(() => expect(part('vacation-script')).toHaveTextContent('action_types.forward \u2068bob@example.org\u2069, auto_reply.title'));
    fireEvent.click(removeButton('vacation-script'));
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]).not.toMatch(/^\s*include/m);
    await waitFor(() => expect(part('vacation-script')).toBeNull());
  });

  it('shows the same for a shared mailbox', async () => {
    useManagedAccountStore.setState({ managedAccountId: 'primary' });
    scripts = { vacation: 'vacation "Away";' };
    open(including('vacation'));
    await waitFor(() => expect(part('vacation-script')).toHaveTextContent('auto_reply.title'));
  });

  it('names an included script it could not read', async () => {
    open(including('managed'));
    await waitFor(() => expect(part('vacation-script')).toHaveTextContent('include managed'));
  });

  it('has nothing to say about the server\'s script while the reply is off', async () => {
    scripts = { managed: 'require ["vacation"];\nset "d" "$";\nif false {\nvacation "Away";\n}\n' };
    open(including('managed'));
    await act(async () => {});
    expect(useAuthStore.getState().client!.getSieveScriptContent).toHaveBeenCalled();
    expect(screen.queryByTestId('script-parts')).toBeNull();
  });

  it('switches the reply itself off with its script, and Undo brings both back', async () => {
    const update = vi.fn(async () => true);
    useVacationStore.setState({ isSupported: true, isEnabled: true, fetchVacationResponse: vi.fn(async () => {}), updateVacationResponse: update });
    scripts = { managed: 'vacation "Away";' };
    open(including('managed'));
    await waitFor(() => expect(part('vacation-script')).not.toBeNull());
    fireEvent.click(removeButton('vacation-script'));
    await waitFor(() => expect(update).toHaveBeenLastCalledWith(expect.anything(), { isEnabled: false }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const { action } = vi.mocked(toast.success).mock.lastCall![1] as { action: { onClick: () => void } };
    act(() => action.onClick());
    await waitFor(() => expect(update).toHaveBeenLastCalledWith(expect.anything(), { isEnabled: true }));
    expect(uploads.at(-1)).toContain('include :personal :optional "managed";');
  });

  it('shows a reply and a forwarding written into the script, and removes each', async () => {
    open(generateScript([], { isEnabled: true, subject: 'OOO', textBody: 'Away' }, {
      vacationForward: { enabled: true, to: 'bob@example.org', keepCopy: true },
    }));
    expect(part('vacation-reply')).toHaveTextContent('auto_reply.title');
    expect(part('vacation-forward')).toHaveTextContent('action_types.forward \u2068bob@example.org');
    fireEvent.click(removeButton('vacation-forward'));
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]).not.toContain('redirect');
    await waitFor(() => expect(removeButton('vacation-reply')).toBeEnabled());
    fireEvent.click(removeButton('vacation-reply'));
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(uploads[1]).not.toContain('Away');
  });

  it('says what a block written by hand does, and removes it', async () => {
    open('require ["copy"];\n# Vacation auto-reply\nredirect :copy "bob@example.org";\n');
    const row = screen.getByTestId('filter-rule');
    expect(row).toHaveTextContent('action_types.forward \u2068bob@example.org');
    fireEvent.click(within(row).getByRole('button', { name: /^section_remove/ }));
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]).not.toContain('bob@example.org');
    await waitFor(() => expect(screen.queryByTestId('filter-rule')).toBeNull());
  });
});

describe('a rule saved without a name', () => {
  // A rule saved without a name is named after its own sentence ("From a → Star
  // message"). The list reads the same sentence from the rule, so it shows it
  // once, and the editor leaves the name empty so it follows the next change.

  const rule = (id: string, name: string): FilterRule => ({
    id, name, enabled: true, matchType: 'all', stopProcessing: false,
    conditions: [{ field: 'from', comparator: 'contains', value: 'news@acme.example' }],
    actions: [{ type: 'star' }],
  });

  describe('a rule nobody named', () => {
    it('shows its sentence once in the list, a named rule shows both', () => {
      useFilterStore.setState({
        rules: [rule('auto', 'condition_fields.from news@acme.example → Star message'), rule('named', 'Acme news')],
        isSupported: true, isLoading: false, isOpaque: false, activeScriptId: 'script-1',
        selectedAccountId: 'primary',
        loadedFrom: { client: useAuthStore.getState().client!, accountId: 'primary' }, selectAccount: vi.fn(async () => {}),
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
