import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

// Organisation > Devices > No notification prompt (#1902): devices.noNotificationPrompt per scope.

vi.mock('@/lib/browser-navigation', async () => (await import('./helpers/policy-server')).policyServer());

import { DevicesSection } from '../sections/devices-section';
import { harness, latest, resetDraft } from './helpers/draft-harness';
import { puts, storePolicy } from './helpers/policy-server';

const POLICY = {
  restrictions: {}, features: {}, defaults: {}, themePolicy: {},
  forceEnabledPlugins: [], forceEnabledThemes: [],
  organisation: {},
};

const Harness = harness(DevicesSection);

async function renderSection() {
  render(<Harness />);
  await waitFor(() => expect(screen.getByTestId('org-devices-noNotificationPrompt')).toBeInTheDocument());
}

beforeEach(() => {
  storePolicy(POLICY);
  resetDraft();
});

describe('Devices section: notification prompt', () => {
  it('is off by default and saves devices.noNotificationPrompt', async () => {
    await renderSection();
    expect(screen.getByText('No notification prompt')).toBeInTheDocument();
    const toggle = screen.getByTestId('org-devices-noNotificationPrompt');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    await act(async () => { await latest!.save(); });
    expect((puts[0].organisation as { devices: { noNotificationPrompt: boolean } }).devices.noNotificationPrompt).toBe(true);
  });
});
