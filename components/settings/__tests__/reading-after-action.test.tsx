import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@/stores/settings-store';
import { usePolicyStore } from '@/stores/policy-store';
import { DEFAULT_POLICY } from '@/lib/admin/types';

vi.mock('@/hooks/use-popouts-available', () => ({ usePopoutsAvailable: () => false }));
vi.mock('../settings-section', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings-section')>()),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div data-testid="section">{children}</div>,
}));
vi.mock('../downloads-settings', () => ({ DownloadsSettings: () => null }));

const { ReadingSettings } = await import('../reading-settings');

const select = () => screen.getByLabelText('after_action.label') as HTMLSelectElement;
const chosen = () => useSettingsStore.getState().explicitSettings.includes('returnToListAfterAction');

describe('Reading > After deleting, archiving, moving or marking unread', () => {
  const initialPolicy = usePolicyStore.getState();
  beforeEach(() => useSettingsStore.getState().resetToDefaults());
  afterEach(() => {
    cleanup();
    usePolicyStore.setState(initialPolicy, true);
  });
  const options = () => [...select().options].map((option) => option.value);

  it('shows Automatic, with what it does, until something is picked', () => {
    render(<ReadingSettings />);
    expect(select().value).toBe('automatic');
    expect(screen.getByText('after_action.automatic_description')).toBeInTheDocument();
    expect(screen.queryByText('return_to_list_after_action.label')).toBeNull();
  });

  it('opens the next message everywhere once Open the next message is picked', () => {
    render(<ReadingSettings />);
    fireEvent.change(select(), { target: { value: 'next' } });
    expect(useSettingsStore.getState().returnToListAfterAction).toBe(false);
    expect(chosen()).toBe(true);
    expect(select().value).toBe('next');
    expect(screen.queryByText('after_action.automatic_description')).toBeNull();
  });

  it('goes back to the list everywhere once Go back to the list is picked', () => {
    render(<ReadingSettings />);
    fireEvent.change(select(), { target: { value: 'list' } });
    expect(useSettingsStore.getState().returnToListAfterAction).toBe(true);
    expect(chosen()).toBe(true);
    expect(select().value).toBe('list');
  });

  it('follows the layout again once Automatic is picked after a choice', () => {
    render(<ReadingSettings />);
    fireEvent.change(select(), { target: { value: 'next' } });
    fireEvent.change(select(), { target: { value: 'automatic' } });
    expect(chosen()).toBe(false);
    expect(useSettingsStore.getState().returnToListAfterAction).toBe(true);
    expect(select().value).toBe('automatic');
  });

  it('offers no Automatic while the organisation presets it', () => {
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, defaults: { returnToListAfterAction: false } }, loaded: true } as never);
    useSettingsStore.setState({ returnToListAfterAction: false });
    render(<ReadingSettings />);
    expect(options()).toEqual(['list', 'next']);
    expect(select().value).toBe('next');
    expect(screen.queryByText('after_action.automatic_description')).toBeNull();
  });

  it('cannot be changed while the organisation locks it', () => {
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, restrictions: { returnToListAfterAction: { locked: true } } }, loaded: true } as never);
    render(<ReadingSettings />);
    expect(options()).toEqual(['list', 'next']);
    expect(select().closest('[inert]')).not.toBeNull();
  });
});
