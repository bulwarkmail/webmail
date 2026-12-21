import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import type { SieveCapabilities } from '@/lib/jmap/core/sieve';
import type { Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useFilterStore } from '@/stores/filter-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useVacationStore } from '@/stores/vacation-store';

// settings-13 (usability pass 2026-11-04): a rule made in Settings only sees
// new mail, so its dialog offers to apply it to the Inbox; the raw Sieve
// editor is an advanced tool.

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn(), progress: vi.fn(), dismiss: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({ toast }));

const target = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('@/lib/filters/quick-rule-target', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/filters/quick-rule-target')>()),
  resolveMailboxRuleTarget: () => (target.value ? { target: target.value, mailbox: inbox } : null),
}));

const { FilterSettings } = await import('../filter-settings');

const CAPABILITIES: SieveCapabilities = {
  implementation: 'Stalwart',
  maxSizeScript: 102400,
  sieveExtensions: ['fileinto', 'mailbox', 'mailboxid', 'imap4flags'],
  notificationMethods: [],
  externalLists: [],
  maxNumberRedirects: 1,
};

const inbox = {
  id: 'inbox', name: 'Inbox', role: 'inbox', sortOrder: 0, totalEmails: 2, unreadEmails: 0, totalThreads: 2,
  unreadThreads: 0, myRights: {}, isSubscribed: true, isShared: false,
} as unknown as Mailbox;

let queryEmailFields: ReturnType<typeof vi.fn>;
let client: Record<string, unknown>;

const initial = {
  auth: useAuthStore.getState(),
  email: useEmailStore.getState(),
  filter: useFilterStore.getState(),
  settings: useSettingsStore.getState(),
  vacation: useVacationStore.getState(),
};

beforeEach(() => {
  Object.values(toast).forEach((fn) => fn.mockClear());
  queryEmailFields = vi.fn(async () => [
    { id: 'e1', mailboxIds: { inbox: true }, keywords: {}, from: [{ email: 'news@example.org' }], 'header:From:asAddresses:all': [[{ email: 'news@example.org' }]] },
    { id: 'e2', mailboxIds: { inbox: true }, keywords: {}, from: [{ email: 'bob@example.net' }], 'header:From:asAddresses:all': [[{ email: 'bob@example.net' }]] },
  ]);
  client = {
    updateSieveScript: vi.fn(async () => {}),
    getSieveAccountId: () => 'primary',
    queryEmailFields,
    batchUpdateKeywords: vi.fn(async () => {}),
  };
  target.value = {
    client, clientAccountId: null, key: 'k', accountId: 'primary', sieveAccountId: 'primary',
    shared: false, supportsSieve: true, mailboxes: [inbox],
  };
  useAuthStore.setState({ client: client as never });
  useEmailStore.setState({ mailboxes: [inbox], fetchMailboxes: vi.fn(async () => {}) as never });
  useSettingsStore.setState({ showAdvancedSettings: false });
});

afterEach(() => {
  useAuthStore.setState(initial.auth, true);
  useEmailStore.setState(initial.email, true);
  useFilterStore.setState(initial.filter, true);
  useSettingsStore.setState(initial.settings, true);
  useVacationStore.setState(initial.vacation, true);
});

function showSettings(rules: FilterRule[] = [], extra: Record<string, unknown> = {}) {
  useFilterStore.setState({
    rules,
    isSupported: true,
    isLoading: false,
    isOpaque: false,
    activeScriptId: 'script-1',
    selectedAccountId: 'primary',
    sieveCapabilities: CAPABILITIES,
    selectAccount: vi.fn(async () => {}),
    ...extra,
  });
  render(<FilterSettings />);
}

async function fillRule(from: string, action: string) {
  fireEvent.click(screen.getByText('add_rule'));
  // A new rule starts from what should happen.
  fireEvent.click(document.querySelector<HTMLElement>(`[data-intent="${action}"]`)!);
  fireEvent.change(screen.getByLabelText('rule_name'), { target: { value: 'News' } });
  fireEvent.change(screen.getByLabelText('condition_value'), { target: { value: from } });
  // The dialog counts the matching mail 500 ms after the last change.
  await act(() => vi.advanceTimersByTimeAsync(500));
}

