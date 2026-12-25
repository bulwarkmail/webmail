import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

// Organisation > Devices > Offline mode (#523): devices.noOffline per scope.

vi.mock('@/lib/browser-navigation', async () => (await import('./helpers/policy-server')).policyServer());

import { OfflineSection } from '../sections/offline-section';
import { harness, latest, resetDraft } from './helpers/draft-harness';
import { puts, storePolicy } from './helpers/policy-server';

const POLICY = {
  restrictions: {}, features: {}, defaults: {}, themePolicy: {},
  forceEnabledPlugins: [], forceEnabledThemes: [],
  organisation: {},
  scopes: [{ id: 'field', label: 'Field staff', match: { groups: ['field@example.org'] }, policy: {} }],
};

const Harness = harness(OfflineSection);

async function renderSection() {
  render(<Harness />);
  await waitFor(() => expect(screen.getByTestId('org-devices-noOffline')).toBeInTheDocument());
}

beforeEach(() => {
  storePolicy(POLICY);
  resetDraft();
});

describe('Offline mode section', () => {
  it('is off by default and saves devices.noOffline', async () => {
    await renderSection();
    const toggle = screen.getByTestId('org-devices-noOffline');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    await act(async () => { await latest!.save(); });
    expect((puts[0].organisation as { devices: { noOffline: boolean } }).devices.noOffline).toBe(true);
  });

  it('leaves a refused login\'s data alone by default, and can ask for deletion at once, per scope', async () => {
    await renderSection();
    const toggle = screen.getByTestId('org-devices-wipeOnForcedSignOut');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    act(() => latest!.setScopeId('field'));
    fireEvent.click(screen.getByTestId('org-devices-wipeOnForcedSignOut'));
    expect(latest!.policy?.scopes?.[0].policy.organisation).toEqual({ devices: { wipeOnForcedSignOut: true } });
    expect(latest!.policy?.organisation?.devices.wipeOnForcedSignOut).toBe(false);
  });

  it('saves the caps as numbers and takes a cleared field as no cap', async () => {
    await renderSection();
    const days = screen.getByTestId('org-devices-offlineMaxDays') as HTMLInputElement;
    fireEvent.change(days, { target: { value: '45' } });
    fireEvent.change(screen.getByTestId('org-devices-offlineMaxAttachmentMb'), { target: { value: '10' } });
    fireEvent.change(screen.getByTestId('org-devices-offlineMaxTotalMb'), { target: { value: '200' } });
    fireEvent.click(screen.getByTestId('org-devices-noOfflineAttachments'));
    await act(async () => { await latest!.save(); });
    expect((puts[0].organisation as { devices: unknown }).devices).toMatchObject({
      offlineMaxDays: 45, offlineMaxAttachmentMb: 10, offlineMaxTotalMb: 200, noOfflineAttachments: true,
    });
    fireEvent.change(days, { target: { value: '' } });
    expect(latest!.policy?.organisation?.devices.offlineMaxDays).toBe(0);
    expect(days.value).toBe('');
  });
});
