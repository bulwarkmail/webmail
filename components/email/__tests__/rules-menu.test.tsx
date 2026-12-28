import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { QuickRuleTarget } from '@/lib/filters/quick-rule-target';

const targets = new Map<string, QuickRuleTarget | null>();

const spamBypassIds = new Set<string>();

vi.mock('@/lib/filters/quick-rule-target', () => ({
  resolveQuickRuleTarget: (_view: unknown, email: Email) => targets.get(email.id) ?? null,
  getOwnAddresses: () => new Set(['me@example.org']),
  getRuleAccountAddresses: () => ({ own: new Set(['me@example.org']), main: new Set(['me@example.org']) }),
  knownListId: () => null,
  knownSpamBypass: (_target: unknown, email: Email) => spamBypassIds.has(email.id),
  loadListIds: async () => {},
  sourceMailboxOf: () => ({ id: 'inbox' }),
}));

const runPresetRule = vi.fn(async () => {});
const openRuleWithSenders = vi.fn(async () => {});
vi.mock('@/lib/filters/quick-rule-flow', () => ({
  runPresetRule: (...args: unknown[]) => runPresetRule(...(args as [])),
  openRuleWithSenders: (...args: unknown[]) => openRuleWithSenders(...(args as [])),
  ensureFiltersStatus: () => {},
  openFilterSettings: async () => {},
}));

const readAccountFilters = vi.fn(async () => ({ parsed: { isOpaque: false, rules: [] } }));
vi.mock('@/lib/filters/account-filters', () => ({
  readAccountFilters: (...args: unknown[]) => readAccountFilters(...(args as [])),
}));

