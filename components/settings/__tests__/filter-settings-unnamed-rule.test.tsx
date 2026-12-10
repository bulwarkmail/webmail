import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useFilterStore } from '@/stores/filter-store';
import { FilterSettings } from '../filter-settings';
import { RuleEditor } from '@/components/filters/rule-editor';

// A rule saved without a name is named after its own sentence ("From a → Star
// message"). The list reads the same sentence from the rule, so it shows it
// once, and the editor leaves the name empty so it follows the next change.

vi.mock('@/stores/toast-store', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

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
      rules: [rule('auto', 'From news@acme.example → Star message'), rule('named', 'Acme news')],
      isSupported: true, isLoading: false, isOpaque: false, activeScriptId: 'script-1',
      selectedAccountId: 'primary', selectAccount: vi.fn(async () => {}),
    });
    render(<FilterSettings />);
    const [auto, named] = screen.getAllByTestId('filter-rule');
    expect(within(auto).queryByText('From news@acme.example → Star message')).toBeNull();
    expect(within(auto).getByTestId('rule-summary')).toHaveClass('text-foreground');
    expect(within(named).getByText('Acme news')).toBeInTheDocument();
    expect(within(named).getByTestId('rule-summary')).toHaveClass('text-muted-foreground');
  });

  it('opens with an empty name, a named rule with its name', () => {
    const { unmount } = render(<RuleEditor mailboxes={[]} rule={rule('auto', 'From news@acme.example → Star message')} onSave={vi.fn()} onClose={vi.fn()} />);
    expect(document.getElementById('rule-name')).toHaveValue('');
    unmount();
    render(<RuleEditor mailboxes={[]} rule={rule('named', 'Acme news')} onSave={vi.fn()} onClose={vi.fn()} />);
    expect(document.getElementById('rule-name')).toHaveValue('Acme news');
  });
});
