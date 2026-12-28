import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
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
