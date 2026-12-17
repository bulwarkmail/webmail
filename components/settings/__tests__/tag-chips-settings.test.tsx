import { render, screen, fireEvent, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MessageListSettings } from '../message-list-settings';
import { usePolicyStore } from '@/stores/policy-store';
import { useSettingsStore } from '@/stores/settings-store';

const initial = { policy: usePolicyStore.getState(), settings: useSettingsStore.getState() };

beforeEach(() => {
  usePolicyStore.setState(initial.policy, true);
  useSettingsStore.setState(initial.settings, true);
});

afterEach(() => {
  usePolicyStore.setState(initial.policy, true);
  useSettingsStore.setState(initial.settings, true);
});

describe('tag chips setting in MessageListSettings', () => {
  it('is on by default and turns showTagChips off when clicked', () => {
    render(<MessageListSettings />);
    const label = screen.getByText('show_tag_chips.label');
    const settingItem = label.closest('[data-search-label="show_tag_chips.label"]');
    const toggle = settingItem!.querySelector('button[role="switch"]')!;
    expect(toggle).toHaveAttribute('aria-checked', 'true');

    act(() => {
      fireEvent.click(toggle);
    });

    expect(useSettingsStore.getState().showTagChips).toBe(false);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
  });

  it('hides the setting when hidden by policy', () => {
    usePolicyStore.setState((state) => ({
      policy: {
        ...state.policy,
        restrictions: {
          ...state.policy.restrictions,
          showTagChips: { hidden: true },
        },
      },
    }));

    render(<MessageListSettings />);
    expect(screen.queryByText('show_tag_chips.label')).toBeNull();
  });

  it('locks the setting when locked by policy', () => {
    usePolicyStore.setState((state) => ({
      policy: {
        ...state.policy,
        restrictions: {
          ...state.policy.restrictions,
          showTagChips: { locked: true },
        },
      },
    }));

    render(<MessageListSettings />);
    const label = screen.getByText('show_tag_chips.label');
    const settingItem = label.closest('[data-search-label="show_tag_chips.label"]');
    const toggleContainer = settingItem!.querySelector('div[inert]');
    expect(toggleContainer).not.toBeNull();
    expect(settingItem!.querySelector('[data-org-locked]')).not.toBeNull();
  });
});