const { RulesContextSubMenu } = await import('../rules-menu');
const { ContextMenu } = await import('@/components/ui/context-menu');
const { useAuthStore } = await import('@/stores/auth-store');
const { useFilterStore } = await import('@/stores/filter-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { useQuickRuleStore } = await import('@/stores/quick-rule-store');

const client = { name: 'client-a' };
const mailboxes = [
  { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
  { id: 'news', name: 'News', role: null, parentId: null, myRights: { mayAddItems: true } },
] as unknown as Mailbox[];

function target(overrides: Partial<QuickRuleTarget> = {}): QuickRuleTarget {
  return {
    client: client as never,
    clientAccountId: 'login-a',
    key: 'a',
    accountId: 'a',
    sieveAccountId: 'a',
    shared: false,
    supportsSieve: true,
    mailboxes,
    ...overrides,
  };
}

function email(id: string, from = 'anna@acme.com'): Email {
  return { id, from: [{ name: 'Anna Schmidt', email: from }], to: [], subject: 'Hi', mailboxIds: { inbox: true }, keywords: {} } as unknown as Email;
}

function renderMenu(anchor: Email, senderEmails: Email[] = [anchor]) {
  return render(
    <ContextMenu isOpen position={{ x: 0, y: 0 }} onClose={() => {}}>
      <RulesContextSubMenu anchor={anchor} senderEmails={senderEmails} onClose={() => {}} />
    </ContextMenu>,
  );
}

function openRules() {
  fireEvent.mouseEnter(screen.getByTestId('ctx-rules').parentElement!);
}

describe('Rules entry of the message menu', () => {
  beforeEach(() => {
    targets.clear();
    spamBypassIds.clear();
    runPresetRule.mockClear();
    openRuleWithSenders.mockClear();
    readAccountFilters.mockReset();
    readAccountFilters.mockResolvedValue({ parsed: { isOpaque: false, rules: [] } });
    useAuthStore.setState({ client } as never);
    useFilterStore.setState({ selectedAccountId: 'a', isSupported: true, isLoading: false, error: null, isOpaque: false, scriptChoice: [] });
    useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] } as never);
  });

  it('offers editable existing rules and opens the selected one with the message sender', async () => {
    const t = target();
    targets.set('e1', t);
    const existing = {
      id: 'existing',
      name: 'Newsletters',
      enabled: true,
      matchType: 'all',
      conditions: [{ field: 'subject', comparator: 'contains', value: 'weekly' }],
      actions: [{ type: 'mark_read' }],
      stopProcessing: false,
    };
    readAccountFilters.mockResolvedValue({
      parsed: {
        isOpaque: false,
        rules: [
          existing,
          { ...existing, id: 'external', name: 'External', origin: 'external' },
          // Needs both: a From condition added here would narrow it to Anna's mail.
          {
            ...existing,
            id: 'both',
            name: 'Both',
            conditions: [...existing.conditions, { field: 'to', comparator: 'contains', value: 'team@' }],
          },
        ],
      },
    } as never);
    renderMenu(email('e1'));
    openRules();
    expect(screen.getByTestId('rules:add-sender').getAttribute('title')).toBe('anna@acme.com');
    fireEvent.mouseEnter(screen.getByTestId('rules:add-sender').parentElement!);
    const item = await screen.findByTestId('rules:add-sender:existing');
    expect(screen.queryByTestId('rules:add-sender:external')).toBeNull();
    expect(screen.queryByTestId('rules:add-sender:both')).toBeNull();
    fireEvent.click(item);
    expect(openRuleWithSenders).toHaveBeenCalledWith(
      t,
      'existing',
      [{ email: 'anna@acme.com', name: 'Anna Schmidt' }],
      'inbox',
      expect.any(Object),
    );
  });

  it('is hidden for an account without Sieve', () => {
    targets.set('e1', target({ supportsSieve: false }));
    renderMenu(email('e1'));
    expect(screen.queryByTestId('ctx-rules')).toBeNull();
  });

  it('is offered for a message in a shared account whose script the login reaches', () => {
    targets.set('e1', target({ shared: true, key: 'shared', accountId: 'c', sieveAccountId: 'c' }));
    renderMenu(email('e1'));
    expect(screen.getByTestId('ctx-rules')).toBeTruthy();
  });

  it('is disabled, with the reason, for a selection that spans accounts', () => {
    targets.set('e1', target());
    targets.set('e2', target({ key: 'b', accountId: 'b', sieveAccountId: 'b' }));
    const anchor = email('e1');
    renderMenu(anchor, [anchor, email('e2', 'bob@b.org')]);
    const entry = screen.getByTestId('ctx-rules');
    expect(entry).toHaveAttribute('aria-disabled', 'true');
    expect(entry).toHaveTextContent('rules.cross_account');
    openRules();
    expect(screen.queryByTestId('rules:mark_read')).toBeNull();
  });

  it('leaves Manage rules available when the user has to choose a script first', () => {
    useFilterStore.setState({ scriptChoice: [{ id: 'a', name: 'Work' }, { id: 'b', name: 'Travel' }] });
    targets.set('e1', target());
    renderMenu(email('e1'));
    openRules();
    expect(screen.getByTestId('rules:mark_read')).toBeDisabled();
    expect(screen.getByTestId('rules:manage')).not.toBeDisabled();
    expect(screen.getByText('scripts_off_where')).toBeInTheDocument();
  });

  it('locks every item but Manage rules when the script was edited by hand', () => {
    useFilterStore.setState({ isOpaque: true });
    targets.set('e1', target());
    renderMenu(email('e1'));
    openRules();
    expect(screen.getByTestId('rules:opaque-hint')).toHaveTextContent('rules.opaque_hint');
    expect(screen.getByTestId('rules:mark_read')).toBeDisabled();
    expect(screen.getByTestId('rules:block')).toBeDisabled();
    expect(screen.getByTestId('rules:create')).toBeDisabled();
    expect(screen.getByTestId('rules:move_sender')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('rules:tag')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('rules:manage')).not.toBeDisabled();
  });

  it('saves a preset for the message account and its sender', () => {
    const t = target();
    targets.set('e1', t);
    renderMenu(email('e1'));
    openRules();
    fireEvent.click(screen.getByTestId('rules:mark_read'));
    expect(runPresetRule).toHaveBeenCalledTimes(1);
    expect(runPresetRule.mock.calls[0]).toMatchObject([{
      target: t,
      preset: { kind: 'mark_read' },
      subject: { senders: [{ email: 'anna@acme.com', name: 'Anna Schmidt' }], domain: 'acme.com', listId: null },
      sourceMailboxId: 'inbox',
    }]);
  });

  it('lists folders in Move-list order, with a read-only parent greyed above its subfolders', () => {
    const boxes = [
      { id: 'zeta', name: 'Zeta', role: null, parentId: null, sortOrder: 0, myRights: { mayAddItems: true } },
      { id: 'trash', name: 'Trash', role: 'trash', parentId: null, sortOrder: 9, myRights: { mayAddItems: true } },
      { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, sortOrder: 5, myRights: { mayAddItems: true } },
      { id: 'shared', name: 'Shared', role: null, parentId: null, sortOrder: 0, myRights: { mayAddItems: false } },
      { id: 'alpha', name: 'alpha', role: null, parentId: 'shared', sortOrder: 0, myRights: { mayAddItems: true } },
    ] as unknown as Mailbox[];
    targets.set('e1', target({ mailboxes: boxes }));
    renderMenu(email('e1'));
    openRules();
    fireEvent.mouseEnter(screen.getByTestId('rules:move_sender').parentElement!);
    const rows = screen.getAllByTestId(/^rules:move_sender:/).map((el) => el.getAttribute('data-testid'));
    expect(rows).toEqual(['rules:move_sender:inbox', 'rules:move_sender:trash', 'rules:move_sender:shared', 'rules:move_sender:alpha', 'rules:move_sender:zeta', 'rules:move_sender:new-folder']);
    expect(screen.getByTestId('rules:move_sender:shared')).toBeDisabled();
  });

  it('draws Junk with the Junk icon in the folder list, as the sidebar does', () => {
    const boxes = [
      { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
      { id: 'junk', name: 'Spam', role: 'junk', parentId: null, myRights: { mayAddItems: true } },
      { id: 'news', name: 'News', role: null, parentId: null, myRights: { mayAddItems: true } },
    ] as unknown as Mailbox[];
    targets.set('e1', target({ mailboxes: boxes }));
    renderMenu(email('e1'));
    openRules();
    fireEvent.mouseEnter(screen.getByTestId('rules:move_sender').parentElement!);
    const iconOf = (id: string) => screen.getByTestId(`rules:move_sender:${id}`).querySelector('svg')?.getAttribute('class') ?? '';
    expect(iconOf('junk')).toContain('tabler-icon-shield-exclamation');
    expect(iconOf('news')).toContain('tabler-icon-folder');
  });

  it('disables Block sender with a hint when the account has no Junk folder', () => {
    targets.set('e1', target());
    renderMenu(email('e1'));
    openRules();
    expect(screen.getByTestId('rules:block')).toBeDisabled();
    expect(screen.getByTestId('rules:block')).toHaveTextContent('rules.no_junk');
  });

  it('offers no sender presets for the user\'s own message, but still Create rule and Manage rules', () => {
    targets.set('e1', target());
    renderMenu(email('e1', 'me@example.org'));
    openRules();
    expect(screen.queryByTestId('rules:move_sender')).toBeNull();
    expect(screen.queryByTestId('rules:mark_read')).toBeNull();
    expect(screen.queryByTestId('rules:block')).toBeNull();
    expect(screen.getByTestId('rules:create')).not.toBeDisabled();
    expect(screen.getByTestId('rules:manage')).toBeInTheDocument();
  });

  // mail-p3-9: Create rule… opened with a blank From and a "To me" chip.
  it('starts Create rule… with From set to the sender, and offers sender and domain before the subject', () => {
    targets.set('e1', target());
    const message = { ...email('e1'), subject: 'Re: Invoice 42', to: [{ email: 'me@example.org' }] } as Email;
    renderMenu(message);
    openRules();
    fireEvent.click(screen.getByTestId('rules:create'));
    const editor = useQuickRuleStore.getState().editor!;
    expect(editor.rule.conditions).toEqual([{ field: 'from', comparator: 'address_is', value: 'anna@acme.com' }]);
    // Mail to the account's own address is all its mail: no To chip.
    expect(editor.suggestions.map((s) => s.id)).toEqual(['sender', 'domain', 'subject']);
    useQuickRuleStore.getState().closeEditor();
  });

  // #2076: Rules menu pre-enables includeSpam when the message bypassed spam filtering.
  it('enables includeSpam for Create rule… and Always move… on a spam-bypassed message (#2076)', () => {
    targets.set('e-bypass', target());
    spamBypassIds.add('e-bypass');
    renderMenu(email('e-bypass'));
    openRules();

    fireEvent.click(screen.getByTestId('rules:create'));
    expect(useQuickRuleStore.getState().editor?.rule.includeSpam).toBe(true);
    useQuickRuleStore.getState().closeEditor();

    fireEvent.mouseEnter(screen.getByTestId('rules:move_sender').parentElement!);
    fireEvent.click(screen.getByTestId('rules:move_sender:news'));
    expect(runPresetRule).toHaveBeenCalledWith(expect.objectContaining({
      preset: expect.objectContaining({ kind: 'move_sender' }),
      subject: expect.objectContaining({ includeSpam: true }),
    }));
  });
});
