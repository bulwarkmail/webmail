import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@/stores/settings-store';
import { usePolicyStore } from '@/stores/policy-store';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { setNoThirdPartyTraffic } from '@/lib/third-party-mode';

// #1972: Settings > Calendar picks the map service an event's address opens
// in. No service is offered while third-party traffic is off (#903).

vi.mock('../settings-section', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings-section')>()),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div data-testid="section">{children}</div>,
}));
vi.mock('../free-busy-share-setting', () => ({ FreeBusyShareSetting: () => null }));

const { CalendarSettings } = await import('../calendar-settings');

const row = () => screen.queryByText('maps_provider');

describe('Calendar > Map service for addresses (#1972)', () => {
  beforeEach(() => {
    useSettingsStore.getState().resetToDefaults();
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, loaded: true });
    setNoThirdPartyTraffic(false);
  });
  afterEach(() => {
    cleanup();
    setNoThirdPartyTraffic(false);
  });

  it('opens Google Maps by default, and can switch to OpenStreetMap or cartes.app', () => {
    render(<CalendarSettings />);
    expect(row()).toBeInTheDocument();
    const select = screen.getByDisplayValue('Google Maps') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Google Maps', 'OpenStreetMap', 'cartes.app']);

    fireEvent.change(select, { target: { value: 'openstreetmap' } });
    expect(useSettingsStore.getState().mapsProvider).toBe('openstreetmap');

    fireEvent.change(select, { target: { value: 'cartes' } });
    expect(useSettingsStore.getState().mapsProvider).toBe('cartes');
  });

  it('is not offered with no third-party traffic', () => {
    setNoThirdPartyTraffic(true);
    render(<CalendarSettings />);
    expect(row()).toBeNull();
  });

  it('is not offered when the organisation hides it', () => {
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, restrictions: { mapsProvider: { hidden: true } } }, loaded: true });
    render(<CalendarSettings />);
    expect(row()).toBeNull();
  });

  it('says the organisation set it when locked', () => {
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, restrictions: { mapsProvider: { locked: true, value: 'openstreetmap' } } }, loaded: true });
    render(<CalendarSettings />);
    expect(row()).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'cartes.app', hidden: true }).closest('[inert]')).not.toBeNull();
  });
});
