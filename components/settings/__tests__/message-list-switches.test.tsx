import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MessageListSettings } from '../message-list-settings';
import { usePolicyStore } from '@/stores/policy-store';
import { useSettingsStore } from '@/stores/settings-store';
import { resetActions, setPluginActions } from '@/lib/plugin-sandbox/actions';
import { useAuthStore } from '@/stores/auth-store';
import { clients, setClientForTests } from '@/stores/auth/connected-clients';
import { useConfirmedGroups } from '@/lib/plugin-sandbox/account-kind';
import { DEFAULT_POLICY } from '@/lib/admin/types';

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
  afterEach(() => {
    act(() => resetActions());
    useSettingsStore.setState(initial, true);
  });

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

    it("lists the buttons in the row's order, plugins' included, and moves one there (#2136)", () => {
      act(() => setPluginActions('p', 'Snooze+', 'message-row-actions', [{ id: 'later', label: 'Later', icon: 'clock' }]));
      // A plugin that is off keeps its place for when it is back.
      useSettingsStore.setState({ hoverActions: ['plugin:gone:x', 'delete', 'star'] } as never);
      render(<MessageListSettings />);
      const list = screen.getByTestId('hover-action-order');
      const rows = () => Array.from(list.querySelectorAll('[data-hover-entry]'), (row) => row.getAttribute('data-hover-entry'));
      expect(rows()).toEqual(['delete', 'star', 'plugin:p:later']);
      const later = list.querySelector<HTMLElement>('[data-hover-entry="plugin:p:later"]')!;
      expect(within(later).getByText('Snooze+')).toBeInTheDocument();

      fireEvent.click(within(later).getByTestId('move-up'));
      expect(useSettingsStore.getState().hoverActions).toEqual(['plugin:gone:x', 'delete', 'plugin:p:later', 'star']);
      expect(rows()).toEqual(['delete', 'plugin:p:later', 'star']);
    });

    it('has no order to set with a single button', () => {
      useSettingsStore.setState({ hoverActions: ['delete'] } as never);
      render(<MessageListSettings />);
      expect(screen.queryByTestId('hover-action-order')).toBeNull();
    });

    it('locks the actions and their order when locked by policy, and leaves both out when hidden (#2136)', () => {
      const policy = usePolicyStore.getState();
      const restrict = (hoverActions: { locked?: boolean; hidden?: boolean }) =>
        usePolicyStore.setState((state) => ({
          policy: { ...state.policy, restrictions: { ...state.policy.restrictions, hoverActions } },
        }));
      useSettingsStore.setState({ hoverActions: ['delete', 'star'] } as never);
      try {
        restrict({ locked: true });
        const { unmount } = render(<MessageListSettings />);
        const order = screen.getByTestId('hover-action-order');
        expect(order.closest('[data-search-label]')!.querySelector('[data-org-locked]')).not.toBeNull();
        expect(screen.getByRole('button', { name: 'hover_actions.delete' }).closest('[inert]')).not.toBeNull();
        expect(within(order).getAllByTestId('move-down')[0].closest('[inert]')).not.toBeNull();
        // The lock stays on its own setting: the display mode row is free.
        expect(screen.getByText('hover_actions.mode_label').closest('[data-search-label]')!.querySelector('[inert]')).toBeNull();
        unmount();

        restrict({ hidden: true });
        render(<MessageListSettings />);
        expect(screen.queryByRole('button', { name: 'hover_actions.delete' })).toBeNull();
        expect(screen.queryByTestId('hover-action-order')).toBeNull();
        expect(screen.getByText('hover_actions.mode_label')).toBeInTheDocument();
      } finally {
        usePolicyStore.setState(policy, true);
      }
    });

    it('lists the team buttons while a signed-in login has a team mailbox, also one not active (#2136)', () => {
      // The active login has none. Another one has, and its folders browsed
      // from here show their rows with the active login's settings.
      const auth = useAuthStore.getState();
      const policy = usePolicyStore.getState();
      const own = { getAccountId: () => 'me', getUsername: () => 'tm-alice@example.org', getAccountInfo: () => null };
      const other = {
        getAccountId: () => 'me',
        getUsername: () => 'tm-alice@example.org',
        getAccountInfo: (id: string) => (id === 'g' ? { name: 'tm-team@example.org', isPersonal: false } : null),
      };
      const teamMailboxes = (enabled: boolean) => ({ ...DEFAULT_POLICY, organisation: { teamMailboxes: { enabled } } }) as never;
      let view: ReturnType<typeof render> | undefined;
      try {
        useAuthStore.setState({ client: own as never, activeAccountId: 'own' } as never);
        setClientForTests('own', own as never);
        setClientForTests('other', other as never);
        useConfirmedGroups.setState({ groups: new WeakMap<object, ReadonlySet<string>>([[own, new Set()], [other, new Set(['g'])]]), revision: 1 });
        usePolicyStore.setState({ rawPolicy: teamMailboxes(false) });
        useSettingsStore.setState({ hoverActions: ['delete', 'star'] } as never);
        view = render(<MessageListSettings />);
        const rows = () => Array.from(screen.getByTestId('hover-action-order').querySelectorAll('[data-hover-entry]'), (row) => row.getAttribute('data-hover-entry'));
        expect(rows()).toEqual(['delete', 'star']);
        act(() => usePolicyStore.setState({ rawPolicy: teamMailboxes(true) }));
        expect(rows()).toEqual(['delete', 'star', 'team']);
      } finally {
        view?.unmount();
        clients.delete('own');
        clients.delete('other');
        useConfirmedGroups.setState({ groups: new WeakMap(), revision: 0 });
        useAuthStore.setState(auth, true);
        usePolicyStore.setState(policy, true);
      }
    });
  });
});
