import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useFilterStore } from '@/stores/filter-store';
import { setKnownPlugins } from '@/lib/plugin-sandbox/known-plugins';
import type { PluginSection } from '@/lib/sieve/plugin-sections';
import { FilterSettings } from '../filter-settings';

// A plugin section is kept in the filters script on every save, out of the
// rule list. One whose plugin isn't installed in this browser has nobody to
// update or remove it, and it still runs on the user's mail: the filters page
// shows it as one row that can be removed.

vi.mock('@/stores/toast-store', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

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
