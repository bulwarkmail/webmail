import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

// Quick hover actions: several can be on, so each button says whether it is
// pressed, and the display mode is a row of its own with a pick-one control.
// vitest.setup.ts renders labels as their raw keys.

const { MessageListSettings } = await import('../message-list-settings');
const { useSettingsStore } = await import('@/stores/settings-store');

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
