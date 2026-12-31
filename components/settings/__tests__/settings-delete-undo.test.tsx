import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useFilterStore } from '@/stores/filter-store';
import { usePolicyStore } from '@/stores/policy-store';
import { useSettingsStore } from '@/stores/settings-store';
import { DEFAULT_KEYWORDS } from '@/stores/settings-keywords';
import { FilterSettings } from '../filter-settings';
import { KeywordSettings } from '../keyword-settings';

// R3: a tag or a filter rule can be put back exactly as it was, so Delete
// removes it at once, without a question or an inline Delete/Cancel strip,
// and the toast offers Undo.

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({ toast }));
vi.mock('../settings-section', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings-section')>()),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

type UndoOptions = { action: { label: string; onClick: () => void } };
const undo = () => (toast.success.mock.calls.at(-1)?.[1] as UndoOptions).action;

const initial = {
  auth: useAuthStore.getState(),
  email: useEmailStore.getState(),
  filter: useFilterStore.getState(),
  settings: useSettingsStore.getState(),
};
beforeEach(() => {
  toast.success.mockClear();
  toast.error.mockClear();
});
afterEach(() => {
  useAuthStore.setState(initial.auth, true);
  useEmailStore.setState(initial.email, true);
  useFilterStore.setState(initial.filter, true);
  useSettingsStore.setState(initial.settings, true);
});

describe('deleting a tag', () => {
  it('goes at once and Undo puts it back in its place', () => {
    useSettingsStore.setState({ emailKeywords: [...DEFAULT_KEYWORDS], nestedTags: false });
    render(<KeywordSettings />);
    const second = DEFAULT_KEYWORDS[1];

    // Each Delete is named after its tag (the mocked t returns the key).
    fireEvent.click(screen.getAllByRole('button', { name: 'delete_tag' })[1]);

    expect(useSettingsStore.getState().emailKeywords.map((k) => k.id)).not.toContain(second.id);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('deleted', expect.objectContaining({ action: expect.anything() }));
    expect(undo().label).toBe('rule_undo');

    undo().onClick();
    expect(useSettingsStore.getState().emailKeywords.map((k) => k.id)).toEqual(DEFAULT_KEYWORDS.map((k) => k.id));
  });

  it('says nothing of a delete or a new order that didn\'t happen', () => {
    useSettingsStore.setState({ emailKeywords: [...DEFAULT_KEYWORDS], nestedTags: false });
    render(<KeywordSettings />);
    // The admin took the tags over while the page was open.
    const { isSettingLocked } = usePolicyStore.getState();
    act(() => usePolicyStore.setState({ isSettingLocked: (key) => key === 'emailKeywords' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'delete_tag' })[1]);
    fireEvent.click(screen.getByTestId('tags-sort-az'));
    expect(useSettingsStore.getState().emailKeywords).toHaveLength(DEFAULT_KEYWORDS.length);
    expect(toast.success).not.toHaveBeenCalled();
    act(() => usePolicyStore.setState({ isSettingLocked }));
  });
});

describe('deleting a filter rule', () => {
  const rule = (id: string): FilterRule => ({
    id, name: `Rule ${id}`, enabled: true, matchType: 'all',
    conditions: [{ field: 'from', comparator: 'contains', value: '@' }],
    actions: [{ type: 'star' }], stopProcessing: false,
  });

  it('goes at once, with Undo that saves it back in its place', async () => {
    let stored = '';
    const updateSieveScript = vi.fn(async (_id: string, content: string) => { stored = content; });
    useAuthStore.setState({ client: {
      updateSieveScript, getSieveAccountId: () => 'primary',
      getSieveScripts: async () => [{ id: 'script-1', name: 'filters', blobId: 'b1', isActive: true }],
      getSieveScriptContent: async () => stored,
    } as never });
    useEmailStore.setState({ fetchMailboxes: vi.fn(async () => {}) as never });
    useFilterStore.setState({
      rules: [rule('a'), rule('b'), rule('c')],
      isSupported: true, isLoading: false, isOpaque: false, activeScriptId: 'script-1',
      selectedAccountId: 'primary',
      loadedFrom: { client: useAuthStore.getState().client!, accountId: 'primary' }, sieveCapabilities: null, selectAccount: vi.fn(async () => {}),
    });
    render(<FilterSettings />);

    // From the rule's editor, which the row opens.
    fireEvent.click(screen.getByText('Rule b'));
    fireEvent.click(screen.getByRole('button', { name: 'delete_rule' }));

    // No inline Delete/Cancel strip: the rule is gone and saved without it.
    expect(screen.queryByText('confirm_delete')).toBeNull();
    await waitFor(() => expect(updateSieveScript).toHaveBeenCalledTimes(1));
    expect(useFilterStore.getState().rules.map((r) => r.id)).toEqual(['a', 'c']);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('filters_deleted', expect.anything()));

    undo().onClick();
    expect(useFilterStore.getState().rules.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    await waitFor(() => expect(updateSieveScript).toHaveBeenCalledTimes(2));

    // Undo after a switch: another account's rules are on screen, with the same account id.
    fireEvent.click(screen.getByText('Rule c'));
    fireEvent.click(screen.getByRole('button', { name: 'delete_rule' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    act(() => {
      useFilterStore.getState().clearState();
      useFilterStore.setState({ rules: [rule('other')], activeScriptId: 'script-2', selectedAccountId: 'primary' });
    });
    undo().onClick();
    expect(useFilterStore.getState().rules.map((r) => r.id)).toEqual(['other']);
    expect(updateSieveScript).toHaveBeenCalledTimes(3);
    expect(toast.error).toHaveBeenCalledWith('filters_save_failed');
  });
});
