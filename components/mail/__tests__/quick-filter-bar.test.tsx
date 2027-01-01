import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { resetSharedTags, useSharedTagsStore } from '@/stores/shared-tags-store';
import { PaneIdContext, ProTabFocusContext } from '@/hooks/use-pane-context';
import { runLayoutCommand } from '@/lib/layout-commands';
import { ListHeader } from '../list-header';
import { QuickFilterBar } from '../quick-filter-bar';

describe('the quick filter', () => {
  const quick = () => useEmailStore.getState().searchFilters.quick;
  beforeEach(() => { vi.useFakeTimers(); useEmailStore.getState().clearSearchFilters(); });
  afterEach(() => { vi.useRealTimers(); });

  it('takes the text along when a button is pressed right after typing', () => {
    const { container } = render(<QuickFilterBar onClose={() => {}} />);
    fireEvent.change(container.querySelector('[data-quick-filter-text]')!, { target: { value: 'invoice' } });
    fireEvent.click(container.querySelector('[data-quick-filter="unread"]')!);
    expect(quick()).toMatchObject({ text: 'invoice', unread: true });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(quick()).toMatchObject({ text: 'invoice', unread: true });
  });

  it('has no contacts to offer over several accounts', () => {
    const { container, unmount } = render(<QuickFilterBar onClose={() => {}} />);
    expect(container.querySelector('[data-quick-filter="contact"]')).not.toBeNull();
    unmount();
    useEmailStore.setState({ isUnifiedView: true });
    expect(render(<QuickFilterBar onClose={() => {}} />).container.querySelector('[data-quick-filter="contact"]')).toBeNull();
    useEmailStore.setState({ isUnifiedView: false });
  });

  it('offers the tags of the account in view, and asks for any of them without naming one', () => {
    useAuthStore.setState({ activeAccountId: 'anna' });
    useEmailStore.setState({ viewingAccountId: 'ben' });
    useSharedTagsStore.setState({ entries: { 'ben|': {
      status: 'ready', tags: [{ id: 'club', label: 'Club', color: 'red' }], stored: { entries: {}, extra: {}, patchable: true },
      pending: [], discovered: {}, loadedAt: 1, discoveredAt: 1, readFailedAt: null,
    } } });
    const { container, unmount } = render(<QuickFilterBar onClose={() => {}} />);
    fireEvent.click(container.querySelector('[data-quick-filter="tags"]')!);
    expect(quick()?.tags).toEqual({ match: 'any' });
    const tags = [...container.querySelectorAll('[data-quick-filter-tags] button')];
    expect(tags.map((tag) => tag.textContent)).toEqual(['Club']);
    fireEvent.click(tags[0]);
    expect(quick()?.tags).toEqual({ ids: ['club'], match: 'any' });
    // A pinned filter with another account's tag: that one doesn't count here, and goes with the next pick.
    act(() => { useEmailStore.getState().setSearchFilters({ quick: { pinned: true, tags: { ids: ['secret'], match: 'any' } } }); });
    const pressed = () => [...container.querySelectorAll('[data-quick-filter-tags] button[aria-pressed="true"]')].length;
    expect(pressed()).toBe(0);
    fireEvent.click(container.querySelectorAll('[data-quick-filter-tags] button')[0]);
    expect(quick()?.tags).toEqual({ ids: ['club'], match: 'any' });
    expect(pressed()).toBe(1);
    unmount();
    resetSharedTags();
    useEmailStore.setState({ viewingAccountId: null });
    useAuthStore.setState({ activeAccountId: null });
  });

  it('puts the cursor in the field of the tab in use', () => {
    useSettingsStore.setState({ quickFilter: false });
    const tab = (focused: boolean) => (
      <div data-pro-tab-focused={focused ? '' : undefined}>
        <PaneIdContext.Provider value={focused ? 'split' : 'main'}>
          <ProTabFocusContext.Provider value={focused}><ListHeader name="Inbox" total={0} menu={null} /></ProTabFocusContext.Provider>
        </PaneIdContext.Provider>
      </div>
    );
    const { container } = render(<>{tab(false)}{tab(true)}</>);
    act(() => { runLayoutCommand('quick-filter'); });
    act(() => { vi.advanceTimersByTime(100); });
    const fields = container.querySelectorAll('[data-quick-filter-text]');
    expect(fields).toHaveLength(2);
    expect(document.activeElement).toBe(fields[1]);
    useSettingsStore.setState({ quickFilter: false });
  });
});
