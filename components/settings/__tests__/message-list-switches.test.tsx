import { render, screen, fireEvent, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MessageListSettings } from '../message-list-settings';
import { usePolicyStore } from '@/stores/policy-store';
import { useSettingsStore } from '@/stores/settings-store';

// Switches on Settings > Message list. vitest.setup.ts renders labels as their raw keys.


describe('attachment chips', () => {
  const initial = { policy: usePolicyStore.getState(), settings: useSettingsStore.getState() };

  beforeEach(() => {
    usePolicyStore.setState(initial.policy, true);
    useSettingsStore.setState(initial.settings, true);
  });

  afterEach(() => {
    usePolicyStore.setState(initial.policy, true);
    useSettingsStore.setState(initial.settings, true);
  });

  describe('attachment chips setting in MessageListSettings', () => {
    it('is on by default and turns showAttachmentChips off when clicked', () => {
      render(<MessageListSettings />);
      const label = screen.getByText('show_attachment_chips.label');
      const settingItem = label.closest('[data-search-label="show_attachment_chips.label"]');
      const toggle = settingItem!.querySelector('button[role="switch"]')!;
      expect(toggle).toHaveAttribute('aria-checked', 'true');

      act(() => {
        fireEvent.click(toggle);
      });

      expect(useSettingsStore.getState().showAttachmentChips).toBe(false);
      expect(toggle).toHaveAttribute('aria-checked', 'false');
    });

    it('hides the setting when hidden by policy', () => {
      usePolicyStore.setState((state) => ({
        policy: {
          ...state.policy,
          restrictions: {
            ...state.policy.restrictions,
            showAttachmentChips: { hidden: true },
          },
        },
      }));

      render(<MessageListSettings />);
      expect(screen.queryByText('show_attachment_chips.label')).toBeNull();
    });

    it('locks the setting when locked by policy', () => {
      usePolicyStore.setState((state) => ({
        policy: {
          ...state.policy,
          restrictions: {
            ...state.policy.restrictions,
            showAttachmentChips: { locked: true },
          },
        },
      }));

      render(<MessageListSettings />);
      const label = screen.getByText('show_attachment_chips.label');
      const settingItem = label.closest('[data-search-label="show_attachment_chips.label"]');
      const toggleContainer = settingItem!.querySelector('div[inert]');
      expect(toggleContainer).not.toBeNull();
      expect(settingItem!.querySelector('[data-org-locked]')).not.toBeNull();
    });
  });
});

describe('tag chips', () => {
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
});

describe('group by date', () => {
  const initial = { policy: usePolicyStore.getState(), settings: useSettingsStore.getState() };

  beforeEach(() => {
    usePolicyStore.setState(initial.policy, true);
    useSettingsStore.setState(initial.settings, true);
  });

  afterEach(() => {
    usePolicyStore.setState(initial.policy, true);
    useSettingsStore.setState(initial.settings, true);
  });

  const toggle = () =>
    screen.getByText('group_by_date.label')
      .closest('[data-search-label="group_by_date.label"]')!
      .querySelector('button[role="switch"]')!;

  describe('Group by date in Settings → Message list', () => {
    it('is off by default and turns groupListByDate on', () => {
      render(<MessageListSettings />);
      expect(screen.getByText('group_by_date.description')).toBeInTheDocument();
      expect(toggle()).toHaveAttribute('aria-checked', 'false');

      act(() => { fireEvent.click(toggle()); });

      expect(useSettingsStore.getState().groupListByDate).toBe(true);
      expect(toggle()).toHaveAttribute('aria-checked', 'true');
    });

    it('follows a change made from the list menu', () => {
      render(<MessageListSettings />);
      act(() => { useSettingsStore.getState().updateSetting('groupListByDate', true); });
      expect(toggle()).toHaveAttribute('aria-checked', 'true');
    });

    it('is hidden when hidden by policy', () => {
      usePolicyStore.setState((state) => ({
        policy: { ...state.policy, restrictions: { ...state.policy.restrictions, groupListByDate: { hidden: true } } },
      }));
      render(<MessageListSettings />);
      expect(screen.queryByText('group_by_date.label')).toBeNull();
    });
  });
});

describe('quick hover actions', () => {
  // Quick hover actions: several can be on, so each button says whether it is
  // pressed, and the display mode is a row of its own with a pick-one control.
  // vitest.setup.ts renders labels as their raw keys.

  const initial = useSettingsStore.getState();
  afterEach(() => useSettingsStore.setState(initial, true));

  describe('quick hover actions', () => {
    it('marks the chosen actions as pressed and toggles one off', () => {
      useSettingsStore.setState({ hoverActions: ['delete', 'star'] } as never);
      render(<MessageListSettings />);
      const del = screen.getByRole('button', { name: 'hover_actions.delete' });
      const tag = screen.getByRole('button', { name: 'hover_actions.tag' });
      expect(del).toHaveAttribute('aria-pressed', 'true');
      expect(tag).toHaveAttribute('aria-pressed', 'false');
      fireEvent.click(del);
      expect(useSettingsStore.getState().hoverActions).toEqual(['star']);
    });

    it('shows the display mode as a settings row', () => {
      render(<MessageListSettings />);
      const row = screen.getByText('hover_actions.mode_label').closest('[data-search-label]');
      expect(row).toHaveAttribute('data-search-label', 'hover_actions.mode_label');
      fireEvent.click(screen.getByRole('button', { name: 'hover_actions.mode_floating' }));
      expect(useSettingsStore.getState().hoverActionsMode).toBe('floating');
    });
  });
});