describe('a rule in Settings › Filters', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
  afterEach(() => { vi.useRealTimers(); });

  it('can also run on the messages already in the Inbox when saved', async () => {
    showSettings();
    await fillRule('news@example.org', 'star');
    const choice = (await screen.findByLabelText('apply_to')) as HTMLSelectElement;
    expect([...choice.options].find((o) => o.value === 'folder')?.disabled).toBe(false);
    fireEvent.change(choice, { target: { value: 'folder' } });
    queryEmailFields.mockClear();
    fireEvent.click(screen.getByText('save'));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('rule_applied', expect.anything()));
    expect(JSON.stringify(queryEmailFields.mock.calls[0][0])).toContain('"inMailbox":"inbox"');
    expect(client.batchUpdateKeywords).toHaveBeenCalledWith(['e1'], expect.anything(), 'primary');
  });

  it('runs nothing on old mail while "New mail only" stays chosen', async () => {
    showSettings();
    await fillRule('news@example.org', 'star');
    await screen.findByLabelText('apply_to');
    queryEmailFields.mockClear();
    fireEvent.click(screen.getByText('save'));
    await waitFor(() => expect(client.updateSieveScript).toHaveBeenCalled());
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(queryEmailFields).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('asks nothing when no message matches', async () => {
    showSettings();
    await fillRule('nobody@example.com', 'star');
    await screen.findByText('matching');
    expect(screen.queryByLabelText('apply_to')).toBeNull();
  });

  it('asks nothing for a rule that only forwards, so old mail is never sent on', async () => {
    showSettings();
    await fillRule('news@example.org', 'forward');
    await screen.findByText('matching');
    expect(screen.queryByLabelText('apply_to')).toBeNull();
  });
});

describe('the rule list', () => {
  // ui-pass settings-03: each rule reads as a sentence, with its own switch.
  it('says each rule as a line with a switch named after it, and no second view', () => {
    showSettings([{
      id: 'r1', name: 'News', enabled: true, matchType: 'all',
      conditions: [{ field: 'from', comparator: 'contains', value: 'news@example.org' }],
      actions: [{ type: 'star' }], stopProcessing: false,
    } as FilterRule]);
    expect(screen.getByTestId('rule-summary')).toHaveTextContent('condition_fields.from news@example.org');
    expect(screen.getByRole('switch', { name: 'News' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByText('show_rule_details')).toBeNull();
  });

  it('shows a rule written as a script as what it is, and opens its script', () => {
    showSettings([{
      id: 'x1', name: 'Hand made', enabled: true, matchType: 'all', conditions: [], actions: [], stopProcessing: false,
      origin: 'opaque', rawBlock: 'if true { keep; }',
    } as FilterRule]);
    expect(screen.getByText('script_rule')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Hand made' })).toBeNull();
    fireEvent.click(screen.getByText('Hand made'));
    expect(screen.getByTestId('filter-script-view')).toHaveTextContent('if true { keep; }');
    expect(screen.queryByLabelText('rule_name')).toBeNull();
  });
});

describe('out of office on the filters page', () => {
  it('says it is on and leads to its page, as a row and not a box', () => {
    const changes: unknown[] = [];
    const listen = (e: Event) => changes.push((e as CustomEvent).detail);
    window.addEventListener('settings-tab-change', listen);
    showSettings([], { vacationSettings: { isEnabled: true } });
    expect(screen.getByText('vacation_active')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /vacation_configure/ }));
    window.removeEventListener('settings-tab-change', listen);
    expect(changes).toEqual(['vacation']);
  });

  it('says nothing while it is off', () => {
    showSettings([], { vacationSettings: { isEnabled: false } });
    expect(screen.queryByText('vacation_active')).toBeNull();
  });

  it('says nothing once the period of the auto-reply is over and it no longer answers', () => {
    vi.useFakeTimers({ now: new Date('2026-10-17T08:00:00Z') });
    try {
      useVacationStore.setState({ fromDate: '2026-10-05T06:00:00Z', toDate: '2026-10-16T16:00:00Z' });
      showSettings([], { vacationSettings: { isEnabled: true } });
      expect(screen.queryByText('vacation_active')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the raw Sieve editor button', () => {
  it('is hidden while the advanced settings are off', () => {
    showSettings();
    expect(screen.queryByText('raw_editor')).toBeNull();
  });

  it('shows with the advanced settings on', () => {
    useSettingsStore.setState({ showAdvancedSettings: true });
    showSettings();
    expect(screen.getByText('raw_editor')).toBeInTheDocument();
  });

  it('gives a script only the raw editor can change a row of its own that opens it', () => {
    showSettings([], { isOpaque: true, rawScript: 'keep;' });
    const row = screen.getByTestId('filters-script-mode');
    fireEvent.click(within(row).getByText('open_sieve_editor'));
    expect(screen.getByLabelText('script_content')).toHaveValue('keep;');
    expect(screen.queryByText('add_rule')).toBeNull();
  });
});
